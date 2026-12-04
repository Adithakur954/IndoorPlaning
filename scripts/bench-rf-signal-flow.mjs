// Port-aware RF signal flow timings on synthetic multi-operator DAS networks:
// two BTS (operator A, LTE 1800, one RU with two ports; operator B, LTE 2100,
// one RU) into a two-input combiner, a riser, then a tree of 2-way splitters
// over several floors down to N antennas. A third RU port feeds a separate
// coupler chain, so the network has several sources, carriers and operators.
//   node scripts/bench-rf-signal-flow.mjs [N ...]      (default 100 500 1000)
// Each timing is the median of several runs on a fresh plan object (no memo hits).
import { performance } from "node:perf_hooks";
import { initialPlan } from "../src/models/plan.js";
import { newDasPart } from "../src/infra/cellular/das.js";
import { buildConnection, rfReadiness, withCable } from "../src/infra/cellular/physicalPorts.js";
import { addCarrierAssignment, setAllocationPolicy } from "../src/infra/cellular/carrierMapping.js";
import { carrierFeeds, rfSignalContract } from "../src/infra/cellular/rfSignals.js";
import { evaluateSignalFlow } from "../src/infra/cellular/engine/signalFlow.js";

const sizes = process.argv.slice(2).map(Number).filter((n) => n > 0);
const SIZES = sizes.length ? sizes : [100, 500, 1000];
const RUNS = 7;

const carriers = [
  { id: "cA", operator: "Operator A", technology: "LTE", band: "B3", freqMHz: 1842.5, bandwidthMHz: 20 },
  { id: "cB", operator: "Operator B", technology: "LTE", band: "B1", freqMHz: 2140, bandwidthMHz: 20 },
];
// synthetic transfer data for the benchmark (not a manufacturer specification)
const CMX = { id: "cmx", name: "Bench combiner", inputs: 2, maxPowerW: 100, fromMHz: 1700, toMHz: 2200,
  transfer: { provenance: "user-defined", reference: "benchmark", paths: [
    { input: "in1", output: "out", loss: 0.6, fromMHz: 1710, toMHz: 1880 },
    { input: "in2", output: "out", loss: 0.7, fromMHz: 1920, toMHz: 2170 }] } };

function build(antennas) {
  const floors = Array.from({ length: Math.max(2, Math.ceil(antennas / 60)) }, (_, i) => ({ id: `f${i}`, name: `F${i}`, elevation: i * 4 }));
  let plan = { ...initialPlan(), projectType: "cellular", floors, rooms: [], sources: [],
    cellular: { carriers, cables: [], sectors: [{ id: "s1", name: "S1" }], catalogue: { inline: { cmx: CMX } } } };
  const parts = [];
  const cables = [];
  const add = (s) => parts.push(s);
  let k = 0;
  const link = (from, to) => {
    plan = { ...plan, sources: parts };
    const built = buildConnection(plan, from, to, `k${++k}`);
    if (built.problem) throw new Error(built.problem);
    cables.push(built.cable);
  };
  let ruA = { id: "ruA", name: "RU-A", operator: "Operator A", technology: "LTE", band: "B3", freqMHz: 1842.5,
    power: { value: 40, unit: "dBm", basis: "total" }, ports: [{ id: "ruA-p1", name: "P1" }, { id: "ruA-p2", name: "P2" }], portSeq: 2 };
  ruA = setAllocationPolicy(addCarrierAssignment(ruA, "cA", ["ruA-p1", "ruA-p2"]), "equal");
  const ruB = addCarrierAssignment({ id: "ruB", name: "RU-B", operator: "Operator B", technology: "LTE", band: "B1", freqMHz: 2140,
    power: { value: 20, unit: "W", basis: "port" }, ports: [{ id: "ruB-p1", name: "P1" }], portSeq: 1 }, "cB", ["ruB-p1"]);
  add({ ...newDasPart(plan, "source", "f0", { x: 0, z: 0 }, "btsA"), name: "BTS-A", radioUnits: [ruA] });
  add({ ...newDasPart(plan, "source", "f0", { x: 0, z: 5 }, "btsB"), name: "BTS-B", radioUnits: [ruB] });
  add({ ...newDasPart(plan, "combiner", "f0", { x: 4, z: 2 }, "com", { partId: "cmx" }), name: "COM" });
  const placed = { n: 0 };
  const where = () => {
    const i = placed.n++;
    const f = floors[i % floors.length];
    return [f.id, { x: 5 + (i * 7) % 90, z: 5 + Math.floor(i / 13) % 60 }];
  };
  // a coupler chain off RU-A P2 takes a tenth of the antennas
  const tapCount = Math.max(1, Math.floor(antennas / 10));
  let prev = { componentId: "btsA", portId: "ruA-p2", radioUnitId: "ruA" };
  for (let i = 0; i < tapCount; i++) {
    const [f, at] = where();
    const cp = `cp${i}`;
    add({ ...newDasPart(plan, "coupler", f, at, cp), name: `CP${i}` });
    link(prev, { componentId: cp, portId: "in" });
    const [fa, aa] = where();
    add({ id: `t${i}`, floorId: fa, kind: "cellular", name: `T${i}`, ...aa, heightM: 3, antennaModelId: "builtin-omni-siso", sectorId: "s1" });
    link({ componentId: cp, portId: "tap" }, { componentId: `t${i}`, portId: "ant" });
    prev = { componentId: cp, portId: "through" };
  }
  link({ componentId: "btsA", portId: "ruA-p1", radioUnitId: "ruA" }, { componentId: "com", portId: "in1" });
  link({ componentId: "btsB", portId: "ruB-p1", radioUnitId: "ruB" }, { componentId: "com", portId: "in2" });
  // the splitter tree, breadth first, until the remaining antennas fit on its outputs
  const treeAntennas = antennas - tapCount;
  let open = [{ componentId: "com", portId: "out" }];
  let s = 0;
  while (open.length < treeAntennas) {
    const from = open.shift();
    const [f, at] = where();
    const id = `sp${s++}`;
    add({ ...newDasPart(plan, "splitter", f, at, id, { partId: "s2" }), name: `SP${s}` });
    link(from, { componentId: id, portId: "in" });
    open.push({ componentId: id, portId: "out1" }, { componentId: id, portId: "out2" });
  }
  for (let i = 0; i < treeAntennas; i++) {
    const [f, at] = where();
    add({ id: `a${i}`, floorId: f, kind: "cellular", name: `A${i}`, ...at, heightM: 3, antennaModelId: "builtin-omni-siso", sectorId: "s1" });
    link(open[i], { componentId: `a${i}`, portId: "ant" });
  }
  plan = { ...plan, sources: parts };
  for (const c of cables) plan = withCable(plan, c);
  return plan;
}

