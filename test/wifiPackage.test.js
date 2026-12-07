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

test("Wi-Fi BOQ uses one physical drop for a dual-band AP and changes when the AP moves", async () => {
  const { wifiCablingExportData, wifiCablingWorkbook } = await import("../src/infra/export/wifiPackage.js");
  const source = { id: "ap1", name: "AP1 (2.4 GHz)", kind: "wifi", floorId: "f0", deviceId: "ap1", x: 2, z: 2, heightM: 2.7 };
  const project = (x) => createReportSnapshot({ project: { id: "p", name: "Wi-Fi BOQ", plan: {
    ...plan(),
    rooms: [{ ...plan().rooms[0], width: 12, depth: 6 }],
    sources: [{ ...source, x }, { ...source, x, id: "radio2", name: "AP1 (5 GHz)" }],
    cabling: { racks: [{ id: "rack", name: "Rack 1", floorId: "f0", x: 1, z: 2 }] },
  } } });
  const before = project(2);
  const after = project(8);
  const first = await wifiCablingExportData(before);
  const second = await wifiCablingExportData(after);
  assert.equal(first.design.runs.length, 1);
  assert.equal(first.design.runs[0].apName, "AP1");
  assert.ok(second.design.runs[0].permanentLinkM > first.design.runs[0].permanentLinkM);
  const wb = await JSZip.loadAsync(await wifiCablingWorkbook(after, second));
  assert.ok(wb.file("xl/workbook.xml"));
});

test("Wi-Fi export requires a placed rack for cabling and reports floors with unrouted APs", async () => {
  const { wifiCablingExportData } = await import("../src/infra/export/wifiPackage.js");
  const source = { id: "ap1", name: "AP1", kind: "wifi", floorId: "f0", x: 1.5, z: 1, heightM: 2.7 };
  const makeSnapshot = (cabling) => createReportSnapshot({ project: { name: "Demo", plan: {
    ...plan(), floors: [...plan().floors, { id: "f1", name: "Upper", elevation: 3 }],
    sources: [source], cabling,
  } } });
  await assert.rejects(wifiCablingExportData(makeSnapshot({ racks: [] })), /No Wi-Fi rack is placed/);
  await assert.rejects(wifiCablingExportData(makeSnapshot({
    racks: [{ id: "rack", name: "Rack 1", floorId: "f1", x: 0.5, z: 1 }],
  })), /no cable route to a rack.*Ground \(AP1\)/);
});

test("Wi-Fi export generates a selected standalone BOQ without prediction maps", async () => {
  const source = { id: "ap1", name: "AP1", kind: "wifi", floorId: "f0", x: 1.5, z: 1, heightM: 2.7 };
  const snapshot = createReportSnapshot({ project: { name: "Demo", plan: {
    ...plan(), sources: [source], cabling: { racks: [{ id: "rack", name: "Rack 1", floorId: "f0", x: 0.5, z: 1 }] },
  } } });
  const { blob, name } = await exportWifiPackage({
    snapshot, include3d: false, includeBoq: true, includeStatistics: false, bundle: false,
    getMap: async () => assert.fail("The BOQ must not read prediction maps"),
  });
  assert.equal(name, "Wi-Fi_BOQ.xlsx");
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  assert.ok(zip.file("xl/workbook.xml"));
  assert.equal(zip.file("Report_Manifest.json"), null);
});
