import test from "node:test";
import assert from "node:assert/strict";
import { normalizeCellularReportSelection } from "../src/infra/cellular/reportData.js";
import { cellStats } from "../src/infra/cellular/mapCells.js";

const floors = [{ id: "f1" }, { id: "f2" }];

test("cellular report selection defaults legacy exports to RSRP and all floors", () => {
  const selection = normalizeCellularReportSelection({ reports: ["coverage"], carrierIds: ["c1"] }, floors);
  assert.deepEqual(selection.metrics, ["rsrp"]);
  assert.deepEqual(selection.floorIds, []);
});

test("cellular report selection preserves selected floors and frequency metrics", () => {
  const selection = normalizeCellularReportSelection({ reports: ["coverage"], floorIds: ["f2"], metrics: ["rsrp", "sinr"] }, floors);
  assert.deepEqual(selection.floorIds, ["f2"]);
  assert.deepEqual(selection.metrics, ["rsrp", "sinr"]);
});

test("cellular report selection rejects missing floors and unsupported metrics", () => {
  assert.throws(() => normalizeCellularReportSelection({ reports: ["coverage"], floorIds: ["deleted"] }, floors), /no longer in this project/);
  assert.throws(() => normalizeCellularReportSelection({ reports: ["coverage"], metrics: ["throughputDl"] }, floors), /Unsupported cellular report metric/);
  assert.throws(() => normalizeCellularReportSelection({ reports: ["coverage"], metrics: [] }, floors), /Select at least one RF metric/);
});

test("cellular report coverage statistics use registered prediction statistics and count no-signal samples", () => {
  const stats = cellStats([
    { x: 0, z: 0, step: 1, dbm: -80, hasPrediction: true, thresholdDbm: -90, covered: true },
    { x: 1, z: 0, step: 1, dbm: -150, hasPrediction: false, thresholdDbm: -90, covered: false },
  ], "rsrp");
  assert.equal(stats.coveredPct, 50);
  assert.equal(stats.median, -80);
  assert.equal(stats.noSignal, 1);
});
