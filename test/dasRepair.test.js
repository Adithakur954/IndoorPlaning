import test from "node:test";
import assert from "node:assert/strict";
import { EIRP_CHANGE_KINDS } from "../src/infra/cellular/eirpOptimizer.js";
import { applyRepair, changeWork, repairFloor, repairFloors, repairOptions, routeChange, terminations, topologyChanges } from "../src/infra/cellular/dasRepair.js";
import { eirpRows } from "../src/infra/cellular/eirpOptimizer.js";
import { networkIssues, rfReadiness } from "../src/infra/cellular/physicalPorts.js";
import { rfReady } from "../src/infra/cellular/rfEngine.js";

// a floor fed by a chain of 2-way splitters (the last antennas starve), and a
// splitter with only one output in use in front of the chain
const chainPlan = (n = 4, power = 33) => {
  const sources = [
    { id: "bts", kind: "das", dasType: "source", name: "BTS1", floorId: "f", x: 1, z: 1, heightM: 3, powerDbm: { c: power } },
    { id: "w", kind: "das", dasType: "splitter", partId: "s2", name: "SPW", floorId: "f", x: 5, z: 6, heightM: 3 },
  ];
  const cables = [{ id: "cw", from: "bts", to: "w", cableId: "1/2", extraM: 0, connectors: 2 }];
  let from = "w";
  for (let i = 1; i <= n; i++) {
    sources.push({ id: `sp${i}`, kind: "das", dasType: "splitter", partId: "s2", name: `SP${i}`, floorId: "f", x: i * 12, z: 6, heightM: 3 });
    sources.push({ id: `a${i}`, kind: "cellular", name: `A${i}`, floorId: "f", x: i * 12 + 2, z: 6, heightM: 3, antennaModelId: "builtin-omni-siso", mount: "ceiling" });
    cables.push({ id: `c${i}`, from, to: `sp${i}`, cableId: "1/2", extraM: 0, connectors: 2 }, { id: `d${i}`, from: `sp${i}`, to: `a${i}`, cableId: "1/2", extraM: 0, connectors: 2 });
    from = `sp${i}`;
  }
  return {
    floors: [{ id: "f", name: "Ground", elevation: 0 }],
    rooms: [], doors: [], windows: [], interiorWalls: [], boundaries: [], furniture: [], sources,
    cellular: { carriers: [{ id: "c", technology: "LTE", band: "B3", freqMHz: 1842.5, bandwidthMHz: 20, scsKHz: 15 }], sectors: [{ id: "s1", name: "Sector 1" }], cables, settings: {} },
  };
};
const worst = (plan) => Math.min(...eirpRows(plan).rows.map((r) => r.eirpDbm));

test("the repair changes are offered: take out a one-output splitter, splitter ↔ coupler, move a branch, upsize", () => {
  const plan = chainPlan();
  const list = topologyChanges(plan, "f", { bands: [{ freqMHz: 1842.5 }] });
  const kinds = new Set(list.map((c) => c.kind));
  for (const k of ["remove", "toCoupler", "upsize"]) assert.ok(kinds.has(k), k);
  // taking out SPW joins the BTS straight to SP1 and drops SPW and its second cable
  const out = applyRepair(plan, [list.find((c) => c.key.startsWith("remove:w:"))]);
  assert.ok(!out.sources.some((s) => s.id === "w"));
  assert.equal(out.cellular.cables.find((c) => c.id === "cw").to, "sp1");
  assert.ok(!out.cellular.cables.some((c) => c.id === "c1"));
  assert.deepEqual(networkIssues(out).filter((i) => i.level === "error"), []);
  assert.ok(worst(out) > worst(plan) + 2);
});

test("repair keeps the cable and equipment at a continuous feeder endpoint", () => {
  const plan = chainPlan();
  Object.assign(plan.cellular.cables[0], { continuousFeederId: "cw", feederSegment: 1, feederSegmentCount: 1 });
  const candidates = topologyChanges(plan, "f", { bands: [{ freqMHz: 1842.5 }] });
  assert.ok(candidates.length);
  assert.ok(candidates.every((candidate) => candidate.patches.every((patch) =>
    patch.id !== "cw" && !(patch.target === "remove-source" && patch.id === "w"))));
});

