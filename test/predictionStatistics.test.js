// Milestone 4: statistics, visualization, inspection and comparison of radio maps.
import test from "node:test";
import assert from "node:assert/strict";
import {
  cellWeights,
  combineStatistics,
  jointCompliance,
  perRoomStatistics,
  predictionStatistics,
  samplesFromCells,
  samplesFromRadioMap,
} from "../src/infra/prediction/statistics.js";
import { colourFor, compatibleMaps, differenceMap, inspectSample, legendFor, radioMapCells } from "../src/infra/prediction/visual.js";
import { legacyMapToContract } from "../src/infra/prediction/adapters.js";
import { mapToCells } from "../src/services/simulation.js";
import { cellularWorkerMap, wifiWorkerMap } from "./fixtures/predictionPlans.js";

const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) <= e, `expected ${b}, got ${a}`);
const wifi = () => legacyMapToContract(wifiWorkerMap(), { network: "wifi", modelVersion: "fixture000000000" });
const square = (x0, z0, x1, z1) => ({ outer: [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }] });

test("categories: valid, no signal (evaluated, uncovered), outside, excluded; coverage over the evaluated area", () => {
  // the fixture: 6 cells of 1 m², one null (no signal)
  const samples = samplesFromRadioMap(wifi(), "rssi");
  const s = predictionStatistics(samples, { metric: "rssi", threshold: -67 });
  assert.deepEqual(s.cells, { total: 6, valid: 5, noSignal: 1, excluded: 0, outside: 0, invalid: 0 });
  assert.equal(s.areaM2.evaluated, 6);
  near(s.areaM2.covered, 4); // -41.2, -48.5, -52.3, -60.1
  near(s.coveragePct, (100 * 4) / 6);
  near(s.noSignalPct, (100 * 1) / 6);
  // an area covering only x < 2 (the first two columns), with the top-left cell excluded
  const area = { include: [square(0, 0, 2, 2)], exclude: [square(0, 0, 1, 1)] };
  const t = predictionStatistics(samples, { metric: "rssi", threshold: -67, area });
  assert.equal(t.cells.excluded, 1);
  assert.equal(t.cells.outside, 2);
  near(t.areaM2.evaluated, 3);
  near(t.areaM2.excluded, 1);
});

test("partial boundary cells and holes count their inside share", () => {
  const samples = [{ x: 0.5, z: 0.5, step: 1, value: -50 }, { x: 1.5, z: 0.5, step: 1, value: -80 }];
  const half = { include: [square(0, 0, 1.5, 1)] };
  const w = cellWeights(samples, half);
  near(w[0].weight, 1);
  near(w[1].weight, 0.5);
  const s = predictionStatistics(samples, { metric: "rssi", threshold: -67, area: half });
  near(s.areaM2.evaluated, 1.5);
  near(s.coveragePct, (100 * 1) / 1.5);
  const holed = { include: [{ ...square(0, 0, 2, 1), holes: [square(1, 0, 2, 1).outer] }] };
  near(predictionStatistics(samples, { metric: "rssi", area: holed }).areaM2.evaluated, 1);
});

test("percentiles are area-weighted over valid samples; dB values are never averaged arithmetically", () => {
  const samples = [-90, -80, -70, -60, -50].map((v, i) => ({ x: i + 0.5, z: 0.5, step: 1, value: v }));
  samples.push({ x: 5.5, z: 0.5, step: 1, value: null });
  const s = predictionStatistics(samples, { metric: "rssi", threshold: -75, bins: [-100, -75, -40] });
  assert.equal(s.percentiles.min, -90);
  assert.equal(s.percentiles.p50, -70);
  assert.equal(s.percentiles.max, -50);
  assert.equal(s.median, -70);
  // linear (mW) mean of -90..-50 dBm is dominated by the strongest: about -56.9 dBm
  near(s.linearMeanDbm, 10 * Math.log10((1e-9 + 1e-8 + 1e-7 + 1e-6 + 1e-5) / 5), 1e-9);
  assert.ok(!("mean" in s), "no arithmetic dB mean");
  assert.deepEqual(s.histogram.map((h) => h.areaM2), [2, 3]);
  assert.equal(s.cdf.at(-1).pct, 100);
  assert.equal(s.cells.noSignal, 1);
  near(s.coveragePct, (100 * 3) / 6, 1e-9);
  // a non-finite number is invalid data, not a sample
  const bad = predictionStatistics([...samples, { x: 6.5, z: 0.5, step: 1, value: NaN }], { metric: "rssi" });
  assert.equal(bad.cells.invalid, 1);
  near(bad.missingPct, (100 * 1) / 7);
});

