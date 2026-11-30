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

test("existing LTE-scale projects show the appropriate report scale for each carrier", () => {
  const plan = {
    cellular: {
      carriers: [{ id: "b40", technology: "LTE" }, { id: "n78", technology: "NR" }],
      settings: { rsrpEdgesDbm: [-120, -114.78, -105.05, -99.78, -94.91, -84.78, -79.65, -74.52, -69.65, -60] },
    },
  };
  const lte = mapRanges(plan, "rsrp", "b40");
  const nr = mapRanges(plan, "rsrp", "n78");
  assert.equal(lte.at(-1).min, -60);
  assert.deepEqual(nr.slice(1).map((band) => band.min), [-120, -115, -110, -105, -100, -95, -90, -85, -80, -75]);
  assert.deepEqual(rangesColorFn(nr)(-120), [52, 52, 198]);
  assert.notDeepEqual(rangesColorFn(nr)(-85), rangesColorFn(lte)(-85));
  assert.deepEqual(mapRanges(plan, "sinr", "b40"), mapRanges(plan, "sinr", "n78"));
});

test("editing a carrier legend leaves another carrier's legacy custom scale intact", () => {
  const plan = {
    cellular: {
      carriers: [
        { id: "b40", technology: "LTE" },
        { id: "n78", technology: "NR", rsrpLegend: { edges: [-110, -90], colors: ["#004488", "#ee6600", "#dddd33"] } },
      ],
      settings: { rsrpEdgesDbm: [-105, -75] },
    },
  };
  assert.deepEqual(mapRanges(plan, "rsrp", "b40").slice(1).map((band) => band.min), [-105, -75]);
  assert.deepEqual(mapRanges(plan, "rsrp", "n78").slice(1).map((band) => band.min), [-110, -90]);
  assert.deepEqual(rangesColorFn(mapRanges(plan, "rsrp", "n78"))(-90), [221, 221, 51]);
});

test("Wi-Fi ranges (no smooth flag) keep flat bands", () => {
  const colour = rangesColorFn([
    { min: -70, max: Infinity, color: "#00ff00" },
    { min: -Infinity, max: -70, color: "#ff0000" },
  ]);
  assert.deepEqual(colour(-50), [0, 255, 0]);
  assert.deepEqual(colour(-69), [0, 255, 0]);
});
