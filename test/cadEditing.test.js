import assert from "node:assert/strict";
import test from "node:test";
import {
  snapPoint,
  snapSettings,
  snapTargets,
  typedPoint,
} from "../src/utils/cadSnap.js";
import { migratePlan, PLAN_SCHEMA_VERSION } from "../src/utils/planSchema.js";
import {
  createHistory,
  recordEdit,
  stepHistory,
} from "../src/utils/editHistory.js";
import {
  addWalls,
  applyTopology,
  deleteWalls,
  moveWalls,
  syncWallBoundRooms,
  topologyIssues,
  validateTopology,
} from "../src/utils/geometryTopology.js";
import { duplicateFloor } from "../src/utils/duplicateFloor.js";
import { areaOf } from "../src/utils/geometry.js";
import { buildWalls } from "../src/utils/wallGraph.js";
import { initialPlan } from "../src/models/plan.js";

const wall = (id, x1, z1, x2, z2, extra = {}) => ({
  id,
  floorId: "f1",
  name: id,
  x1,
  z1,
  x2,
  z2,
  material: "brick",
  height: 3,
  ...extra,
});
const base = (extra = {}) => ({
  floors: [{ id: "f1", name: "L1", elevation: 0 }],
  interiorWalls: [],
  rooms: [],
  doors: [],
  windows: [],
  boundaries: [],
  furniture: [],
  sources: [],
  wallTypes: {},
  ...extra,
});
const counter = () => {
  let n = 0;
  return () => `n${++n}`;
};
const box = (p, x0, z0, x1, z1) => [
  wall(`${p}n`, x0, z0, x1, z0),
  wall(`${p}e`, x1, z0, x1, z1),
  wall(`${p}s`, x1, z1, x0, z1),
  wall(`${p}w`, x0, z1, x0, z0),
];

// ---- snapping ----------------------------------------------------------------

test("snapping prefers wall ends, then crossings, then midpoints, then the wall itself", () => {
  const plan = base({
    interiorWalls: [wall("a", 0, 0, 4, 0), wall("b", 2, -2, 2, 4)],
  });
  const targets = snapTargets(plan, "f1");
  const opts = {
    settings: snapSettings({ snap: true, snapGrid: 0.5 }),
    metresPerPixel: 0.02,
  }; // 0.2 m reach
  assert.equal(snapPoint({ x: 3.9, z: 0.1 }, targets, opts).kind, "endpoint");
  const x = snapPoint({ x: 2.1, z: 0.05 }, targets, opts);
  assert.equal(x.kind, "intersection");
  assert.deepEqual([x.x, x.z], [2, 0]);
  const mid = snapPoint({ x: 2.05, z: 1.05 }, targets, opts);
  assert.equal(mid.kind, "midpoint");
  const on = snapPoint({ x: 3.13, z: 0.07 }, targets, opts);
  assert.equal(on.kind, "nearest");
  assert.equal(on.z, 0);
  assert.equal(
    on.x,
    3.13,
    "on a wall the position along it keeps full precision",
  );
});

test("grid size is configurable, Alt disables snapping, Shift draws straight", () => {
  const targets = snapTargets(base(), "f1");
  const fine = snapPoint({ x: 1.237, z: 2.0041 }, targets, {
    settings: snapSettings({ snapGrid: 0.01 }),
  });
  assert.equal(fine.kind, "grid");
  assert.ok(Math.abs(fine.x - 1.24) < 1e-9 && Math.abs(fine.z - 2) < 1e-9);
  const coarse = snapPoint({ x: 1.237, z: 2.6 }, targets, {
    settings: snapSettings({ snapGrid: 1 }),
  });
  assert.deepEqual([coarse.x, coarse.z], [1, 3]);
  const free = snapPoint({ x: 1.237, z: 2.0041 }, targets, {
    settings: snapSettings({}),
    disabled: true,
  });
  assert.deepEqual([free.x, free.z, free.kind], [1.237, 2.0041, "free"]);
  const off = snapPoint({ x: 1.237, z: 2.0041 }, targets, {
    settings: snapSettings({ snap: false }),
  });
  assert.equal(off.kind, "free");
  const straight = snapPoint({ x: 3.2, z: 0.6 }, targets, {
    settings: snapSettings({ snapGrid: 0.5 }),
    from: { x: 0, z: 0 },
    ortho: true,
  });
  assert.deepEqual([straight.x, straight.z, straight.kind], [3, 0, "ortho"]);
});