test("lower-is-better thresholds, joint compliance, per-room and building totals", () => {
  const a = [-60, -70, -80].map((v, i) => ({ x: i + 0.5, z: 0.5, step: 1, value: v }));
  const b = [30, 10, 30].map((v, i) => ({ x: i + 0.5, z: 0.5, step: 1, value: v }));
  const j = jointCompliance({ rssi: { samples: a, threshold: -75 }, snr: { samples: b, threshold: 25 } });
  near(j.pct, (100 * 1) / 3);
  const cci = predictionStatistics(a, { metric: "cci", threshold: -75 });
  assert.equal(cci.better, "lower");
  near(cci.areaM2.covered, 1);
  const rooms = [
    { id: "r1", name: "Left", shape: "rectangle", x: 0, z: 0, width: 1, depth: 1 },
    { id: "r2", name: "Right", shape: "rectangle", x: 1, z: 0, width: 2, depth: 1 },
  ];
  const per = perRoomStatistics(a, rooms, { metric: "rssi", threshold: -75 });
  assert.deepEqual(per.map((r) => [r.name, r.areaM2.evaluated, r.coveragePct]), [["Left", 1, 100], ["Right", 2, 50]]);
  const total = combineStatistics(per);
  near(total.areaM2.evaluated, 3);
  near(total.coveragePct, (100 * 2) / 3);
});

test("panel cells: a no-signal cell keeps its display floor but is not a sample", () => {
  const map = wifiWorkerMap();
  const rooms = [{ id: "r", shape: "rectangle", x: 0, z: 0, width: 3, depth: 2 }];
  const cells = mapToCells(map, rooms, -67);
  const empty = cells.find((c) => c.x === 2.5 && c.z === 0.5);
  assert.equal(empty.dbm, -150);
  assert.equal(empty.noSignal, true);
  const s = predictionStatistics(samplesFromCells(cells), { metric: "rssi", threshold: -67 });
  assert.equal(s.cells.noSignal, 1);
  assert.equal(s.percentiles.min, -71.4, "the -150 display value is not the minimum");
});

test("visualization: legends and colours from the registry, categorical colours, masked cells not drawn", () => {
  const lg = legendFor("rssi");
  assert.equal(lg.length, 6);
  assert.equal(lg[0].min, -50);
  assert.equal(colourFor("rssi", -45, lg), lg[0].color);
  assert.equal(colourFor("rssi", null, lg), null);
  assert.ok(colourFor("bestAp", 1));
  const map = wifi();
  const all = radioMapCells(map, "rssi");
  assert.equal(all.length, 6);
  assert.equal(all.find((c) => c.value === null).noSignal, true);
  const masked = radioMapCells(map, "rssi", { mask: Uint8Array.from([1, 1, 0, 2, 1, 1]) });
  assert.equal(masked.length, 4);
  assert.deepEqual(radioMapCells(map, "bestAp").map((c) => c.label), ["AP-1", "AP-1", undefined, "AP-1", "AP-2", "AP-2"]);
});

test("inspection: the simulated values of the cell, labels, competing servers and provenance", () => {
  const info = inspectSample(wifi(), 1.4, 1.6);
  assert.equal(info.x, 1.5);
  assert.equal(info.z, 1.5);
  assert.equal(info.values.rssi.value, -60.1);
  assert.equal(info.values.rssi.text, "-60.1 dBm");
  assert.equal(info.values.bestAp.text, "AP-2");
  assert.deepEqual(info.competing.map((c) => c.name), ["AP-2", "AP-1"]);
  assert.equal(info.interpolated, false);
  assert.equal(info.modelVersion, "fixture000000000");
  assert.equal(inspectSample(wifi(), 2.5, 0.5).values.rssi.text, "no signal");
  assert.equal(inspectSample(wifi(), 50, 50), null);
  const cell = inspectSample(legacyMapToContract(cellularWorkerMap(), { network: "cellular" }), 0.5, 0.5);
  assert.equal(cell.values.bestServer.text, "Sector 2");
  assert.equal(cell.values.bestAntenna.text, "GF-A1");
});

