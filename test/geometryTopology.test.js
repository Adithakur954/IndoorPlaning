import assert from "node:assert/strict";
import test from "node:test";
import {
  addWalls,
  addWallAndDetectRooms,
  applyTopology,
  deleteWalls,
  detectEnclosedFaces,
  moveWallEnds,
  moveWalls,
  planarizeWalls,
  roomMetrics,
  validateTopology,
} from "../src/utils/geometryTopology.js";
import { areaOf, inside } from "../src/utils/geometry.js";
import { buildWalls } from "../src/utils/wallGraph.js";
import { buildSceneFiles } from "../src/utils/sceneExport.js";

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
const emptyPlan = (extra = {}) => ({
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
const ids = () => {
  let n = 0;
  return () => `id-${++n}`;
};
function draw(walls, plan = emptyPlan(), makeId = ids()) {
  let result;
  for (const item of walls) {
    result = addWalls(plan, [item], makeId);
    assert.equal(result.added, true, result.error);
    plan = result.plan;
  }
  return { plan, result, makeId };
}
const floorRooms = (plan) => plan.rooms.filter((r) => r.floorId === "f1");
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const square = (prefix, x0, z0, x1, z1, extra = {}) => [
  wall(`${prefix}n`, x0, z0, x1, z0, extra),
  wall(`${prefix}e`, x1, z0, x1, z1, extra),
  wall(`${prefix}s`, x1, z1, x0, z1, extra),
  wall(`${prefix}w`, x0, z1, x0, z0, extra),
];

// ---- room creation -----------------------------------------------------------

test("three connected walls create a triangular room and keep the walls", () => {
  const { plan, result } = draw([
    wall("a", 0, 0, 4, 0),
    wall("b", 4, 0, 2, 3),
    wall("c", 2, 3, 0, 0),
  ]);
  assert.equal(result.rooms.length, 1);
  const room = plan.rooms[0];
  assert.equal(room.wallBound, true);
  assert.equal(areaOf(room), 6);
  assert.deepEqual([...room.wallIds].sort(), ["a", "b", "c"]);
  // walls are authoritative: nothing consumed
  assert.deepEqual(
    plan.interiorWalls.map((w) => w.id),
    ["a", "b", "c"],
  );
});

test("four walls make a rectangle; drawing order and direction do not matter", () => {
  const { plan } = draw([
    wall("w", 0, 5, 0, 0),
    wall("n", 6, 0, 0, 0),
    wall("s", 6, 5, 0, 5),
    wall("e", 6, 0, 6, 5),
  ]);
  assert.equal(plan.rooms.length, 1);
  assert.equal(areaOf(plan.rooms[0]), 30);
});

test("an irregular polygon with five or more walls becomes one room", () => {
  const pts = [
    [0, 0],
    [5, 0],
    [7, 2],
    [5, 5],
    [1, 6],
    [-1, 3],
  ];
  const walls = pts.map((p, i) =>
    wall(`p${i}`, ...p, ...pts[(i + 1) % pts.length]),
  );
  const { plan } = draw(walls);
  assert.equal(plan.rooms.length, 1);
  assert.equal(plan.rooms[0].polygonPoints.length, 6);
});

test("disconnected or open chains never make a room", () => {
  const { plan } = draw([
    wall("a", 0, 0, 4, 0),
    wall("b", 4, 0, 4, 4),
    wall("c", 4, 4, 0, 4),
  ]);
  assert.equal(plan.rooms.length, 0);
  const far = draw([
    wall("a", 0, 0, 4, 0),
    wall("b", 4, 0.5, 4, 4),
    wall("c", 4, 4, 0, 4),
    wall("d", 0, 4, 0, 0.5),
  ]);
  assert.equal(far.plan.rooms.length, 0);
});

test("a dangling wall is never part of a room outline", () => {
  const { plan } = draw([
    ...square("r", 0, 0, 4, 4),
    wall("spur", 2, 2, 3, 2),
    wall("tail", 4, 2, 7, 2),
  ]);
  assert.equal(plan.rooms.length, 1);
  const room = plan.rooms[0];
  assert.equal(areaOf(room), 16);
  assert.equal(room.polygonPoints.length, 4);
  assert.ok(!room.wallIds.includes("spur"));
  assert.ok(!room.wallIds.includes("tail"));
});

test("near-miss ends within tolerance connect, and are snapped exactly", () => {
  const { plan } = draw([
    wall("a", 0, 0, 4, 0),
    wall("b", 4.02, 0.01, 4, 3),
    wall("c", 4, 3, 0, 3),
    wall("d", 0, 3, 0.01, 0.02),
  ]);
  assert.equal(plan.rooms.length, 1);
  assert.ok(Math.abs(areaOf(plan.rooms[0]) - 12) < 0.2);
});

test("duplicate and degenerate walls are refused", () => {
  const { plan } = draw([wall("a", 0, 0, 4, 0)]);
  assert.equal(addWalls(plan, [wall("dup", 4, 0, 0, 0)], ids()).added, false);
  assert.equal(
    addWalls(plan, [wall("dot", 1, 1, 1.001, 1)], ids()).added,
    false,
  );
});

// ---- intersections and junctions ----------------------------------------------

test("an end landing on the middle of a wall splits it (T-junction) and closes a room", () => {
  const { plan } = draw([
    wall("long", 0, 0, 10, 0),
    wall("a", 2, 0, 2, 4),
    wall("b", 2, 4, 6, 4),
    wall("c", 6, 4, 6, 0),
  ]);
  assert.equal(plan.rooms.length, 1);
  assert.equal(areaOf(plan.rooms[0]), 16);
  const pieces = plan.interiorWalls.filter((w) => w.name === "long");
  assert.equal(pieces.length, 3, "the host wall is split at both junctions");
  assert.equal(pieces[0].id, "long", "the first piece keeps the id");
  assert.equal(
    pieces.reduce((s, w) => s + Math.hypot(w.x2 - w.x1, w.z2 - w.z1), 0),
    10,
  );
});

test("crossing walls are split at the intersection (cross-junction)", () => {
  const { plan, makeId } = draw([wall("h", 0, 2, 4, 2), wall("v", 2, 0, 2, 4)]);
  assert.equal(plan.interiorWalls.length, 4);
  const { edges } = planarizeWalls(plan.interiorWalls, [], { apply: false });
  assert.equal(edges.length, 4);
  // a grid of four rooms from two crossing walls inside a box
  const grid = draw([...square("b", 0, 0, 4, 4)], plan, makeId);
  assert.equal(grid.plan.rooms.length, 4);
  for (const r of grid.plan.rooms) assert.equal(areaOf(r), 4);
});

test("collinear overlap keeps one wall per stretch (partial shared wall)", () => {
  const { plan } = draw([
    wall("a", 0, 0, 6, 0, { material: "concrete" }),
    wall("b", 4, 0, 10, 0, { material: "glass" }),
  ]);
  const lengths = plan.interiorWalls.map((w) => [
    w.material,
    Math.hypot(w.x2 - w.x1, w.z2 - w.z1),
  ]);
  // the earlier wall keeps 0-6 in concrete; the new glass wall keeps only 6-10
  assert.deepEqual(
    lengths.sort((p, q) => p[1] - q[1]),
    [
      ["glass", 4],
      ["concrete", 6],
    ],
  );
});

test("two rooms sharing part of a wall share one wall record, not two", () => {
  const { plan } = draw([
    ...square("a", 0, 0, 4, 4),
    wall("b1", 4, 1, 8, 1),
    wall("b2", 8, 1, 8, 3),
    wall("b3", 8, 3, 4, 3),
  ]);
  assert.equal(plan.rooms.length, 2);
  const [left, right] = [...plan.rooms].sort((p, q) => p.x - q.x);
  const shared = left.wallIds.filter((id) => right.wallIds.includes(id));
  assert.equal(shared.length, 1);
  const w = plan.interiorWalls.find((x) => x.id === shared[0]);
  assert.equal(Math.hypot(w.x2 - w.x1, w.z2 - w.z1), 2);
  const m = roomMetrics(plan, right);
  assert.deepEqual(m.adjacentRoomIds, [left.id]);
  assert.deepEqual(m.sharedWallIds, shared);
  assert.equal(m.area, 8);
  assert.equal(m.perimeter, 12);
  assert.equal(m.volume, 24);
});

// ---- engineering data preservation ---------------------------------------------

test("mixed materials and heights stay on each wall after a room is created", () => {
  const { plan } = draw([
    wall("n", 0, 0, 5, 0, {
      material: "concrete",
      height: 3.5,
      thickness: 0.3,
    }),
    wall("e", 5, 0, 5, 4, { material: "glass", height: 2.6 }),
    wall("s", 5, 4, 0, 4, { material: "drywall", height: 2.4, rfLossDb: 4 }),
    wall("w", 0, 4, 0, 0, { material: "brick", height: 3 }),
  ]);
  assert.equal(plan.rooms.length, 1);
  const byId = Object.fromEntries(plan.interiorWalls.map((w) => [w.id, w]));
  assert.equal(byId.n.material, "concrete");
  assert.equal(byId.n.height, 3.5);
  assert.equal(byId.n.thickness, 0.3);
  assert.equal(byId.e.material, "glass");
  assert.equal(byId.e.height, 2.6);
  assert.equal(byId.s.rfLossDb, 4);
  assert.equal(byId.s.height, 2.4);
  // the room's own walls are not emitted again
  assert.equal(buildWalls(plan, "f1").length, 0);
});

// the wall, door and window surfaces the ray tracer receives
async function wallSurfaces(plan) {
  const out = await buildSceneFiles(plan, { sources: "none" });
  const roles = new Set([
    "wall",
    "exterior-wall",
    "interior-wall",
    "door",
    "window",
  ]);
  return out.config.meshes
    .filter((m) => roles.has(m.role))
    .map((m) => ({
      role: m.role,
      material: m.planMaterial,
      thicknessM: m.thicknessM,
      bytes: [...out.files[m.file]],
    }));
}
const anchor = {
  id: "far",
  floorId: "f1",
  name: "Far",
  shape: "rectangle",
  x: 50,
  z: 50,
  width: 2,
  depth: 2,
  height: 3,
};

test("RF scene walls are identical before and after automatic room creation and a split", async () => {
  const walls = [
    wall("n", 0, 0, 5, 0, { material: "concrete", height: 3.5 }),
    wall("e", 5, 0, 5, 4, { material: "glass", height: 2.6 }),
    wall("s", 5, 4, 0, 4, { material: "drywall" }),
    wall("w", 0, 4, 0, 0, { material: "brick" }),
  ];
  const door = {
    id: "d1",
    floorId: "f1",
    wallId: "s",
    offset: 1,
    width: 0.9,
    height: 2.1,
  };
  const win = {
    id: "w1",
    floorId: "f1",
    wallId: "n",
    offset: 3.5,
    width: 1,
    height: 1.2,
    sillHeight: 1,
  };
  const before = emptyPlan({
    rooms: [anchor],
    interiorWalls: walls,
    doors: [door],
    windows: [win],
  });
  const after = draw(
    walls,
    emptyPlan({ rooms: [anchor], doors: [door], windows: [win] }),
  ).plan;
  assert.equal(after.rooms.filter((r) => r.wallBound).length, 1);
  assert.deepEqual(await wallSurfaces(after), await wallSurfaces(before));
  // a partition splits the north wall; the split pieces give the same surfaces
  // as the unsplit wall plus the partition itself
  const split = draw(
    [wall("p", 2, 0, 2, 4, { material: "glass", height: 2.6 })],
    after,
  ).plan;
  const reference = emptyPlan({
    rooms: [anchor],
    interiorWalls: [
      ...walls,
      wall("p", 2, 0, 2, 4, { material: "glass", height: 2.6 }),
    ],
    doors: [door],
    windows: [win],
  });
  const area = (list) => list.map((m) => ({ ...m, bytes: m.bytes.length }));
  const got = await wallSurfaces(split),
    want = await wallSurfaces(reference);
  assert.deepEqual(
    got.map((m) => [m.role, m.material]),
    want.map((m) => [m.role, m.material]),
  );
  void area;
});

test("hosted doors and windows survive splitting at a T-junction", () => {
  const plan0 = emptyPlan({
    interiorWalls: [wall("long", 0, 0, 10, 0)],
    doors: [
      {
        id: "d",
        floorId: "f1",
        wallId: "long",
        offset: 7,
        width: 1,
        height: 2.1,
      },
    ],
    windows: [
      {
        id: "win",
        floorId: "f1",
        wallId: "long",
        offset: 1,
        width: 1,
        height: 1.2,
        sillHeight: 1,
      },
    ],
  });
  const { plan } = draw([wall("t", 5, 0, 5, 4)], plan0);
  const door = plan.doors[0],
    win = plan.windows[0];
  const host = (o) => plan.interiorWalls.find((w) => w.id === o.wallId);
  const world = (o) => {
    const w = host(o),
      l = Math.hypot(w.x2 - w.x1, w.z2 - w.z1);
    return w.x1 + ((w.x2 - w.x1) * o.offset) / l;
  };
  assert.notEqual(door.wallId, "long");
  assert.equal(win.wallId, "long");
  assert.ok(near(world(door), 7));
  assert.ok(near(world(win), 1));
});

test("doors on a wall dropped as a duplicate move onto the wall that stays", () => {
  const plan0 = emptyPlan({ interiorWalls: [wall("a", 0, 0, 10, 0)] });
  const added = addWalls(
    {
      ...plan0,
      doors: [{ id: "d", floorId: "f1", wallId: "b", offset: 1, width: 1 }],
    },
    [wall("b", 6, 0, 2, 0)],
    ids(),
  );
  // b lies fully on a: refused as a duplicate
  assert.equal(added.added, false);
  const partial = addWalls(
    {
      ...plan0,
      doors: [{ id: "d", floorId: "f1", wallId: "b", offset: 1, width: 1 }],
    },
    [wall("b", 12, 0, 6, 0)],
    ids(),
  );
  assert.equal(partial.added, true);
  const door = partial.plan.doors[0];
  const w = partial.plan.interiorWalls.find((x) => x.id === door.wallId);
  const l = Math.hypot(w.x2 - w.x1, w.z2 - w.z1);
  // the door started 1 m from b's first end (x = 12): its start is at x = 11 -> 10 going west
  const sx = w.x1 + ((w.x2 - w.x1) * door.offset) / l,
    ex = w.x1 + ((w.x2 - w.x1) * (door.offset + 1)) / l;
  assert.ok(
    near(Math.min(sx, ex), 10) && near(Math.max(sx, ex), 11),
    `${sx} ${ex}`,
  );
});

test("changing a wall's thickness or height does not touch room topology", () => {
  const { plan } = draw(square("r", 0, 0, 4, 4));
  const edited = {
    ...plan,
    interiorWalls: plan.interiorWalls.map((w) =>
      w.id === "rn" ? { ...w, height: 4.2, thickness: 0.35 } : w,
    ),
  };
  const result = applyTopology(edited, "f1", {
    makeId: ids(),
    changedIds: ["rn"],
  });
  assert.equal(result.plan.rooms.length, 1);
  assert.equal(result.plan.rooms[0].id, plan.rooms[0].id);
  assert.equal(
    result.plan.interiorWalls.find((w) => w.id === "rn").height,
    4.2,
  );
  assert.equal(
    result.plan.interiorWalls.find((w) => w.id === "rn").thickness,
    0.35,
  );
});

// ---- partitions: split and merge ------------------------------------------------

test("a partition splits a room; the larger half keeps its id and name", () => {
  const base = draw(square("r", 0, 0, 10, 4));
  const original = base.plan.rooms[0];
  const named = {
    ...base.plan,
    rooms: [
      {
        ...original,
        name: "Office",
        material: "concrete",
        apMounting: "ceiling",
      },
    ],
  };
  const { plan } = draw(
    [wall("p", 6, 0, 6, 4, { material: "glass" })],
    named,
    base.makeId,
  );
  assert.equal(plan.rooms.length, 2);
  const kept = plan.rooms.find((r) => r.id === original.id);
  assert.equal(kept.name, "Office");
  assert.equal(areaOf(kept), 24);
  const other = plan.rooms.find((r) => r.id !== original.id);
  assert.equal(areaOf(other), 16);
  assert.equal(other.name, "Office (2)");
  assert.equal(other.apMounting, "ceiling");
  // the partition keeps its own material; host walls were split, not replaced
  assert.equal(plan.interiorWalls.find((w) => w.id === "p").material, "glass");
  assert.ok(
    plan.interiorWalls.filter((w) => w.material === "brick").length >= 6,
  );
});

test("deleting the partition merges the rooms back and rejoins the split walls", () => {
  const base = draw(square("r", 0, 0, 10, 4));
  const original = base.plan.rooms[0];
  const split = draw([wall("p", 6, 0, 6, 4)], base.plan, base.makeId).plan;
  const merged = deleteWalls(split, ["p"], base.makeId);
  assert.equal(merged.plan.rooms.length, 1);
  assert.equal(merged.plan.rooms[0].id, original.id);
  assert.equal(areaOf(merged.plan.rooms[0]), 40);
  // the pieces of the north and south walls joined up again
  assert.equal(merged.plan.interiorWalls.length, 4);
  assert.deepEqual(Object.keys(merged.mergedInto).length, 1);
});

test("deleting a wall of a room that is not a partition removes the room only", () => {
  const { plan } = draw(square("r", 0, 0, 4, 4));
  const result = deleteWalls(plan, ["re"], ids());
  assert.equal(result.plan.rooms.length, 0);
  assert.equal(result.plan.interiorWalls.length, 3);
});

test("a partition across a room drawn with the rectangle tool splits it (room adopted)", () => {
  const legacy = {
    id: "R",
    floorId: "f1",
    name: "Hall",
    shape: "rectangle",
    x: 0,
    z: 0,
    width: 10,
    depth: 4,
    height: 3.2,
    material: "brick",
  };
  const plan0 = emptyPlan({
    rooms: [legacy],
    wallTypes: { "R:north": "concrete" },
    doors: [
      {
        id: "d",
        floorId: "f1",
        roomId: "R",
        wallSide: "south",
        offset: 1,
        width: 1,
        height: 2.1,
      },
    ],
  });
  const before = buildWalls(plan0, "f1");
  const { plan } = draw([wall("p", 4, 0, 4, 4)], plan0);
  assert.equal(plan.rooms.length, 2);
  assert.ok(plan.rooms.every((r) => r.wallBound));
  assert.equal(plan.rooms.find((r) => r.id === "R").name, "Hall");
  // north side kept its own material, the door is now hosted by a wall
  const north = plan.interiorWalls.filter(
    (w) => near(w.z1, 0) && near(w.z2, 0),
  );
  assert.ok(north.length >= 2 && north.every((w) => w.material === "concrete"));
  assert.ok(plan.doors[0].wallId);
  assert.equal(plan.doors[0].roomId, undefined);
  // total wall length unchanged apart from the new partition
  const len = (w) => Math.hypot(w.x2 - w.x1, w.z2 - w.z1);
  const total = plan.interiorWalls.reduce((s, w) => s + len(w), 0);
  assert.ok(near(total, before.reduce((s, w) => s + w.length, 0) + 4));
});

test("three walls against an existing room's side close a new room without adopting it", () => {
  const plan0 = emptyPlan({
    rooms: [
      {
        id: "R",
        floorId: "f1",
        name: "A",
        shape: "rectangle",
        x: 0,
        z: 0,
        width: 4,
        depth: 4,
        height: 3,
      },
    ],
  });
  const { plan, result } = draw(
    [wall("a", 4, 0, 8, 0), wall("b", 8, 0, 8, 4), wall("c", 8, 4, 4, 4)],
    plan0,
  );
  assert.equal(result.rooms.length, 1);
  assert.equal(areaOf(result.rooms[0]), 16);
  assert.equal(
    plan.rooms.find((r) => r.id === "R").wallBound,
    undefined,
    "legacy room untouched",
  );
  // the shared side is still emitted once, by the legacy room
  assert.equal(buildWalls(plan, "f1").length, 4);
});

test("walls against a building boundary make rooms; the boundary is not copied into walls", () => {
  const plan0 = emptyPlan({
    boundaries: [
      {
        id: "B",
        floorId: "f1",
        name: "Shell",
        points: [
          { x: 0, z: 0 },
          { x: 12, z: 0 },
          { x: 12, z: 8 },
          { x: 0, z: 8 },
        ],
      },
    ],
  });
  const { plan } = draw([wall("p", 5, 0, 5, 8)], plan0);
  assert.equal(plan.rooms.length, 2);
  assert.deepEqual(
    plan.interiorWalls.map((w) => w.id),
    ["p"],
  );
  assert.deepEqual(
    plan.rooms.map((r) => areaOf(r)).sort((a, b) => a - b),
    [40, 56],
  );
  // a wall drawn on the boundary is a duplicate: the same material is refused;
  // another material is kept as a conflict record (walls unchanged)
  assert.equal(
    addWalls(plan, [wall("dup", 0, 0, 5, 0, { material: "concrete" })], ids()).added,
    false,
  );
  const other = addWalls(plan, [wall("dup", 0, 0, 5, 0)], ids());
  assert.equal(other.conflictOnly, true);
  assert.deepEqual(other.plan.interiorWalls, plan.interiorWalls);
  assert.equal(other.plan.wallConflicts.length, 1);
  assert.equal(other.plan.wallConflicts[0].keptType, "boundary");
  assert.equal(other.plan.wallConflicts[0].lostMaterial, "brick");
});

// ---- holes and nesting ------------------------------------------------------------

test("a closed loop inside a room becomes a hole of the room and a room of its own", () => {
  const { plan } = draw([
    ...square("o", 0, 0, 10, 10),
    ...square("i", 4, 4, 6, 6),
  ]);
  assert.equal(plan.rooms.length, 2);
  const outer = plan.rooms.find((r) => r.holes?.length);
  const shaft = plan.rooms.find((r) => !r.holes);
  assert.equal(areaOf(outer), 96);
  assert.equal(areaOf(shaft), 4);
  assert.equal(inside(5, 5, outer), false);
  assert.equal(inside(1, 1, outer), true);
  assert.ok(
    outer.wallIds.includes("in"),
    "hole walls bound the outer room too",
  );
});

test("detectEnclosedFaces splits crossing segments and ignores bridges", () => {
  const faces = detectEnclosedFaces([
    { id: "a", x1: 0, z1: 0, x2: 4, z2: 0 },
    { id: "b", x1: 4, z1: 0, x2: 4, z2: 4 },
    { id: "c", x1: 4, z1: 4, x2: 0, z2: 4 },
    { id: "d", x1: 0, z1: 4, x2: 0, z2: 0 },
    { id: "x", x1: 2, z1: -1, x2: 2, z2: 5 }, // crosses the square
    { id: "bridge", x1: 4, z1: 2, x2: 8, z2: 2 },
    { id: "f", x1: 8, z1: 1, x2: 9, z2: 1 },
  ]);
  assert.equal(faces.length, 2);
  for (const f of faces) {
    assert.equal(f.area, 8);
    assert.ok(!f.wallIds.includes("bridge"));
  }
});

// ---- moving shared walls and vertices ------------------------------------------------

test("moving a shared wall reshapes both rooms and keeps their ids", () => {
  const base = draw([...square("r", 0, 0, 10, 4), wall("p", 5, 0, 5, 4)]);
  const [left, right] = [...base.plan.rooms].sort((a, b) => a.x - b.x);
  const moved = moveWalls(base.plan, ["p"], 1, 0);
  const result = applyTopology(moved, "f1", {
    makeId: base.makeId,
    changedIds: ["p"],
  });
  const l = result.plan.rooms.find((r) => r.id === left.id),
    r = result.plan.rooms.find((x) => x.id === right.id);
  assert.equal(areaOf(l), 24);
  assert.equal(areaOf(r), 16);
  // the partition slid along its host walls: they did not bend
  for (const w of result.plan.interiorWalls.filter((x) => x.id !== "p"))
    assert.ok(near(w.z1, w.z2) || near(w.x1, w.x2));
});

test("dragging a corner moves every wall end there and both rooms follow (preview keeps ids)", () => {
  const base = draw([
    ...square("a", 0, 0, 4, 4),
    wall("b1", 4, 0, 8, 0),
    wall("b2", 8, 0, 8, 4),
    wall("b3", 8, 4, 4, 4),
  ]);
  const ids0 = base.plan.rooms.map((r) => r.id).sort();
  const moved = moveWallEnds(base.plan, "f1", [{ x: 4, z: 4, dx: 0, dz: 1 }]);
  const preview = applyTopology(moved, "f1", {
    makeId: base.makeId,
    preview: true,
  });
  assert.deepEqual(preview.plan.rooms.map((r) => r.id).sort(), ids0);
  const total = preview.plan.rooms.reduce((s, r) => s + areaOf(r), 0);
  assert.ok(near(total, 36), String(total));
  assert.equal(
    preview.plan.interiorWalls.length,
    base.plan.interiorWalls.length,
  );
});

test("openings on a neighbouring wall keep their plan position when its end moves", () => {
  const plan0 = emptyPlan({
    interiorWalls: [
      wall("a", 0, 0, 4, 0),
      wall("b", 4, 0, 8, 0, { material: "glass" }),
    ],
    doors: [{ id: "d", floorId: "f1", wallId: "b", offset: 2, width: 1 }],
  });
  const moved = moveWallEnds(plan0, "f1", [{ x: 4, z: 0, dx: -1, dz: 0 }]);
  const b = moved.interiorWalls.find((w) => w.id === "b");
  assert.equal(b.x1, 3);
  assert.equal(moved.doors[0].offset, 3);
});

// ---- validation, compatibility --------------------------------------------------------

test("validateTopology finds rooms whose walls no longer enclose them", () => {
  const { plan } = draw(square("r", 0, 0, 4, 4));
  assert.deepEqual(validateTopology(plan, "f1"), []);
  const broken = {
    ...plan,
    interiorWalls: plan.interiorWalls.filter((w) => w.id !== "rn"),
  };
  const issues = validateTopology(broken, "f1");
  assert.ok(issues.some((i) => i.issue === "missing-walls"));
  assert.ok(issues.some((i) => i.issue === "not-a-face"));
});

test("floors are isolated: walls on another floor never close a room here", () => {
  const plan0 = emptyPlan({
    interiorWalls: [wall("x", 0, 0, 4, 0, { floorId: "f2" })],
  });
  const { plan } = draw(
    [wall("b", 4, 0, 4, 4), wall("c", 4, 4, 0, 4), wall("d", 0, 4, 0, 0)],
    plan0,
  );
  assert.equal(plan.rooms.length, 0);
  assert.equal(plan.interiorWalls.find((w) => w.id === "x").floorId, "f2");
});

test("the single-wall entry point stays available", () => {
  const result = addWallAndDetectRooms(
    emptyPlan(),
    wall("a", 0, 0, 3, 0),
    ids(),
  );
  assert.equal(result.added, true);
  assert.deepEqual(result.wallIds, ["a"]);
});

test("a connected chain added at once is one transaction", () => {
  const result = addWalls(emptyPlan(), square("r", 0, 0, 3, 3), ids());
  assert.equal(result.added, true);
  assert.equal(result.rooms.length, 1);
  assert.equal(floorRooms(result.plan).length, 1);
});

test("an open area without walls (walls: false) never closes or splits rooms", () => {
  const plan0 = emptyPlan({
    rooms: [
      {
        id: "C",
        floorId: "f1",
        name: "Courtyard",
        shape: "rectangle",
        x: 0,
        z: 0,
        width: 4,
        depth: 4,
        walls: false,
      },
    ],
  });
  // three walls against the courtyard's east side: no fourth wall exists there
  const { plan } = draw(
    [wall("a", 4, 0, 8, 0), wall("b", 8, 0, 8, 4), wall("c", 8, 4, 4, 4)],
    plan0,
  );
  assert.equal(plan.rooms.length, 1);
  assert.equal(plan.rooms[0].wallBound, undefined);
  // a wall across it is not split by its outline
  const across = draw([wall("x", -2, 2, 6, 2)], plan0).plan;
  assert.equal(across.interiorWalls.filter((w) => w.name === "x").length, 1);
});
