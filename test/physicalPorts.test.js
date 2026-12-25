import test from "node:test";
import assert from "node:assert/strict";
import { initialPlan } from "../src/models/plan.js";
import { BAND_PRESETS, presetCarrierFields } from "../src/infra/cellular/bands.js";
import {
  cableProblem,
  changeDasType,
  dasPowers,
  newCable,
  newDasPart,
  outputPorts,
  unavailableBudget,
  withoutLooseCables,
} from "../src/infra/cellular/das.js";
import {
  buildConnection,
  cableEndpoints,
  cablesOfRadioUnit,
  cablesOnPorts,
  catalogueChangeProblem,
  componentPorts,
  connectionCheck,
  endpointLabel,
  networkIssues,
  patchPartPort,
  reconnectCable,
  rfCables,
  rfReadiness,
  withCable,
  withPartModel,
  withoutCables,
} from "../src/infra/cellular/physicalPorts.js";
import {
  patchRadioUnitPort,
  portsRemovedBy,
  removeRadioUnit,
  setPortCount,
  setRadioUnitEnabled,
} from "../src/infra/cellular/radioUnits.js";
import { dasDesignInput } from "../src/infra/cellular/designInput.js";
import { cellularRunProblems } from "../src/infra/cellular/rfSignals.js";
import { buildCellularRequest } from "../src/infra/cellular/request.js";
import { reportCarrierOptions } from "../src/infra/cellular/reportData.js";
import { cellularStamp, cellularStampMatches } from "../src/utils/savedResults.js";
import { copySelection, pasteClipboard } from "../src/utils/clipboard.js";
import { duplicateFloor } from "../src/utils/duplicateFloor.js";

const band = { id: "b3500", ...presetCarrierFields(BAND_PRESETS.find((p) => p.mhz === 3500)) };
const unit = (id, name, fields = {}) => ({
  id, name, operator: "Airtel", technology: "NR", band: "n78", freqMHz: 3500, connector: "4.3-10 female",
  ports: [{ id: `${id}-p1`, name: "P1" }, { id: `${id}-p2`, name: "P2" }], portSeq: 2, ...fields,
});
const antenna = (id, floorId, x, z, extra = {}) => ({
  id, floorId, kind: "cellular", name: id.toUpperCase(), x, z, heightM: 3, antennaModelId: "builtin-omni-siso", sectorId: "sector-1", inputPowerDbm: 15, ...extra,
});

// Two floors; BTS1 with two radio units, BTS2 without (legacy outputs); a
// splitter, a coupler, a 2-input combiner, a riser on each floor, antennas
// (one with two RF ports). No cables yet.
function base() {
  let plan = {
    ...initialPlan(),
    projectType: "cellular",
    floors: [{ id: "f0", name: "Ground", elevation: 0 }, { id: "f1", name: "First", elevation: 4 }],
    rooms: [{ id: "r0", floorId: "f0", name: "Hall", shape: "rectangle", x: 0, z: 0, width: 40, depth: 20, height: 3.5, material: "concrete" }],
    sources: [],
    cellular: { carriers: [band], cables: [] },
  };
  const add = (s) => (plan = { ...plan, sources: [...plan.sources, s] });
  add({ ...newDasPart(plan, "source", "f0", { x: 0, z: 10 }, "bts1"), name: "BTS-01", powerDbm: { b3500: 43 },
    radioUnits: [unit("ru1", "RU-01"), unit("ru2", "RU-02")] });
  add({ ...newDasPart(plan, "source", "f0", { x: 0, z: 2 }, "bts2"), name: "BTS-02", powerDbm: { b3500: 40 } });
  add({ ...newDasPart(plan, "splitter", "f0", { x: 10, z: 10 }, "sp"), name: "SP-01" });
  add({ ...newDasPart(plan, "coupler", "f0", { x: 20, z: 10 }, "cp"), name: "CP-01" });
  add({ ...newDasPart(plan, "combiner", "f0", { x: 5, z: 5 }, "com", { partId: "cm21" }), name: "COM-01" });
  add({ ...newDasPart(plan, "riser", "f0", { x: 30, z: 10 }, "r0"), name: "R-0" });
  add({ ...newDasPart(plan, "riser", "f1", { x: 30, z: 10 }, "r1"), name: "R-1" });
  add(antenna("a1", "f0", 12, 4));
  add(antenna("a2", "f0", 12, 16));
  add(antenna("a3", "f0", 25, 15));
  add(antenna("a4", "f1", 20, 10, { rfPorts: 2 }));
  return plan;
}
const ep = (componentId, portId, radioUnitId) => ({ componentId, portId, ...(radioUnitId ? { radioUnitId } : {}) });
function connect(plan, from, to, id, opts) {
  const built = buildConnection(plan, from, to, id, opts);
  assert.equal(built.problem, undefined, built.problem);
  return withCable(plan, built.cable);
}
// a legacy tree on BTS-02: BTS-02 -> SP -> A1, A2 (cables without destination ports)
function legacy() {
  let plan = base();
  for (const [from, to, id] of [["bts2", "sp", "c1"], ["sp", "a1", "c2"], ["sp", "a2", "c3"]]) {
    const { toPort, ...cable } = newCable(plan, from, to, id); // eslint-disable-line no-unused-vars
    plan = { ...plan, cellular: { ...plan.cellular, cables: [...plan.cellular.cables, cable] } };
  }
  return plan;
}

