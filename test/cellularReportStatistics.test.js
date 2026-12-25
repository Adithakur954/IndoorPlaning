// Report correctness (priority 1): area-weighted statistics shared by the
// panel and every report, NR labelling, pinned/cached saved maps, map
// compatibility, floor scope, readiness and partial exports, snapshot schema.
// Map values are SYNTHETIC fixtures, not RF predictions.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  cellularBuildingStatistics,
  cellularMapStatistics,
  cellularMapsComparable,
  cellularMetricLabel,
  cellularRoomStatistics,
} from "../src/infra/cellular/mapStatistics.js";
import { buildCellularReportData, cellularExportReadiness, exportPredictionNeeds, reportScope, signalName } from "../src/infra/cellular/reportData.js";
import { coveredFloorIds, jobFloors, mergedRunFloors, runJobIds } from "../src/infra/cellular/runFloors.js";
import { cellularReportManifest, reportHeatmaps } from "../src/infra/cellular/reportExport.js";
import { createExportMapCache } from "../src/infra/export/mapCache.js";
import { assertReportSnapshot, createReportSnapshot, validateReportSnapshot } from "../src/infra/export/reportSnapshot.js";
import { REPORT_SNAPSHOT_SCHEMA } from "../src/infra/export/reportSnapshotSchema.js";
import { sha256Hex } from "../src/infra/export/checksum.js";
import { cellularStamp, cellularStampMatches, savedJobIds } from "../src/utils/savedResults.js";
import { dasDesignInput } from "../src/infra/cellular/designInput.js";
import { cellPlan, cellularWorkerMap, nrCarrier } from "./fixtures/predictionPlans.js";

const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) <= e, `expected ${b}, got ${a}`);
const square = (x0, z0, x1, z1) => [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }];

// a uniform 2 m grid over x 0..24, z 0..12 (cells straddle the room edges at x = 20 / z = 10 when offset)
function gridMap({ floorId = "f0", value = (x) => -70 - x, sinr = true, height = 1.5, offset = 0, carrier = { id: "c1" } } = {}) {
  const xs = Array.from({ length: 12 }, (_, i) => offset + 1 + 2 * i);
  const zs = Array.from({ length: 6 }, (_, i) => offset + 1 + 2 * i);
  return {
    network: "cellular", floorId, carrier, frequencyMHz: 2350, planeHeightM: height, cellSizeM: 2, rsrpCombining: "sector-sum",
    xCentersM: xs, zCentersM: zs, shape: [zs.length, xs.length],
    bestDbm: zs.map(() => xs.map((x) => value(x))),
    ...(sinr ? { bestSinrDb: zs.map(() => xs.map((x) => 30 - x)) } : {}),
    sectors: [{ id: "s1", name: "Sector 1" }], bestApIndex: zs.map(() => xs.map(() => 0)),
  };
}

test("statistics are area-weighted: partial edge cells, holes and exclusions count their inside share", () => {
  const map = { ...gridMap({ value: () => -80 }), xCentersM: [0.5, 1.5, 2.5], zCentersM: [0.5], cellSizeM: 1, bestDbm: [[-80, -80, null]] };
  // room covers x 0..2.5: the third cell (2..3) is half inside
  const area = { include: [{ outer: square(0, 0, 2.5, 1) }] };
  const s = cellularMapStatistics(map, area, { metric: "rsrp", threshold: -90 });
  near(s.areaM2.evaluated, 2.5);
  near(s.areaM2.noSignal, 0.5);
  near(s.coveredPct, (2 / 2.5) * 100);
  // a hole over the first cell and an exclusion over the second
  const holed = { include: [{ outer: square(0, 0, 3, 1), holes: [square(0, 0, 1, 1)] }], exclude: [{ outer: square(1, 0, 2, 1) }] };
  const h = cellularMapStatistics(map, holed, { metric: "rsrp", threshold: -90 });
  near(h.areaM2.evaluated, 1);
  near(h.areaM2.excluded, 1);
  assert.equal(h.coveredPct, 0, "only the no-signal cell is evaluated");
  assert.equal(cellularMapStatistics(map, { include: [] }, { metric: "rsrp", threshold: -90 }), null);
});

