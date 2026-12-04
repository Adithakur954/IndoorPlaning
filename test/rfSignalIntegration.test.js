// The port-aware RF engine on real plans: carrier mapping, radio unit power
// allocation, multi-operator combining across floors, prediction requests,
// saved-result freshness, legacy parity and refusals. Test equipment values
// (the combiner transfer matrix) are test inputs, not manufacturer data.
import test from "node:test";
import assert from "node:assert/strict";
import { initialPlan } from "../src/models/plan.js";
import { BAND_PRESETS, presetCarrierFields } from "../src/infra/cellular/bands.js";
import { cableLossAt, dasPowers, newCable, newDasPart } from "../src/infra/cellular/das.js";
import { buildConnection, patchPartPort, rfReadiness, withCable } from "../src/infra/cellular/physicalPorts.js";
import {
  addCarrierAssignment,
  allocateRadioUnitPower,
  assignmentIssues,
  patchCarrierAssignment,
  setAllocationPolicy,
  setAllocationShare,
  suggestCarriers,
} from "../src/infra/cellular/carrierMapping.js";
import { duplicateRadioUnit, patchRadioUnit, patchRadioUnitPort, setPortCount, withFreshRadioUnitIds } from "../src/infra/cellular/radioUnits.js";
import {
  carrierFeeds,
  cellularRunProblems,
  portAwareBudget,
  rfSignalContract,
  rfSignalFlow,
  usesPortAwareRf,
} from "../src/infra/cellular/rfSignals.js";
import { buildCellularRequest } from "../src/infra/cellular/request.js";
import { dasDesignInput } from "../src/infra/cellular/designInput.js";
import { nextAutoPrediction } from "../src/infra/cellular/autoPrediction.js";
import { cellularStamp, cellularStampMatches } from "../src/utils/savedResults.js";
import { RF_ENGINE } from "../src/infra/cellular/engine/signalFlow.js";
import { CMX, c18, c21, connect, ep, legacyPlan, multiOperator, setSource, setUnit } from "./helpers/rfPlans.js";

const TOL = 1e-6;
const near = (a, b, label = "") => assert.ok(Math.abs(a - b) <= TOL, `${label} expected ${b}, got ${a}`);
// ---------------------------------------------------------------- power allocation

test("Test F: 40 dBm total, equal over two RF outputs: 36.9897 dBm each, the linear sum is the total", () => {
  let unit = { id: "u", power: { value: 40, unit: "dBm", basis: "total" }, ports: [{ id: "u-p1", name: "P1" }, { id: "u-p2", name: "P2" }], portSeq: 2 };
  unit = setAllocationPolicy(addCarrierAssignment(unit, "c", ["u-p1", "u-p2"]), "equal");
  const r = allocateRadioUnitPower(unit);
  assert.deepEqual(r.pairs.map((p) => p.status), ["ok", "ok"]);
  r.pairs.forEach((p) => near(p.allocatedDbm, 36.98970004336019));
  near(10 * Math.log10(r.totalAllocatedW * 1000), 40);
  assert.equal(r.issues.length, 0);
});

test("power bases: total needs a policy; per-port and per-carrier are not divided again", () => {
  const two = (basis) => addCarrierAssignment({ id: "u", power: { value: 43, unit: "dBm", basis }, ports: [{ id: "u-p1" }, { id: "u-p2" }], portSeq: 2 }, "c", ["u-p1", "u-p2"]);
  // total without a policy: unevaluated, never the full power on each port
  const total = allocateRadioUnitPower(two("total"));
  assert.deepEqual(total.pairs.map((p) => [p.status, p.allocatedDbm]), [["unevaluated", null], ["unevaluated", null]]);
  assert.match(total.issues[0].text, /choose how the power is allocated/);
  // per port: each port's power for its single carrier
  allocateRadioUnitPower(two("port")).pairs.forEach((p) => near(p.allocatedDbm, 43));
  // per carrier: the carrier power on each port
  allocateRadioUnitPower(two("carrier")).pairs.forEach((p) => near(p.allocatedDbm, 43));
  // two carriers sharing one port with a per-port power need a policy
  let shared = addCarrierAssignment(addCarrierAssignment({ id: "s", power: { value: 20, unit: "W", basis: "port" }, ports: [{ id: "s-p1" }], portSeq: 1 }, "a", ["s-p1"]), "b", ["s-p1"]);
  assert.ok(allocateRadioUnitPower(shared).pairs.every((p) => p.status === "unevaluated"));
  shared = setAllocationPolicy(shared, "equal");
  allocateRadioUnitPower(shared).pairs.forEach((p) => near(p.allocatedDbm, 10 * Math.log10(10_000)));
});

