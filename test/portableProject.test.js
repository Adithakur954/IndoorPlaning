import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import JSZip from "jszip";

const temporary = mkdtempSync(path.join(os.tmpdir(), "stracer-portable-"));
process.env.INDOOR_DATA_DIR = path.join(temporary, "data");
process.env.SIM_DATA_DIR = path.join(temporary, "simulations");
const { projectStore } = await import("../server/repositories/projectRepository.js");
const { exportPortableProject, importPortableProject, inspectPortableProject } = await import("../server/services/portableProjectService.js");
after(() => { projectStore().close(); rmSync(temporary, { recursive: true, force: true }); });

test("portable project design round trip preserves plan IDs and remaps project identity", async () => {
  const plan = { schemaVersion: 2, floors: [{ id: "floor-a", elevationM: 0 }], rooms: [{ id: "room-a", floorId: "floor-a", name: "Office" }], sources: [{ id: "ap-a", floorId: "floor-a", kind: "wifi" }], cellular: { catalogue: { splitters: { "custom-s2": { id: "custom-s2", model: "Custom S2", ways: 2, datasheetInsertionLossDb: 3.4, source: "User datasheet", revision: 2, updatedAt: "2026-12-03T00:00:00.000Z" } } } }, savedResults: {} };
  projectStore().create({ id: "project-a", name: "Portable", plan, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" });
  const archive = await exportPortableProject("project-a", { mode: "design-only" });
  assert.equal(archive.name, "Portable.ida");
  const preview = await inspectPortableProject(archive.bytes);
  assert.equal(preview.manifest.formatVersion, 1);
  assert.equal(preview.plan.rooms[0].id, "room-a");
  const imported = await importPortableProject(archive.bytes, { conflict: "new" });
  assert.notEqual(imported.project.id, "project-a");
  assert.equal(imported.project.plan.sources[0].id, "ap-a");
  assert.deepEqual(imported.project.plan.cellular.catalogue, plan.cellular.catalogue);
  assert.deepEqual(imported.project.plan.floors, plan.floors);
  // The importer receives bytes rather than a suffix, so legacy files use the
  // same manifest, plan and checksum validation as new .ida files.
  const legacyImport = await importPortableProject(archive.bytes, { conflict: "new" });
  assert.notEqual(legacyImport.project.id, imported.project.id);
});

test("portable archive inspector rejects path traversal and checksum changes", async () => {
  const zip = new JSZip();
  const plan = Buffer.from(JSON.stringify({ floors: [], rooms: [] }));
  zip.file("project/plan.json", plan);
  const manifest = { format: "stracer-portable-project", formatVersion: 1, files: [{ path: "../escape", size: 0, sha256: crypto.createHash("sha256").update("").digest("hex") }] };
  zip.file("manifest.json", JSON.stringify(manifest));
  await assert.rejects(inspectPortableProject(await zip.generateAsync({ type: "nodebuffer" })), /unsafe|invalid/i);
  await assert.rejects(inspectPortableProject(Buffer.from("not a zip")), /zip/i);

  const damaged = new JSZip();
  const validPlan = Buffer.from(JSON.stringify({ floors: [], rooms: [] }));
  damaged.file("project/plan.json", validPlan);
  damaged.file("manifest.json", JSON.stringify({
    format: "stracer-portable-project", formatVersion: 1, project: { id: "p1", name: "Plan" }, includedPredictionJobs: [],
    files: [{ path: "project/plan.json", size: validPlan.length, sha256: "0".repeat(64) }],
  }));
  await assert.rejects(inspectPortableProject(await damaged.generateAsync({ type: "nodebuffer" })), /checksum/i);
});

test("complete IDA round trip packages saved prediction results and remaps their job IDs", async () => {
  const jobId = "a".repeat(32);
  const jobRoot = path.join(process.env.SIM_DATA_DIR, "jobs", jobId, "out");
  await mkdir(jobRoot, { recursive: true });
  await writeFile(path.join(jobRoot, "result.json"), JSON.stringify({ status: "ok", maps: [{ file: "coverage.bin" }], model: { modelVersion: "fixture-model" }, contractVersion: "1" }));
  await writeFile(path.join(jobRoot, "coverage.bin"), Buffer.from([1, 2, 3, 4]));
  projectStore().create({
    id: "prediction-project",
    name: "Prediction portability",
    plan: { schemaVersion: 2, projectType: "wifi", floors: [{ id: "floor" }], rooms: [], sources: [{ id: "ap", kind: "wifi" }], savedResults: { coverage: { jobId } } },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
  });
  const archive = await exportPortableProject("prediction-project");
  assert.equal(archive.name, "Prediction portability.ida");
  assert.deepEqual(archive.manifest.includedPredictionJobs.map((job) => job.id), [jobId]);
  const imported = await importPortableProject(archive.bytes, { conflict: "new" });
  const importedJobId = imported.project.plan.savedResults.coverage.jobId;
  assert.notEqual(importedJobId, jobId);
  assert.equal(imported.project.plan.savedResults.coverage.available, undefined);
  assert.deepEqual(
    await readFile(path.join(process.env.SIM_DATA_DIR, "jobs", importedJobId, "out", "coverage.bin")),
    Buffer.from([1, 2, 3, 4]),
  );
});