test("ports have stable identities from the equipment definition", () => {
  const plan = base();
  const ids = (id) => componentPorts(plan, id).map((p) => `${p.direction}:${p.id}`);
  assert.deepEqual(ids("sp"), ["in:in", "out:out1", "out:out2"]);
  assert.deepEqual(ids("cp"), ["in:in", "out:through", "out:tap"]);
  assert.deepEqual(ids("com"), ["in:in1", "in:in2", "out:out"]);
  assert.deepEqual(ids("r0"), ["in:in", "out:out"]);
  assert.deepEqual(ids("a1"), ["in:ant"]);
  assert.deepEqual(ids("a4"), ["in:ant", "in:ant2"]);
  // a BTS with radio units: its units' ports, no virtual outputs
  assert.deepEqual(ids("bts1"), ["out:ru1-p1", "out:ru1-p2", "out:ru2-p1", "out:ru2-p2"]);
  // a BTS without radio units keeps one free legacy output
  assert.deepEqual(componentPorts(plan, "bts2").map((p) => [p.id, p.role, p.legacy]), [["out1", "bts-output", true]]);
  // reading twice gives the same ids; a unit saved without ports gets the same implied id every time
  const bare = { ...plan, sources: plan.sources.map((s) => (s.id === "bts1" ? { ...s, radioUnits: [{ id: "ru9", name: "RU-09" }] } : s)) };
  assert.deepEqual(componentPorts(bare, "bts1").map((p) => p.id), ["ru9-p1"]);
  assert.deepEqual(componentPorts({ ...bare }, "bts1").map((p) => p.id), ["ru9-p1"]);
  const ru = componentPorts(plan, "bts1")[0];
  assert.deepEqual([ru.radioUnitId, ru.connector, ru.fromMHz, ru.toMHz, ru.enabled], ["ru1", "4.3-10 female", 3300, 3800, true]);
  // catalogue specs: splitter connector, range and rating
  const out1 = componentPorts(plan, "sp")[1];
  assert.deepEqual([out1.connector, out1.fromMHz, out1.toMHz, out1.maxPowerW], ["N female", 698, 3800, 300]);
});

test("each new cable records both physical ports and survives a JSON round trip", () => {
  let plan = connect(base(), ep("bts1", "ru1-p1", "ru1"), ep("sp", "in"), "k1");
  plan = connect(plan, ep("sp", "out2"), ep("a2", "ant"), "k2");
  const saved = JSON.parse(JSON.stringify(plan));
  const k1 = saved.cellular.cables.find((c) => c.id === "k1");
  assert.deepEqual([k1.from, k1.fromUnitId, k1.port, k1.to, k1.toPort], ["bts1", "ru1", "ru1-p1", "sp", "in"]);
  const ends = cableEndpoints(saved, "k1");
  assert.deepEqual([ends.from.status, ends.to.status], ["explicit", "explicit"]);
  assert.equal(`${endpointLabel(saved, ends.from)} → ${endpointLabel(saved, ends.to)}`, "BTS-01 / RU-01 / P1 → SP-01 / In");
  assert.equal(endpointLabel(saved, cableEndpoints(saved, "k2").from), "SP-01 / Out 2");
  // occupancy comes from the cables
  assert.deepEqual(componentPorts(saved, "sp").map((p) => p.state), ["connected", "free", "connected"]);
  assert.equal(componentPorts(saved, "bts1")[0].connected.componentName, "SP-01");
});