test("percentage and explicit allocations are validated in linear units", () => {
  let unit = addCarrierAssignment(addCarrierAssignment({ id: "u", power: { value: 40, unit: "dBm", basis: "total" }, ports: [{ id: "u-p1" }], portSeq: 1 }, "a", ["u-p1"]), "b", ["u-p1"]);
  unit = setAllocationPolicy(unit, "percent");
  unit = setAllocationShare(setAllocationShare(unit, "u-a1", "u-p1", 75), "u-a2", "u-p1", 25);
  const pct = allocateRadioUnitPower(unit);
  near(pct.pairs[0].allocatedDbm, 10 * Math.log10(7500));
  near(pct.pairs[1].allocatedDbm, 10 * Math.log10(2500));
  // over 100 %: refused
  assert.ok(allocateRadioUnitPower(setAllocationShare(unit, "u-a2", "u-p1", 40)).pairs.every((p) => p.status === "invalid"));
  // explicit: 37 + 37 dBm = 40.01 dBm > 40 dBm: refused (dBm are never added directly)
  let ex = setAllocationPolicy(unit, "explicit");
  ex = setAllocationShare(setAllocationShare(ex, "u-a1", "u-p1", 37), "u-a2", "u-p1", 37);
  assert.ok(allocateRadioUnitPower(ex).pairs.every((p) => p.status === "invalid"));
  ex = setAllocationShare(ex, "u-a2", "u-p1", 36.9);
  assert.ok(allocateRadioUnitPower(ex).pairs.every((p) => p.status === "ok"));
  // a missing share leaves that pair unevaluated
  assert.equal(allocateRadioUnitPower(setAllocationShare(ex, "u-a2", "u-p1", "")).pairs[1].status, "unevaluated");
});

test("port ratings, missing power, disabled units and disabled assignments", () => {
  const unit = addCarrierAssignment({ id: "u", power: { value: 43, unit: "dBm", basis: "port" }, ports: [{ id: "u-p1", maxPowerW: 10 }], portSeq: 1 }, "c", ["u-p1"]);
  const rated = allocateRadioUnitPower(unit, { portRatings: new Map([["u-p1", 10]]) });
  assert.equal(rated.pairs[0].status, "invalid");
  assert.match(rated.issues[0].text, /above its 10 W rating/);
  assert.equal(allocateRadioUnitPower({ ...unit, power: { value: "", unit: "dBm", basis: "port" } }).pairs[0].status, "unevaluated");
  assert.equal(allocateRadioUnitPower({ ...unit, enabled: false }).pairs[0].status, "inactive");
  assert.equal(allocateRadioUnitPower(patchCarrierAssignment(unit, "u-a1", { enabled: false })).pairs[0].status, "inactive");
});

// ---------------------------------------------------------------- carrier mapping

