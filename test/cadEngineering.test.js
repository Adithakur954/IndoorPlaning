// Engineering correctness of the CAD wall model (roadmap priority 1): per-wall
// thickness everywhere, shared-wall conflicts, router policies of rooms found
// from walls, openings crossed by walls, prediction invalidation and RF
// surface consistency across topology edits.
import assert from "node:assert/strict";
import test from "node:test";
import {
  addWalls,
  applyTopology,
  deleteWalls,
  moveWalls,
  resolveWallConflict,
  roomMetrics,
  syncWallBoundRooms,
  wallConflictsOf,
} from "../src/utils/geometryTopology.js";
import {
  floorWallSegments,
  floorWallSolids,
  footprintArea,
  ownerOfFace,
  parseThickness,
  wallFootprints,
  wallThicknessOf,
} from "../src/utils/wallSolids.js";
import { buildWalls } from "../src/utils/wallGraph.js";
import { buildSceneFiles } from "../src/utils/sceneExport.js";
import { floorRoutingInput } from "../src/infra/core/planGeometry.js";
import { buildingStamp, planStamp } from "../src/utils/savedResults.js";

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
const ids = (prefix = "id") => {
  let n = 0;
  return () => `${prefix}-${++n}`;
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
const square = (prefix, x0, z0, x1, z1, extra = {}) => [
  wall(`${prefix}n`, x0, z0, x1, z0, extra),
  wall(`${prefix}e`, x1, z0, x1, z1, extra),
  wall(`${prefix}s`, x1, z1, x0, z1, extra),
  wall(`${prefix}w`, x0, z1, x0, z0, extra),
];
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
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

// ---- RF surfaces: area per (material, thickness), whatever the wall records -----

function plyArea(bytes) {
  const text = new TextDecoder().decode(bytes.slice(0, 400));
  const headerEnd = text.indexOf("end_header\n") + "end_header\n".length;
  const vCount = Number(/element vertex (\d+)/.exec(text)[1]);
  const fCount = Number(/element face (\d+)/.exec(text)[1]);
  const view = new DataView(bytes.buffer, bytes.byteOffset + headerEnd);
  const v = (i) => [0, 1, 2].map((k) => view.getFloat32(i * 12 + k * 4, true));
  let area = 0,
    o = vCount * 12;
  for (let f = 0; f < fCount; f++) {
    o += 1;
    const [a, b, c] = [0, 1, 2].map((k) => view.getUint32(o + k * 4, true));
    o += 12;
    const [p, q, r] = [v(a), v(b), v(c)];
    const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]],
      w = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
    area +=
      Math.hypot(
        u[1] * w[2] - u[2] * w[1],
        u[2] * w[0] - u[0] * w[2],
        u[0] * w[1] - u[1] * w[0],
      ) / 2;
  }
  return area;
}
// wall roles are names only (the radio material and thickness are what the
// simulation uses), so surfaces are compared per material and thickness
async function rfSurfaces(plan) {
  const out = await buildSceneFiles(plan, { sources: "none" });
  const wallRoles = new Set(["wall", "exterior-wall", "interior-wall"]);
  const sums = {};
  for (const m of out.config.meshes) {
    if (!wallRoles.has(m.role) && m.role !== "door" && m.role !== "window")
      continue;
    const key = `${wallRoles.has(m.role) ? "wall" : m.role}|${m.radioMaterial}|${m.thicknessM}`;
    sums[key] = (sums[key] || 0) + plyArea(out.files[m.file]);
  }
  return Object.fromEntries(
    Object.entries(sums)
      .sort()
      .map(([k, v]) => [k, Math.round(v * 1e4) / 1e4]),
  );
}

// ---- thickness -----------------------------------------------------------------

test("a wall's thickness: its own, else its material's, else the plan's", () => {
  const plan = {
    wallThickness: 0.25,
    materialOverrides: { concrete: { thicknessM: 0.3 } },
  };
  assert.equal(wallThicknessOf({ material: "brick" }, plan), 0.25);
  assert.equal(wallThicknessOf({ material: "concrete" }, plan), 0.3);
  assert.equal(wallThicknessOf({ material: "concrete", thickness: 0.12 }, plan), 0.12);
  assert.equal(wallThicknessOf({ material: "brick" }, {}), 0.2);
  // a broken value falls back instead of producing a zero-thickness wall
  assert.equal(wallThicknessOf({ material: "brick", thickness: "x" }, plan), 0.25);
  assert.equal(wallThicknessOf({ material: "brick", thickness: 7 }, plan), 0.25);
  assert.deepEqual(parseThickness(""), { value: null });
  assert.deepEqual(parseThickness("0.15"), { value: 0.15 });
  assert.ok(parseThickness("0").error);
  assert.ok(parseThickness("3").error);
});

