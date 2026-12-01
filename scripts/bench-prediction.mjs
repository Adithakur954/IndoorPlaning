// Timings of the application-side prediction processing on large synthetic
// grids (values are synthetic; this measures processing, not RF):
//   node scripts/bench-prediction.mjs [cellsPerSide]
import { legacyMapToContract } from "../src/infra/prediction/adapters.js";
import { cellWeights, predictionStatistics, samplesFromRadioMap } from "../src/infra/prediction/statistics.js";
import { radioMapCells } from "../src/infra/prediction/visual.js";
import { areaMask } from "../src/infra/prediction/areas.js";

const N = Number(process.argv[2]) || 500;
const step = 0.5;
const xs = Array.from({ length: N }, (_, i) => +(i * step + step / 2).toFixed(4));
let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const grid = () => Array.from({ length: N }, () => Array.from({ length: N }, () => (rnd() < 0.02 ? null : +(-40 - rnd() * 60).toFixed(1))));
const worker = {
  floorId: "f", frequencyMHz: 5180, planeHeightM: 1.5, cellSizeM: step, shape: [N, N], xCentersM: xs, zCentersM: xs,
  accessPoints: [{ id: "a", name: "A" }], bestDbm: grid(), bestSnrDb: grid(), bestApIndex: Array.from({ length: N }, () => Array(N).fill(0)),
};
const side = N * step;
// a building outline with a courtyard hole, rooms excluded
const area = {
  floorId: "f",
  include: [{ outer: [{ x: 1, z: 1 }, { x: side - 1, z: 1 }, { x: side - 1, z: side - 1 }, { x: 1, z: side - 1 }], holes: [[{ x: side / 3, z: side / 3 }, { x: (2 * side) / 3, z: side / 3 }, { x: (2 * side) / 3, z: (2 * side) / 3 }, { x: side / 3, z: (2 * side) / 3 }]] }],
  exclude: Array.from({ length: 20 }, (_, k) => {
    const x0 = 2 + (k % 5) * (side / 6), z0 = 2 + Math.floor(k / 5) * (side / 5);
    return { outer: [{ x: x0, z: z0 }, { x: x0 + 3, z: z0 }, { x: x0 + 3, z: z0 + 2.5 }, { x: x0, z: z0 + 2.5 }] };
  }),
};
const time = (label, fn) => {
  const t = performance.now();
  const out = fn();
  console.log(`${label.padEnd(44)} ${(performance.now() - t).toFixed(1).padStart(9)} ms`);
  return out;
};
console.log(`${N} x ${N} = ${(N * N).toLocaleString("en")} cells`);
const map = time("worker map -> contract radio map", () => legacyMapToContract(worker, { network: "wifi" }));
const samples = time("samples of one metric", () => samplesFromRadioMap(map, "rssi"));
const weights = time("area weights (partial cells, holes, exclusions)", () => cellWeights(samples, area));
time("statistics with given weights", () => predictionStatistics(samples, { metric: "rssi", threshold: -67, weights, bins: [-120, -90, -80, -70, -60, -20] }));
time("statistics incl. weights", () => predictionStatistics(samples, { metric: "rssi", threshold: -67, area }));
const mask = time("receiver mask", () => areaMask(map.grid, area));
time("display cells (masked)", () => radioMapCells(map, "rssi", { mask }));
console.log(`heap used ${(process.memoryUsage().heapUsed / 1048576).toFixed(0)} MB`);
