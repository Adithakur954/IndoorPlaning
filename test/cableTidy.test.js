import { test } from "node:test";
import assert from "node:assert/strict";
import { floorCorridors, tidyCablePoints, tidyFloorCables } from "../src/infra/cellular/cableTidy.js";

const rect = (id, name, x, z, width, depth) => ({ id, name, floorId: "f", shape: "rectangle", x, z, width, depth, height: 3 });
const plan = () => ({
  floors: [{ id: "f", name: "F", elevation: 0 }, { id: "g", name: "G", elevation: 4 }],
  rooms: [rect("r1", "Office", 0, 0, 40, 10), rect("c", "North circulation", 0, 10, 40, 4), rect("core", "Telecom room", 18, 14, 6, 5)],
  sources: [
    { id: "bts", kind: "das", dasType: "source", floorId: "f", x: 19, z: 16 },
    { id: "cb", kind: "das", dasType: "combiner", floorId: "f", x: 22, z: 17 },
    { id: "sp", kind: "das", dasType: "splitter", floorId: "f", x: 20, z: 12 },
    { id: "a1", kind: "cellular", floorId: "f", x: 5, z: 5 },
    { id: "up", kind: "das", dasType: "riser", floorId: "g", x: 20, z: 16 },
  ],
  cellular: { cables: [
    { id: "k1", from: "bts", to: "cb", points: [] },
    { id: "k2", from: "cb", to: "sp", points: [{ floorId: "f", x: 30, z: 30 }] },
    { id: "k3", from: "sp", to: "a1", points: [{ floorId: "f", x: 5, z: 10 }] },
    { id: "k4", from: "cb", to: "up", points: [{ floorId: "f", x: 20, z: 16 }, { floorId: "g", x: 20, z: 16 }] },
  ] },
});
const pts = (p, id) => p.cellular.cables.find((c) => c.id === id).points.map(({ x, z }) => [x, z]);

test("corridors are found by name or shape", () => {
  assert.deepEqual(floorCorridors(plan(), "f").map((c) => [c.room.id, c.along]), [["c", "x"]]);
});

test("cables run along the corridor and turn once at 90° into the room; equipment-room cables take one bend", () => {
  const out = tidyFloorCables(plan(), "f");
  // splitter in the corridor → antenna in the office: along the corridor line, then straight up
  assert.deepEqual(pts(out.plan, "k3"), [[5, 12]]);
  // combiner (equipment room) → splitter (corridor): one bend on the corridor line
  assert.deepEqual(pts(out.plan, "k2"), [[22, 12]]);
  // BTS → combiner, both in the equipment room: one bend, not out to the corridor
  assert.deepEqual(pts(out.plan, "k1"), [[22, 16]]);
  // the cable to another floor keeps its riser route
  assert.deepEqual(pts(out.plan, "k4"), [[20, 16], [20, 16]]);
  // every run is horizontal or vertical
  for (const id of ["k1", "k2", "k3"]) {
    const c = out.plan.cellular.cables.find((x) => x.id === id);
    const s = out.plan.sources;
    const chain = [s.find((x) => x.id === c.from), ...c.points, s.find((x) => x.id === c.to)];
    for (let i = 1; i < chain.length; i++) assert.ok(chain[i].x === chain[i - 1].x || chain[i].z === chain[i - 1].z, id);
  }
});

test("selected-cable tidy proposes the shared route without changing the plan; inter-floor cable is skipped", () => {
  const p = plan();
  assert.deepEqual(tidyCablePoints(p, "k3"), [{ floorId: "f", x: 5, z: 12 }]);
  assert.deepEqual(pts(p, "k3"), [[5, 10]]);
  assert.equal(tidyCablePoints(p, "k4"), null);
});