test("radio unit ports: rename, count changes and monotonic ids", () => {
  let part = base().sources.find((s) => s.id === "bts1");
  part = patchRadioUnitPort(part, "ru1", "ru1-p2", { name: "Sector B", connector: "N female", maxPowerW: 40, description: "to riser" });
  const p2 = part.radioUnits[0].ports[1];
  assert.deepEqual([p2.id, p2.name, p2.connector, p2.maxPowerW, p2.description], ["ru1-p2", "Sector B", "N female", 40, "to riser"]);
  part = setPortCount(part, "ru1", 4);
  assert.deepEqual(part.radioUnits[0].ports.map((p) => p.id), ["ru1-p1", "ru1-p2", "ru1-p3", "ru1-p4"]);
  assert.deepEqual(portsRemovedBy(part, "ru1", 1).map((p) => p.id), ["ru1-p2", "ru1-p3", "ru1-p4"]);
  part = setPortCount(setPortCount(part, "ru1", 2), "ru1", 3);
  // p3 was removed: the new third port never reuses its id
  assert.deepEqual(part.radioUnits[0].ports.map((p) => p.id), ["ru1-p1", "ru1-p2", "ru1-p5"]);
  assert.equal(part.radioUnits[0].ports[1].name, "Sector B");
  // a part's own port: renamed, the id stays
  const sp = patchPartPort(base().sources.find((s) => s.id === "sp"), "out1", { name: "To lobby", connector: "4.3-10 female" });
  const plan = { ...base(), sources: base().sources.map((s) => (s.id === "sp" ? sp : s)) };
  assert.deepEqual(componentPorts(plan, "sp")[1].name, "To lobby");
  assert.deepEqual(componentPorts(plan, "sp")[1].id, "out1");
});

test("a connected port is removed only with its cable, never left dangling", () => {
  const plan = connect(base(), ep("bts1", "ru1-p2", "ru1"), ep("sp", "in"), "k1");
  const removed = portsRemovedBy(plan.sources.find((s) => s.id === "bts1"), "ru1", 1);
  const cables = cablesOnPorts(plan, "bts1", removed.map((p) => p.id));
  assert.deepEqual(cables, ["k1"]);
  // the editor's explicit "remove the port and its cable" decision
  const decided = withoutCables(plan, cables);
  const after = { ...decided, sources: decided.sources.map((s) => (s.id === "bts1" ? setPortCount(s, "ru1", 1) : s)) };
  assert.equal(networkIssues(after).filter((i) => i.level === "error").length, 0);
  // removing the port alone would be reported, not hidden
  const careless = { ...plan, sources: plan.sources.map((s) => (s.id === "bts1" ? setPortCount(s, "ru1", 1) : s)) };
  assert.ok(networkIssues(careless).some((i) => i.level === "error" && i.code === "missing-port"));
  assert.equal(rfReadiness(careless).ready, false);
  // a radio unit with cables: they are found for the delete decision
  assert.deepEqual(cablesOfRadioUnit(plan, "bts1", "ru1").map((c) => c.id), ["k1"]);
  const gone = withoutCables(plan, ["k1"]);
  const noUnit = { ...gone, sources: gone.sources.map((s) => (s.id === "bts1" ? removeRadioUnit(s, "ru1") : s)) };
  assert.deepEqual(networkIssues(noUnit).filter((i) => i.level === "error"), []);
});

test("disabled ports keep their cable, are shown disabled and refuse new connections", () => {
  let plan = connect(base(), ep("bts1", "ru1-p1", "ru1"), ep("sp", "in"), "k1");
  plan = { ...plan, sources: plan.sources.map((s) => (s.id === "bts1" ? patchRadioUnitPort(s, "ru1", "ru1-p1", { enabled: false }) : s)) };
  assert.equal(plan.cellular.cables.length, 1);
  assert.equal(componentPorts(plan, "bts1")[0].state, "disabled");
  assert.ok(networkIssues(plan).some((i) => i.code === "disabled"));
  // a disabled port is not a broken network: no signal passes there (a warning, not a refusal)
  assert.ok(rfReadiness(plan).warnings.some((p) => /disabled port/.test(p)));
  assert.ok(!rfReadiness(plan).problems.some((p) => /disabled port/.test(p)));
  // a disabled splitter output refuses a new cable
  const off = { ...plan, sources: plan.sources.map((s) => (s.id === "sp" ? patchPartPort(s, "out1", { enabled: false }) : s)) };
  assert.match(connectionCheck(off, ep("sp", "out1"), ep("a1", "ant")).errors.join(" "), /disabled/);
  // a switched-off radio unit refuses new connections on all its ports
  const unitOff = { ...plan, sources: plan.sources.map((s) => (s.id === "bts1" ? setRadioUnitEnabled(s, "ru2", false) : s)) };
  assert.match(connectionCheck(unitOff, ep("bts1", "ru2-p1", "ru2"), ep("cp", "in")).errors[0], /switched off/);
});

