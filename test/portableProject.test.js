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

test("complete IDA preserves Cellular maps from the worker's floor list", async () => {
  const jobId = "c".repeat(32);
  const jobRoot = path.join(process.env.SIM_DATA_DIR, "jobs", jobId, "out");
  await mkdir(path.join(jobRoot, "maps"), { recursive: true });
  const file = "ground.json";
  await writeFile(path.join(jobRoot, "result.json"), JSON.stringify({
    status: "ok", network: "cellular", floors: [{ floorId: "ground", file }],
  }));
  await writeFile(path.join(jobRoot, "maps", file), '{"bestSinrDb":[12]}');
  const run = { jobId, floors: [{ floorId: "ground", jobId, file }] };
  projectStore().create({
    id: "cellular-maps", name: "Cellular prediction portability",
    plan: { schemaVersion: 2, projectType: "cellular", floors: [{ id: "ground" }], rooms: [], sources: [],
      savedResults: { cellular: { jobId, carrierId: "carrier", runs: { carrier: run } } } },
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z",
  });
  const archive = await exportPortableProject("cellular-maps");
  assert.deepEqual(archive.manifest.includedPredictionJobs.map((job) => job.id), [jobId]);
  const imported = await importPortableProject(archive.bytes, { conflict: "new" });
  const saved = imported.project.plan.savedResults.cellular.runs.carrier;
  assert.notEqual(saved.jobId, jobId);
  assert.deepEqual(saved.floors, [{ floorId: "ground", jobId: saved.jobId, file }]);
  assert.deepEqual(JSON.parse(await readFile(path.join(process.env.SIM_DATA_DIR, "jobs", saved.jobId, "out", "maps", file), "utf8")),
    { bestSinrDb: [12] });
});

