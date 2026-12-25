import test from "node:test";
import assert from "node:assert/strict";
import { mapRanges } from "../src/infra/cellular/model.js";
import { rangesColorFn } from "../src/utils/heatmapImage.js";

test("the cellular RSRP map is smooth by default: colours blend between the band edges", () => {
  const colour = rangesColorFn(mapRanges({ cellular: {} }, "rsrp"));
  assert.deepEqual(colour(-60), [251, 52, 251]); // magenta at the top edge
  assert.deepEqual(colour(-69.65), [250, 47, 63]); // red at its edge
  const mid = colour(-65); // half way: a mix of the two
  assert.ok(mid[2] > 63 && mid[2] < 251);
});

test("the Bands style gives one flat colour per band, as before", () => {
  const colour = rangesColorFn(mapRanges({ cellular: { settings: { mapStyle: "bands" } } }, "rsrp"));
  assert.deepEqual(colour(-65), colour(-69));
  assert.deepEqual(colour(-65), [250, 47, 63]);
});

test("every band uses one RSRP legend: by default the NR one when the project has an NR band", () => {
  const plan = {
    cellular: {
      carriers: [{ id: "b40", technology: "LTE" }, { id: "n78", technology: "NR", band: "n78" }],
      settings: { rsrpEdgesDbm: [-120, -114.78, -105.05, -99.78, -94.91, -84.78, -79.65, -74.52, -69.65, -60] },
    },
  };
  const lte = mapRanges(plan, "rsrp", "b40");
  const nr = mapRanges(plan, "rsrp", "n78");
  assert.deepEqual(lte, nr);
  assert.deepEqual(nr.slice(1).map((band) => band.min), [-120, -115, -110, -105, -100, -95, -90, -85, -80, -75]);
  assert.deepEqual(rangesColorFn(nr)(-120), [52, 52, 198]);
  // an LTE-only project gets the LTE report legend
  const lteOnly = { cellular: { carriers: [{ id: "b40", technology: "LTE" }] } };
  assert.equal(mapRanges(lteOnly, "rsrp", "b40").at(-1).min, -60);
  assert.deepEqual(mapRanges(plan, "sinr", "b40"), mapRanges(plan, "sinr", "n78"));
});

test("the legend the user set applies to every band", () => {
  const legend = { edges: [-110, -90], colors: ["#004488", "#ee6600", "#dddd33"] };
  const bands = [{ id: "b40", technology: "LTE" }, { id: "n78", technology: "NR" }];
  const set = { cellular: { carriers: bands, settings: { rsrpLegend: legend } } };
  for (const id of ["b40", "n78", undefined]) {
    assert.deepEqual(mapRanges(set, "rsrp", id).slice(1).map((band) => band.min), [-110, -90]);
    assert.deepEqual(rangesColorFn(mapRanges(set, "rsrp", id))(-90), [221, 221, 51]);
  }
  // an older project with a legend kept on one band shows it on all bands
  const older = { cellular: { carriers: [bands[0], { ...bands[1], rsrpLegend: legend }], settings: { rsrpEdgesDbm: [-105, -75] } } };
  assert.deepEqual(mapRanges(older, "rsrp", "b40"), mapRanges(older, "rsrp", "n78"));
  assert.deepEqual(mapRanges(older, "rsrp", "b40").slice(1).map((band) => band.min), [-110, -90]);
});

test("Wi-Fi ranges (no smooth flag) keep flat bands", () => {
  const colour = rangesColorFn([
    { min: -70, max: Infinity, color: "#00ff00" },
    { min: -Infinity, max: -70, color: "#ff0000" },
  ]);
  assert.deepEqual(colour(-50), [0, 255, 0]);
  assert.deepEqual(colour(-69), [0, 255, 0]);
});