test("carrier suggestions never merge operators and never pick an ambiguous match", () => {
  const carriers = [c18, c21, { ...c18, id: "c18b", name: "second 1800" }];
  const ru = { id: "u", operator: "Airtel", technology: "LTE", band: "B3", freqMHz: 1842.5, ports: [] };
  const s = suggestCarriers(ru, carriers);
  assert.ok(!s.candidates.some((c) => c.carrierId === "c21"), "VI carrier offered to an Airtel radio unit");
  assert.equal(s.suggested, null);
  assert.equal(s.ambiguous, true);
  assert.equal(suggestCarriers(ru, [c18, c21]).suggested, "c18");
  // a mapping across operators is an error; a frequency outside the port is an error
  const wrong = assignmentIssues({}, { ...ru, ports: [{ id: "u-p1" }] }, { id: "u-a1", carrierId: "c21", portIds: ["u-p1"] },
    { carriers: [c18, c21], sectors: [{ id: "sector-1" }], portRanges: new Map([["u-p1", { fromMHz: 1805, toMHz: 1880 }]]) });
  assert.ok(wrong.some((i) => i.level === "error" && /operators are never merged/.test(i.text)));
  assert.ok(wrong.some((i) => i.level === "error" && /outside port/.test(i.text)));
});

// ---------------------------------------------------------------- multi-operator network

test("multi-operator network: identities, per-carrier powers and complete loss chains", () => {
  const plan = multiOperator();
  assert.equal(usesPortAwareRf(plan), true);
  assert.deepEqual(rfReadiness(plan).problems, []);
  const flow = rfSignalFlow(plan);
  // both carriers share the combiner output and the riser feeders, kept apart
  const k3 = flow.cables.k3.signals;
  assert.deepEqual(Object.keys(k3).sort(), ["ruA-a1@ruA-p1", "ruB-a1@ruB-p1"]);
  near(k3["ruA-a1@ruA-p1"].inputDbm, 36.98970004336019 - 3.8 - flow.cables.k1.signals["ruA-a1@ruA-p1"].totalDb, "1800 after combiner");
  near(k3["ruB-a1@ruB-p1"].inputDbm, 43.01029995663981 - 4 - flow.cables.k2.signals["ruB-a1@ruB-p1"].totalDb, "2100 after combiner");
  // composite on the shared feeder is the linear sum, not a dBm sum
  near(flow.cables.k3.compositeInDbm, 10 * Math.log10(10 ** (k3["ruA-a1@ruA-p1"].inputDbm / 10) + 10 ** (k3["ruB-a1@ruB-p1"].inputDbm / 10)));
  for (const carrier of [c18, c21]) {
    const feeds = carrierFeeds(plan, carrier.id);
    assert.deepEqual(feeds.problems, [], carrier.id);
    for (const [id, feed] of Object.entries(feeds.antennas)) {
      // reconcile: source - every step = antenna input; EIRP = input + gain
      const losses = feed.steps.reduce((sum, s) => sum + s.lossDb, 0);
      near(feed.sourcePowerDbm - losses, feed.powerDbm, `${carrier.id} ${id}`);
      near(feed.eirpDbm, feed.powerDbm + feed.gainDbi, `${carrier.id} ${id} EIRP`);
      // the cable loss at the carrier frequency is the one the inspector shows
      for (const s of feed.steps.filter((x) => x.kind === "cable"))
        near(s.lossDb, cableLossAt(plan, plan.cellular.cables.find((c) => c.id === s.edgeId), carrier.freqMHz).cableDb, `${s.edgeId}`);
      assert.equal(feed.sourceId, carrier.id === "c18" ? "btsA" : "btsB");
    }
  }
  // the riser floor transition adds no loss; the splitter adds its datasheet total only
  const a1 = carrierFeeds(plan, "c18").antennas.a1;
  assert.deepEqual(a1.steps.filter((s) => s.kind === "riser").map((s) => s.lossDb), [0, 0]);
  assert.deepEqual(a1.steps.filter((s) => s.kind === "splitter").map((s) => s.lossDb), [3.4]);
  // A3 hangs off Airtel P2 only: it emits 1800 and not 2100
  assert.ok(carrierFeeds(plan, "c18").antennas.a3);
  assert.equal(carrierFeeds(plan, "c21").antennas.a3, undefined);
  assert.equal(carrierFeeds(plan, "c21").emitting.has("a3"), false);
});

