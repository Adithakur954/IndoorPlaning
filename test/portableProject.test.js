import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import JSZip from "jszip";

const temporary = mkdtempSync(path.join(os.tmpdir(), "stracer-portable-"));
process.env.INDOOR_DATA_DIR = path.join(temporary, "data");
process.env.SIM_DATA_DIR = path.join(temporary, "simulations");
const { projectStore } = await import("../server/repositories/projectRepository.js");
const { exportPortableProject, importPortableProject, inspectPortableProject } = await import("../server/services/portableProjectService.js");

test("portable project design round trip preserves plan IDs and remaps project identity", async (t) => {
  t.after(() => { projectStore().close(); rmSync(temporary, { recursive: true, force: true }); });
  const plan = { schemaVersion: 2, floors: [{ id: "floor-a", elevationM: 0 }], rooms: [{ id: "room-a", floorId: "floor-a", name: "Office" }], sources: [{ id: "ap-a", floorId: "floor-a", kind: "wifi" }], savedResults: {} };
  projectStore().create({ id: "project-a", name: "Portable", plan, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" });
  const archive = await exportPortableProject("project-a", { mode: "design-only" });
  const preview = await inspectPortableProject(archive.bytes);
  assert.equal(preview.manifest.formatVersion, 1);
  assert.equal(preview.plan.rooms[0].id, "room-a");
  const imported = await importPortableProject(archive.bytes, { conflict: "new" });
  assert.notEqual(imported.project.id, "project-a");
  assert.equal(imported.project.plan.sources[0].id, "ap-a");
  assert.deepEqual(imported.project.plan.floors, plan.floors);
});

test("portable archive inspector rejects path traversal and checksum changes", async () => {
  const zip = new JSZip();
  const plan = Buffer.from(JSON.stringify({ floors: [], rooms: [] }));
  zip.file("project/plan.json", plan);
  const manifest = { format: "stracer-portable-project", formatVersion: 1, files: [{ path: "../escape", size: 0, sha256: crypto.createHash("sha256").update("").digest("hex") }] };
  zip.file("manifest.json", JSON.stringify(manifest));
  await assert.rejects(inspectPortableProject(await zip.generateAsync({ type: "nodebuffer" })), /unsafe|invalid/i);

  const damaged = new JSZip();
  const validPlan = Buffer.from(JSON.stringify({ floors: [], rooms: [] }));
  damaged.file("project/plan.json", validPlan);
  damaged.file("manifest.json", JSON.stringify({
    format: "stracer-portable-project", formatVersion: 1, project: { id: "p1", name: "Plan" }, includedPredictionJobs: [],
    files: [{ path: "project/plan.json", size: validPlan.length, sha256: "0".repeat(64) }],
  }));
  await assert.rejects(inspectPortableProject(await damaged.generateAsync({ type: "nodebuffer" })), /checksum/i);
});