test("legend band areas use the report weights, selected metric, partial cells and no-signal area", () => {
  const ranges = [
    { min: -Infinity, color: "#f00", name: "poor" },
    { min: -85, color: "#fc0", name: "fair" },
    { min: -75, color: "#0a0", name: "good" },
  ];
  const map = {
    ...gridMap(), xCentersM: [0.5, 1.5, 2.5, 3.5], zCentersM: [0.5], cellSizeM: 1,
    bestDbm: [[-80, -90, null, -70]], bestSinrDb: [[5, 15, null, 25]],
  };
  const area = { include: [{ outer: square(0, 0, 3.5, 1) }] };
  const rsrp = cellularMapStatistics(map, area, { metric: "rsrp", ranges });
  near(rsrp.areaM2.evaluated, 3.5);
  assert.deepEqual(rsrp.areaBands.bands.map((band) => band.areaM2), [1, 1, 0.5]);
  near(rsrp.areaBands.noSignalM2, 1);
  near(rsrp.areaBands.bands.reduce((sum, band) => sum + band.pct, 0) + rsrp.areaBands.noSignalPct, 100);
  const sinrRanges = [{ min: -Infinity }, { min: 10 }, { min: 20 }];
  const sinr = cellularMapStatistics(map, area, { metric: "sinr", ranges: sinrRanges });
  assert.deepEqual(sinr.areaBands.bands.map((band) => band.areaM2), [1, 1, 0.5]);
  near(sinr.areaBands.noSignalM2, 1);
});

test("the panel and the report data give identical floor statistics", async () => {
  const plan = readyPlan();
  const map = gridMap({ offset: -0.5 });
  const cache = createExportMapCache({ getSimulation: async () => doneJob(), getMap: async () => map });
  const data = await buildCellularReportData({ project: { name: "P", plan }, settings: settings(), selection: { reports: ["coverage", "compliance"], carrierIds: ["c1"], metrics: ["rsrp", "sinr"] }, maps: cache });
  const { cellularFloorArea } = await import("../src/infra/cellular/mapStatistics.js");
  for (const item of data.coverage) {
    const page = item.pages.find((p) => p.floor.id === "f0");
    const panel = cellularMapStatistics(map, cellularFloorArea(plan, "f0"), { metric: item.metric, threshold: item.threshold });
    assert.deepEqual(page.stats.areaM2, panel.areaM2);
    assert.equal(page.stats.coveredPct, panel.coveredPct);
    assert.equal(page.stats.median, panel.median);
    assert.ok(item.building.histogram.length > 1);
    assert.ok(item.building.cdf.at(-1).pct > 99.999);
  }
  // f0's room is 20 x 10 = 200 m² regardless of how the 2 m grid straddles its edges
  near(data.coverage[0].pages.find((p) => p.floor.id === "f0").stats.areaM2.evaluated, 200, 1e-6);
  // each job loaded once; each map once for both metrics
  assert.deepEqual([data.pinned.jobRequests, data.pinned.mapRequests], [1, 2]);
  assert.ok(Object.isFrozen(data.coverage[0].pages[0].map), "pinned maps are frozen");
});

test("NR equal-spread RSRP is never labelled SS-RSRP", () => {
  assert.equal(signalName(nrCarrier), "NR RSRP (equal-spread)");
  assert.doesNotMatch(cellularMetricLabel(nrCarrier, "rsrp").long, /^SS-RSRP/);
  assert.match(cellularMetricLabel(nrCarrier, "rsrp").definition, /not a validated SS-RSRP/);
  assert.equal(cellularMetricLabel(nrCarrier, "rsrp", { referenceSignal: { model: "ssbEpre" } }).short, "SS-RSRP");
  assert.equal(signalName({ technology: "LTE" }), "RSRP");
});