test("prediction requests carry only the antennas emitting the carrier, with their evaluated power", () => {
  const plan = multiOperator();
  const r18 = buildCellularRequest(plan, "c18");
  assert.deepEqual(r18.problems, []);
  const r21 = buildCellularRequest(plan, "c21");
  assert.deepEqual(r21.problems, []);
  const powers = (r) => Object.fromEntries(r.request.antennas.map((a) => [a.id, a.powerDbm]));
  assert.deepEqual(Object.keys(powers(r18)).sort(), ["a1", "a2", "a3", "a4"]);
  // A3 is cabled but gets no 2100 signal: left out, never given its typed power
  assert.deepEqual(Object.keys(powers(r21)).sort(), ["a1", "a2", "a4"]);
  for (const [carrier, r] of [["c18", r18], ["c21", r21]]) {
    const feeds = carrierFeeds(plan, carrier).antennas;
    for (const [id, p] of Object.entries(powers(r))) {
      if (id === "a4") assert.equal(p, 12); // standalone: its own typed power
      else assert.ok(Math.abs(p - feeds[id].powerDbm) < 1e-3, `${carrier} ${id}`);
    }
  }
  // the worker gets the same contract for this carrier only
  const input = dasDesignInput(plan, "c21", null);
  assert.equal(input.rfSignalNetwork.contract, "rf-signal-flow");
  assert.deepEqual(input.rfSignalNetwork.carriers.map((c) => c.id), ["c21"]);
  assert.ok(input.rfSignalNetwork.sources.every((s) => s.carrierId === "c21"));
});

test("an invalid configuration of one carrier does not block the other", () => {
  // VI's radio unit loses its power: 2100 is unevaluated, 1800 still predicts
  const plan = setUnit(multiOperator(), "btsB", "ruB", (u) => ({ ...u, power: { ...u.power, value: "" } }));
  assert.deepEqual(cellularRunProblems(plan, "c18"), []);
  const problems = cellularRunProblems(plan, "c21");
  assert.ok(problems.some((p) => /output power/.test(p)), problems.join("\n"));
  assert.ok(problems.some((p) => /typed antenna power is not used/.test(p)));
  assert.ok(buildCellularRequest(plan, "c21").problems.length > 0);
  // no RU-driven antenna falls back to a manual or default power
  assert.equal(dasPowers(plan, c21).antennas.a1, undefined);
});

test("disabled radio unit ports and units stop their signals only", () => {
  const off = setSource(multiOperator(), "btsA", (s) => patchRadioUnitPort(s, "ruA", "ruA-p2", { enabled: false }));
  const feeds = carrierFeeds(off, "c18");
  assert.equal(feeds.antennas.a3, undefined);
  assert.ok(feeds.antennas.a1);
  // a disabled port leaves the equal split to the enabled port: 40 dBm on P1
  near(rfSignalFlow(off).cables.k1.signals["ruA-a1@ruA-p1"].inputDbm, 40);
  const unitOff = setUnit(multiOperator(), "btsB", "ruB", (u) => ({ ...u, enabled: false }));
  assert.equal(carrierFeeds(unitOff, "c21").antennas.a1, undefined);
  assert.ok(carrierFeeds(unitOff, "c18").antennas.a1);
});

