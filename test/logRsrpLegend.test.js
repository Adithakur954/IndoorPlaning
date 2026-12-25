import test from "node:test";
import assert from "node:assert/strict";
import { getMetricColor, getMetricRanges, rsrpLogCarrier } from "../src/utils/logOverlay.js";
import { NR_RSRP_LEGEND, RSRP_LEGEND } from "../src/infra/cellular/model.js";

const carriers = [
  { id: "b3", technology: "LTE", band: "B3", freqMHz: 1842.5 },
  { id: "n28", technology: "NR", band: "n28", freqMHz: 773 },
  { id: "n78", technology: "NR", band: "n78", freqMHz: 3500 },
];
const plan = (extra = {}) => ({ thresholds: {}, cellular: { carriers }, ...extra });
const edgesOf = (ranges) => ranges.slice(1).map((r) => r.min);

test("RSRP logs default to the 3.5 GHz carrier's cellular legend", () => {
  assert.equal(rsrpLogCarrier(plan()).id, "n78");
  const ranges = getMetricRanges(plan(), "rsrp");
  assert.deepEqual(edgesOf(ranges), NR_RSRP_LEGEND.edges);
  assert.deepEqual(ranges.map((r) => r.color), NR_RSRP_LEGEND.colors);
  assert.equal(ranges[0].min, -Infinity);
  assert.equal(ranges.at(-1).max, Infinity);
  assert.equal(getMetricColor(-77, ranges), NR_RSRP_LEGEND.colors[9]); // -80 to -75
});

test("without carriers RSRP logs use the 3.5 GHz NR legend", () => {
  const ranges = getMetricRanges({ thresholds: {} }, "rsrp");
  assert.deepEqual(edgesOf(ranges), NR_RSRP_LEGEND.edges);
  // an LTE-only project gets its LTE carrier's legend
  const lte = getMetricRanges({ thresholds: {}, cellular: { carriers: [carriers[0]] } }, "rsrp");
  assert.deepEqual(edgesOf(lte), RSRP_LEGEND.edges);
});

test("a change to the cellular legend reaches the RSRP logs", () => {
  const custom = { edges: [-110, -100, -90], colors: ["#000000", "#111111", "#222222", "#333333"] };
  const edited = plan({
    cellular: { carriers: carriers.map((c) => (c.id === "n78" ? { ...c, rsrpLegend: custom } : c)) },
  });
  const ranges = getMetricRanges(edited, "rsrp");
  assert.deepEqual(edgesOf(ranges), custom.edges);
  assert.deepEqual(ranges.map((r) => r.color), custom.colors);
});

test("the project RSRP legend set for all bands reaches the RSRP logs", () => {
  const custom = { edges: [-108, -96], colors: ["#000000", "#111111", "#222222"] };
  const ranges = getMetricRanges(plan({ cellular: { carriers, settings: { rsrpLegend: custom } } }), "rsrp");
  assert.deepEqual(edgesOf(ranges), custom.edges);
  assert.deepEqual(ranges.map((r) => r.color), custom.colors);
});

test("bands the user set on the logs win, and other KPIs keep their defaults", () => {
  const own = [{ min: -Infinity, max: -90, color: "#ff0000" }, { min: -90, max: Infinity, color: "#00ff00" }];
  assert.equal(getMetricRanges(plan({ thresholds: { rsrp: own } }), "rsrp"), own);
  assert.deepEqual(edgesOf(getMetricRanges(plan(), "sinr")), [0, 5, 10, 20]);
});