test("several radio units and independent BTS keep their own endpoints", () => {
  let plan = connect(base(), ep("bts1", "ru1-p1", "ru1"), ep("com", "in1"), "k1");
  plan = connect(plan, ep("bts1", "ru2-p1", "ru2"), ep("com", "in2"), "k2");
  plan = connect(plan, ep("bts2", "out1"), ep("cp", "in"), "k3");
  const label = (id) => { const e = cableEndpoints(plan, id); return `${endpointLabel(plan, e.from)} → ${endpointLabel(plan, e.to)}`; };
  assert.equal(label("k1"), "BTS-01 / RU-01 / P1 → COM-01 / In 1");
  assert.equal(label("k2"), "BTS-01 / RU-02 / P1 → COM-01 / In 2");
  assert.equal(label("k3"), "BTS-02 / Out 1 → CP-01 / In");
  // BTS-02 has no radio units: a further free legacy output appears
  assert.deepEqual(componentPorts(plan, "bts2").map((p) => [p.id, p.state]), [["out1", "connected"], ["out2", "free"]]);
  // a port of RU-02 cannot be claimed for RU-01
  assert.match(connectionCheck(plan, ep("bts1", "ru2-p2", "ru1"), ep("cp", "in")).errors.join(" "), /does not belong/);
});

test("splitter occupancy and occupied ports", () => {
  let plan = connect(base(), ep("bts2", "out1"), ep("sp", "in"), "k1");
  plan = connect(plan, ep("sp", "out1"), ep("a1", "ant"), "k2");
  plan = connect(plan, ep("sp", "out2"), ep("a2", "ant"), "k3");
  assert.deepEqual(outputPorts(plan, plan.sources.find((s) => s.id === "sp")).map((p) => p.cableId), ["k2", "k3"]);
  assert.match(connectionCheck(plan, ep("sp", "out1"), ep("a3", "ant")).errors[0], /already used/);
  assert.match(connectionCheck(plan, ep("cp", "through"), ep("a1", "ant")).errors.join(" "), /already used/);
  assert.match(cableProblem(plan, "sp", "a3"), /2-way splitter and all its outputs are used/);
});

test("coupler through and tap, explicit and from older cables", () => {
  let plan = connect(base(), ep("bts2", "out1"), ep("cp", "in"), "k1");
  // older cables without a port: first through, then tap
  for (const [to, id] of [["a1", "x1"], ["a3", "x2"]]) {
    const { port, toPort, ...cable } = newCable(plan, "cp", to, id); // eslint-disable-line no-unused-vars
    plan = { ...plan, cellular: { ...plan.cellular, cables: [...plan.cellular.cables, cable] } };
  }
  assert.deepEqual(["x1", "x2"].map((id) => [cableEndpoints(plan, id).from.port.id, cableEndpoints(plan, id).from.status]), [["through", "resolved"], ["tap", "resolved"]]);
  // explicit tap on a fresh coupler
  const tap = connect(connect(base(), ep("bts2", "out1"), ep("cp", "in"), "k1"), ep("cp", "tap"), ep("a1", "ant"), "k2");
  assert.equal(tap.cellular.cables.find((c) => c.id === "k2").port, "tap");
  assert.deepEqual(componentPorts(tap, "cp").map((p) => p.state), ["connected", "free", "connected"]);
});

test("a multi-input combiner without transfer data takes one cable per input; RF is refused", () => {
  let plan = connect(base(), ep("bts1", "ru1-p1", "ru1"), ep("com", "in1"), "k1");
  plan = connect(plan, ep("bts2", "out1"), ep("com", "in2"), "k2");
  plan = connect(plan, ep("com", "out"), ep("a1", "ant"), "k3");
  assert.deepEqual(componentPorts(plan, "com").map((p) => p.state), ["connected", "connected", "connected"]);
  assert.match(connectionCheck(plan, ep("bts2", "out2"), ep("com", "in1")).errors[0], /already used/);
  const ready = rfReadiness(plan);
  assert.equal(ready.ready, false);
  // cm21 has only a generic insertion loss: no multi-input transfer model
  assert.ok(ready.problems.some((p) => /COM-01: 2 inputs .*no multi-input transfer data/.test(p)));
  // RU-01 P1 carries a cable but no carrier: refused, never given the BTS power
  assert.ok(ready.problems.some((p) => /RU-01 P1.*no carrier is assigned/.test(p)));
  // no invented antenna power anywhere
  const powers = dasPowers(plan, band);
  assert.deepEqual(powers.antennas, {});
  assert.equal(powers.unsupported, true);
  assert.match(powers.errors[0], /RF calculation unavailable/);
});