test("a repair meets the minimum with few changes and keeps every antenna and most parts", async () => {
  await rfReady;
  const plan = chainPlan();
  const before = worst(plan);
  const r = await repairFloor(plan, "f", { minEirpDbm: before + 4, maxEirpDbm: null, balanceDb: null });
  assert.equal(r.status, "fixed", JSON.stringify(r.unmet));
  assert.ok(r.changes.length >= 1 && r.changes.length <= 4, r.changes.map((c) => c.text).join("\n"));
  assert.ok(worst(r.plan) >= before + 4 - 0.05);
  assert.equal(r.network.verified, true, r.network.problems.join("\n"));
  assert.equal(r.plan.sources.filter((s) => s.kind === "cellular").length, 4);
  assert.ok(r.plan.sources.filter((s) => s.dasType === "splitter" || s.dasType === "coupler").length >= 4);
  // already in range: nothing changes
  const none = await repairFloor(plan, "f", { minEirpDbm: before - 1, maxEirpDbm: null, balanceDb: null });
  assert.equal(none.status, "in-range");
  assert.equal(none.changes.length, 0);
});

test("a repair that cannot reach the minimum says how far short each antenna is", async () => {
  await rfReady;
  const plan = chainPlan(4, 20);
  const r = await repairFloor(plan, "f", { minEirpDbm: 40, maxEirpDbm: null, balanceDb: null });
  assert.equal(r.status, "partial");
  assert.ok(r.unmet.length > 0 && r.unmet.every((u) => u.low && u.gapDb > 0 && u.name));
  assert.equal(r.network.verified, false);
});

test("building scope may change a part on another floor; a floor repair never does", async () => {
  await rfReady;
  const plan = chainPlan(3, 30);
  // the feed comes from a one-input combiner on the floor below
  plan.floors.unshift({ id: "g", name: "Basement", elevation: -3.5 });
  plan.sources.push({ id: "cb", kind: "das", dasType: "combiner", partId: "cm21", name: "CB1", floorId: "g", x: 1, z: 1, heightM: 3 });
  plan.sources.find((s) => s.id === "bts").floorId = "g";
  plan.cellular.cables = plan.cellular.cables.map((c) => (c.id === "cw" ? { ...c, from: "cb", port: "out" } : c));
  plan.cellular.cables.push({ id: "cin", from: "bts", to: "cb", toPort: "in1", cableId: "1/2", extraM: 0, connectors: 2 });
  const min = worst(plan) + 6.5; // more than taking out SPW alone gives
  const one = await repairFloors(plan, ["f"], { minEirpDbm: min, maxEirpDbm: null, balanceDb: null });
  assert.ok(one.plan?.sources.some((s) => s.id === "cb"), JSON.stringify([one.status, one.problems]));
  const all = await repairFloors(plan, ["g", "f"], { minEirpDbm: min, maxEirpDbm: null, balanceDb: null });
  assert.equal(all.status, "fixed", JSON.stringify(all.unmet));
  // the combiner on the other floor is a change only the building scope offers
  const has = (floors) => topologyChanges(plan, floors).some((c) => c.key.startsWith("remove:cb:"));
  assert.equal(has(["f"]), false);
  assert.equal(has(["g", "f"]), true);
  assert.ok(all.changes.length <= one.changes.length || one.status !== "fixed");
  // no repair lays a cable between floors: every cable it changed or added stays on one floor
  for (const r of [one, all]) assertNoNewFloorCrossing(plan, r.plan);
});

const floorOf = (plan, id) => plan.sources.find((s) => s.id === id)?.floorId;
function assertNoNewFloorCrossing(before, after) {
  const was = new Map(before.cellular.cables.map((c) => [c.id, c]));
  for (const c of after.cellular.cables) {
    const o = was.get(c.id);
    if (o && o.from === c.from && o.to === c.to) continue;
    assert.equal(floorOf(after, c.from), floorOf(after, c.to), `cable ${c.id} crosses floors`);
  }
}

