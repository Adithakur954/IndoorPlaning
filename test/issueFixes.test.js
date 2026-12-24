import test from "node:test";
import assert from "node:assert/strict";
import { applyIssueFix, issueFixes, matingConnector } from "../src/infra/cellular/issueFixes.js";
import { networkIssues, rfReadiness } from "../src/infra/cellular/physicalPorts.js";
import { primaryChannel, riserPortId } from "../src/infra/cellular/physicalShafts.js";
import { rfSignalFlow } from "../src/infra/cellular/rfSignals.js";
import { dasFloorBoq } from "../src/infra/cellular/optimizer.js";
import { newDasPart } from "../src/infra/cellular/das.js";
import { antenna, connect, ep, multiOperator, setSource } from "./helpers/rfPlans.js";

const deepFreeze = (o) => {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    Object.values(o).forEach(deepFreeze);
  }
  return o;
};

// Like a real project: the riser on the ground floor has two feeders. Feeder 1
// feeds a coupler on the ground floor; Feeder 2 goes up to the first floor,
// but nothing is connected to Feeder 2's input.
function twoFeeders() {
  let plan = multiOperator();
  const ch2 = { id: "ch2", sequence: 2, name: "Feeder 2", enabled: true };
  plan = setSource(plan, "r0", (s) => ({ ...s, riserChannels: [{ ...primaryChannel("r0"), name: "Feeder 1" }, ch2] }));
  plan = { ...plan, cellular: { ...plan.cellular, cables: plan.cellular.cables.filter((c) => c.id !== "k4") } };
  plan = { ...plan, sources: [...plan.sources, { ...newDasPart(plan, "coupler", "f0", { x: 28, z: 10 }, "cp", { partId: "c10" }), name: "CP-01" }] };
  plan = connect(plan, ep("r0", "out"), ep("cp", "in"), "k4a");
  plan = connect(plan, ep("r0", riserPortId(ch2, "out")), ep("r1", "in"), "k4b");
  return plan;
}

test("mating connector: same family, other gender", () => {
  assert.equal(matingConnector("N female"), "N male");
  assert.equal(matingConnector("4.3-10 female"), "4.3-10 male");
  assert.equal(matingConnector("7/16 DIN male"), "7/16 DIN female");
});

test("a feeder whose input has no cable is found, with the free powered outputs of its floor as options", () => {
  const plan = deepFreeze(twoFeeders());
  const issue = issueFixes(plan).find((i) => i.kind === "no-input");
  assert.ok(issue, "the empty feeder input is reported");
  assert.match(issue.text, /R-0 Feeder 2: its output feeds R-1 \(First\), but nothing is connected to its input/);
  // shown on the floor it feeds too
  assert.ok(issueFixes(plan, { floorId: "f1" }).some((i) => i.id === issue.id));
  assert.ok(issue.options.length >= 2);
  assert.match(issue.options[0].label, /^Connect CP-01 (Through|Tap) \([\d.]+ dBm\) → R-0 Feeder 2/);
  // strongest first
  const dbm = issue.options.map((o) => o.dbm);
  assert.deepEqual(dbm, [...dbm].sort((a, b) => b - a));
  // the splitter upstairs has no signal before the fix
  const before = rfSignalFlow(plan).ports["sp|out1"]?.compositeDbm;
  assert.ok(!Number.isFinite(before));

  const fixed = applyIssueFix(plan, issue.id, issue.options[0].id);
  assert.equal(fixed.problem, undefined);
  assert.equal(rfReadiness(fixed.plan).ready, true);
  assert.ok(Number.isFinite(rfSignalFlow(fixed.plan).ports["sp|out1"]?.compositeDbm), "signal now reaches the first floor");
  assert.equal(issueFixes(fixed.plan).filter((i) => i.kind === "no-input").length, 0);
  // the original plan is untouched (undo restores it)
  assert.ok(!plan.cellular.cables.some((c) => c.to === "r0" && c.toPort === riserPortId({ id: "ch2" }, "in")));
});