test("3D exports the editor's area per band, strongest band first", async () => {
  const plan = readyPlan();
  const cache = createExportMapCache({
    getSimulation: async () => doneJob(),
    getMap: async (_jobId, file) => file === "f0.json"
      ? gridMap({ value: (x) => x === 1 ? null : -70 - x })
      : gridMap({ floorId: "f1", value: () => -95 }),
  });
  const data = await buildCellularReportData({ project: { name: "P", plan }, settings: settings(),
    selection: { reports: ["model3d"], carrierIds: ["c1"], metrics: ["rsrp", "sinr"] }, maps: cache });
  const heatmaps = await reportHeatmaps(data);
  assert.equal(heatmaps.length, 4);
  const rsrp = data.coverage.find((item) => item.metric === "rsrp");
  assert.ok(rsrp.pages.find((page) => page.floor.id === "f0").cells.some((cell) => cell.dbm === -150));
  assert.ok(rsrp.pages.find((page) => page.floor.id === "f0").stats.areaM2.noSignal > 0);
  for (const item of data.coverage) {
    for (const page of item.pages) {
      const heatmap = heatmaps.find((map) => map.key === `c1/${item.metric}` && map.floorId === page.floor.id);
      const values = page.cells.map((cell) => cell.dbm);
      // the same areas as the legend in the app, not cumulative sample counts
      const shares = cellularMapStatistics(page.map, page.floor.predictionArea, { metric: item.metric, threshold: item.threshold, ranges: item.ranges }).areaBands;
      assert.deepEqual(heatmap.legendStats, { evaluatedAreaM2: shares.evaluatedM2, noSignalAreaM2: shares.noSignalM2,
        sampleCount: values.length, sum: values.reduce((a, b) => a + b, 0),
        unit: item.unit, target: item.threshold, cumulative: false, smooth: !item.flat });
      near(heatmap.legend.reduce((total, row) => total + row.areaM2, 0) + shares.noSignalM2, shares.evaluatedM2, 1e-6);
      // the viewer recounts from the grid after a threshold edit: it must start from the same evaluated area
      near(heatmap.grid.weights.reduce((total, w) => total + (w / 16) * heatmap.grid.cellSizeM ** 2, 0), shares.evaluatedM2, 1e-6);
      assert.equal(heatmap.carrierId,item.carrier.id);
      assert.equal(heatmap.metric,item.metric);
      assert.equal(heatmap.variant,"current");
      assert.equal(heatmap.grid.values.length,heatmap.grid.weights.length);
      assert.ok(heatmap.ranges.length>=2,"Cellular exports editable colour ranges and original cells");
      assert.deepEqual(heatmap.legend.map(({ color, areaM2 }) => [color, areaM2]),
        shares.bands.toReversed().map(({ color, areaM2 }) => [color, areaM2]));
    }
  }
});

test("map compatibility covers height, carrier, definition, coordinate system, grid alignment and mask", () => {
  const a = gridMap();
  assert.deepEqual(cellularMapsComparable(a, gridMap()).reasons, []);
  const reasons = (b, opts) => cellularMapsComparable(a, b, opts).reasons.join("; ");
  assert.match(reasons(gridMap({ height: 1.2 })), /receiver heights/);
  assert.match(reasons(gridMap({ offset: 0.5 })), /offset/);
  assert.match(reasons({ ...gridMap(), rsrpCombining: "strongest-antenna" }), /RSRP definitions/);
  assert.match(reasons({ ...gridMap(), coordinateSystem: "scene" }), /coordinate systems/);
  assert.match(reasons(gridMap({ carrier: { id: "c2" } }), { sameCarrier: true }), /different carriers/);
  assert.equal(reasons(gridMap({ carrier: { id: "c2" } })), "", "cross-carrier comparison allows another carrier");
  assert.match(reasons(gridMap({ sinr: false }), { metric: "sinr" }), /SINR missing/);
  assert.match(reasons(gridMap(), { areaA: { include: [] }, areaB: { include: [{ outer: square(0, 0, 1, 1) }] } }), /masks/);
  assert.match(reasons({ ...gridMap(), mask: [1, 0] }), /worker masks/);
});

