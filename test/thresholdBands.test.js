import test from "node:test";
import assert from "node:assert/strict";
import { bandRangeLabel, bandShares, DEFAULT_SNR_BANDS, formatBandArea } from "../src/utils/thresholdBands.js";
import { splitDraftBand, thresholdDraft, validateThresholdDraft } from "../src/infra/wifi/thresholdDraft.js";
import { getMetricRanges } from "../src/utils/logOverlay.js";

test("SNR defaults to five named grades; an own set of bands still wins", () => {
  const bands = getMetricRanges({}, "snr");
  assert.deepEqual(bands.map((b) => b.name), ["Critical", "Poor", "Fair", "Good", "Excellent"]);
  assert.deepEqual(bands.map((b) => b.max), [15, 20, 25, 30, Infinity]);
  const own = [{ min: -Infinity, max: 10, color: "#000000" }, { min: 10, max: Infinity, color: "#ffffff" }];
  assert.deepEqual(getMetricRanges({ thresholds: { snr: own } }, "snr").map((b) => b.max), [10, Infinity]);
  assert.equal(getMetricRanges({}, "rssi").length, 11); // RSSI keeps its palette
});

test("each band's area and share: per band (not at-or-above), no signal apart, all adding up", () => {
  const samples = [{ value: 32, areaM2: 4 }, { value: 27, areaM2: 4 }, { value: 27, areaM2: 2 }, { value: 5, areaM2: 4 },
    { value: null, areaM2: 6 }, { value: 40, areaM2: 0 }];
  const s = bandShares(samples, DEFAULT_SNR_BANDS);
  assert.equal(s.evaluatedM2, 20);
  assert.deepEqual(s.bands.map((b) => b.areaM2), [4, 0, 0, 6, 4]);
  assert.equal(s.noSignalM2, 6);
  assert.equal(s.bands[3].pct, 30);
  assert.equal(s.bands.reduce((sum, b) => sum + b.areaM2, 0) + s.noSignalM2, s.evaluatedM2);
});

test("labels and areas read as in the legend, in m² or sq ft", () => {
  assert.equal(bandRangeLabel({ min: 30, max: Infinity }, "dB"), "≥ 30 dB");
  assert.equal(bandRangeLabel({ min: 25, max: 30 }, "dB"), "25–30 dB");
  assert.equal(bandRangeLabel({ min: -Infinity, max: 15 }, "dB"), "< 15 dB");
  assert.equal(formatBandArea(1240, "m"), "1,240 m²");
  assert.equal(formatBandArea(100, "ft"), "1,076 sq ft");
  assert.equal(formatBandArea(12.34, "m"), "12.3 m²");
});

test("adding a band splits one, so there are never gaps or overlaps; names are kept", () => {
  const d = thresholdDraft(DEFAULT_SNR_BANDS);
  for (const i of [0, 2, 4]) {
    const bands = validateThresholdDraft(splitDraftBand(d, i));
    assert.equal(bands.length, 6);
    bands.slice(1).forEach((b, k) => assert.equal(b.min, bands[k].max));
  }
  const top = validateThresholdDraft(splitDraftBand(d, 4));
  assert.deepEqual(top.slice(-2).map((b) => [b.min, b.max, b.name]), [[30, 35, "Excellent"], [35, Infinity, undefined]]);
  const named = validateThresholdDraft({ ...d, names: d.names.map((n) => (n === "Fair" ? "  Usable  " : n)) });
  assert.equal(named[2].name, "Usable");
});

test("the Wi-Fi legend shows each band with its name, percentage and area", async () => {
  await import("./helpers/jsx.js");
  const React = (await import("react")).default;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const MapLegend = (await import("../src/components/planner/MapLegend.jsx")).default;
  const cells = [35, 35, 27, 22, 10].map((v) => ({ dbm: v, snr: v, step: 2 }));
  const html = renderToStaticMarkup(React.createElement(MapLegend, {
    workspace: "wifi", provenance: "rt", heatmap: true, kpiOnMap: true, metric: "snr",
    predictionRanges: getMetricRanges({}, "snr"), predictions: cells, plan: {}, mutate: () => {},
  }));
  assert.match(html, /≥ 30 dB/);
  assert.match(html, />Excellent</);
  assert.match(html, /40\.0% · 8\.0 m²/); // two of five 4 m² cells
  assert.match(html, /20\.0% · 4\.0 m²/);
  assert.match(html, /Edit thresholds/);
  assert.match(html, /total 20\.0 m²/);
});
