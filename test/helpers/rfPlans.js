// Plans shared by the RF signal-flow integration and cross-engine tests.
// The combiner transfer matrix is test data, not a manufacturer specification.
import assert from "node:assert/strict";
import { initialPlan } from "../../src/models/plan.js";
import { BAND_PRESETS, presetCarrierFields } from "../../src/infra/cellular/bands.js";
import { newCable, newDasPart } from "../../src/infra/cellular/das.js";
import { buildConnection, withCable } from "../../src/infra/cellular/physicalPorts.js";
import { addCarrierAssignment, setAllocationPolicy } from "../../src/infra/cellular/carrierMapping.js";

export const c18 = { id: "c18", ...presetCarrierFields(BAND_PRESETS.find((p) => p.mhz === 1800), "LTE"), operator: "Airtel", freqMHz: 1842.5, bandwidthMHz: 20 };
export const c21 = { id: "c21", ...presetCarrierFields(BAND_PRESETS.find((p) => p.mhz === 2100), "LTE"), operator: "VI", freqMHz: 2140, bandwidthMHz: 20 };
export const ep = (componentId, portId, radioUnitId) => ({ componentId, portId, ...(radioUnitId ? { radioUnitId } : {}) });
export const antenna = (id, floorId, x, z, extra = {}) => ({
  id, floorId, kind: "cellular", name: id.toUpperCase(), x, z, heightM: 3, antennaModelId: "builtin-omni-siso", sectorId: "sector-1", inputPowerDbm: 15, ...extra,
});
// test transfer data (not a manufacturer specification)
export const CMX = {
  id: "cmx", name: "Test 2-input combiner", inputs: 2, maxPowerW: 100, fromMHz: 1700, toMHz: 2200, source: "test transfer data",
  transfer: { provenance: "datasheet", reference: "test fixture", paths: [
    { input: "in1", output: "out", loss: [{ freqMHz: 1710, loss: 3.8 }, { freqMHz: 1880, loss: 3.8 }], fromMHz: 1710, toMHz: 1880 },
    { input: "in2", output: "out", loss: [{ freqMHz: 1920, loss: 4 }, { freqMHz: 2170, loss: 4 }], fromMHz: 1920, toMHz: 2170 },
  ] },
};

export function connect(plan, from, to, id) {
  const built = buildConnection(plan, from, to, id);
  assert.equal(built.problem, undefined, built.problem);
  return withCable(plan, built.cable);
}
export const setSource = (plan, id, fn) => ({ ...plan, sources: plan.sources.map((s) => (s.id === id ? fn(s) : s)) });
export const setUnit = (plan, btsId, unitId, fn) => setSource(plan, btsId, (s) => ({ ...s, radioUnits: s.radioUnits.map((u) => (u.id === unitId ? fn(u) : u)) }));

