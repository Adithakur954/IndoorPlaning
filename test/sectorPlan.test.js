import test from "node:test";
import assert from "node:assert/strict";
import { newDasPart } from "../src/infra/cellular/das.js";
import { rfReady } from "../src/infra/cellular/rfEngine.js";
import { CAPACITY_DEFAULTS, floorUsers, roomKind, sectorPlan, sectorRequest } from "../src/infra/cellular/sectorPlan.js";
import { initialPlan } from "../src/models/plan.js";
import { c18 } from "./helpers/rfPlans.js";

// Six office floors with no DAS yet; a BTS on the lowest floor.
function building(floorsCount = 6, btsDbm = 43) {
  const floors = Array.from({ length: floorsCount }, (_, i) => ({ id: `L${i}`, name: `Level ${i}`, elevation: i * 3.5 }));
  const rooms = floors.flatMap((f) => [
    { id: `${f.id}-a`, floorId: f.id, name: "Office A", shape: "rectangle", x: 0, z: 0, width: 20, depth: 12, height: 3, material: "concrete" },
    { id: `${f.id}-b`, floorId: f.id, name: "Meeting room", shape: "rectangle", x: 20, z: 0, width: 6, depth: 5, height: 3, material: "concrete" },
    { id: `${f.id}-c`, floorId: f.id, name: "Corridor", shape: "rectangle", x: 0, z: 12, width: 40, depth: 3, height: 3, material: "concrete" },
    { id: `${f.id}-d`, floorId: f.id, name: "Plant room", shape: "rectangle", x: 26, z: 0, width: 6, depth: 5, height: 3, material: "concrete" },
  ]);
  let plan = { ...initialPlan(), projectType: "cellular", floors, rooms, sources: [], cellular: { carriers: [c18], cables: [], sectors: [], settings: {} } };
  plan = { ...plan, sources: [{ ...newDasPart(plan, "source", "L0", { x: 2, z: 13.5 }, "bts"), name: "BTS1", powerDbm: { c18: btsDbm } }] };
  return plan;
}

test("a room's kind is read from its name, and the user's choice wins", () => {
  assert.equal(roomKind({ name: "Meeting room 2" }), "meeting");
  assert.equal(roomKind({ name: "Gents toilet" }), "toilet");
  assert.equal(roomKind({ name: "Plant room" }), "storage");
  assert.equal(roomKind({ name: "Open office" }), "office");
  assert.equal(roomKind({ name: "Room 12" }), "office");
  assert.equal(roomKind({ name: "" }), "other");
  assert.equal(roomKind({ id: "r1", name: "Office" }, { ...CAPACITY_DEFAULTS, roomKinds: { r1: "hall" } }), "hall");
});

test("floor users: area ÷ area per person × busy-hour share", () => {
  const plan = building(1);
  const u = floorUsers(plan, "L0");
  // office 240/10 + meeting 30/3 + corridor 120/25 + plant 30/50 = 24 + 10 + 4.8 + 0.6
  assert.ok(Math.abs(u.people - 39.4) < 1e-9, u.people);
  assert.ok(Math.abs(u.users - 39.4 * 0.2) < 1e-9, u.users);
  const twice = floorUsers(plan, "L0", { ...CAPACITY_DEFAULTS, busyHourPct: 40 });
  assert.ok(Math.abs(twice.users - 2 * u.users) < 1e-9);
});

test("the building is split into balanced sectors of whole floors, each with a combiner and its outputs", async () => {
  await rfReady;
  const plan = building(6);
  const settings = { ...CAPACITY_DEFAULTS, sectorUsers: 20 }; // 7.9 users a floor → 3 sectors of 2 floors
  const r = sectorPlan(plan, { minEirpDbm: 10, settings });
  assert.equal(r.problem, undefined, r.problem);
  assert.equal(r.sectors.length, 3);
  const order = r.sectors.flatMap((s) => s.floors);
  assert.deepEqual(order, ["L0", "L1", "L2", "L3", "L4", "L5"], "every floor once, lowest first, in whole contiguous groups");
  for (const s of r.sectors) {
    assert.ok(s.loadPct <= 100, `S${s.index} ${s.loadPct}`);
    assert.ok(s.combiner, `S${s.index} has a combiner`);
    assert.deepEqual(s.zones.flatMap((z) => z.floors), s.floors, "the outputs cover the sector's floors");
  }
  assert.ok(r.floors.every((f) => f.basis === "estimate"), "no DAS yet: the need is estimated from the area");
  assert.equal(r.request.signals, 1);
  assert.ok(r.request.riserDbPerM > 0);
});

test("one sector when the users fit; a weak BTS is told, nothing crashes", async () => {
  await rfReady;
  const r = sectorPlan(building(3), { minEirpDbm: 10 });
  assert.equal(r.sectors.length, 1);
  const weak = sectorPlan(building(6, 10), { minEirpDbm: 15 });
  assert.equal(weak.problem, undefined, weak.problem);
  assert.ok(weak.warnings.length || weak.sectors.some((s) => s.zones.some((z) => z.marginDb < 0)), "a short floor is reported");
});

test("no BTS or no band: a problem in words", () => {
  const plan = building(2);
  assert.match(sectorRequest({ ...plan, sources: [] }).problem, /BTS/);
  assert.match(sectorRequest({ ...plan, cellular: { ...plan.cellular, carriers: [] } }).problem, /band/);
});