test("levels: a part swap (Fix EIRP) is used when it is enough; local re-cabling only when it is not", async () => {
  await rfReady;
  const plan = chainPlan();
  const before = worst(plan);
  const simple = await repairFloor(plan, "f", { minEirpDbm: before + 2, maxEirpDbm: null, balanceDb: null });
  assert.equal(simple.status, "fixed");
  assert.equal(simple.level, 1);
  assert.deepEqual(simple.levels.map((l) => l.level), [1]);
  assert.ok(simple.changes.every((c) => c.level === 1 && c.kind in EIRP_CHANGE_KINDS), simple.changes.map((c) => c.kind).join());
  // nothing re-cabled: every cable keeps both ends
  const ends = (p) => p.cellular.cables.map((c) => `${c.id}:${c.from}>${c.to}`).sort();
  assert.deepEqual(ends(simple.plan), ends(plan));

  const hard = await repairFloor(plan, "f", { minEirpDbm: before + 6, maxEirpDbm: null, balanceDb: null });
  assert.equal(hard.status, "fixed");
  assert.equal(hard.levels[0].level, 1);
  assert.equal(hard.levels[0].status, "partial"); // level 2 ran only because level 1 fell short
  assert.ok(hard.level >= 2);
  assert.ok(hard.changes.every((c) => c.level <= hard.level));
  // re-cabling lists its physical work: lengths, ends and the cable taken out
  for (const c of hard.changes.filter((x) => x.kind === "move" || x.kind === "upsize"))
    assert.match(c.text, /work: lay \d+(\.\d)? m .* from .* to .*bends?.*remove the old/);
  for (const c of hard.changes.filter((x) => x.kind === "remove" && !x.key.startsWith("end:")))
    assert.match(c.text, /work: join the [\d.]+ m and [\d.]+ m cables with a barrel connector/);
  assertNoNewFloorCrossing(plan, hard.plan);
});

test("a local change stays local: same floor, near, no longer than the longest run asked", () => {
  const plan = chainPlan();
  const list = topologyChanges(plan, "f", { bands: [{ freqMHz: 1842.5 }] });
  const far = list.find((c) => c.kind === "move" && c.key.startsWith("move:d1:sp4"));
  const work = (c, values) => changeWork(plan, applyRepair(plan, [c]), c, values);
  assert.ok(far);
  assert.equal(work(far).ok, false, "a branch moved 36 m away is not a local change");
  const join = list.find((c) => c.key.startsWith("remove:w:"));
  assert.equal(work(join).ok, true);
  assert.match(work(join).text, /join the 6\.4 m and 7 m cables .* one 13\.4 m .* no cable laid/);
  assert.equal(work(join, { maxRunM: 10 }).ok, false);
});

test("outputs a change leaves open are terminated with a 50 Ω load", () => {
  const plan = chainPlan();
  const up = topologyChanges(plan, "f", { bands: [{ freqMHz: 1842.5 }] }).find((c) => c.kind === "upsize");
  assert.ok(up);
  const after = applyRepair(plan, [up]);
  const ends = terminations(plan, after, ["f"], 2);
  assert.ok(ends.length >= 1);
  assert.ok(ends.every((t) => t.kind === "terminate" && /50 Ω/.test(t.text) && t.patches[0].set.terminateUnusedOutputs));
  // untouched parts get nothing
  assert.deepEqual(terminations(plan, plan, ["f"], 2), []);
});