test("comparison: difference maps only on identical grids; gained and lost coverage counted", () => {
  const a = wifi();
  const bWorker = wifiWorkerMap();
  bWorker.bestDbm = [
    [-40.0, -52.0, -80.0],
    [-52.3, -60.1, null],
  ];
  const b = legacyMapToContract(bWorker, { network: "wifi" });
  const d = differenceMap(a, b, "rssi");
  assert.deepEqual(d.metrics.difference.values, [1.2, -3.5, null, 0, 0, null]);
  assert.deepEqual(d.comparison.counts, { improved: 1, degraded: 1, unchanged: 2, gained: 1, lost: 1, neither: 0 });
  const other = legacyMapToContract({ ...wifiWorkerMap(), cellSizeM: 0.5 }, { network: "wifi" });
  assert.equal(compatibleMaps(a, other, "rssi").compatible, false);
  assert.throws(() => differenceMap(a, other, "rssi"), /cannot be compared cell by cell: different grids/);
  assert.throws(() => differenceMap(a, { ...b, floorId: "f9" }, "rssi"), /different floors/);
});

import { cellWeightsSampled } from "../src/infra/prediction/statistics.js";
import { areaMask } from "../src/infra/prediction/areas.js";

test("scanline area weights and mask equal the point-by-point reference", () => {
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const poly = (cx, cz, r, n) =>
    Array.from({ length: n }, (_, k) => {
      const a = (2 * Math.PI * k) / n;
      const rr = r * (0.6 + 0.4 * rnd());
      return { x: cx + rr * Math.cos(a), z: cz + rr * Math.sin(a) };
    });
  const area = {
    include: [{ outer: poly(10, 10, 9, 11), holes: [poly(10, 10, 3, 7)] }, { outer: poly(20, 5, 4, 5) }],
    exclude: [{ outer: poly(6, 12, 2.5, 6) }],
  };
  const samples = [];
  for (let r = 0; r < 25; r++) for (let c = 0; c < 30; c++) samples.push({ x: c * 0.8 + 0.4, z: r * 0.8 + 0.4, step: 0.8, value: -60 });
  assert.deepEqual(cellWeights(samples, area), cellWeightsSampled(samples, area));
  const grid = { nx: 30, nz: 25, xCentersM: Array.from({ length: 30 }, (_, c) => c * 0.8 + 0.4), zCentersM: Array.from({ length: 25 }, (_, r) => r * 0.8 + 0.4) };
  const mask = areaMask(grid, area);
  const ref = cellWeightsSampled(samples, area, 1);
  ref.forEach((w, i) => assert.equal(mask[i], w.weight ? 1 : w.excluded ? 2 : 0, `cell ${i}`));
});

test("comparison compatibility also checks carrier, definition, coordinate system and mask", () => {
  const base = legacyMapToContract(cellularWorkerMap(), { network: "cellular" });
  const reasons = (b, opts) => compatibleMaps(base, b, "rsrp", opts).reasons.join("; ");
  assert.equal(reasons(legacyMapToContract(cellularWorkerMap(), { network: "cellular" })), "");
  assert.match(reasons({ ...base, carrierId: "other" }), /different carriers/);
  assert.equal(reasons({ ...base, carrierId: "other" }, { sameCarrier: false }), "");
  assert.match(reasons({ ...base, frequencyMHz: 3500 }), /different frequencies/);
  assert.match(reasons({ ...base, definitions: { ...base.definitions, rsrp: "RSRP of the strongest single antenna" } }), /definitions/);
  assert.match(reasons({ ...base, coordinateSystem: { x: "west" } }), /coordinate systems/);
  assert.match(reasons({ ...base, mask: [1, 1, 0, 1, 1, 1] }), /masks/);
});