test("refusals: no multi-input data, same cell from two radio units, multi-port antennas, out-of-band", () => {
  // the built-in cm21 has only a generic loss: two fed inputs are refused for the whole network
  const generic = setSource(multiOperator(), "com", (s) => ({ ...s, partId: "cm21" }));
  assert.ok(rfReadiness(generic).problems.some((p) => /no multi-input transfer data/.test(p)));
  // two radio units send the same 1800 cell into one antenna: refused unless stated incoherent
  let same = multiOperator();
  same = setUnit(same, "btsB", "ruB", (u) => ({ ...u, operator: "Airtel", band: "B3", freqMHz: 1842.5,
    carrierAssignments: u.carrierAssignments.map((a) => ({ ...a, carrierId: "c18" })) }));
  same = { ...same, cellular: { ...same.cellular, catalogue: { inline: { cmx: { ...CMX, transfer: { ...CMX.transfer, paths: [CMX.transfer.paths[0], { ...CMX.transfer.paths[0], input: "in2" }] } } } } } };
  assert.ok(cellularRunProblems(same, "c18").some((p) => /phase relation is unknown/.test(p)));
  const stated = ["btsA", "btsB"].reduce((p, bts) => setSource(p, bts, (s) => ({ ...s, radioUnits: s.radioUnits.map((u) => ({ ...u,
    carrierAssignments: u.carrierAssignments.map((a) => ({ ...a, sameCellCombining: "incoherent" })) })) })), same);
  const feeds = carrierFeeds(stated, "c18");
  assert.deepEqual(feeds.problems, []);
  assert.equal(feeds.antennas.a1.combined.length, 2);
  near(feeds.antennas.a1.powerDbm, 10 * Math.log10(feeds.antennas.a1.combined.reduce((s, x) => s + 10 ** (x.powerDbm / 10), 0)));
  assert.ok(feeds.assumptions.some((a) => /incoherent power/.test(a)));
  // a carrier on two ports of one antenna: MIMO prediction is not claimed
  let mimo = setSource(multiOperator(), "a3", (s) => ({ ...s, rfPorts: 2 }));
  mimo = { ...mimo, cellular: { ...mimo.cellular, cables: mimo.cellular.cables.filter((c) => c.id !== "k7") } };
  mimo = connect(mimo, ep("sp", "out2"), ep("a3", "ant2"), "k9");
  assert.ok(cellularRunProblems(mimo, "c18").some((p) => /2 RF ports/.test(p)));
  // a 3500 carrier on the 1800 input of the combiner is blocked there
  const nr = { ...multiOperator() };
  nr.cellular = { ...nr.cellular, carriers: [{ ...c18, freqMHz: 1842.5 }, { ...c21, freqMHz: 3500, band: "" }] };
  assert.ok(cellularRunProblems(nr, "c21").some((p) => /outside|passband/.test(p)));
});

// ---------------------------------------------------------------- freshness

