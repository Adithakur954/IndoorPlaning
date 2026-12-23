import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { dataDir } from "../config/paths.js";
import { projectStore } from "../repositories/projectRepository.js";
import { validPlan } from "../repositories/projectStore.js";
import { PLAN_SCHEMA_VERSION, migratePlan } from "../../src/utils/planSchema.js";

export const PORTABLE_FORMAT_VERSION = 1;
const MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_FILES = 20_000;
const SIM_DIR = path.resolve(process.env.SIM_DATA_DIR || path.join(dataDir, "simulations"));
const digest = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const workspaceOf = (plan) => plan.projectType === "cellular" || (!plan.projectType && (plan.sources || []).some((s) => s.kind === "cellular" || s.kind === "das") && !(plan.sources || []).some((s) => s.kind !== "cellular" && s.kind !== "das")) ? "cellular" : "wifi";
const safeRelative = (name) => {
  if (typeof name !== "string" || !name || name.includes("\\") || name.startsWith("/") || /^[A-Za-z]:/.test(name)) return false;
  const parts = name.split("/");
  return parts.every((part) => part && part !== "." && part !== "..");
};
function preflightZip(bytes) {
  const min = Math.max(0, bytes.length - 65_557);
  let end = -1;
  for (let i = bytes.length - 22; i >= min; i--) if (bytes.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw Error("Archive is not a supported ZIP file.");
  const disk = bytes.readUInt16LE(end + 4), centralDisk = bytes.readUInt16LE(end + 6);
  const diskCount = bytes.readUInt16LE(end + 8), count = bytes.readUInt16LE(end + 10);
  const centralSize = bytes.readUInt32LE(end + 12), centralOffset = bytes.readUInt32LE(end + 16);
  const commentLength = bytes.readUInt16LE(end + 20);
  if (disk || centralDisk || diskCount !== count || count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff || end + 22 + commentLength !== bytes.length || centralOffset + centralSize > end || count > MAX_FILES) throw Error("Archive has an unsupported or invalid ZIP directory.");
  let cursor = centralOffset, expanded = 0;
  const names = new Set();
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > bytes.length || bytes.readUInt32LE(cursor) !== 0x02014b50) throw Error("Archive has a corrupted ZIP directory.");
    const madeBy = bytes.readUInt16LE(cursor + 4), compressed = bytes.readUInt32LE(cursor + 20), size = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28), extraLength = bytes.readUInt16LE(cursor + 30), comment = bytes.readUInt16LE(cursor + 32), external = bytes.readUInt32LE(cursor + 38);
    if (compressed === 0xffffffff || size === 0xffffffff) throw Error("ZIP64 archives are not supported within the configured archive limits.");
    const next = cursor + 46 + nameLength + extraLength + comment;
    if (next > bytes.length) throw Error("Archive has a corrupted ZIP directory.");
    const name = bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    const directory = name.endsWith("/");
    const checkedName = directory ? name.slice(0, -1) : name;
    const mode = external >>> 16;
    if (!safeRelative(checkedName) || names.has(checkedName) || ((madeBy >>> 8) === 3 && (mode & 0o170000) === 0o120000)) throw Error("Archive contains a duplicate entry, unsafe path, or symbolic link.");
    names.add(checkedName);
    if (!directory) {
      if (size > 1024 * 1024 && size / Math.max(1, compressed) > 1000) throw Error("Archive contains an excessively compressed entry.");
      expanded += size;
      if (expanded > MAX_EXPANDED_BYTES) throw Error("Archive expands beyond the 2 GiB limit.");
    }
    cursor = next;
  }
  if (cursor !== centralOffset + centralSize) throw Error("Archive ZIP directory size is inconsistent.");
}
const jobReferences = (plan) => {
  const ids = new Set();
  const walk = (value, key = "") => {
    if (!value || typeof value !== "object") return;
    if (!Array.isArray(value) && typeof value.jobId === "string" && /^[a-f0-9]{32}$/i.test(value.jobId)) ids.add(value.jobId);
    if (Array.isArray(value)) value.forEach((item) => walk(item, key));
    else for (const [k, item] of Object.entries(value)) {
      if (key === "savedResults" && typeof item === "string" && /^[a-f0-9]{32}$/i.test(item)) ids.add(item);
      if (k === "jobId" && typeof item === "string" && /^[a-f0-9]{32}$/i.test(item)) ids.add(item);
      else walk(item, k);
    }
  };
  walk(plan);
  return [...ids];
};
const jobProvenance = (plan, id) => {
  let found = {};
  const visit = (value) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) return value.forEach(visit);
    if (value.jobId === id) found = { modelVersion: value.modelVersion, contractVersion: value.contractVersion || value.contractMajor };
    Object.values(value).forEach(visit);
  };
  visit(plan);
  return found;
};