test("a cable a repair lays follows a real route: through doors, inside the building, at most MAX_WALLS drilled walls", () => {
  const rect = (id, x, w) => ({ id, name: id, floorId: "f", shape: "rectangle", x, z: 0, width: w, depth: 12, height: 3 });
  const withRooms = (doors) => ({ ...chainPlan(), rooms: [rect("A", 0, 30), rect("B", 30, 30)], doors });
  const move = (plan) => topologyChanges(plan, "f", { bands: [{ freqMHz: 1842.5 }] }).find((c) => c.key.startsWith("move:d2:sp4:"));
  const check = (plan) => {
    const routed = routeChange(plan, move(plan));
    return { routed, work: changeWork(plan, applyRepair(plan, [routed]), routed, {}) };
  };
  // a door in the wall between the rooms: the route passes through it (and the move is then too far to be local)
  const door = check(withRooms([{ id: "d", floorId: "f", roomId: "B", wallSide: "west", offset: 3, width: 1 }]));
  const r = Object.values(door.routed.routes)[0];
  assert.equal(r.walls, 0);
  assert.ok(r.points.some((p) => Math.abs(p.z - 3.5) < 1e-6), JSON.stringify(r.points));
  assert.equal(door.work.why, "not local");
  // the only door is elsewhere: the wall must be drilled, which is listed as work
  const none = check(withRooms([{ id: "d", floorId: "f", roomId: "A", wallSide: "south", offset: 3, width: 1 }]));
  assert.equal(Object.values(none.routed.routes)[0].walls, 1);
  assert.equal(none.work.why, "not local"); // the route itself is accepted; this move is only too far
  // more walls than MAX_WALLS: refused
  const rooms = Array.from({ length: 12 }, (_, i) => rect(`R${i}`, i * 5, 5)); // a wall every 5 m
  const walled = check({ ...chainPlan(), rooms, doors: [{ id: "d", floorId: "f", roomId: "R0", wallSide: "south", offset: 3, width: 1 }] });
  assert.equal(walled.work.ok, false);
  assert.equal(walled.work.why, "route goes through too many walls");
});

test("a drilled wall is listed as work in the change", () => {
  const rect = (id, x, w) => ({ id, name: id, floorId: "f", shape: "rectangle", x, z: 0, width: w, depth: 12, height: 3 });
  const plan = { ...chainPlan(), rooms: [rect("A", 0, 11), rect("B", 11, 49)], doors: [{ id: "d", floorId: "f", roomId: "A", wallSide: "south", offset: 3, width: 1 }] };
  // A1 loses its cable; reconnecting it to SP1 (in the other room) passes one wall
  plan.sources.find((s) => s.id === "a1").x = 10;
  plan.cellular.cables = plan.cellular.cables.filter((c) => c.id !== "d1");
  const c = topologyChanges(plan, "f", { bands: [{ freqMHz: 1842.5 }] }).find((x) => x.key.startsWith("connect:a1:sp1:"));
  const routed = routeChange(plan, c);
  const work = changeWork(plan, applyRepair(plan, [routed]), routed, {});
  assert.equal(work.ok, true);
  assert.match(work.text, /core-drill 1 wall/);
});

const deepFreeze = (o) => {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};

test("undo restores the exact network: a repair never changes the plan it was given", async () => {
  await rfReady;
  const plan = chainPlan();
  plan.cellular.cables[3].points = [{ floorId: "f", x: 20, z: 8 }];
  const copy = structuredClone(plan);
  deepFreeze(plan); // any write into the given plan throws
  const r = await repairFloor(plan, "f", { minEirpDbm: worst(plan) + 6, maxEirpDbm: null, balanceDb: null });
  assert.equal(r.status, "fixed");
  assert.deepEqual(plan, copy);
  // the panel applies { sources, cables } of the result and keeps the old ones for undo
  const put = (p, sources, cables) => ({ ...p, sources, cellular: { ...p.cellular, cables } });
  const applied = put(plan, r.plan.sources, r.plan.cellular.cables);
  const undone = put(applied, plan.sources, plan.cellular.cables);
  assert.deepEqual(undone, copy); // cable routes, ports and parts as they were
  assert.notDeepEqual(applied.cellular.cables, copy.cellular.cables);
});