// Airtel RU (LTE 1800, 40 dBm total, equal split over P1, P2) and VI RU (LTE
// 2100, 20 W per port) into one combiner, up the riser to a splitter on the
// first floor; Airtel P2 also feeds A3 directly; A4 is a standalone antenna.
export function multiOperator() {
  let plan = {
    ...initialPlan(),
    projectType: "cellular",
    floors: [{ id: "f0", name: "Ground", elevation: 0 }, { id: "f1", name: "First", elevation: 4 }],
    rooms: [{ id: "r0", floorId: "f0", name: "Hall", shape: "rectangle", x: 0, z: 0, width: 40, depth: 20, height: 3.5, material: "concrete" },
      { id: "r1", floorId: "f1", name: "Office", shape: "rectangle", x: 0, z: 0, width: 40, depth: 20, height: 3.5, material: "concrete" }],
    sources: [],
    cellular: { carriers: [c18, c21], cables: [], sectors: [{ id: "sector-1", name: "Sector 1" }], catalogue: { inline: { cmx: CMX } } },
  };
  const add = (s) => (plan = { ...plan, sources: [...plan.sources, s] });
  let ruA = { id: "ruA", name: "RU-A", operator: "Airtel", technology: "LTE", band: "B3", freqMHz: 1842.5, power: { value: 40, unit: "dBm", basis: "total" },
    ports: [{ id: "ruA-p1", name: "P1" }, { id: "ruA-p2", name: "P2" }], portSeq: 2 };
  ruA = setAllocationPolicy(addCarrierAssignment(ruA, "c18", ["ruA-p1", "ruA-p2"]), "equal");
  const ruB = addCarrierAssignment({ id: "ruB", name: "RU-B", operator: "VI", technology: "LTE", band: "B1", freqMHz: 2140, power: { value: 20, unit: "W", basis: "port" },
    ports: [{ id: "ruB-p1", name: "P1" }], portSeq: 1 }, "c21", ["ruB-p1"]);
  add({ ...newDasPart(plan, "source", "f0", { x: 0, z: 10 }, "btsA"), name: "BTS-A", radioUnits: [ruA] });
  add({ ...newDasPart(plan, "source", "f0", { x: 0, z: 4 }, "btsB"), name: "BTS-B", radioUnits: [ruB] });
  add({ ...newDasPart(plan, "combiner", "f0", { x: 5, z: 8 }, "com", { partId: "cmx" }), name: "COM-01" });
  add({ ...newDasPart(plan, "riser", "f0", { x: 30, z: 10 }, "r0"), name: "R-0" });
  add({ ...newDasPart(plan, "riser", "f1", { x: 30, z: 10 }, "r1"), name: "R-1" });
  add({ ...newDasPart(plan, "splitter", "f1", { x: 20, z: 10 }, "sp", { partId: "s2" }), name: "SP-01" });
  add(antenna("a1", "f1", 12, 4));
  add(antenna("a2", "f1", 12, 16));
  add(antenna("a3", "f0", 20, 15));
  add(antenna("a4", "f0", 35, 3, { inputPowerDbm: 12 }));
  plan = connect(plan, ep("btsA", "ruA-p1", "ruA"), ep("com", "in1"), "k1");
  plan = connect(plan, ep("btsB", "ruB-p1", "ruB"), ep("com", "in2"), "k2");
  plan = connect(plan, ep("com", "out"), ep("r0", "in"), "k3");
  plan = connect(plan, ep("r0", "out"), ep("r1", "in"), "k4");
  plan = connect(plan, ep("r1", "out"), ep("sp", "in"), "k5");
  plan = connect(plan, ep("sp", "out1"), ep("a1", "ant"), "k6");
  plan = connect(plan, ep("sp", "out2"), ep("a2", "ant"), "k7");
  plan = connect(plan, ep("btsA", "ruA-p2", "ruA"), ep("a3", "ant"), "k8");
  return plan;
}

export function legacyPlan() {
  let plan = {
    ...initialPlan(),
    projectType: "cellular",
    floors: [{ id: "f0", name: "Ground", elevation: 0 }, { id: "f1", name: "First", elevation: 4 }],
    rooms: [],
    sources: [],
    cellular: { carriers: [c18, c21], cables: [] },
  };
  const add = (s) => (plan = { ...plan, sources: [...plan.sources, s] });
  add({ ...newDasPart(plan, "source", "f0", { x: 0, z: 10 }, "src"), powerDbm: { c18: 43, c21: 40 } });
  add(newDasPart(plan, "coupler", "f0", { x: 8, z: 10 }, "cp"));
  add(newDasPart(plan, "splitter", "f0", { x: 15, z: 10 }, "sp", { partId: "s3" }));
  add(newDasPart(plan, "riser", "f0", { x: 30, z: 10 }, "r0"));
  add(newDasPart(plan, "riser", "f1", { x: 30, z: 10 }, "r1"));
  add(newDasPart(plan, "combiner", "f1", { x: 25, z: 10 }, "in", { partId: "fps2405" }));
  for (const [id, f, x, z] of [["a1", "f0", 15, 2], ["a2", "f0", 15, 18], ["a3", "f0", 20, 10], ["a4", "f1", 10, 10], ["a5", "f0", 8, 2]]) add(antenna(id, f, x, z));
  const cable = (from, to, id) => (plan = { ...plan, cellular: { ...plan.cellular, cables: [...plan.cellular.cables, newCable(plan, from, to, id)] } });
  cable("src", "cp", "c1"); cable("cp", "sp", "c2"); cable("cp", "a5", "c3");
  cable("sp", "a1", "c4"); cable("sp", "a2", "c5"); cable("sp", "r0", "c6");
  cable("r0", "r1", "c7"); cable("r1", "in", "c8"); cable("in", "a4", "c9");
  return plan;
}