test("saved results: RF changes make them stale, documentation does not", () => {
  const plan = multiOperator();
  const stamp = (p, id = "c18") => cellularStamp(p, dasDesignInput(p, id, null));
  const base = stamp(plan);
  const stale = (p, label, id = "c18") => assert.equal(cellularStampMatches(stamp(plan, id), stamp(p, id)), false, `${label} should invalidate`);
  const fresh = (p, label, id = "c18") => assert.equal(cellularStampMatches(stamp(plan, id), stamp(p, id)), true, `${label} should not invalidate`);
  stale(setUnit(plan, "btsA", "ruA", (u) => ({ ...u, power: { ...u.power, value: 41 } })), "radio unit power");
  stale(setUnit(plan, "btsA", "ruA", (u) => setAllocationShare(setAllocationPolicy(u, "percent"), "ruA-a1", "ruA-p1", 50)), "allocation policy");
  stale(setUnit(plan, "btsA", "ruA", (u) => patchCarrierAssignment(u, "ruA-a1", { portIds: ["ruA-p1"] })), "signal assignment");
  stale(setUnit(plan, "btsA", "ruA", (u) => patchCarrierAssignment(u, "ruA-a1", { enabled: false })), "disabled assignment");
  stale(setUnit(plan, "btsA", "ruA", (u) => ({ ...u, enabled: false })), "disabled radio unit");
  stale({ ...plan, cellular: { ...plan.cellular, carriers: [{ ...c18, freqMHz: 1850 }, c21] } }, "carrier frequency");
  stale({ ...plan, cellular: { ...plan.cellular, catalogue: { inline: { cmx: { ...CMX, transfer: { ...CMX.transfer, paths: [{ ...CMX.transfer.paths[0], loss: 3.9 }, CMX.transfer.paths[1]] } } } } } }, "transfer loss");
  stale({ ...plan, cellular: { ...plan.cellular, cables: plan.cellular.cables.map((c) => (c.id === "k6" ? { ...c, extraM: 3 } : c)) } }, "cable length");
  stale({ ...plan, cellular: { ...plan.cellular, cables: plan.cellular.cables.map((c) => (c.id === "k6" ? { ...c, extraLossDb: 0.5 } : c)) } }, "explicit additional loss");
  stale(setSource(plan, "a1", (s) => ({ ...s, antennaModelId: "builtin-panel-siso" })), "antenna model");
  // documentation only
  fresh(setUnit(plan, "btsA", "ruA", (u) => ({ ...u, name: "Renamed RU", description: "rack 3", installNotes: "new", equipmentId: "EQ-9", manufacturer: "X", model: "Y" })), "radio unit labels");
  fresh(setSource(plan, "btsA", (s) => patchRadioUnitPort(s, "ruA", "ruA-p1", { name: "Port one", description: "front" })), "port names");
  fresh(setSource(plan, "com", (s) => ({ ...s, name: "Combiner renamed" })), "equipment name");
  fresh(setSource(plan, "sp", (s) => patchPartPort(s, "out1", { name: "Left", description: "to the office" })), "part port name");
  fresh({ ...plan, cellular: { ...plan.cellular, settings: { mapStyle: "bands" } } }, "UI preference");
  // the other carrier's power does not touch this carrier's result
  fresh(setUnit(plan, "btsB", "ruB", (u) => ({ ...u, power: { ...u.power, value: 10 } })), "another carrier's radio unit power");
  // the engine version is part of the request
  assert.equal(dasDesignInput(plan, "c18", null).rfSignalNetwork.engineVersion, RF_ENGINE.version);
  assert.ok(base.includes(RF_ENGINE.version));
});

test("automatic prediction tries each design state once (no loop after an edit)", () => {
  const plan = multiOperator();
  const saved = { ...plan, savedResults: { cellular: { runs: { c18: { jobId: "j1", stamp: "old" } } } } };
  const tried = new Map();
  const next = nextAutoPrediction(saved, "c18", tried);
  assert.equal(next.carrierId, "c18");
  tried.set(next.carrierId, next.stamp);
  assert.equal(nextAutoPrediction(saved, "c18", tried), null);
});

// ---------------------------------------------------------------- legacy parity

test("legacy parity: the port-aware engine reproduces the legacy tree engine exactly", () => {
  const plan = legacyPlan();
  assert.equal(usesPortAwareRf(plan), false);
  for (const carrier of [c18, c21]) {
    const legacy = dasPowers(plan, carrier);
    assert.deepEqual(legacy.errors, []);
    const flow = rfSignalFlow(plan, { carrierIds: [carrier.id] });
    const ids = Object.keys(legacy.antennas).sort();
    assert.deepEqual(ids, ["a1", "a2", "a4", "a5"]);
    for (const id of ids) {
      const entries = Object.values(flow.antennas[id].ports).flat();
      assert.equal(entries.length, 1);
      near(entries[0].inputDbm, legacy.antennas[id].powerDbm, `${carrier.id} ${id}`);
      near(entries[0].pathLossDb, legacy.antennas[id].pathLossDb, `${carrier.id} ${id} path loss`);
    }
  }
  // a legacy network keeps its legacy request: no contract, so saved results stay current
  assert.equal(dasDesignInput(plan, "c18", null).rfSignalNetwork, undefined);
  // and it is evaluated as it always was
  assert.equal(portAwareBudget(plan, c18).portAware, true);
});

// ---------------------------------------------------------------- copying