test("angle and perpendicular snapping work from the drawing start", () => {
  const plan = base({ interiorWalls: [wall("a", 0, 0, 10, 0)] });
  const targets = snapTargets(plan, "f1");
  const opts = {
    settings: snapSettings({ snapGrid: 0.5 }),
    metresPerPixel: 0.02,
  };
  const perp = snapPoint({ x: 4.1, z: 0.12 }, targets, {
    ...opts,
    from: { x: 4, z: 3 },
  });
  assert.equal(perp.kind, "perpendicular");
  assert.deepEqual([perp.x, perp.z], [4, 0]);
  // 45 degrees from (0, 5): a point just off the diagonal snaps onto it
  const ang = snapPoint({ x: 2.05, z: 5 + 1.95 }, targets, {
    ...opts,
    from: { x: 0, z: 5 },
  });
  assert.equal(ang.kind, "angle");
  assert.ok(
    Math.abs(Math.abs(ang.x) - Math.abs(ang.z - 5)) < 1e-9,
    "on the 45 degree line",
  );
});

test("typed dimensions: length, length<angle and @dx,dz", () => {
  const from = { x: 1, z: 1 };
  const a = typedPoint("4", from, { x: 5, z: 1 });
  assert.deepEqual(a, { x: 5, z: 1 });
  const b = typedPoint("2<90", from, null);
  assert.ok(
    Math.abs(b.x - 1) < 1e-9 && Math.abs(b.z - -1) < 1e-9,
    "90 degrees is up the screen",
  );
  assert.deepEqual(typedPoint("@3,2", from), { x: 4, z: 3 });
  const ft = typedPoint("10", from, { x: 2, z: 1 }, (v) => v * 0.3048);
  assert.ok(Math.abs(ft.x - (1 + 3.048)) < 1e-9);
  assert.equal(typedPoint("abc", from), null);
  assert.equal(typedPoint("-2", from), null);
});

// ---- transactions and undo / redo ----------------------------------------------

test("a wall transaction is one undo step: undo restores walls, rooms and openings together", () => {
  const h = createHistory({ gapMs: 500 });
  let plan = addWalls(base(), box("r", 0, 0, 10, 4), counter()).plan;
  plan = {
    ...plan,
    doors: [
      {
        id: "d",
        floorId: "f1",
        wallId: "rn",
        offset: 7,
        width: 1,
        height: 2.1,
      },
    ],
  };
  const before = plan;
  recordEdit(h, plan, { now: 1000 });
  plan = addWalls(plan, [wall("p", 5, 0, 5, 4)], counter()).plan; // splits rn, splits the room, moves the door
  assert.equal(plan.rooms.length, 2);
  assert.notEqual(plan.doors[0].wallId, "rn");
  const undone = stepHistory(h, "past", plan);
  assert.equal(undone, before);
  assert.equal(undone.rooms.length, 1);
  assert.equal(undone.doors[0].wallId, "rn");
  const redone = stepHistory(h, "future", undone);
  assert.equal(redone, plan);
});

test("the moves of a drag and its commit are one step even when slow", () => {
  const h = createHistory({ gapMs: 500 });
  const p0 = { v: 0 },
    p1 = { v: 1 },
    p2 = { v: 2 };
  assert.equal(recordEdit(h, p0, { now: 1000 }), true);
  assert.equal(recordEdit(h, p1, { now: 5000, merge: true }), false);
  assert.equal(recordEdit(h, p2, { now: 9000, merge: true }), false);
  assert.equal(h.past.length, 1);
  assert.equal(stepHistory(h, "past", { v: 3 }), p0);
});

test("dragging a wall then committing splits new crossings once, rooms keep ids", () => {
  const makeId = counter();
  let plan = addWalls(
    base(),
    [...box("a", 0, 0, 4, 4), ...box("b", 6, 0, 10, 4)],
    makeId,
  ).plan;
  const ids = plan.rooms.map((r) => r.id).sort();
  // drag the left room's east wall 1 m to the right in five small moves (preview)
  for (let i = 0; i < 5; i++)
    plan = syncWallBoundRooms(moveWalls(plan, ["ae"], 0.2, 0), plan);
  assert.deepEqual(plan.rooms.map((r) => r.id).sort(), ids);
  assert.equal(
    areaOf(plan.rooms.find((r) => r.id === ids[0]) || plan.rooms[0]) > 0,
    true,
  );
  const committed = applyTopology(plan, "f1", {
    makeId,
    changedIds: ["ae", "an", "as"],
  });
  assert.deepEqual(committed.plan.rooms.map((r) => r.id).sort(), ids);
  const left = committed.plan.rooms.find((r) => r.wallIds.includes("ae"));
  assert.ok(Math.abs(areaOf(left) - 20) < 1e-9);
  assert.deepEqual(validateTopology(committed.plan, "f1"), []);
});