test("direction, self-connection, connectors and loops are checked", () => {
  const plan = connect(connect(base(), ep("bts2", "out1"), ep("sp", "in"), "k1"), ep("sp", "out1"), ep("cp", "in"), "k2");
  assert.match(connectionCheck(plan, ep("sp", "out2"), ep("cp", "tap")).errors[0], /Both ends are outputs/);
  assert.match(connectionCheck(plan, ep("a1", "ant"), ep("a2", "ant")).errors[0], /Both ends are inputs/);
  assert.match(connectionCheck(plan, ep("sp", "out2"), ep("sp", "in")).errors[0], /two different/);
  assert.match(connectionCheck(plan, ep("cp", "through"), ep("sp", "in")).errors.join(" "), /loop/);
  // RU port (4.3-10) into a splitter (N): an engineering warning, not an error
  const check = connectionCheck(base(), ep("bts1", "ru1-p1", "ru1"), ep("sp", "in"));
  assert.deepEqual(check.errors, []);
  assert.ok(check.warnings.some((w) => /Connectors differ/.test(w)));
  // an unknown connector or frequency range is reported as unknown, not as compatible
  const bare = { ...base(), sources: base().sources.map((s) => (s.id === "bts1" ? { ...s, radioUnits: [{ id: "ru9", name: "RU-09" }] } : s)) };
  const unknown = connectionCheck(bare, ep("bts1", "ru9-p1", "ru9"), ep("r0", "in"));
  assert.ok(unknown.unknowns.some((u) => /Connector type/.test(u)));
  assert.ok(unknown.unknowns.some((u) => /Frequency range/.test(u)));
  // frequencies that cannot meet
  const narrow = { ...plan, sources: plan.sources.map((s) => (s.id === "com" ? patchPartPort(s, "in1", { fromMHz: 700, toMHz: 960 }) : s)) };
  const freq = connectionCheck(narrow, ep("bts1", "ru1-p1", "ru1"), ep("com", "in1"));
  assert.deepEqual(freq.errors, []);
  assert.ok(freq.warnings.some((w) => /Frequency ranges do not overlap/.test(w)));
  // a saved loop is an error of the network
  const looped = { ...plan, cellular: { ...plan.cellular, cables: [...plan.cellular.cables, { id: "bad", from: "cp", to: "bts2", port: "tap" }] } };
  assert.ok(networkIssues(looped).some((i) => i.code === "loop"), JSON.stringify(networkIssues(looped).map((i) => i.code + " " + i.text)));
});

test("each fitted cable end must mate with its equipment port", () => {
  const plan = connect(base(), ep("bts1", "ru1-p1", "ru1"), ep("sp", "in"), "jumper");
  const setEnds = (fromConnector, toConnector) => ({
    ...plan, cellular: { ...plan.cellular,
      cables: plan.cellular.cables.map((cable) => ({ ...cable, fromConnector, toConnector })),
    },
  });
  const warnings = (p) => networkIssues(p).filter((i) => i.cableId === "jumper" && i.level === "warning").map((i) => i.text);
  assert.ok(warnings(setEnds("4.3-10 male", undefined)).some((text) => text.includes("Connectors differ")));
  const matched = setEnds("4.3/10 male", "N male");
  assert.deepEqual(warnings(matched), []);
  assert.ok(warnings(setEnds("4.3-10 female", "N male")).some((text) => text.includes("does not mate")));
  assert.ok(warnings(setEnds("4.3-10 male", "4.3-10 male")).some((text) => text.includes("does not mate")));
  assert.deepEqual(rfCables(matched), rfCables(plan));
});

