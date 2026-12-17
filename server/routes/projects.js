import express, { Router } from "express";
import {
  createProject,
  deleteProject,
  getProject,
  isValidProjectInput,
  listProjects,
  saveProject,
} from "../services/projectService.js";
import { exportPortableProject, importPortableProject, inspectPortableProject } from "../services/portableProjectService.js";
import { featureEnabled } from "../licensing/index.js";
import { projectWorkspace, requiredProjectFeatures } from "../services/projectEntitlements.js";
import { PLAN_SCHEMA_VERSION } from "../../src/utils/planSchema.js";
const allowed = async (plan) => (await Promise.all(requiredProjectFeatures(plan).map(featureEnabled))).every(Boolean);
const forbiddenWorkspace = (res) => res.status(403).json({ error: "This workspace is not included in the active license.", code: "FEATURE_NOT_LICENSED" });

export const projectRouter = Router();

projectRouter.get("/:id/portable", async (req, res, next) => {
  try {
    const project = await getProject(req.params.id);
    if (!project) return res.status(404).json({ error: "Project not found" });
    if (!(await allowed(project.plan))) return forbiddenWorkspace(res);
    const archive = await exportPortableProject(req.params.id, {
      mode: req.query.mode === "design-only" ? "design-only" : "complete",
      includePredictionHistory: req.query.history !== "false",
    });
    if (!archive) return res.status(404).json({ error: "Project not found" });
    const filename = archive.name.replace(/["\\\r\n]/g, "_");
    const asciiFilename = filename.replace(/[^\x20-\x7E]/g, "_");
    res.set({
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "content-length": archive.bytes.length,
      "x-content-type-options": "nosniff",
    });
    return res.send(archive.bytes);
  } catch (error) { return next(error); }
});
projectRouter.post("/portable/inspect", express.raw({ type: "application/octet-stream", limit: "1gb" }), async (req, res) => {
  try {
    const { manifest, plan } = await inspectPortableProject(req.body);
    const workspace = projectWorkspace(plan);
    const compatibilityWarnings = [];
    const schemaVersion = Number(manifest.projectSchemaVersion) || 1;
    if (schemaVersion < PLAN_SCHEMA_VERSION) compatibilityWarnings.push(`Project schema ${schemaVersion} will be migrated to ${PLAN_SCHEMA_VERSION} on import.`);
    const unavailablePredictionCount = manifest.unavailablePredictionJobs?.length || 0;
    if (unavailablePredictionCount) compatibilityWarnings.push(`${unavailablePredictionCount} saved prediction result(s) are unavailable in this archive.`);
    return res.json({
      manifest,
      preview: { projectId: manifest.project.id, projectName: manifest.project.name, workspace, requiredFeatures: requiredProjectFeatures(plan), floorCount: plan.floors.length, roomCount: plan.rooms.length, equipmentCount: (plan.sources || []).length, exportDate: manifest.exportedAt, predictionCount: manifest.includedPredictionJobs?.length || 0, unavailablePredictionCount, compatibilityWarnings, planSchemaVersion: schemaVersion, predictionModels: manifest.predictionModels || [], contracts: manifest.contracts || [], estimatedStorageBytes: manifest.files.reduce((n, f) => n + f.size, 0) },
    });
  } catch (error) { return res.status(400).json({ error: error.message || "Invalid portable project" }); }
});
projectRouter.post("/portable/import", express.raw({ type: "application/octet-stream", limit: "1gb" }), async (req, res, next) => {
  try {
    if (!Buffer.isBuffer(req.body)) return res.status(400).json({ error: "Choose an IDA project archive (.ida or legacy .stracer)." });
    const archive = await inspectPortableProject(req.body);
    if (!(await allowed(archive.plan))) return forbiddenWorkspace(res);
    const result = await importPortableProject(req.body, { conflict: req.query.conflict || "new", confirmed: req.query.confirmed === "true", validatedArchive: archive });
    return result.conflict ? res.status(409).json(result) : res.status(201).json(result);
  } catch (error) {
    if (/identity already exists|project changed while the import/i.test(error.message || "")) return res.status(409).json({ error: error.message });
    if (/archive|project plan|project schema|checksum|unsafe|symbolic|prediction manifest|included prediction|choose import|confirmation|exceeds|missing|invalid|unsupported/i.test(error.message || "")) return res.status(400).json({ error: error.message });
    return next(error);
  }
});

projectRouter.get("/", async (_req, res) => {
  const projects = await listProjects();
  const [wifi, cellular] = await Promise.all([featureEnabled("wifi"), featureEnabled("cellular")]);
  return res.json(projects.filter((p) => requiredProjectFeatures(p).every((name) => name === "wifi" ? wifi : cellular)));
});
projectRouter.get("/:id", async (req, res) => {
  const project = await getProject(req.params.id);
  if (project && !(await allowed(project.plan))) return forbiddenWorkspace(res);
  return project
    ? res.json(project)
    : res.status(404).json({ error: "Project not found" });
});
projectRouter.post("/", async (req, res) => {
  if (!isValidProjectInput(req.body))
    return res
      .status(400)
      .json({ error: "Name and a valid plan are required" });
  if (!(await allowed(req.body.plan))) return forbiddenWorkspace(res);
  return res.status(201).json(await createProject(req.body));
});
projectRouter.put("/:id", async (req, res) => {
  if (!isValidProjectInput(req.body))
    return res
      .status(400)
      .json({ error: "Name and a valid plan are required" });
  const existing = await getProject(req.params.id);
  if (existing && (!(await allowed(existing.plan)) || !(await allowed(req.body.plan)))) return forbiddenWorkspace(res);
  const project = await saveProject(req.params.id, req.body);
  if (project?.conflict)
    return res.status(409).json({
      error: "This project was changed elsewhere since it was opened.",
      project: project.conflict,
    });
  return project
    ? res.json(project)
    : res.status(404).json({ error: "Project not found" });
});
projectRouter.delete("/:id", async (req, res) => {
  const project = await getProject(req.params.id);
  if (project && !(await allowed(project.plan))) return forbiddenWorkspace(res);
  const deleted = await deleteProject(req.params.id);
  return res.status(deleted ? 204 : 404).end();
});