test("the RF export gives a wall with its own thickness its own mesh at that thickness", async () => {
  const plan = emptyPlan({
    rooms: [anchor],
    interiorWalls: [
      wall("thick", 0, 0, 4, 0, { material: "concrete", thickness: 0.35 }),
      wall("plain", 0, 2, 4, 2, { material: "concrete" }),
      // its own thickness equals the default: no separate mesh
      wall("same", 0, 4, 4, 4, { material: "concrete", thickness: 0.2 }),
    ],
  });
  const out = await buildSceneFiles(plan, { sources: "none" });
  const walls = out.config.meshes.filter((m) => m.role === "interior-wall");
  assert.deepEqual(
    walls.map((m) => [m.file, m.thicknessM]).sort(),
    [
      ["meshes/interior-wall__concrete.ply", 0.2],
      ["meshes/interior-wall__concrete__t350mm.ply", 0.35],
    ],
  );
  assert.ok(out.files["scene.xml"].includes('id="mesh-interior-wall-concrete-t350mm"'));
  // two walls in the default mesh, one in the thick one
  assert.ok(near(plyArea(out.files["meshes/interior-wall__concrete.ply"]), 24, 1e-4));
  assert.ok(near(plyArea(out.files["meshes/interior-wall__concrete__t350mm.ply"]), 12, 1e-4));
});

test("a plan without per-wall thickness exports exactly as before (same files and names)", async () => {
  const plan = emptyPlan({
    rooms: [anchor],
    interiorWalls: [wall("a", 0, 0, 4, 0), wall("b", 0, 2, 4, 2, { material: "glass" })],
  });
  const out = await buildSceneFiles(plan, { sources: "none" });
  assert.deepEqual(
    out.config.meshes.filter((m) => m.role === "interior-wall").map((m) => m.file),
    ["meshes/interior-wall__brick.ply", "meshes/interior-wall__glass.ply"],
  );
});

// ---- junction geometry ------------------------------------------------------------

const seg = (id, ax, az, bx, bz, thickness) => ({
  id,
  a: { x: ax, z: az },
  b: { x: bx, z: bz },
  thickness,
});
// union area of footprints is their sum when they do not overlap
const totalArea = (fps) => [...fps.values()].reduce((s, f) => s + footprintArea(f), 0);

test("an L corner is mitred: no overlap and no gap, at each wall's own thickness", () => {
  const fps = wallFootprints([seg("a", 0, 0, 4, 0, 0.2), seg("b", 4, 0, 4, 3, 0.4)]);
  // outer corner at (4.2, -0.1), inner at (3.8, 0.1)
  const a = fps.get("a").polygon;
  assert.ok(near(a[1].x, 4.2) && near(a[1].z, -0.1));
  assert.ok(near(a[2].x, 3.8) && near(a[2].z, 0.1));
  // the solid L: (4.2 x 0.2 strip) + (0.4 x 2.9 strip) = 0.84 + 1.16
  assert.ok(near(totalArea(fps), 0.84 + 0.4 * 3.1 - 0.4 * 0.2, 1e-9));
});

test("T-junctions: an unsplit partition stops at the host's face; a split one joins without overlap", () => {
  const unsplit = wallFootprints([seg("h", 0, 0, 4, 0, 0.2), seg("s", 2, 0, 2, 3, 0.1)]);
  const s = unsplit.get("s").polygon;
  assert.ok(s.every((p) => p.z >= 0.1 - 1e-9), "the partition starts at the host's face");
  const split = wallFootprints([
    seg("h1", 0, 0, 2, 0, 0.2),
    seg("h2", 2, 0, 4, 0, 0.2),
    seg("s", 2, 0, 2, 3, 0.1),
  ]);
  // host 4 x 0.2 plus the partition from the host's face: 0.1 x 2.9
  assert.ok(near(totalArea(split), 0.8 + 0.29, 1e-9));
  assert.ok(near(totalArea(unsplit), 0.8 + 0.29, 1e-9));
});