test("legacy cables resolve deterministically and keep their RF results", () => {
  const plan = legacy();
  const ends = cableEndpoints(plan, "c2");
  assert.deepEqual([ends.from.port.id, ends.to.port.id, ends.to.status], ["out1", "ant", "resolved"]);
  const before = dasPowers(plan, band);
  assert.deepEqual(before.errors, []);
  assert.equal(Object.keys(before.antennas).length, 2);
  // recording the destination ports explicitly changes no value and no stamp
  const explicit = { ...plan, cellular: { ...plan.cellular, cables: plan.cellular.cables.map((c) => ({ ...c, toPort: cableEndpoints(plan, c).to.port.id })) } };
  assert.deepEqual(dasPowers(explicit, band), before);
  assert.deepEqual(rfCables(explicit), plan.cellular.cables);
  const stamp = (p) => cellularStamp(p, dasDesignInput(p, band.id, null));
  assert.ok(cellularStampMatches(stamp(plan), stamp(explicit)));
  // so are a port's name and notes (documentation)
  const renamed = { ...plan, sources: plan.sources.map((s) => (s.id === "sp" ? patchPartPort(s, "out1", { name: "Lobby", description: "x" }) : s)) };
  assert.ok(cellularStampMatches(stamp(plan), stamp(renamed)));
  // adding radio units to the BTS that feeds the legacy tree changes nothing either
  const withUnits = { ...plan, sources: plan.sources.map((s) => (s.id === "bts2" ? { ...s, radioUnits: [unit("ru7", "RU-07")] } : s)) };
  assert.deepEqual(dasPowers(withUnits, band), before);
  // a real topology change makes the saved prediction out of date
  const moved = reconnectCable(plan, "c3", "from", ep("bts2", "out2")).plan;
  assert.equal(cellularStampMatches(stamp(plan), stamp(moved)), false);
});

test("legacy BTS cables are never assigned to a radio unit; ambiguous inputs are flagged", () => {
  const plan = legacy();
  const withUnits = { ...plan, sources: plan.sources.map((s) => (s.id === "bts2" ? { ...s, radioUnits: [unit("ru7", "RU-07")] } : s)) };
  const from = cableEndpoints(withUnits, "c1").from;
  assert.deepEqual([from.status, from.radioUnitId, from.port.role], ["legacy", null, "legacy-bts-output"]);
  assert.equal(endpointLabel(withUnits, from), "BTS-02 / BTS out 1 (legacy)");
  // no new legacy outputs once the BTS records radio units
  assert.match(connectionCheck(withUnits, ep("bts2", "out2"), ep("cp", "in")).errors[0], /no port out2/);
  assert.match(cableProblem(withUnits, "bts2", "cp"), /radio unit ports/);
  // the legacy cable can be moved to a radio unit port explicitly
  const moved = reconnectCable(withUnits, "c1", "from", ep("bts2", "ru7-p1", "ru7"));
  assert.equal(moved.problem, undefined);
  assert.deepEqual(cableEndpoints(moved.plan, "c1").from.radioUnitId, "ru7");
  // an older cable into a combiner with two inputs: which input is not known
  let comb = connect(base(), ep("bts2", "out1"), ep("sp", "in"), "k1");
  comb = { ...comb, cellular: { ...comb.cellular, cables: [...comb.cellular.cables, { id: "old", from: "sp", to: "com", port: "out1", cableId: "1/2", extraM: 0, connectors: 2 }] } };
  const to = cableEndpoints(comb, "old").to;
  assert.equal(to.status, "ambiguous");
  assert.ok(networkIssues(comb).some((i) => i.level === "warning" && i.code === "ambiguous"));
  // a single legacy feed is still evaluated as before
  assert.equal(rfReadiness(comb).ready, true);
  const resolved = reconnectCable(comb, "old", "to", ep("com", "in2")).plan;
  assert.deepEqual([cableEndpoints(resolved, "old").to.status, cableEndpoints(resolved, "old").to.port.id], ["explicit", "in2"]);
});

test("reconnecting an end keeps the cable's route, type, length and connectors", () => {
  let plan = connect(base(), ep("bts2", "out1"), ep("sp", "in"), "k1");
  plan = connect(plan, ep("sp", "out1"), ep("a1", "ant"), "k2", { cableId: "7/8", points: [{ floorId: "f0", x: 11, z: 6 }] });
  plan = { ...plan, cellular: { ...plan.cellular, cables: plan.cellular.cables.map((c) => (c.id === "k2" ? { ...c, extraM: 2.5, connectors: 3, specifiedLengthM: 9 } : c)) } };
  const r = reconnectCable(plan, "k2", "from", ep("sp", "out2"));
  const k2 = r.plan.cellular.cables.find((c) => c.id === "k2");
  assert.deepEqual([k2.port, k2.cableId, k2.extraM, k2.connectors, k2.specifiedLengthM, k2.points.length], ["out2", "7/8", 2.5, 3, 9, 1]);
  const toA3 = reconnectCable(r.plan, "k2", "to", ep("a3", "ant")).plan.cellular.cables.find((c) => c.id === "k2");
  assert.deepEqual([toA3.from, toA3.to, toA3.toPort], ["sp", "a3", "ant"]);
  // refused onto a used port, and the plan is not changed
  const busy = connect(plan, ep("sp", "out2"), ep("a2", "ant"), "k3");
  assert.match(reconnectCable(busy, "k2", "from", ep("sp", "out2")).problem, /already used/);
});

