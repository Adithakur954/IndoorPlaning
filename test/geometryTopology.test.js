import assert from "node:assert/strict";
import test from "node:test";
import {
  addWallAndDetectRooms,
  detectEnclosedFaces,
} from "../src/utils/geometryTopology.js";
import { areaOf } from "../src/utils/geometry.js";

const wall = (id, x1, z1, x2, z2, extra = {}) => ({
  id,
  floorId: "f1",
  x1,
  z1,
  x2,
  z2,
  material: "brick",
  ...extra,
});

function addWalls(walls) {
  let plan = { interiorWalls: [], rooms: [], doors: [], windows: [] };
  let id = 0;
  let result;
  for (const item of walls) {
    result = addWallAndDetectRooms(plan, item, () => `room-${++id}`);
    assert.equal(result.added, true, result.error);
    plan = result.plan;
  }
  return { plan, result };
}

test("three connected walls automatically create a triangular room", () => {
  const { plan, result } = addWalls([
    wall("a", 0, 0, 4, 0),
    wall("b", 4, 0, 2, 3),
    wall("c", 2, 3, 0, 0),
  ]);
  assert.equal(result.rooms.length, 1);
  assert.equal(plan.rooms[0].shape, "polygon");
  assert.equal(areaOf(plan.rooms[0]), 6);
  assert.equal(plan.interiorWalls.length, 0);
});

test("four connected walls create a rectangular face with correct bounds", () => {
  const { plan, result } = addWalls([
    wall("a", 0, 0, 5, 0),
    wall("b", 5, 0, 5, 3),
    wall("c", 5, 3, 0, 3),
    wall("d", 0, 3, 0, 0),
  ]);
  assert.equal(result.rooms.length, 1);
  assert.equal(areaOf(plan.rooms[0]), 15);
  assert.deepEqual(
    [
      plan.rooms[0].x,
      plan.rooms[0].z,
      plan.rooms[0].width,
      plan.rooms[0].depth,
    ],
    [0, 0, 5, 3],
  );
});

test("irregular polygon face retains its vertices and area", () => {
  const { plan } = addWalls([
    wall("a", 0, 0, 4, 0),
    wall("b", 4, 0, 5, 2),
    wall("c", 5, 2, 2, 4),
    wall("d", 2, 4, 0, 3),
    wall("e", 0, 3, 0, 0),
  ]);
  assert.equal(plan.rooms.length, 1);
  assert.equal(plan.rooms[0].polygonPoints.length, 5);
  assert.equal(areaOf(plan.rooms[0]), 15);
});

test("two adjacent closed loops become two rooms and share one topology edge", () => {
  const { plan, result } = addWalls([
    wall("left-bottom", 0, 0, 2, 0),
    wall("left-right", 2, 0, 2, 2),
    wall("left-top", 2, 2, 0, 2),
    wall("left-side", 0, 2, 0, 0),
    wall("right-bottom", 2, 0, 4, 0),
    wall("right-side", 4, 0, 4, 2),
    wall("right-top", 4, 2, 2, 2),
  ]);
  assert.equal(result.rooms.length, 1);
  assert.equal(plan.rooms.length, 2);
  assert.deepEqual(
    plan.rooms.map(areaOf).sort((a, b) => a - b),
    [4, 4],
  );
  assert.equal(plan.interiorWalls.length, 0);
});

test("nearby endpoints connect within tolerance and disconnected walls stay open", () => {
  const walls = [
    wall("a", 0, 0, 4, 0),
    wall("b", 4.01, 0, 4, 3),
    wall("c", 4, 3, 0, 0),
  ];
  const faces = detectEnclosedFaces(walls, { tolerance: 0.02 });
  assert.equal(faces.length, 1);
  assert.equal(
    detectEnclosedFaces([
      wall("x", 0, 0, 1, 0),
      wall("y", 3, 0, 3, 1),
      wall("z", 3, 1, 4, 1),
    ]).length,
    0,
  );
});

test("duplicate wall segments are rejected without changing the plan", () => {
  const initial = {
    interiorWalls: [wall("existing", 0, 0, 4, 0)],
    rooms: [],
    doors: [],
    windows: [],
  };
  const result = addWallAndDetectRooms(
    initial,
    wall("duplicate", 4, 0, 0, 0),
    () => "room",
  );
  assert.equal(result.added, false);
  assert.match(result.error, /already exists/);
  assert.equal(result.plan, initial);
});

test("walls on another floor do not connect or get consumed", () => {
  const initial = {
    interiorWalls: [wall("old", 0, 0, 4, 0, { floorId: "f2" })],
    rooms: [],
    doors: [],
    windows: [],
  };
  const added = addWallAndDetectRooms(
    initial,
    wall("new", 4, 0, 4, 3),
    () => "room",
  );
  assert.equal(added.plan.interiorWalls.length, 2);
  assert.equal(added.rooms.length, 0);
});

test("hosted doors and windows move from consumed walls to the generated room", () => {
  let plan = { interiorWalls: [], rooms: [], doors: [], windows: [] };
  const perimeter = [
    wall("a", 0, 0, 5, 0),
    wall("b", 5, 0, 5, 3),
    wall("c", 5, 3, 0, 3),
  ];
  perimeter.forEach((item) => {
    plan = addWallAndDetectRooms(plan, item, () => "room").plan;
  });
  plan.doors = [
    { id: "door", floorId: "f1", wallId: "a", offset: 1, width: 0.9 },
  ];
  plan.windows = [
    { id: "window", floorId: "f1", wallId: "c", offset: 1, width: 1.2 },
  ];
  const result = addWallAndDetectRooms(
    plan,
    wall("d", 0, 3, 0, 0),
    () => "room",
  );
  assert.equal(result.plan.doors[0].roomId, result.rooms[0].id);
  assert.equal(result.plan.doors[0].wallId, undefined);
  assert.equal(result.plan.windows[0].roomId, result.rooms[0].id);
  assert.equal(result.plan.interiorWalls.length, 0);
});

test("walls shorter than the minimum are rejected", () => {
  const initial = { interiorWalls: [], rooms: [], doors: [], windows: [] };
  const result = addWallAndDetectRooms(
    initial,
    wall("tiny", 0, 0, 0.005, 0),
    () => "room",
  );
  assert.equal(result.added, false);
  assert.equal(result.plan, initial);
});