test("with no free powered output the problem is shown with what to do, no option", () => {
  let plan = twoFeeders();
  // both coupler outputs taken, and the other ground-floor outputs too
  plan = { ...plan, sources: [...plan.sources, antenna("a5", "f0", 25, 5)] };
  plan = connect(plan, ep("cp", "through"), ep("a4", "ant"), "x1");
  plan = connect(plan, ep("cp", "tap"), ep("a5", "ant"), "x2");
  const issue = issueFixes(plan).find((i) => i.kind === "no-input");
  assert.ok(issue.options.every((o) => !/CP-01/.test(o.label)), "used outputs are never offered");
  if (!issue.options.length) assert.match(issue.hint, /Insert a splitter or coupler/);
});

test("connector mismatch: matching cable ends or an adaptor, chosen by the user", () => {
  let plan = multiOperator();
  plan = setSource(plan, "com", (s) => ({ ...s, portSettings: { out: { connector: "4.3-10 female" } } }));
  plan = setSource(plan, "r0", (s) => ({ ...s, portSettings: { in: { connector: "N female" } } }));
  deepFreeze(plan);
  assert.ok(networkIssues(plan).some((i) => /Connectors differ/.test(i.text)));
  const issue = issueFixes(plan).find((i) => i.kind === "connector");
  assert.equal(issue.cableId, "k3");
  assert.deepEqual(issue.options.map((o) => o.id), ["cable-ends", "adaptor-to", "adaptor-from"]);
  assert.match(issue.options[1].label, /Add a 4\.3-10 → N adaptor at R-0/);

  const ends = applyIssueFix(plan, issue.id, "cable-ends").plan;
  const k3 = ends.cellular.cables.find((c) => c.id === "k3");
  assert.equal(k3.fromConnector, "4.3-10 male");
  assert.equal(k3.toConnector, "N male");
  assert.equal(k3.connectors, 2);
  assert.ok(!networkIssues(ends).some((i) => i.cableId === "k3" && i.level === "warning"));

  const adaptor = applyIssueFix(plan, issue.id, "adaptor-to").plan;
  const a3 = adaptor.cellular.cables.find((c) => c.id === "k3");
  assert.equal(a3.adaptorAt, "to");
  assert.equal(a3.connectors, 3, "the adaptor is one more connector: its loss and its line in the parts list");
  assert.ok(!networkIssues(adaptor).some((i) => i.cableId === "k3" && i.level === "warning"));
  const count = (p) => dasFloorBoq(p, null).filter((l) => l.group === "connectors").reduce((s, l) => s + l.qty, 0);
  assert.equal(count(adaptor), count(plan) + 1);
  assert.equal(issueFixes(adaptor).filter((i) => i.kind === "connector").length, 0);
});

test("light walls: warned per floor, set to a chosen material, or confirmed once", () => {
  let plan = multiOperator();
  plan = { ...plan, rooms: plan.rooms.map((r) => ({ ...r, material: "drywall" })) };
  deepFreeze(plan);
  const issue = issueFixes(plan, { floorId: "f0" }).find((i) => i.kind === "light-walls");
  assert.match(issue.text, /Every wall on Ground is drywall/);
  assert.deepEqual(issue.options.map((o) => o.id), ["set:brick", "set:concrete", "confirm"]);
  // not shown for the whole project without a floor
  assert.equal(issueFixes(plan).filter((i) => i.kind === "light-walls").length, 0);

  const brick = applyIssueFix(plan, issue.id, "set:brick").plan;
  assert.equal(brick.rooms.find((r) => r.id === "r0").material, "brick");
  assert.equal(brick.rooms.find((r) => r.id === "r1").material, "drywall", "other floors unchanged");
  assert.equal(issueFixes(brick, { floorId: "f0", kinds: ["light-walls"] }).length, 0);

  const kept = applyIssueFix(plan, issue.id, "confirm").plan;
  assert.equal(issueFixes(kept, { floorId: "f0", kinds: ["light-walls"] }).length, 0);
  assert.equal(issueFixes(kept, { floorId: "f1", kinds: ["light-walls"] }).length, 1);
  // concrete walls: nothing to warn about
  assert.equal(issueFixes(multiOperator(), { floorId: "f0", kinds: ["light-walls"] }).length, 0);
});

test("an issue already resolved says so instead of changing anything", () => {
  const plan = twoFeeders();
  const issue = issueFixes(plan).find((i) => i.kind === "no-input");
  const once = applyIssueFix(plan, issue.id, issue.options[0].id).plan;
  assert.match(applyIssueFix(once, issue.id, issue.options[0].id).problem, /already resolved/);
});