const fresh = (plan) => ({ ...plan, sources: [...plan.sources], cellular: { ...plan.cellular, cables: [...plan.cellular.cables] } });
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const time = (fn) => {
  const out = [];
  let value;
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now();
    value = fn(i);
    out.push(performance.now() - t);
  }
  return { ms: median(out), value };
};

console.log(`node ${process.version}, ${RUNS} runs each, median ms`);
console.log("antennas | components | cables | build plan | contract | readiness | propagate all | one carrier | edit + recalc | heap MB");
for (const n of SIZES) {
  const t0 = performance.now();
  const plan = build(n);
  const buildMs = performance.now() - t0;
  const contract = time(() => rfSignalContract(fresh(plan)).input);
  const readiness = time(() => rfReadiness(fresh(plan)));
  const all = time(() => evaluateSignalFlow(contract.value));
  const one = time(() => carrierFeeds(fresh(plan), "cB"));
  // a cosmetic-free RF edit: one cable gets one more connector, then everything is recalculated
  const edit = time((i) => {
    const cables = plan.cellular.cables.map((c, j) => (j === 5 ? { ...c, connectors: 3 + i } : c));
    const next = { ...plan, cellular: { ...plan.cellular, cables } };
    return evaluateSignalFlow(rfSignalContract(next).input);
  });
  if (global.gc) global.gc();
  const heap = process.memoryUsage().heapUsed / 2 ** 20;
  const flow = all.value;
  const fedAntennas = Object.values(flow.antennas).filter((a) => a.state === "evaluated").length;
  const errors = flow.issues.filter((x) => x.level === "error").length;
  if (fedAntennas !== n || errors) throw new Error(`benchmark network is not fully evaluated: ${fedAntennas}/${n} antennas, ${errors} errors`);
  if (Object.keys(one.value.antennas).length !== n - Math.max(1, Math.floor(n / 10))) throw new Error("single-carrier feeds do not match the tree");
  console.log([n, contract.value.components.length, contract.value.cables.length, buildMs.toFixed(0), contract.ms.toFixed(1), readiness.ms.toFixed(1),
    all.ms.toFixed(1), one.ms.toFixed(1), edit.ms.toFixed(1), heap.toFixed(0)].join(" | "));
}