async function addDirectory(zip, root, prefix, entries, budget) {
  const visit = async (dir, relative = "") => {
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
      const rel = relative ? `${relative}/${item.name}` : item.name;
      const absolute = path.join(dir, item.name);
      if (item.isSymbolicLink()) throw Error("Prediction data contains a symbolic link and cannot be exported safely.");
      if (item.isDirectory()) { await visit(absolute, rel); continue; }
      if (!item.isFile() || !safeRelative(rel)) throw Error("Prediction data contains an unsupported file entry.");
      const stat = await fs.stat(absolute);
      budget.bytes += stat.size;
      if (budget.bytes > MAX_EXPANDED_BYTES || entries.length >= MAX_FILES) throw Error("Project exceeds portable archive resource limits.");
      const name = `${prefix}/${rel}`;
      const bytes = await fs.readFile(absolute);
      entries.push({ path: name, size: bytes.length, sha256: digest(bytes) });
      zip.file(name, bytes, { binary: true });
    }
  };
  await visit(root);
}

export async function exportPortableProject(projectId, { mode = "complete", includePredictionHistory = true } = {}) {
  if (!["complete", "design-only"].includes(mode)) throw Error("Unsupported portable export mode.");
  const project = projectStore().get(projectId);
  if (!project) return null;
  const plan = structuredClone(project.plan);
  const references = mode === "complete" ? jobReferences(plan) : [];
  if (mode === "design-only") {
    plan.savedResults = {};
    const markUnavailable = (value) => {
      if (!value || typeof value !== "object") return;
      if (Array.isArray(value)) return value.forEach(markUnavailable);
      if (Object.hasOwn(value, "jobId")) { delete value.jobId; value.available = false; }
      Object.values(value).forEach(markUnavailable);
    };
    markUnavailable(plan);
    plan.savedResults = {};
  } else if (!includePredictionHistory && Array.isArray(plan.predictionHistory)) plan.predictionHistory = [];
  const zip = new JSZip();
  const entries = [];
  const budget = { bytes: 0 };
  const exportedJobs = [];
  for (const id of references) {
    const folder = path.join(SIM_DIR, "jobs", id);
    try {
      const resultBytes = await fs.readFile(path.join(folder, "out", "result.json"));
      const result = JSON.parse(resultBytes.toString("utf8"));
      const hasMaps = Array.isArray(result.maps) && result.maps.length ||
        result.network === "cellular" && Array.isArray(result.floors) && result.floors.some((floor) => floor.file);
      if (result.status !== "ok" || !hasMaps) continue;
      const before = entries.length;
      await addDirectory(zip, path.join(folder, "out"), `predictions/jobs/${id}/out`, entries, budget);
      const provenance = jobProvenance(plan, id);
      exportedJobs.push({ id, files: entries.slice(before).map((e) => e.path), modelVersion: result.model?.modelVersion || provenance.modelVersion || null, contractVersion: result.contractVersion || provenance.contractVersion || null });
    } catch (error) {
      if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    }
  }
  const included = new Set(exportedJobs.map((job) => job.id));
  const unavailablePredictionJobs = references.filter((id) => !included.has(id));
  if (mode === "complete" && unavailablePredictionJobs.length) {
    const unavailable = new Set(unavailablePredictionJobs);
    const stripUnavailable = (value, key = "") => {
      if (!value || typeof value !== "object") return;
      if (Array.isArray(value)) return value.forEach((item) => stripUnavailable(item, key));
      if (typeof value.jobId === "string" && unavailable.has(value.jobId)) { delete value.jobId; value.available = false; }
      for (const [childKey, child] of Object.entries(value)) {
        if (key === "savedResults" && typeof child === "string" && unavailable.has(child)) delete value[childKey];
        else stripUnavailable(child, childKey);
      }
    };
    stripUnavailable(plan);
  }
  const planBytes = Buffer.from(JSON.stringify(plan));
  budget.bytes += planBytes.length;
  zip.file("project/plan.json", planBytes);
  entries.unshift({ path: "project/plan.json", size: planBytes.length, sha256: digest(planBytes) });
  const now = new Date().toISOString();
  const manifest = {
    format: "stracer-portable-project", formatVersion: PORTABLE_FORMAT_VERSION,
    applicationVersion: "1.0.4", projectSchemaVersion: Number(plan.schemaVersion) || 1,
    project: { id: project.id, name: project.name, workspace: workspaceOf(plan), createdAt: project.createdAt, modifiedAt: project.updatedAt },
    exportedAt: now, mode, files: entries, includedAssets: [],
    includedPredictionJobs: exportedJobs,
    unavailablePredictionJobs,
    predictionModels: [...new Set(exportedJobs.map((job) => job.modelVersion).filter(Boolean))],
    contracts: [...new Set(exportedJobs.map((job) => job.contractVersion).filter(Boolean))],
  };
  zip.file("manifest.json", JSON.stringify(manifest, null, 2));
  const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 }, streamFiles: true });
  if (bytes.length > MAX_ARCHIVE_BYTES) throw Error("Portable archive exceeds the 1 GiB size limit.");
  return { bytes, name: `${project.name.replace(/[^\p{L}\p{N}._ -]/gu, "_") || "project"}.ida`, manifest };
}