test("copy, floor duplication and port removal keep carrier assignments consistent", () => {
  const plan = multiOperator();
  const bts = plan.sources.find((s) => s.id === "btsA");
  let n = 0;
  const { part } = withFreshRadioUnitIds(bts, () => `new${++n}`);
  const unit = part.radioUnits[0];
  assert.equal(unit.carrierAssignments[0].id, `${unit.id}-a1`);
  assert.deepEqual(unit.carrierAssignments[0].portIds, [`${unit.id}-p1`, `${unit.id}-p2`]);
  const dup = duplicateRadioUnit(bts, "ruA", "ruC").radioUnits.find((u) => u.id === "ruC");
  assert.deepEqual(dup.carrierAssignments[0].portIds, ["ruC-p1", "ruC-p2"]);
  assert.equal(dup.powerAllocation.policy, "equal");
  // removing a port removes it from the assignments and shares
  const shared = patchRadioUnit(bts, "ruA", setAllocationShare(bts.radioUnits[0], "ruA-a1", "ruA-p2", 30));
  const fewer = setPortCount(shared, "ruA", 1).radioUnits[0];
  assert.deepEqual(fewer.carrierAssignments[0].portIds, ["ruA-p1"]);
  assert.deepEqual(Object.keys(fewer.powerAllocation.shares), []);
});

test("the contract carries ids and RF values only, never names or notes", () => {
  const plan = setUnit(multiOperator(), "btsA", "ruA", (u) => ({ ...u, name: "SECRET-NAME", description: "SECRET-NOTE" }));
  const text = JSON.stringify(rfSignalContract(plan).input);
  assert.ok(!text.includes("SECRET"));
  assert.ok(!text.includes("BTS-A"));
});

test("Design Plan RF inspection: filters by operator, carrier, BTS and radio unit; labels per carrier", async () => {
  const { rfSignalFlow } = await import("../src/infra/cellular/rfSignals.js");
  const { rfFilterOptions, rfHighlight, cableSignalRows, cableLabelText, componentSignalRows } = await import("../src/infra/cellular/rfInspection.js");
  const plan = multiOperator();
  const flow = rfSignalFlow(plan);
  const values = rfFilterOptions(plan, flow).map((o) => o.value);
  for (const v of ["operator:Airtel", "operator:VI", "carrier:c18", "carrier:c21", "bts:btsA", "bts:btsB", "ru:ruA", "ru:ruB"]) assert.ok(values.includes(v), v);
  const all = rfHighlight(flow, "all");
  assert.deepEqual([...all.cableIds].sort(), ["k1", "k2", "k3", "k4", "k5", "k6", "k7", "k8"]);
  const vi = rfHighlight(flow, "operator:VI");
  assert.deepEqual([...vi.cableIds].sort(), ["k2", "k3", "k4", "k5", "k6", "k7"]);
  assert.ok(!vi.componentIds.has("a3") && !vi.componentIds.has("btsA") && vi.componentIds.has("a1"));
  assert.deepEqual(rfHighlight(flow, "ru:ruA").cableIds, rfHighlight(flow, "carrier:c18").cableIds);
  // a shared cable carries both carriers, each at its own loss
  const rows = cableSignalRows(plan, flow, "k3", "all");
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].lossDb, rows[1].lossDb);
  assert.match(cableLabelText(rows), /^Airtel 1843 \d+\.\d · VI 2140 \d+\.\d$/);
  assert.equal(cableSignalRows(plan, flow, "k3", "carrier:c21").length, 1);
  const a1 = componentSignalRows(plan, flow, "a1", "all");
  assert.equal(a1.kind, "antenna");
  const eirp = a1.ports[0].rows.map((r) => r.eirpDbm - r.inputDbm - r.gainDbi);
  eirp.forEach((d) => assert.ok(Math.abs(d) < 1e-9));
  const com = componentSignalRows(plan, flow, "com", "operator:Airtel");
  assert.ok(com.ports.every((p) => p.rows.every((r) => /Airtel/.test(r.label))));
  assert.ok(com.compositeInDbm > com.compositeOutDbm);
});