test("2D and 3D read the same walls: room outline always equals the wall face", () => {
  const makeId = counter();
  let plan = addWalls(
    base(),
    [...box("r", 0, 0, 6, 4), wall("p", 3, 0, 3, 4)],
    makeId,
  ).plan;
  plan = syncWallBoundRooms(moveWalls(plan, ["p"], 0.5, 0), plan);
  assert.deepEqual(topologyIssues(plan), []);
  // 3D/RF/routing inputs: no room-generated walls, every wall from interiorWalls
  assert.equal(buildWalls(plan, "f1").length, 0);
  const total = plan.rooms.reduce((s, r) => s + areaOf(r), 0);
  assert.equal(total, 24);
});

test("deleting a wall of two adjoining rooms keeps the other room intact", () => {
  const makeId = counter();
  const plan = addWalls(
    base(),
    [...box("r", 0, 0, 10, 4), wall("p", 5, 0, 5, 4)],
    makeId,
  ).plan;
  const result = deleteWalls(plan, ["re"], makeId);
  assert.equal(result.plan.rooms.length, 1);
  assert.equal(areaOf(result.plan.rooms[0]), 20);
});

// ---- schema and floors ------------------------------------------------------------

test("old projects migrate to schema 2 without any geometry change", () => {
  const old = {
    ...base(),
    rooms: [
      {
        id: "R",
        floorId: "f1",
        name: "A",
        shape: "rectangle",
        x: 0,
        z: 0,
        width: 4,
        depth: 3,
        height: 3,
      },
    ],
    interiorWalls: [wall("w", 0, 5, 4, 5)],
    doors: [
      {
        id: "d",
        floorId: "f1",
        roomId: "R",
        wallSide: "north",
        offset: 1,
        width: 1,
      },
    ],
    sources: [{ id: "ap", floorId: "f1", x: 1, z: 1 }],
    cellular: { cables: [{ id: "c", from: "a", to: "b" }] },
  };
  const { plan, from, to, changes } = migratePlan(old);
  assert.equal(from, 1);
  assert.equal(to, PLAN_SCHEMA_VERSION);
  assert.equal(plan.schemaVersion, 2);
  for (const key of [
    "rooms",
    "interiorWalls",
    "doors",
    "windows",
    "sources",
    "cellular",
    "boundaries",
  ])
    assert.deepEqual(plan[key], old[key], key);
  assert.ok(changes.length >= 1);
  // idempotent, and a newer schema is opened unchanged
  assert.deepEqual(migratePlan(plan).plan, plan);
  const future = { ...plan, schemaVersion: 99 };
  assert.equal(migratePlan(future).plan, future);
  assert.equal(initialPlan().schemaVersion, PLAN_SCHEMA_VERSION);
});

test("migration repairs broken wall references of rooms found from walls", () => {
  const plan = addWalls(base(), box("r", 0, 0, 4, 4), counter()).plan;
  const broken = {
    ...plan,
    rooms: plan.rooms.map((r) => ({
      ...r,
      wallIds: [...r.wallIds, "gone"],
      holes: "bad",
    })),
  };
  const fixed = migratePlan(broken).plan;
  assert.deepEqual(fixed.rooms[0].wallIds, plan.rooms[0].wallIds);
  assert.equal(fixed.rooms[0].holes, undefined);
});

test("save and reload keep rooms found from walls identical", () => {
  const plan = addWalls(
    base(),
    [...box("o", 0, 0, 10, 10), ...box("i", 4, 4, 6, 6)],
    counter(),
  ).plan;
  const reloaded = migratePlan(JSON.parse(JSON.stringify(plan))).plan;
  assert.deepEqual(reloaded.rooms, plan.rooms);
  assert.deepEqual(reloaded.interiorWalls, plan.interiorWalls);
  assert.deepEqual(topologyIssues(reloaded), []);
});

test("copying a floor relinks the wall list of rooms found from walls", () => {
  const plan = {
    ...addWalls(base(), box("r", 0, 0, 4, 4), counter()).plan,
    images: {},
  };
  const ids = counter();
  const copy = duplicateFloor(
    plan,
    "f1",
    { id: "f2", name: "L2", elevation: 3 },
    () => `copy-${ids()}`,
  );
  const room = copy.rooms.find((r) => r.floorId === "f2");
  const walls = new Set(
    copy.interiorWalls.filter((w) => w.floorId === "f2").map((w) => w.id),
  );
  assert.equal(room.wallIds.length, 4);
  assert.ok(room.wallIds.every((id) => walls.has(id)));
  assert.deepEqual(validateTopology(copy, "f2"), []);
});