// One band through a 2x1 combiner with one input used, then two long 1/2" drops.
function oneInputCombiner() {
  let plan = multiOperator();
  plan = { ...plan, cellular: { ...plan.cellular, cables: [] }, sources: plan.sources.filter((s) => ["btsA", "com", "a3", "a4"].includes(s.id)) };
  plan = setSource(plan, "a3", (s) => ({ ...s, x: 40, z: 15 }));
  plan = setSource(plan, "a4", (s) => ({ ...s, x: 40, z: 3 }));
  plan = { ...plan, sources: [...plan.sources, { ...newDasPart(plan, "splitter", "f0", { x: 6, z: 8 }, "sp0", { partId: "s2" }), name: "SP-0" }] };
  plan = connect(plan, ep("btsA", "ruA-p1", "ruA"), ep("com", "in1"), "j1");
  plan = connect(plan, ep("com", "out"), ep("sp0", "in"), "j2");
  plan = connect(plan, ep("sp0", "out1"), ep("a3", "ant"), "j3");
  plan = connect(plan, ep("sp0", "out2"), ep("a4", "ant"), "j4");
  return plan;
}

test("savings are optional improvements, not faults, each with options", async () => {
  const { diagnoseFloor } = await import("../src/infra/cellular/dasDiagnosis.js");
  const { IMPROVEMENT_KINDS } = await import("../src/infra/cellular/issueFixes.js");
  const plan = deepFreeze(oneInputCombiner());
  const d = diagnoseFloor(plan, "f0", { minEirpDbm: 0 });
  const improve = d.causes.filter((c) => c.level === "improve");
  assert.ok(improve.some((c) => c.kind === "unused-combiner"), "the unused combiner is a saving");
  assert.ok(!d.causes.some((c) => c.kind && c.level !== "improve"));
  const list = issueFixes(plan, { floorId: "f0", kinds: IMPROVEMENT_KINDS });
  const cb = list.find((i) => i.kind === "unused-combiner");
  assert.deepEqual(cb.options.map((o) => o.id), ["bypass", "keep"]);
  // not among the problems
  assert.ok(!issueFixes(plan, { floorId: "f0" }).some((i) => i.level === "improve"));

  // take it out: the BTS feeds the splitter straight, with more power, no error
  const before = rfSignalFlow(plan).ports["sp0|in"].compositeDbm;
  const r = applyIssueFix(plan, cb.id, "bypass");
  assert.equal(r.problem, undefined);
  assert.ok(!r.plan.sources.some((s) => s.id === "com"));
  const joined = r.plan.cellular.cables.find((c) => c.to === "sp0");
  assert.equal(joined.from, "btsA");
  assert.equal(joined.connectors, 4, "both cables' end connectors stay, joined by a barrel");
  assert.equal(rfReadiness(r.plan).ready, true);
  assert.ok(rfSignalFlow(r.plan).ports["sp0|in"].compositeDbm > before + 1);
  // keep it: the note goes for this combiner
  const kept = applyIssueFix(plan, cb.id, "keep").plan;
  assert.ok(!issueFixes(kept, { floorId: "f0", kinds: IMPROVEMENT_KINDS }).some((i) => i.kind === "unused-combiner"));
});

test("a long thin cable can be changed to the thick feeder, or kept", async () => {
  const { IMPROVEMENT_KINDS } = await import("../src/infra/cellular/issueFixes.js");
  const plan = deepFreeze(oneInputCombiner());
  const thin = issueFixes(plan, { floorId: "f0", kinds: IMPROVEMENT_KINDS }).filter((i) => i.kind === "thin-cable");
  assert.ok(thin.length >= 1, "a 35 m 1/2\" drop is worth a thicker cable");
  const one = thin[0];
  const up = applyIssueFix(plan, one.id, "upsize").plan;
  const cable = up.cellular.cables.find((c) => c.id === one.cableId);
  assert.match(cable.cableId, /7\/8/);
  assert.ok(!issueFixes(up, { floorId: "f0", kinds: IMPROVEMENT_KINDS }).some((i) => i.id === one.id));
  const kept = applyIssueFix(plan, one.id, "keep").plan;
  assert.ok(!issueFixes(kept, { floorId: "f0", kinds: IMPROVEMENT_KINDS }).some((i) => i.id === one.id));
});