test("a cross junction and free ends: square ends, no overlap at the crossing", () => {
  const fps = wallFootprints([
    seg("w", -2, 0, 0, 0, 0.2),
    seg("e", 0, 0, 2, 0, 0.2),
    seg("n", 0, -2, 0, 0, 0.2),
    seg("s", 0, 0, 0, 2, 0.2),
  ]);
  // two 4 x 0.2 bars crossing: 0.8 + 0.8 - 0.04
  assert.ok(near(totalArea(fps), 1.56, 1e-9));
  const w = fps.get("w").polygon;
  assert.ok(near(w[0].x, -2) && near(w[3].x, -2), "a free end is square");
});

test("3D solids: one batch per material, every triangle traced back to its wall", () => {
  const { plan } = draw([
    ...square("r", 0, 0, 4, 3, { material: "brick" }),
    wall("p", 2, 0, 2, 3, { material: "glass", thickness: 0.1 }),
  ]);
  const groups = floorWallSolids(plan, "f1", { merged: buildWalls(plan, "f1") });
  assert.deepEqual(groups.map((g) => g.material).sort(), ["brick", "glass"]);
  const glass = groups.find((g) => g.material === "glass");
  assert.equal(glass.positions.length % 9, 0);
  const owner = ownerOfFace(glass, 0).owner;
  assert.equal(owner.type, "wall");
  assert.ok(plan.interiorWalls.some((w) => w.id === owner.id && w.material === "glass"));
  // every wall of the plan has triangles
  const owners = new Set(groups.flatMap((g) => g.ranges.map((r) => r.owner.id)));
  for (const w of plan.interiorWalls) assert.ok(owners.has(w.id), w.id);
  // the partition's footprint uses its own thickness
  const segs = floorWallSegments(plan, "f1", buildWalls(plan, "f1"));
  assert.equal(segs.find((s) => s.id === owner.id).thickness, 0.1);
});

test("a room's net area runs inside its walls' faces at each wall's thickness", () => {
  const { plan } = draw(square("r", 0, 0, 4, 3));
  const room = plan.rooms[0];
  assert.ok(near(roomMetrics(plan, room).netArea, 3.8 * 2.8, 1e-9));
  const thick = {
    ...plan,
    interiorWalls: plan.interiorWalls.map((w) =>
      w.id === "re" ? { ...w, thickness: 0.6 } : w,
    ),
  };
  // the east wall eats 0.3 m instead of 0.1 m
  assert.ok(near(roomMetrics(thick, room).netArea, 3.6 * 2.8, 1e-9));
  assert.equal(roomMetrics(thick, room).walls.find((w) => w.id === "re").thickness, 0.6);
});

// ---- shared-wall conflicts ----------------------------------------------------------

test("a wall drawn on an existing wall with another material is recorded, not lost", () => {
  const { plan, makeId } = draw(square("r", 0, 0, 4, 3, { material: "drywall" }));
  const result = addWalls(plan, [wall("dup", 0, 0, 4, 0, { material: "concrete", height: 3.4 })], makeId);
  assert.equal(result.plan.interiorWalls.some((w) => w.id === "dup"), false);
  assert.equal(result.plan.wallConflicts.length, 1);
  const c = result.plan.wallConflicts[0];
  assert.equal(c.keptType, "wall");
  assert.equal(c.keptMaterial, "drywall");
  assert.equal(c.lostMaterial, "concrete");
  assert.equal(c.lostHeight, 3.4);
  assert.ok(result.warnings.some((w) => /merged into it/.test(w)));
  const room = result.plan.rooms[0];
  assert.equal(wallConflictsOf(result.plan, "f1", room).length, 1);
  // the same material again is no conflict
  const same = addWalls(plan, [wall("dup2", 0, 0, 4, 0, { material: "drywall" })], makeId);
  assert.equal((same.plan.wallConflicts || []).length, 0);
});