export async function inspectPortableProject(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
  if (!bytes.length || bytes.length > MAX_ARCHIVE_BYTES) throw Error("Archive is empty or exceeds the 1 GiB limit.");
  preflightZip(bytes);
  let zip;
  try { zip = await JSZip.loadAsync(bytes, { createFolders: false }); }
  catch { throw Error("The IDA archive is invalid or corrupted. The legacy .stracer extension is also supported."); }
  const names = Object.keys(zip.files);
  if (names.length > MAX_FILES || new Set(names).size !== names.length) throw Error("Archive contains too many or duplicate entries.");
  let expanded = 0;
  for (const name of names) {
    const entry = zip.files[name];
    if (entry.dir) continue;
    if (!safeRelative(name) || (entry.unixPermissions && (entry.unixPermissions & 0o170000) === 0o120000)) throw Error("Archive contains an unsafe path or symbolic link.");
    const size = Number(entry._data?.uncompressedSize || 0);
    const compressed = Number(entry._data?.compressedSize || 0);
    if (!Number.isFinite(size) || size < 0 || (size > 1024 * 1024 && size / Math.max(1, compressed) > 1000)) throw Error("Archive contains an invalid or excessively compressed entry.");
    expanded += size;
    if (expanded > MAX_EXPANDED_BYTES) throw Error("Archive expands beyond the 2 GiB limit.");
  }
  const manifestFile = zip.file("manifest.json");
  const planFile = zip.file("project/plan.json");
  if (!manifestFile || !planFile) throw Error("Archive is missing its manifest or project plan.");
  let manifest, plan;
  try { [manifest, plan] = await Promise.all([manifestFile.async("string").then(JSON.parse), planFile.async("string").then(JSON.parse)]); }
  catch { throw Error("Archive contains invalid project JSON."); }
  if (manifest.format !== "stracer-portable-project" || manifest.formatVersion !== PORTABLE_FORMAT_VERSION) throw Error("This IDA archive version is not supported.");
  if (!manifest.project || typeof manifest.project.id !== "string" || !manifest.project.id || typeof manifest.project.name !== "string") throw Error("Archive project identity is invalid.");
  if (!validPlan(plan)) throw Error("Archive does not contain a valid editable project plan.");
  if ((Number(plan.schemaVersion) || 1) > PLAN_SCHEMA_VERSION || Number(manifest.projectSchemaVersion || 1) > PLAN_SCHEMA_VERSION) throw Error("This project schema is newer than the installed application.");
  if (!Array.isArray(manifest.files)) throw Error("Archive manifest file list is invalid.");
  const listed = new Set();
  for (const file of manifest.files) {
    if (!safeRelative(file.path) || listed.has(file.path)) throw Error("Archive manifest contains an unsafe or duplicate file.");
    listed.add(file.path);
    const archiveFile = zip.file(file.path);
    if (!archiveFile) throw Error(`Archive is missing ${file.path}.`);
    const data = await archiveFile.async("nodebuffer");
    if (data.length !== file.size || digest(data) !== file.sha256) throw Error(`Checksum verification failed for ${file.path}.`);
  }
  if (!Array.isArray(manifest.includedPredictionJobs) || manifest.includedPredictionJobs.length > MAX_FILES) throw Error("Archive prediction job list is invalid.");
  const jobs = new Set();
  for (const job of manifest.includedPredictionJobs) {
    if (!job || typeof job.id !== "string" || !/^[a-f0-9]{32}$/i.test(job.id) || jobs.has(job.id) || !Array.isArray(job.files)) throw Error("Archive contains an invalid or duplicate prediction reference.");
    jobs.add(job.id);
    const prefix = `predictions/jobs/${job.id}/out/`;
    if (!job.files.includes(`predictions/jobs/${job.id}/out/result.json`) || job.files.some((name) => !name.startsWith(prefix) || !listed.has(name))) throw Error("Archive prediction manifest contains an invalid file reference.");
  }
  const actual = names.filter((name) => !zip.files[name].dir && name !== "manifest.json");
  if (actual.some((name) => !listed.has(name)) || listed.size !== actual.length) throw Error("Archive contains unlisted or missing files.");
  return { zip, manifest, plan };
}