test("room and building statistics are area-weighted; building percentiles span floors", () => {
  const map0 = gridMap({ value: () => -70 });
  const map1 = gridMap({ floorId: "f1", value: () => -100 });
  const area0 = { include: [{ outer: square(0, 0, 20, 10) }] };
  const area1 = { include: [{ outer: square(0, 0, 10, 10) }] };
  const b = cellularBuildingStatistics([{ map: map0, area: area0 }, { map: map1, area: area1 }], { metric: "rsrp", threshold: -90 });
  near(b.areaM2.evaluated, 300);
  near(b.coveredPct, 200 / 3);
  assert.equal(b.median, -70);
  const rooms = cellularRoomStatistics(map0, [{ id: "r", name: "R", shape: "rectangle", x: 0, z: 0, width: 3, depth: 3 }, { id: "x", receiverGrid: "excluded", shape: "rectangle", x: 0, z: 0, width: 1, depth: 1 }], area0, { metric: "rsrp", threshold: -90 });
  assert.equal(rooms.length, 1);
  near(rooms[0].areaM2.evaluated, 9);
});

test("selected-floor reports limit BOQ, cable schedule and link rows; floors never double count", async () => {
  const plan = readyPlan();
  const floors = plan.floors.map((f) => ({ ...f }));
  assert.equal(reportScope(floors, []).kind, "building");
  assert.equal(reportScope(floors, ["f0", "f1"]).label, "Whole building");
  assert.equal(reportScope(floors, ["f1"]).label, "Selected floors: First");
  const build = (floorIds) => buildCellularReportData({ project: { name: "P", plan }, settings: settings(), selection: { reports: ["boq"], floorIds } });
  const whole = await build([]);
  const first = await build(["f1"]);
  const ground = await build(["f0"]);
  assert.equal(first.scope.kind, "floors");
  const qty = (data) => Object.fromEntries(data.boq.map((l) => [`${l.group}/${l.partId}`, l.qty]));
  const sum = { ...qty(ground) };
  for (const [k, v] of Object.entries(qty(first))) sum[k] = (sum[k] || 0) + v;
  assert.deepEqual(sum, qty(whole), "floor BOQs add up to the building BOQ");
  assert.ok(first.boq.every((l) => l.partId !== "test-omni"), "the ground-floor antenna is not in the first-floor BOQ");
  assert.deepEqual(first.boqByFloor.map((f) => f.floor.id), ["f1"]);
});

test("readiness lists missing, stale and unsupported results; a partial export skips them explicitly", async () => {
  const plan = readyPlan([{ ...nrCarrier }]);
  const r = cellularExportReadiness(plan, { reports: ["coverage", "comparison", "feasibility"], carrierIds: ["c1", "n78"], metrics: ["rsrp"] });
  const by = Object.fromEntries(r.items.map((i) => [i.document, i]));
  assert.equal(by.coverage.status, "partial");
  assert.match(by.coverage.reasons[0], /Run prediction first/);
  assert.equal(by.comparison.status, "missing", "the second carrier has no prediction");
  assert.equal(by.feasibility.status, "unavailable");
  assert.equal(cellularExportReadiness(plan, { reports: ["coverage"], carrierIds: ["c1"], metrics: ["rsrq"] }).items[0].status, "unsupported");
  const stale = readyPlan();
  stale.savedResults.cellular.runs.c1.stamp = "old";
  assert.equal(cellularExportReadiness(stale, { reports: ["coverage"], carrierIds: ["c1"], metrics: ["rsrp"] }).items[0].status, "stale");

  const cache = createExportMapCache({ getSimulation: async () => doneJob(), getMap: async () => gridMap() });
  const selection = { reports: ["coverage"], carrierIds: ["c1", "n78"], metrics: ["rsrp", "sinr"] };
  await assert.rejects(buildCellularReportData({ project: { name: "P", plan }, settings: settings(), selection, maps: cache }), /Run prediction first/);
  const data = await buildCellularReportData({ project: { name: "P", plan }, settings: settings(), selection: { ...selection, allowPartial: true }, maps: cache });
  assert.deepEqual(data.coverage.map((c) => `${c.carrier.id}/${c.metric}`), ["c1/rsrp", "c1/sinr"]);
  assert.equal(data.skipped.length, 1);
  assert.equal(data.skipped[0].carrierId, "n78");
  const manifest = cellularReportManifest(data, data.selection, ["a.pdf"], "now", { "a.pdf": "ab" });
  assert.equal(manifest.skipped[0].carrierId, "n78");
  assert.equal(manifest.scope.label, "Whole building");
  assert.deepEqual(manifest.checksums, { "a.pdf": "ab" });
  assert.match(manifest.statisticsPolicy, /Area-weighted/);
  assert.equal(manifest.metricDefinitions.length, 2);
});