test("model changes and kind changes keep or refuse connected ports", () => {
  let plan = connect(base(), ep("bts2", "out1"), ep("com", "in2"), "k1");
  // a single-input inline part has no "in2"
  assert.match(withPartModel(plan, "com", "fps2405").problem, /In 2 is connected/);
  // in1 maps onto a single input's "in"
  plan = connect(base(), ep("bts2", "out1"), ep("com", "in1"), "k1");
  const single = withPartModel(plan, "com", "fps2405").plan;
  assert.equal(single.cellular.cables[0].toPort, "in");
  assert.equal(cableEndpoints(single, "k1").to.status, "explicit");
  // an edited catalogue model cannot drop a connected input (its cables are not rewritten)
  assert.equal(catalogueChangeProblem(base(), "inline", { id: "cm21", name: "Combiner 2x1", inputs: 1, lossDb: 3.8 }), "");
  assert.match(catalogueChangeProblem(plan, "inline", { id: "cm21", name: "Combiner 2x1", inputs: 1, lossDb: 3.8 }), /In 1/);
  const second = connect(base(), ep("bts2", "out1"), ep("com", "in2"), "k1");
  assert.match(catalogueChangeProblem(second, "inline", { id: "cm21", name: "Combiner 2x1", inputs: 1, lossDb: 3.8 }), /In 2/);
  // a BTS with radio unit cables cannot become another kind of part
  const ru = connect(base(), ep("bts1", "ru1-p1", "ru1"), ep("sp", "in"), "k1");
  assert.match(changeDasType(ru, "bts1", "splitter").problem, /radio unit ports/);
});

test("deleting equipment leaves no cable pointing at it", () => {
  let plan = connect(base(), ep("bts1", "ru1-p1", "ru1"), ep("sp", "in"), "k1");
  plan = connect(plan, ep("sp", "out1"), ep("a1", "ant"), "k2");
  const deleted = withoutLooseCables({ ...plan, sources: plan.sources.filter((s) => s.id !== "sp") });
  assert.deepEqual(deleted.cellular.cables, []);
  assert.deepEqual(networkIssues(deleted).filter((i) => i.level === "error"), []);
});

test("copy and paste give new equipment, radio unit and port ids and remap the cables", () => {
  let plan = connect(base(), ep("bts1", "ru2-p2", "ru2"), ep("sp", "in"), "k1");
  plan = connect(plan, ep("sp", "out1"), ep("a1", "ant"), "k2");
  const clip = copySelection(plan, [{ type: "source", id: "bts1" }, { type: "source", id: "sp" }, { type: "source", id: "a1" }]);
  let n = 0;
  const pasted = pasteClipboard(plan, clip, { floorId: "f1", dx: 1, dz: 1, makeId: () => `new${++n}` }).plan;
  const copy = pasted.sources.find((s) => s.dasType === "source" && s.floorId === "f1");
  assert.ok(copy && copy.id !== "bts1");
  assert.ok(copy.radioUnits.every((u) => !["ru1", "ru2"].includes(u.id)));
  assert.ok(copy.radioUnits.every((u) => u.ports.every((p) => p.id.startsWith(`${u.id}-p`))));
  const cable = pasted.cellular.cables.find((c) => c.from === copy.id);
  const unitCopy = copy.radioUnits[1];
  assert.deepEqual([cable.fromUnitId, cable.port], [unitCopy.id, `${unitCopy.id}-p2`]);
  assert.equal(cableEndpoints(pasted, cable).from.status, "explicit");
  assert.deepEqual(networkIssues(pasted).filter((i) => i.level === "error"), []);
  // the original is untouched
  assert.deepEqual(pasted.cellular.cables.find((c) => c.id === "k1"), plan.cellular.cables.find((c) => c.id === "k1"));
});