test("settling a conflict: keep, or use the dropped wall's properties on the shared stretch only", () => {
  const { plan, makeId } = draw([wall("long", 0, 0, 10, 0, { material: "drywall" })]);
  const result = addWalls(plan, [wall("dup", 2, 0, 5, 0, { material: "concrete", height: 3.5 })], makeId);
  const c = result.plan.wallConflicts[0];
  assert.ok(near(Math.hypot(c.x2 - c.x1, c.z2 - c.z1), 3));
  const kept = resolveWallConflict(result.plan, c.id, "kept", makeId);
  assert.equal(kept.plan.wallConflicts.length, 0);
  assert.deepEqual(kept.plan.interiorWalls, result.plan.interiorWalls);
  const lost = resolveWallConflict(result.plan, c.id, "lost", makeId);
  assert.equal(lost.error, undefined);
  assert.equal(lost.plan.wallConflicts.length, 0);
  const byMaterial = (m) =>
    lost.plan.interiorWalls
      .filter((w) => w.material === m)
      .reduce((s, w) => s + Math.hypot(w.x2 - w.x1, w.z2 - w.z1), 0);
  assert.ok(near(byMaterial("concrete"), 3, 1e-9));
  assert.ok(near(byMaterial("drywall"), 7, 1e-9));
  assert.equal(lost.plan.interiorWalls.find((w) => w.material === "concrete").height, 3.5);
  // the first piece keeps the wall's id
  assert.ok(lost.plan.interiorWalls.some((w) => w.id === "long"));
});

test("adopting a legacy room next to another: the shared side's material is kept as a conflict and can be applied", async () => {
  const roomA = { id: "A", floorId: "f1", name: "A", shape: "rectangle", x: 0, z: 0, width: 4, depth: 3, height: 3 };
  const roomB = { id: "B", floorId: "f1", name: "B", shape: "rectangle", x: 4, z: 0, width: 4, depth: 3, height: 3 };
  const plan0 = emptyPlan({
    rooms: [roomA, roomB],
    wallTypes: { "A:east": "concrete", "B:west": "glass" },
  });
  const makeId = ids("w");
  // a partition across A: A becomes walls; its east side lies on B's west side
  const r1 = addWalls(plan0, [wall("p", 2, 0, 2, 3, { material: "drywall" })], makeId);
  assert.equal(r1.added, true, r1.error);
  const conflicts = r1.plan.wallConflicts || [];
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].keptType, "room");
  assert.equal(conflicts[0].keptId, "B");
  assert.equal(conflicts[0].keptMaterial, "glass");
  assert.equal(conflicts[0].lostMaterial, "concrete");
  // listed on both halves of A that touch it (the east half) and on B
  const eastHalf = r1.plan.rooms.find((r) => r.wallBound && r.x !== undefined && pointsMinX(r) >= 2 - 1e-6);
  assert.ok(eastHalf);
  assert.equal(wallConflictsOf(r1.plan, "f1", eastHalf).length, 1);
  assert.equal(wallConflictsOf(r1.plan, "f1", roomB).length, 1);
  // using the dropped material converts B to walls and applies concrete to the shared stretch
  const r2 = resolveWallConflict(r1.plan, conflicts[0].id, "lost", makeId);
  assert.equal(r2.error, undefined);
  const b = r2.plan.rooms.find((r) => r.id === "B");
  assert.equal(b.wallBound, true);
  const shared = r2.plan.interiorWalls.filter(
    (w) => near(+w.x1, 4) && near(+w.x2, 4),
  );
  assert.equal(shared.length, 1);
  assert.equal(shared[0].material, "concrete");
  // one physical wall in the RF scene for that stretch, not two
  const surfaces = await rfSurfaces({ ...r2.plan, rooms: [...r2.plan.rooms, anchor] });
  assert.ok(near(surfaces["wall|itu_concrete|0.2"], 9, 1e-3));
  assert.equal(surfaces["wall|itu_glass|0.2"], undefined);
});
function pointsMinX(room) {
  return Math.min(...room.polygonPoints.map((p) => p.x));
}

// ---- openings crossed by walls --------------------------------------------------------