test("IDA export and import keep every BTS configuration and radio unit, with the same ids", async () => {
  const unit = (id, fields) => ({ id, name: id.toUpperCase(), equipmentId: `EQ-${id}`, manufacturer: "Acme", model: "RRU-9", description: "",
    enabled: true, operator: "Op", technology: "NR", band: "n78", freqMHz: 3500, ulFreqMHz: 3500, bandwidthMHz: 100, duplex: "TDD",
    mimo: "4x4 MIMO", sectorId: "sector-1", power: { value: 40, unit: "W", basis: "port" }, connector: "4.3-10 female",
    ports: [{ id: `${id}-p1`, name: "P1" }, { id: `${id}-p2`, name: "P2" }], portSeq: 2, installNotes: "Rack 2", ...fields });
  const plan = {
    schemaVersion: 2, projectType: "cellular", floors: [{ id: "f" }], rooms: [],
    sources: [
      { id: "bts-1", kind: "das", dasType: "source", name: "BTS1", floorId: "f", powerDbm: {},
        bts: { equipmentId: "BTS-001", manufacturer: "Acme", model: "B1", description: "Main", location: "Terrace",
          dimensions: { widthMm: 600, heightMm: 2000, depthMm: 600 }, status: "Planned", notes: "n" },
        radioUnits: [unit("ru-a"), unit("ru-b", { enabled: false })] },
      { id: "bts-2", kind: "das", dasType: "source", name: "BTS2", floorId: "f", powerDbm: {}, radioUnits: [unit("ru-c")] },
    ],
    cellular: { carriers: [], cables: [], sectors: [{ id: "sector-1", name: "Sector 1" }] },
    savedResults: {},
  };
  projectStore().create({ id: "bts-project", name: "BTS records", plan, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" });
  const archive = await exportPortableProject("bts-project", { mode: "design-only" });
  const imported = await importPortableProject(archive.bytes, { conflict: "new" });
  assert.deepEqual(imported.project.plan.sources, plan.sources);
  // and it is stored, not only returned
  assert.deepEqual(projectStore().get(imported.project.id).plan.sources, plan.sources);
});

test("IDA export and import keep physical port endpoints, port settings and radio unit ports", async () => {
  const plan = {
    schemaVersion: 2, projectType: "cellular", floors: [{ id: "f", name: "Ground", elevation: 0 }], rooms: [],
    sources: [
      { id: "bts", kind: "das", dasType: "source", name: "BTS-01", floorId: "f", x: 0, z: 0, powerDbm: {},
        radioUnits: [{ id: "ru1", name: "RU-01", ports: [{ id: "ru1-p1", name: "P1", connector: "N female", enabled: false }, { id: "ru1-p3", name: "Sector B", maxPowerW: 40 }], portSeq: 3 }] },
      { id: "com", kind: "das", dasType: "combiner", partId: "cm21", name: "COM-01", floorId: "f", x: 5, z: 0,
        portSettings: { in2: { name: "From 3500", connector: "4.3-10 female" } } },
      { id: "a1", kind: "cellular", name: "A1", floorId: "f", x: 9, z: 0, antennaModelId: "builtin-omni-siso", rfPorts: 2 },
    ],
    cellular: {
      carriers: [], sectors: [{ id: "sector-1", name: "Sector 1" }],
      cables: [
        { id: "k1", from: "bts", fromUnitId: "ru1", port: "ru1-p3", to: "com", toPort: "in2", cableId: "1/2", extraM: 1, connectors: 2, points: [{ floorId: "f", x: 2, z: 1 }] },
        { id: "k2", from: "com", port: "out", to: "a1", toPort: "ant2", cableId: "jumper", extraM: 0, connectors: 2 },
      ],
    },
    savedResults: {},
  };
  projectStore().create({ id: "port-project", name: "Ports", plan, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" });
  const archive = await exportPortableProject("port-project", { mode: "design-only" });
  const imported = await importPortableProject(archive.bytes, { conflict: "new" });
  const stored = projectStore().get(imported.project.id).plan;
  assert.deepEqual(stored.sources, plan.sources);
  assert.deepEqual(stored.cellular.cables, plan.cellular.cables);
});

test("IDA export and import keep radio unit carrier assignments, power allocation and combiner transfer data", async () => {
  const plan = {
    schemaVersion: 2, projectType: "cellular", floors: [{ id: "f", name: "Ground", elevation: 0 }], rooms: [],
    sources: [
      { id: "bts", kind: "das", dasType: "source", name: "BTS-01", floorId: "f", x: 0, z: 0, powerDbm: {},
        radioUnits: [{ id: "ru1", name: "RU-01", power: { value: 40, unit: "dBm", basis: "total" }, ports: [{ id: "ru1-p1", name: "P1" }, { id: "ru1-p2", name: "P2" }], portSeq: 2,
          carrierAssignments: [
            { id: "ru1-a1", carrierId: "c18", portIds: ["ru1-p1", "ru1-p2"], sectorId: "sector-1", branch: "main", enabled: true },
            { id: "ru1-a2", carrierId: null, portIds: ["ru1-p2"], enabled: false, sameCellCombining: "incoherent" }],
          assignmentSeq: 2,
          powerAllocation: { policy: "percent", shares: { "ru1-a1@ru1-p1": 60, "ru1-a1@ru1-p2": 40 } } }] },
      { id: "com", kind: "das", dasType: "combiner", partId: "cmx", name: "COM-01", floorId: "f", x: 5, z: 0 },
    ],
    cellular: {
      carriers: [{ id: "c18", operator: "Airtel", technology: "LTE", freqMHz: 1842.5, bandwidthMHz: 20 }], sectors: [{ id: "sector-1", name: "Sector 1" }],
      cables: [{ id: "k1", from: "bts", fromUnitId: "ru1", port: "ru1-p1", to: "com", toPort: "in1", cableId: "1/2", extraM: 0, connectors: 2 }],
      catalogue: { inline: { cmx: { id: "cmx", model: "Two-band combiner", lossDb: 0.5,
        transfer: { provenance: "user-defined", reference: "site survey 12", paths: [
          { input: "in1", output: "out", loss: [{ freqMHz: 1710, loss: 0.6 }, { freqMHz: 1880, loss: 0.7 }], fromMHz: 1710, toMHz: 1880 },
          { input: "in2", output: "out", loss: 0.8, fromMHz: 1920, toMHz: 2170 }], isolation: [{ from: "in1", to: "in2", db: 50 }] } } } },
    },
    savedResults: {},
  };
  projectStore().create({ id: "rf-project", name: "RF", plan, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" });
  const archive = await exportPortableProject("rf-project", { mode: "design-only" });
  const imported = await importPortableProject(archive.bytes, { conflict: "new" });
  const stored = projectStore().get(imported.project.id).plan;
  assert.deepEqual(stored.sources, plan.sources);
  assert.deepEqual(stored.cellular.catalogue, plan.cellular.catalogue);
  assert.deepEqual(stored.cellular.carriers, plan.cellular.carriers);
});

test("IDA export and import keep floor-relative Design Plan places and hidden items, and reopen unchanged", async () => {
  const { migratePlan } = await import("../src/utils/planSchema.js");
  const plan = {
    schemaVersion: 2, projectType: "cellular", floors: [{ id: "f0", name: "Ground", elevation: 0 }, { id: "f1", name: "First", elevation: 4 }], rooms: [],
    sources: [
      { id: "bts", kind: "das", dasType: "source", name: "BTS-01", floorId: "f0", x: 0, z: 0, powerDbm: {} },
      { id: "sp", kind: "das", dasType: "splitter", partId: "s2", name: "SP-01", floorId: "f1", x: 5, z: 0 },
      { id: "a1", kind: "cellular", name: "A1", floorId: "f1", x: 9, z: 0, antennaModelId: "builtin-omni-siso" },
    ],
    cellular: { carriers: [], cables: [{ id: "k1", from: "bts", to: "sp", cableId: "7/8" }, { id: "k2", from: "sp", port: "out1", to: "a1", cableId: "1/2" }] },
    designPlan: { version: 2, pos: { sp: { floorId: "f1", x: 420, dy: 36 } }, hidden: ["a1"], hiddenCables: [], feedColors: { bts: "#112233" } },
    savedResults: {},
  };
  projectStore().create({ id: "dp-project", name: "Design plan", plan, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" });
  const archive = await exportPortableProject("dp-project", { mode: "design-only" });
  const imported = await importPortableProject(archive.bytes, { conflict: "new" });
  const stored = projectStore().get(imported.project.id).plan;
  assert.deepEqual(stored.designPlan, plan.designPlan);
  assert.deepEqual(migratePlan(stored).plan.designPlan, plan.designPlan);
});
