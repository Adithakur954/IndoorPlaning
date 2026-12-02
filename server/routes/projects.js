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

export const projectRouter = Router();

projectRouter.get("/:id/portable", async (req, res, next) => {
  try {
    const archive = await exportPortableProject(req.params.id, {
      mode: req.query.mode === "design-only" ? "design-only" : "complete",
      includePredictionHistory: req.query.history !== "false",
    });
    if (!archive) return res.status(404).json({ error: "Project not found" });
    res.set({ "content-type": "application/zip", "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(archive.name)}`, "content-length": archive.bytes.length });
    return res.send(archive.bytes);
  } catch (error) { return next(error); }
});
projectRouter.post("/portable/inspect", express.raw({ type: "application/octet-stream", limit: "1gb" }), async (req, res) => {
  try {
    const { manifest, plan } = await inspectPortableProject(req.body);
    return res.json({
      manifest,
      preview: { projectId: manifest.project.id, projectName: manifest.project.name, floorCount: plan.floors.length, equipmentCount: (plan.sources || []).length, exportDate: manifest.exportedAt, predictionCount: manifest.includedPredictionJobs?.length || 0, planSchemaVersion: manifest.projectSchemaVersion, estimatedStorageBytes: manifest.files.reduce((n, f) => n + f.size, 0) },
    });
  } catch (error) { return res.status(400).json({ error: error.message || "Invalid portable project" }); }
});
projectRouter.post("/portable/import", express.raw({ type: "application/octet-stream", limit: "1gb" }), async (req, res, next) => {
  try {
    if (!Buffer.isBuffer(req.body)) return res.status(400).json({ error: "Upload a .stracer archive" });
    const result = await importPortableProject(req.body, { conflict: req.query.conflict || "new", confirmed: req.query.confirmed === "true" });
    return result.conflict ? res.status(409).json(result) : res.status(201).json(result);
  } catch (error) {
    if (/identity already exists|project changed while the import/i.test(error.message || "")) return res.status(409).json({ error: error.message });
    if (/archive|project plan|project schema|checksum|unsafe|symbolic|prediction manifest|included prediction|choose import|confirmation|exceeds|missing|invalid|unsupported/i.test(error.message || "")) return res.status(400).json({ error: error.message });
    return next(error);
  }
});

projectRouter.get("/", async (_req, res) => res.json(await listProjects()));
projectRouter.get("/:id", async (req, res) => {
  const project = await getProject(req.params.id);
  return project
    ? res.json(project)
    : res.status(404).json({ error: "Project not found" });
});
projectRouter.post("/", async (req, res) => {
  if (!isValidProjectInput(req.body))
    return res
      .status(400)
      .json({ error: "Name and a valid plan are required" });
  return res.status(201).json(await createProject(req.body));
});
projectRouter.put("/:id", async (req, res) => {
  if (!isValidProjectInput(req.body))
    return res
      .status(400)
      .json({ error: "Name and a valid plan are required" });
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
  const deleted = await deleteProject(req.params.id);
  return res.status(deleted ? 204 : 404).end();
});