test("a wall through a door keeps the door whole on one side and flags it for review", () => {
  const plan0 = emptyPlan({
    interiorWalls: [wall("long", 0, 0, 10, 0)],
    doors: [{ id: "d", floorId: "f1", wallId: "long", offset: 4.6, width: 0.9, height: 2.1 }],
  });
  const result = addWalls(plan0, [wall("p", 5, 0, 5, 3)], ids());
  const door = result.plan.doors[0];
  assert.equal(door.needsReview, true);
  assert.ok(door.reviewNotes.some((n) => /crosses/.test(n)));
  assert.equal(door.width, 0.9, "never resized when it fits");
  const host = result.plan.interiorWalls.find((w) => w.id === door.wallId);
  const len = Math.hypot(host.x2 - host.x1, host.z2 - host.z1);
  assert.ok(door.offset >= 0 && door.offset + door.width <= len + 1e-9, "inside its wall");
  assert.ok(result.warnings.some((w) => /crosses opening d/.test(w)));
});

test("a door wider than what is left of its wall is narrowed, keeping its original width", () => {
  const plan0 = emptyPlan({
    interiorWalls: [wall("short", 0, 0, 2, 0)],
    doors: [{ id: "d", floorId: "f1", wallId: "short", offset: 0.1, width: 1.8, height: 2.1 }],
  });
  const result = addWalls(plan0, [wall("p", 1, -2, 1, 2)], ids());
  const door = result.plan.doors[0];
  const host = result.plan.interiorWalls.find((w) => w.id === door.wallId);
  const len = Math.hypot(host.x2 - host.x1, host.z2 - host.z1);
  assert.ok(door.width <= len + 1e-9);
  assert.equal(door.originalWidth, 1.8);
  assert.equal(door.needsReview, true);
});

test("a door on a wall merged into a legacy room's side moves onto that side", async () => {
  // A's east wall (with a door) lies on B's west side
  const roomA = { id: "A", floorId: "f1", name: "A", shape: "rectangle", x: 0, z: 0, width: 4, depth: 3, height: 3 };
  const roomB = { id: "B", floorId: "f1", name: "B", shape: "rectangle", x: 4, z: 0, width: 4, depth: 3, height: 3 };
  const plan0 = emptyPlan({
    rooms: [roomA, roomB],
    doors: [{ id: "d", floorId: "f1", roomId: "A", wallSide: "east", offset: 1, width: 0.9, height: 2.1 }],
  });
  const result = addWalls(plan0, [wall("p", 2, 0, 2, 3)], ids());
  const door = result.plan.doors[0];
  assert.equal(door.roomId, "B");
  assert.equal(door.wallSide, "west");
  assert.equal(door.wallId, undefined);
  // still a door in the RF scene, at the same size
  const surfaces = await rfSurfaces({ ...result.plan, rooms: [...result.plan.rooms, anchor] });
  assert.ok(near(surfaces["door|itu_wood|0.04"], 0.9 * 2.1, 1e-3));
});

// ---- router policies ---------------------------------------------------------------------

test("per-room 'partitions reach the slab' applies to the walls of a room found from walls", () => {
  const { plan } = draw(square("r", 0, 0, 4, 3));
  const roomId = plan.rooms[0].id;
  const pathway = {
    ceiling: { type: "false", voidAccess: "open", partitionToSlab: "no" },
    roomOverrides: { [roomId]: { partitionToSlab: "yes" } },
  };
  const input = floorRoutingInput(plan, "f1", pathway);
  assert.ok(input.walls.length >= 4);
  for (const w of input.walls) {
    assert.deepEqual(w.owners, [roomId]);
    assert.equal(w.policy, "blocked");
  }
  // without the override the project default (void over partitions) applies
  const open = floorRoutingInput(plan, "f1", { ceiling: pathway.ceiling });
  assert.ok(open.walls.every((w) => w.policy === "permitted"));
});

// ---- prediction invalidation ---------------------------------------------------------------

test("every geometry transaction invalidates predictions; re-deriving rooms does not", () => {
  const makeId = ids();
  const { plan } = draw(square("r", 0, 0, 6, 4), emptyPlan(), makeId);
  const steps = {
    "add partition": (p) => addWalls(p, [wall("p", 3, 0, 3, 4)], makeId).plan,
    "move wall": (p) => applyTopology(moveWalls(p, ["re"], 0.5, 0), "f1", { makeId, changedIds: ["re"] }).plan,
    "delete wall": (p) => deleteWalls(p, ["re"], makeId).plan,
    thickness: (p) => ({
      ...p,
      interiorWalls: p.interiorWalls.map((w) => (w.id === "rn" ? { ...w, thickness: 0.3 } : w)),
    }),
    material: (p) => ({
      ...p,
      interiorWalls: p.interiorWalls.map((w) => (w.id === "rn" ? { ...w, material: "glass" } : w)),
    }),
  };
  for (const [name, step] of Object.entries(steps)) {
    const next = step(plan);
    assert.notEqual(planStamp(next), planStamp(plan), name);
    assert.notEqual(buildingStamp(next), buildingStamp(plan), name);
  }
  // re-deriving the rooms of an unchanged plan changes nothing
  assert.equal(planStamp(syncWallBoundRooms(plan, plan)), planStamp(plan));
  assert.equal(planStamp(applyTopology(plan, "f1", { makeId }).plan), planStamp(plan));
});

