// Floor-local / building-global coordinates and the floor stack (roadmap priority 4).
import assert from "node:assert/strict";
import test from "node:test";
import {
  floorDrawOffset,
  floorStack,
  floorStackIssues,
  toBuilding,
  toFloor,
} from "../src/utils/buildingCoords.js";
import { cableLengthM, cableRoute } from "../src/infra/cellular/das.js";

const plan = {
  floors: [
    { id: "l1", name: "Level 1", elevation: 3.5 },
    { id: "b1", name: "Basement", elevation: -3 },
    { id: "g", name: "Ground", elevation: 0 },
  ],
  rooms: [
    { id: "r", floorId: "g", height: 3.2 },
    { id: "s", floorId: "b1", height: 2.8 },
  ],
  boundaries: [],
  interiorWalls: [{ id: "w", floorId: "l1", height: 4 }],
};

test("the floor stack is ordered bottom to top with floor-to-floor heights and basements", () => {
  const stack = floorStack(plan);
  assert.deepEqual(stack.map((f) => f.id), ["b1", "g", "l1"]);
  assert.deepEqual(stack.map((f) => f.index), [0, 1, 2]);
  assert.deepEqual(stack.map((f) => f.basement), [true, false, false]);
  assert.deepEqual(stack.map((f) => f.floorToFloorM), [3, 3.5, null]);
  assert.deepEqual(stack.map((f) => f.clearHeightM), [2.8, 3.2, 4]);
});

test("floor-local and building-global points convert both ways", () => {
  assert.deepEqual(toBuilding(plan, "l1", { x: 2, y: 1.5, z: 7 }), { x: 2, y: 5, z: 7 });
  assert.deepEqual(toBuilding(plan, "b1", { x: 1, z: 1 }), { x: 1, y: -3, z: 1 });
  assert.deepEqual(toFloor(plan, { x: 2, y: 5, z: 7 }), { floorId: "l1", x: 2, y: 1.5, z: 7 });
  assert.deepEqual(toFloor(plan, { x: 0, y: -1, z: 0 }), { floorId: "b1", x: 0, y: 2, z: 0 });
  // under the lowest floor: still that floor (negative height)
  assert.equal(toFloor(plan, { x: 0, y: -5, z: 0 }).floorId, "b1");
  for (const [fid, p] of [["g", { x: 3, y: 2.2, z: 4 }], ["l1", { x: -1, y: 0.4, z: 9 }]]) {
    const back = toFloor(plan, toBuilding(plan, fid, p));
    assert.equal(back.floorId, fid);
    assert.ok(Math.abs(back.y - p.y) < 1e-9);
  }
});

test("3D draw offsets: real levels for the building, pulled apart when exploded", () => {
  assert.equal(floorDrawOffset(plan, "g", "g"), 0);
  assert.equal(floorDrawOffset(plan, "l1", "g", "building"), 3.5);
  assert.equal(floorDrawOffset(plan, "b1", "g", "building"), -3);
  assert.equal(floorDrawOffset(plan, "l1", "g", "exploded", 4), 7.5);
  assert.equal(floorDrawOffset(plan, "b1", "g", "exploded", 4), -7);
});

test("floor stack problems: shared levels and rooms taller than the gap", () => {
  const issues = floorStackIssues({
    ...plan,
    floors: [...plan.floors, { id: "dup", name: "Mezzanine", elevation: 3.5 }],
    rooms: [...plan.rooms, { id: "tall", floorId: "b1", height: 3.4 }],
  });
  assert.ok(issues.some((t) => /same level/.test(t)));
  assert.ok(issues.some((t) => /Basement.*3\.4 m high/.test(t)));
  assert.deepEqual(floorStackIssues(plan), []);
});

test("a DAS cable between floors is counted with the real rise (the 3D view draws the same route)", () => {
  const das = {
    ...plan,
    sources: [
      { id: "src", floorId: "b1", kind: "das", dasType: "source", x: 0, z: 0, heightM: 2.5 },
      { id: "ant", floorId: "l1", kind: "cellular", x: 4, z: 3, heightM: 2.7 },
    ],
    cellular: { cables: [{ id: "c", from: "src", to: "ant", points: [{ floorId: "b1", x: 4, z: 0 }, { floorId: "l1", x: 4, z: 0 }] }] },
  };
  const route = cableRoute(das, das.cellular.cables[0]);
  assert.deepEqual(route.map((p) => p.floorId), ["b1", "b1", "l1", "l1"]);
  // 4 m along the basement, 6.5 m up the shaft, a 0.2 m drop to the
  // antenna mounting height, then 3 m across level 1.
  assert.ok(Math.abs(cableLengthM(das, das.cellular.cables[0]) - (4 + 6.5 + 0.2 + 3)) < 1e-9);
});
