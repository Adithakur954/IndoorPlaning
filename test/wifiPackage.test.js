// Wi-Fi report package (priority 5): pinned saved maps, area-weighted
// statistics, folders, manifest and checksums. The 3D model and viewer are
// browser-only and are checked by scripts/e2e-wifi-package.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import JSZip from "jszip";
import { createReportSnapshot } from "../src/infra/export/reportSnapshot.js";
import { exportWifiPackage } from "../src/infra/export/wifiPackage.js";
import { wifiWorkerMap, wifiWorkerResult } from "./fixtures/predictionPlans.js";

const plan = () => ({
  floors: [{ id: "f0", name: "Ground", elevation: 0 }],
  rooms: [{ id: "r", floorId: "f0", name: "Room", shape: "rectangle", x: 0, z: 0, width: 2.5, depth: 2, height: 3 }],
  sources: [], boundaries: [],
});

test("Wi-Fi package: statistics from the pinned saved map, folders, manifest and checksums", async () => {
  let calls = 0;
  const snapshot = createReportSnapshot({ project: { id: "p", name: "Demo", updatedAt: "r1", plan: plan() },
    wifiRun: { jobId: "j1", finishedAt: "t", result: wifiWorkerResult() }, capturedAt: "c" });
  const docx = new Blob([new Uint8Array([80, 75, 3, 4])]);
  const { blob, manifest } = await exportWifiPackage({ snapshot, docx, include3d: false, thresholdDbm: -67, profile: "internal",
    getMap: async () => (calls++, wifiWorkerMap()) });
  assert.equal(calls, 1, "the map is fetched once for both metrics");
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const files = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
  assert.deepEqual(files.sort(), ["02_RF_Predictions/Demo-wifi-report.docx", "07_Engineering_Data/Coverage_Statistics.csv", "07_Engineering_Data/Coverage_Statistics.json", "README.txt", "Report_Manifest.json"]);
  for (const f of files.filter((f) => !["README.txt", "Report_Manifest.json"].includes(f)))
    assert.equal(createHash("sha256").update(await zip.file(f).async("nodebuffer")).digest("hex"), manifest.checksums[f]);
  assert.equal(manifest.predictions[0].jobId, "j1");
  assert.equal(manifest.predictions[0].modelVersion, "fixture000000000");
  const stats = JSON.parse(await zip.file("07_Engineering_Data/Coverage_Statistics.json").async("string"));
  assert.equal(stats.jobId, "j1", "internal profile carries the run reference");
  const rssi = stats.statistics.find((s) => s.metric === "rssi");
  // room 2.5 x 2 m: the third column is half inside; its top cell has no signal
  assert.ok(Math.abs(rssi.evaluatedM2 - 5) < 1e-9);
  assert.ok(Math.abs(rssi.noSignalPct - 10) < 1e-9);
  assert.ok(Math.abs(rssi.coveragePct - 80) < 1e-9, "-41.2, -48.5, -52.3, -60.1 cover 4 of the 5 m²; the half cell at -71.4 and the half no-signal cell do not");
});

test("Wi-Fi package refuses a snapshot without a saved run or with changed content", async () => {
  const snapshot = createReportSnapshot({ project: { name: "Demo", plan: plan() }, capturedAt: "c" });
  await assert.rejects(exportWifiPackage({ snapshot, include3d: false, getMap: async () => null }), /Run a Wi-Fi prediction first/);
  const good = createReportSnapshot({ project: { name: "Demo", plan: plan() }, wifiRun: { jobId: "j", result: wifiWorkerResult() }, capturedAt: "c" });
  const tampered = Object.freeze({ ...structuredClone(good), snapshotKey: "00000000000000" });
  await assert.rejects(exportWifiPackage({ snapshot: tampered, include3d: false, getMap: async () => wifiWorkerMap() }), /snapshot is invalid/);
});