test("the full record reproduces the result: its edits applied to its input give the same network", async () => {
  await rfReady;
  const { optimiserRecordJson, networkHash } = await import("../src/infra/cellular/dasOptimiserReport.js");
  const plan = chainPlan();
  const r = await repairFloor(plan, "f", { minEirpDbm: worst(plan) + 6, maxEirpDbm: null, balanceDb: null });
  const rec = JSON.parse(JSON.stringify(optimiserRecordJson(plan, r, "repair", { now: new Date("2026-12-23T10:00:00Z") })));
  assert.equal(rec.input.hash, networkHash(plan));
  assert.ok(rec.catalogue.hash && rec.engine?.name && rec.changes.length === r.changes.length);
  const input = { ...plan, sources: [...plan.sources.filter((s) => !rec.input.network.sources.some((x) => x.id === s.id)), ...rec.input.network.sources], cellular: { ...plan.cellular, cables: rec.input.network.cables } };
  const replay = applyRepair(input, rec.changes);
  assert.equal(networkHash(replay), rec.result.hash);
});

test("nothing to repair is said plainly: no antennas, no band, most antennas without a cable", async () => {
  await rfReady;
  const plan = chainPlan();
  const v = { minEirpDbm: worst(plan) - 1, maxEirpDbm: null, balanceDb: null };
  const empty = { ...plan, sources: plan.sources.filter((s) => s.kind !== "cellular"), cellular: { ...plan.cellular, cables: plan.cellular.cables.filter((c) => !c.id.startsWith("d")) } };
  const e = await repairFloor(empty, "f", v);
  assert.equal(e.status, "empty");
  assert.match(e.problems[0], /No antennas .* Automatic DAS Design/);
  const noBand = await repairFloor({ ...plan, cellular: { ...plan.cellular, carriers: [] } }, "f", v);
  assert.equal(noBand.status, "blocked");
  assert.match(noBand.problems[0], /No band/);
  const dark = await repairFloor({ ...plan, cellular: { ...plan.cellular, cables: plan.cellular.cables.filter((c) => !c.id.startsWith("d")) } }, "f", v);
  assert.equal(dark.status, "needs-design");
  assert.equal(dark.changes.length, 0);
});

test("an antenna that lost its cable is connected again (level 2), never left out or called in range", async () => {
  await rfReady;
  const plan = chainPlan();
  const v = { minEirpDbm: worst(plan) - 1, maxEirpDbm: null, balanceDb: null };
  const lost = { ...plan, cellular: { ...plan.cellular, cables: plan.cellular.cables.filter((c) => c.id !== "d4") } };
  const r = await repairFloor(lost, "f", v);
  assert.equal(r.levels[0].status, "partial"); // Fix EIRP cannot connect a cable
  assert.equal(r.status, "fixed", JSON.stringify(r.unmet));
  const c = r.changes.find((x) => x.kind === "connect");
  assert.ok(c && /Connect A4/.test(c.text) && /lay [\d.]+ m/.test(c.text), r.changes.map((x) => x.text).join("\n"));
  assert.equal(eirpRows(r.plan).rows.filter((x) => x.antennaId === "a4").length, 1);
});

test("a change that would join mismatched connectors is never offered", () => {
  const plan = chainPlan();
  // SP4's free output is a 4.3-10 connector; A4's input is N: connecting them needs an adaptor
  plan.cellular.cables = plan.cellular.cables.filter((c) => c.id !== "d4");
  const sp4 = plan.sources.find((s) => s.id === "sp4");
  const before = repairOptions(plan, ["f"], { minEirpDbm: 0, maxEirpDbm: null }).offered.filter((c) => c.kind === "connect");
  assert.ok(before.length > 0);
  sp4.portSettings = { out1: { connector: "4.3-10 female" }, out2: { connector: "4.3-10 female" } };
  const probe = rfReadiness(applyRepair(plan, [routeChange(plan, before.find((c) => c.key.includes(":sp4:")))]));
  assert.ok(probe.warnings.some((w) => /Connectors differ/.test(w)), "the check itself sees the mismatch");
  const after = repairOptions(plan, ["f"], { minEirpDbm: 0, maxEirpDbm: null }).offered.filter((c) => c.kind === "connect");
  assert.equal(after.filter((c) => c.key.includes(":sp4:")).length, 0);
});