test("floor duplication copies radio units with new ids and remaps their cables", () => {
  let plan = connect(base(), ep("bts1", "ru1-p2", "ru1"), ep("sp", "in"), "k1");
  plan = connect(plan, ep("sp", "out1"), ep("a1", "ant"), "k2");
  let n = 0;
  const next = duplicateFloor(plan, "f0", { id: "f2", name: "Copy", elevation: 8 }, () => `d${++n}`);
  const copy = next.sources.find((s) => s.floorId === "f2" && s.dasType === "source" && s.radioUnits?.length);
  const cable = next.cellular.cables.find((c) => c.from === copy.id);
  assert.notEqual(copy.radioUnits[0].id, "ru1");
  assert.deepEqual([cable.fromUnitId, cable.port], [copy.radioUnits[0].id, `${copy.radioUnits[0].id}-p2`]);
  assert.deepEqual(networkIssues(next).filter((i) => i.level === "error"), []);
});

test("a radio unit port without a carrier stops prediction, link budget and report readiness", () => {
  const plan = connect(connect(base(), ep("bts1", "ru1-p1", "ru1"), ep("sp", "in"), "k1"), ep("sp", "out1"), ep("a1", "ant"), "k2");
  assert.ok(cellularRunProblems(plan, band.id).some((p) => /RF calculation unavailable/.test(p)));
  assert.ok(buildCellularRequest(plan, band.id).problems.some((p) => /no carrier is assigned/.test(p)));
  // lengths stay available, antenna power does not
  const budget = unavailableBudget(plan, band);
  assert.deepEqual(budget.antennas, {});
  assert.ok(Number.isFinite(budget.cables.k2.lengthM));
  assert.ok(budget.errors.length > 0);
  // a saved prediction whose stamp still matches is shown as unavailable, not ready
  const stamp = cellularStamp(plan, dasDesignInput(plan, band.id, null));
  const saved = { ...plan, savedResults: { cellular: { runs: { [band.id]: { jobId: "job-1", stamp } } } } };
  const option = reportCarrierOptions(saved).find((o) => o.carrier.id === band.id);
  assert.equal(option.ready, false);
  assert.equal(option.state, "unavailable");
  assert.match(option.status, /RF calculation unavailable/);
});

test("a legacy tree with explicit ports still predicts", () => {
  let plan = connect(base(), ep("bts2", "out1"), ep("sp", "in"), "k1");
  plan = connect(plan, ep("sp", "out1"), ep("a1", "ant"), "k2");
  assert.equal(rfReadiness(plan).ready, true);
  assert.deepEqual(buildCellularRequest(plan, band.id).problems, []);
  assert.ok(Number.isFinite(dasPowers(plan, band).antennas.a1.powerDbm));
});

test("the user can state a 2x1 combiner's insertion loss for every input: a user-defined model in the project", async () => {
  const { combinersMissingTransfer, withPerInputLoss } = await import("../src/infra/cellular/combinerTransfer.js");
  let plan = connect(base(), ep("bts1", "ru1-p1", "ru1"), ep("com", "in1"), "k1");
  plan = connect(plan, ep("bts2", "out1"), ep("com", "in2"), "k2");
  plan = connect(plan, ep("com", "out"), ep("a1", "ant"), "k3");
  const missing = combinersMissingTransfer(plan);
  assert.deepEqual(missing.map((m) => [m.partId, m.names]), [["cm21", ["COM-01"]]]);
  const fixed = withPerInputLoss(plan, "cm21");
  const model = fixed.cellular.catalogue.inline.cm21;
  assert.equal(model.transfer.provenance, "user-defined");
  assert.deepEqual(model.transfer.paths, [{ input: "in1", output: "out", loss: 3.8 }, { input: "in2", output: "out", loss: 3.8 }]);
  assert.ok(!rfReadiness(fixed).problems.some((p) => /no multi-input transfer data/.test(p)));
  assert.deepEqual(combinersMissingTransfer(fixed), []);
  // the built-in catalogue is untouched
  assert.ok(!rfReadiness(plan).problems.every((p) => !/no multi-input transfer data/.test(p)));
});

test("the network check offers the per-input loss as a Resolve option", async () => {
  const { issueFixes, applyIssueFix } = await import("../src/infra/cellular/issueFixes.js");
  let plan = connect(base(), ep("bts1", "ru1-p1", "ru1"), ep("com", "in1"), "k1");
  plan = connect(plan, ep("bts2", "out1"), ep("com", "in2"), "k2");
  const issue = issueFixes(plan).find((i) => i.kind === "combiner-inputs");
  assert.ok(issue && /COM-01/.test(issue.text));
  const r = applyIssueFix(plan, issue.id, "per-input");
  assert.equal(r.plan.cellular.catalogue.inline.cm21.transfer.provenance, "user-defined");
  assert.ok(!issueFixes(r.plan).some((i) => i.kind === "combiner-inputs"));
});
