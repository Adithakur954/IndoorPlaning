import assert from "node:assert/strict";
import test from "node:test";
import { wifiPredictionProbe } from "../src/infra/wifi/predictionProbe.js";
import { thresholdDraft, validateThresholdDraft } from "../src/infra/wifi/thresholdDraft.js";

test("Wi-Fi hover uses the original reading and never the optimisation or no-signal display value", () => {
  const areas = [{ x: 0, z: 0, width: 4, depth: 2 }, { x: 2, z: 0, width: 1, depth: 1, receiverGrid: "excluded" }];
  const cells = [
    { x: 0.5, z: 0.5, step: 1, dbm: -80, rawDbm: -61.2, snr: 23, sourceName: "AP1" },
    { x: 1.5, z: 0.5, step: 1, dbm: -150, snr: null, noSignal: true },
    { x: 2.5, z: 0.5, step: 1, dbm: -60, snr: 25 },
  ];
  const rssi = wifiPredictionProbe(cells, areas, "rssi");
  const snr = wifiPredictionProbe(cells, areas, "snr");
  assert.match(rssi(0.5, 0.5).text, /RSSI -61.2 dBm.*AP1/);
  assert.match(snr(0.5, 0.5).text, /SNR 23.0 dB/);
  assert.equal(rssi(1.5, 0.5).text, "No prediction");
  assert.equal(snr(1.5, 0.5).text, "No prediction");
  assert.equal(rssi(2.5, 0.5), undefined);
  assert.equal(rssi(3.5, 1.5), null);
  assert.equal(rssi(5, 0), undefined);
});

test("Wi-Fi threshold apply repairs old overlaps and rejects duplicate or incomplete shared edges", () => {
  const ranges = [
    { min: -Infinity, max: -65, color: "#3434c6" },
    { min: -67, max: -50, color: "#ff853f" },
    { min: -50, max: Infinity, color: "#fb34fb" },
  ];
  const draft = thresholdDraft(ranges);
  assert.equal(draft.gaps, true);
  assert.throws(() => validateThresholdDraft({ ...draft, edges: ["-50", "-50"] }), /must start below where it ends/);
  assert.throws(() => validateThresholdDraft({ ...draft, edges: ["-", "-50"] }), /Enter a number/);
  const repaired = validateThresholdDraft({ ...draft, edges: ["-65", "-45"] });
  assert.equal(repaired[0].min, -Infinity);
  assert.equal(repaired[0].max, repaired[1].min);
  assert.equal(repaired[1].max, repaired[2].min);
  assert.equal(repaired[2].max, Infinity);
});

test("an adaptive Wi-Fi map keeps its receiver mask and does not paint unresolved cells as strong coverage", async () => {
  const { mapToCells } = await import("../src/services/simulation.js");
  const { interpolateHeatmap } = await import("../src/utils/heatmapImage.js");
  const cells = mapToCells({
    xCentersM: [0.5, 1.5, 2.5], zCentersM: [0.5], cellSizeM: 1,
    receiverMask: [[true, true, false]], bestDbm: [[-37, null, -40]], bestApIndex: [[0, 0, 0]],
    accessPoints: [{ id: "ap1", name: "AP1" }],
  }, [], -70);
  assert.equal(cells.length, 2);
  assert.equal(cells[1].noSignal, true);
  const image = interpolateHeatmap(cells, () => [255, 0, 255], 4, 2048, true);
  assert.deepEqual([...image.data.slice(4, 8)], [255, 0, 255, 255]);
  assert.deepEqual([...image.data.slice(24, 28)], [130, 143, 150, 255]);
});