export async function importPortableProject(input, { conflict = "new", confirmed = false, validatedArchive = null } = {}) {
  if (!["new", "replace", "cancel"].includes(conflict)) throw Error("Choose import as new, replace or cancel.");
  if (conflict === "replace" && !confirmed) throw Error("Replacing a project requires explicit confirmation.");
  const { zip, manifest, plan: inputPlan } = validatedArchive || await inspectPortableProject(input);
  const existing = projectStore().get(manifest.project?.id);
  if (existing && conflict === "cancel") return { conflict: true };
  if (existing && conflict === "replace" && !confirmed) throw Error("Replacing a project requires explicit confirmation.");
  const newProjectId = conflict === "new" || !existing ? crypto.randomUUID() : existing.id;
  const plan = structuredClone(migratePlan(inputPlan).plan);
  const jobMap = new Map();
  for (const job of manifest.includedPredictionJobs || []) jobMap.set(job.id, crypto.randomBytes(16).toString("hex"));
  const replaceRefs = (v) => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) return v.forEach(replaceRefs);
    if (typeof v.jobId === "string" && jobMap.has(v.jobId)) v.jobId = jobMap.get(v.jobId);
    for (const [key, child] of Object.entries(v)) {
      if (key === "savedResults" && child && typeof child === "object") {
        for (const [slot, ref] of Object.entries(child)) {
          if (typeof ref === "string" && jobMap.has(ref)) child[slot] = jobMap.get(ref);
          else replaceRefs(ref);
        }
      } else replaceRefs(child);
    }
  };
  replaceRefs(plan);
  const staging = path.join(SIM_DIR, `.ida-import-${crypto.randomUUID()}`);
  await fs.mkdir(staging, { recursive: true });
  const installed = [];
  try {
    for (const job of manifest.includedPredictionJobs || []) {
      const targetId = jobMap.get(job.id);
      const target = path.join(SIM_DIR, "jobs", targetId);
      await fs.mkdir(path.join(staging, targetId), { recursive: true });
      for (const oldPath of job.files || []) {
        const prefix = `predictions/jobs/${job.id}/`;
        if (!oldPath.startsWith(prefix)) throw Error("Prediction manifest contains an invalid path.");
        const relative = oldPath.slice(prefix.length);
        if (!safeRelative(relative)) throw Error("Prediction manifest contains an unsafe path.");
        const content = await zip.file(oldPath).async("nodebuffer");
        const dest = path.join(staging, targetId, ...relative.split("/"));
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.writeFile(dest, content, { flag: "wx" });
      }
      if (!(await fs.stat(path.join(staging, targetId, "out", "result.json")).catch(() => null))) throw Error("An included prediction job is incomplete.");
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.rename(path.join(staging, targetId), target);
      installed.push(target);
    }
    const now = new Date().toISOString();
    const item = { id: newProjectId, name: String(manifest.project?.name || "Imported project").slice(0, 200), createdAt: existing?.createdAt || now, updatedAt: now, plan };
    const saved = projectStore().importProject(item, {
      replace: Boolean(existing && conflict === "replace"),
      expectedUpdatedAt: existing?.updatedAt,
    });
    return { project: saved, replaced: Boolean(existing && conflict === "replace"), manifest };
  } catch (error) {
    await Promise.all(installed.map((folder) => fs.rm(folder, { recursive: true, force: true })));
    throw error;
  } finally { await fs.rm(staging, { recursive: true, force: true }); }
}