test("a deleted saved map is reported as unavailable, never as an empty result", async () => {
  const plan = readyPlan();
  const cache = createExportMapCache({ getSimulation: async () => doneJob(), getMap: async () => { throw Error("404"); } });
  await assert.rejects(buildCellularReportData({ project: { name: "P", plan }, settings: settings(), selection: { reports: ["coverage"], carrierIds: ["c1"] }, maps: cache }), /unavailable/);
});

test("snapshots validate against the schema and detect content changes after capture", async () => {
  const json = JSON.parse(readFileSync(fileURLToPath(new URL("../contracts/report/report-snapshot.schema.json", import.meta.url)), "utf8"));
  assert.deepEqual(json, JSON.parse(JSON.stringify(REPORT_SNAPSHOT_SCHEMA)), "contract file matches the module");
  const snap = createReportSnapshot({ project: { id: "p", name: "P", updatedAt: "r1", plan: readyPlan() }, capturedAt: "t" });
  assert.deepEqual(validateReportSnapshot(snap), { valid: true, errors: [] });
  assert.equal(assertReportSnapshot(snap), snap);
  const tampered = structuredClone(snap);
  tampered.project.plan.rooms[0].name = "Changed";
  Object.freeze(tampered);
  assert.match(validateReportSnapshot(tampered).errors.join(), /does not match its content/);
  const broken = Object.freeze({ ...structuredClone(snap), snapshotKey: "not-a-key" });
  assert.match(validateReportSnapshot(broken).errors.join(), /snapshotKey/);
  assert.equal(await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

function readyPlan(extraCarriers = []) {
  const plan = cellPlan();
  plan.cellular.carriers.push(...extraCarriers);
  plan.savedResults = { cellular: { runs: { c1: { jobId: "job-c1", finishedAt: "2026-12-01", modelVersion: "fixture000000001", stamp: cellularStamp(plan, dasDesignInput(plan, "c1", null)) } } } };
  return plan;
}
function doneJob() {
  return { status: "done", result: { carrier: { id: "c1" }, model: { modelVersion: "fixture000000001" }, assumptions: ["SYNTHETIC FIXTURE"],
    floors: [{ floorId: "f0", file: "maps/f0.json" }, { floorId: "f1", file: "maps/f1.json" }] } };
}
const settings = () => ({ company: "", designer: "", address: "", observations: "", photos: [], itemCodes: "", rates: "", currency: "", bufferPct: 0, goalPct: "" });

test("3D export predicts every unrun band and only missing floors in the requested scope", () => {
  const plan = readyPlan([{ ...nrCarrier }]);
  const run = plan.savedResults.cellular.runs.c1;
  run.floors = [{ floorId: "f0", jobId: run.jobId, file: "f0.json" }];
  const needs = (selection = {}) => exportPredictionNeeds(plan, { reports: ["model3d"], ...selection });
  assert.deepEqual(needs().map(({ carrierId, floorIds }) => ({ carrierId, floorIds })), [
    { carrierId: "c1", floorIds: ["f1"] }, { carrierId: "n78", floorIds: ["f1", "f0"] },
  ]);
  assert.deepEqual(needs({ carrierIds: ["c1"], floorIds: ["f0"] }), []);
  assert.deepEqual(needs({ carrierIds: ["c1"], floorIds: ["f1"] })[0].floorIds, ["f1"]);
  run.stamp = "old";
  assert.deepEqual(needs({ carrierIds: ["c1"] })[0].floorIds, ["f1", "f0"]);
  assert.deepEqual(needs({ reports: ["boq"] }), []);
  assert.deepEqual(needs({ reports: ["coverage"], carrierIds: [] }), []);
  plan.sources = [];
  assert.deepEqual(needs(), [], "incomplete designs are not submitted for prediction");
});

test("floor runs share a design stamp and retain other floors only while the design matches", () => {
  const plan = cellPlan();
  const input = dasDesignInput(plan, "c1", null);
  const stamp = cellularStamp(plan, { ...input, floorIds: ["f0"] });
  const nextStamp = cellularStamp(plan, { ...input, floorIds: ["f1"] });
  assert.ok(cellularStampMatches(stamp, nextStamp));
  const previous = { jobId: "old", stamp };
  const oldFloors = jobFloors("old", { floors: [{ floorId: "f0", file: "maps/f0.json" }] });
  const result = { floors: [{ floorId: "f1", file: "maps/f1.json" }] };
  const floors = mergedRunFloors(previous, oldFloors, nextStamp, "new", result);
  assert.deepEqual(floors.map((floor) => floor.jobId), ["old", "new"]);
  assert.deepEqual(coveredFloorIds(plan, previous), ["f0"], "legacy run scope comes from its request");
  assert.deepEqual(coveredFloorIds(plan, { jobId: "new", floors }), ["f0", "f1"]);
  assert.deepEqual(new Set(runJobIds({ jobId: "new", floors })), new Set(["old", "new"]));
  assert.deepEqual(new Set(savedJobIds({ runs: { c1: { jobId: "new", floors } } })), new Set(["old", "new"]));
  const changed = cellularStamp({ ...plan, rooms: [] }, input);
  assert.deepEqual(mergedRunFloors(previous, oldFloors, changed, "new", result), jobFloors("new", result));
});

test("3D report loads maps from separate floor jobs and honours the selected floor", async () => {
  const plan = readyPlan();
  plan.savedResults.cellular.runs.c1.floors = [
    { floorId: "f0", jobId: "ground-job", file: "f0.json" },
    { floorId: "f1", jobId: "job-c1", file: "f1.json" },
  ];
  const read = [];
  const cache = () => createExportMapCache({
    getSimulation: async () => ({ ...doneJob(), result: { ...doneJob().result, floors: [doneJob().result.floors[1]] } }),
    getMap: async (jobId, file) => { read.push([jobId, file]); return gridMap({ floorId: file.startsWith("f0") ? "f0" : "f1" }); },
  });
  const selection = { reports: ["model3d"], metrics: ["rsrp"], viewerEngineering: false };
  const data = await buildCellularReportData({ project: { name: "P", plan }, settings: settings(), selection, maps: cache() });
  assert.equal(data.coverage[0].pages.length, 2);
  assert.deepEqual(new Set(read.map(([id]) => id)), new Set(["ground-job", "job-c1"]));
  read.length = 0;
  const scoped = await buildCellularReportData({ project: { name: "P", plan }, settings: settings(), selection: { ...selection, floorIds: ["f0"] }, maps: cache() });
  assert.deepEqual(scoped.coverage[0].pages.map((page) => page.floor.id), ["f0"]);
  assert.deepEqual(read, [["ground-job", "f0.json"]]);
});
void cellularWorkerMap;

test("history difference: newer minus older, area-weighted change classes, incompatible maps refused", async () => {
  const { cellularDifference } = await import("../src/infra/cellular/mapStatistics.js");
  const older = { ...gridMap({ value: () => -80 }), xCentersM: [0.5, 1.5, 2.5, 3.5], zCentersM: [0.5], cellSizeM: 1, bestDbm: [[-80, -80, null, -90]] };
  const newer = { ...older, bestDbm: [[-75, -80.5, -95, null]] };
  const area = { include: [{ outer: square(0, 0, 4, 1) }] };
  const d = cellularDifference(older, newer, area, { metric: "rsrp" });
  assert.equal(d.compatible, true);
  assert.deepEqual(d.grid, [[5, -0.5, null, null]]);
  assert.deepEqual(d.areaM2, { improved: 1, degraded: 0, unchanged: 1, gained: 1, lost: 1, neither: 0 });
  const other = cellularDifference(older, { ...newer, planeHeightM: 2 }, area);
  assert.equal(other.compatible, false);
  assert.match(other.reasons.join(), /receiver heights/);
  assert.match(cellularDifference(older, { ...newer, carrier: { id: "x" } }, area).reasons.join(), /different carriers/);
});

test("3D export with no carrier ticked shows every current prediction", async () => {
  const plan = readyPlan();
  const cache = createExportMapCache({ getSimulation: async () => doneJob(), getMap: async (_jobId, file) => gridMap({ floorId: file === "f0.json" ? "f0" : "f1" }) });
  const data = await buildCellularReportData({ project: { name: "P", plan }, settings: settings(),
    selection: { reports: ["model3d"], carrierIds: [] }, maps: cache });
  const heatmaps = await reportHeatmaps(data);
  assert.ok(heatmaps.length > 0, "the saved prediction is in the 3D model");
  assert.ok(heatmaps.every((map) => map.key === "c1/rsrp"));
  const readiness = cellularExportReadiness(plan, { reports: ["model3d"], carrierIds: [] });
  assert.equal(readiness.items[0].status, "ready");
  assert.deepEqual(readiness.items[0].reasons, []);
});

test("3D export uses the project RSRP legend for every carrier and recounts samples separately for each carrier", async () => {
  const plan = readyPlan([{ ...nrCarrier }]);
  const [lte, nr] = plan.cellular.carriers;
  plan.cellular.settings = { ...plan.cellular.settings, rsrpLegend: { edges: [-90], colors: ["#102030", "#206030"] } };
  plan.savedResults.cellular.runs[nr.id] = {
    ...plan.savedResults.cellular.runs[lte.id], jobId: "job-nr", stamp: cellularStamp(plan, dasDesignInput(plan, nr.id, null)),
  };
  const maps = createExportMapCache({
    getSimulation: async (jobId) => {
      const job = doneJob();
      if (jobId === "job-nr") job.result.carrier = nr;
      return job;
    },
    getMap: async (jobId, file) => gridMap({ floorId: file === "f0.json" ? "f0" : "f1", value: () => jobId === "job-nr" ? -95 : -85 }),
  });
  const data = await buildCellularReportData({ project: { name: "P", plan }, settings: settings(),
    selection: { reports: ["model3d"], carrierIds: [], metrics: ["rsrp", "sinr"] }, maps });
  const groundRsrp = (heatmaps) => heatmaps.filter((map) => map.floorId === "f0" && map.metric === "rsrp");
  const [lteMap, nrMap] = groundRsrp(await reportHeatmaps(data));
  assert.deepEqual(lteMap.ranges, nrMap.ranges);
  assert.equal(lteMap.legend[0].min, -90);
  assert.equal(lteMap.legend[0].countAtOrAbove, lteMap.legendStats.sampleCount);
  assert.equal(nrMap.legend[0].countAtOrAbove, 0);
  assert.equal(nrMap.legend[0].min, -90);
});

test("radio units on a BTS do not make a saved prediction out of date", () => {
  const plan = readyPlan();
  const withBts = { ...plan, sources: [...plan.sources, { id: "bts", kind: "das", dasType: "source", floorId: "f0", name: "BTS1", x: 1, z: 1, heightM: 3, powerDbm: {} }] };
  const stamped = { ...withBts, savedResults: { cellular: { runs: { c1: { ...plan.savedResults.cellular.runs.c1, stamp: cellularStamp(withBts, dasDesignInput(withBts, "c1", null)) } } } } };
  const edited = { ...stamped, sources: stamped.sources.map((s) => s.id === "bts" ? { ...s, radioUnits: [{ id: "u", name: "RU1", operator: "JIO", technology: "NR", band: "n78", freqMHz: 3500 }] } : s) };
  const readiness = cellularExportReadiness(edited, { reports: ["model3d"], carrierIds: [] });
  assert.deepEqual(readiness.items[0].reasons, []);
  const moved = { ...stamped, sources: stamped.sources.map((s) => s.id === "bts" ? { ...s, x: 5 } : s) };
  assert.match(cellularExportReadiness(moved, { reports: ["model3d"], carrierIds: [] }).items[0].reasons.join(), /out of date, its prediction is not shown/);
});

test("setting the RSRP legend for all bands keeps saved predictions current", () => {
  const plan = readyPlan();
  const recoloured = { ...plan, cellular: { ...plan.cellular, settings: { ...plan.cellular.settings, rsrpLegend: { edges: [-100, -80], colors: null } } } };
  const readiness = cellularExportReadiness(recoloured, { reports: ["model3d"], carrierIds: [] });
  assert.equal(readiness.items[0].status, "ready");
  assert.deepEqual(readiness.items[0].reasons, []);
});

test("an out-of-date prediction is never dropped from the 3D model silently", async () => {
  const plan = readyPlan();
  const moved = { ...plan, rooms: plan.rooms.map((r, i) => i ? r : { ...r, width: (r.width || 20) + 1 }) };
  const cache = createExportMapCache({ getSimulation: async () => doneJob(), getMap: async () => gridMap() });
  const build = (selection) => buildCellularReportData({ project: { name: "P", plan: moved }, settings: settings(), selection: { reports: ["model3d"], metrics: ["rsrp"], ...selection }, maps: cache });
  // ticked: the export stops and says why, unless the user allows a partial export
  await assert.rejects(build({ carrierIds: ["c1"] }), /out of date.*not shown in the 3D model/);
  const partial = await build({ carrierIds: ["c1"], allowPartial: true });
  assert.equal((await reportHeatmaps(partial)).length, 0);
  assert.match(partial.skipped[0].reason, /run the prediction again/);
  assert.equal(cellularExportReadiness(moved, { reports: ["model3d"], carrierIds: ["c1"] }).items[0].status, "partial");
  // not ticked: the model exports and lists the left-out prediction
  const note = await build({ carrierIds: [] });
  assert.match(note.skipped.map((s) => s.reason).join(), /not shown in the 3D model/);
});

test("catalogue parts and antenna models the design does not use do not make a prediction out of date", () => {
  const plan = readyPlan();
  const more = { ...plan, cellular: { ...plan.cellular, catalogue: { ...(plan.cellular.catalogue || {}),
    splitters: { "x-4w": { id: "x-4w", name: "X 4-way", ways: 4, lossDb: 6.5 } },
    inline: { "x-cm": { id: "x-cm", name: "X combiner", lossDb: 0.5, inputs: 2, outputs: 1 } } } } };
  assert.deepEqual(cellularExportReadiness(more, { reports: ["model3d"], carrierIds: ["c1"] }).items[0].reasons, []);
});

test("with no carrier ticked the link budget uses every carrier and the 3D notes skip bands never run", () => {
  const plan = readyPlan([{ ...nrCarrier, id: "never-run" }]);
  const r = cellularExportReadiness(plan, { reports: ["design", "boq", "link", "model3d"], carrierIds: [] });
  assert.deepEqual(r.items.map((i) => [i.document, i.status]), [["design", "ready"], ["boq", "ready"], ["link", "ready"], ["model3d", "ready"]]);
  assert.deepEqual(r.items.find((i) => i.document === "model3d").reasons, [], "a band never run is not listed");
  // coverage documents still need ticked carriers
  assert.equal(cellularExportReadiness(plan, { reports: ["link", "coverage"], carrierIds: [] }).items[0].status, "unavailable");
});