// ---- RF consistency across edits -----------------------------------------------------------------

test("RF surfaces are conserved through split, merge, move and legacy adoption", async () => {
  const makeId = ids();
  const box = square("r", 0, 0, 6, 4, { material: "concrete" });
  const loose = emptyPlan({ rooms: [anchor], interiorWalls: box });
  const { plan: roomed } = draw(box, emptyPlan({ rooms: [anchor] }), makeId);
  // room creation changes nothing
  assert.deepEqual(await rfSurfaces(roomed), await rfSurfaces(loose));
  // split = the box plus the partition
  const partition = wall("p", 3, 0, 3, 4, { material: "glass", thickness: 0.1 });
  const split = addWalls(roomed, [partition], makeId).plan;
  assert.equal(split.rooms.filter((r) => r.wallBound).length, 2);
  assert.deepEqual(
    await rfSurfaces(split),
    await rfSurfaces({ ...loose, interiorWalls: [...box, partition] }),
  );
  // merge (delete the partition) = the box again
  const merged = deleteWalls(split, ["p"], makeId).plan;
  assert.equal(merged.rooms.filter((r) => r.wallBound).length, 1);
  assert.deepEqual(await rfSurfaces(merged), await rfSurfaces(loose));
  // moving the partition: same surfaces (it stays 4 m long)
  const moved = applyTopology(moveWalls(split, ["p"], 1, 0), "f1", { makeId, changedIds: ["p"] }).plan;
  assert.deepEqual(await rfSurfaces(moved), await rfSurfaces(split));
  // adoption of a legacy room: same walls, doors and windows as before
  const legacy = emptyPlan({
    rooms: [
      anchor,
      { id: "L", floorId: "f1", name: "L", shape: "rectangle", x: 0, z: 0, width: 6, depth: 4, height: 3, material: "brick" },
    ],
    wallTypes: { "L:north": "concrete" },
    doors: [{ id: "d", floorId: "f1", roomId: "L", wallSide: "south", offset: 1, width: 0.9, height: 2.1 }],
    windows: [{ id: "w", floorId: "f1", roomId: "L", wallSide: "east", offset: 1, width: 1, height: 1, sillHeight: 1 }],
  });
  const adopted = addWalls(legacy, [wall("q", 2, 0, 2, 4, { material: "brick" })], makeId).plan;
  assert.equal(adopted.rooms.find((r) => r.id === "L").wallBound, true);
  const want = await rfSurfaces(legacy);
  const got = await rfSurfaces(adopted);
  // the only difference is the new partition (brick, 4 m x 3 m)
  want["wall|itu_brick|0.2"] = Math.round((want["wall|itu_brick|0.2"] + 12) * 1e4) / 1e4;
  assert.deepEqual(got, want);
});

test("a room with a shaft exports its slab with the hole: the floor is covered once", async () => {
  const { plan } = draw([
    ...square("o", 0, 0, 10, 8),
    ...square("s", 4, 3, 6, 5),
  ]);
  assert.equal(plan.rooms.find((r) => r.holes?.length)?.holes.length, 1);
  const out = await buildSceneFiles({ ...plan, floors: [{ id: "f1", name: "L1", elevation: 0 }] }, { sources: "none" });
  const slab = out.config.meshes.find((m) => m.role === "slab");
  // 10 x 8 floor: the outer room with its 2 x 2 hole (76) plus the shaft room (4)
  assert.ok(near(plyArea(out.files[slab.file]), 80, 1e-3));
  const ceiling = out.config.meshes.find((m) => m.role === "ceiling");
  assert.ok(near(plyArea(out.files[ceiling.file]), 80, 1e-3));
});
