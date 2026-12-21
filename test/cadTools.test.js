// CAD tools (roadmap priority 2): offset, mirror, extend, trim, align, curved
// walls, parallel / extension snapping. Every tool is one topology transaction.
import assert from "node:assert/strict";
import test from "node:test";
import { addWalls, moveWalls } from "../src/utils/geometryTopology.js";
import {
  addArcWall,
  alignWalls,
  arcPoints,
  circleThrough,
  curveWallIds,
  editArcWall,
  extendWall,
  mirrorWalls,
  offsetWalls,
  radiusFromSagitta,
  trimWall,
  wallAt,
  wallChainVertices,
} from "../src/utils/cadTools.js";
import { snapPoint, snapSettings, snapTargets } from "../src/utils/cadSnap.js";
import { areaOf } from "../src/utils/geometry.js";
import { createHistory, recordEdit, stepHistory } from "../src/utils/editHistory.js";
import { rotateInteriorWall } from "../src/utils/rotate.js";
import { curvedWallRuns } from "../src/utils/wallCurves.js";
import { connectWallEnds, joinWallFragments } from "../src/utils/wallJoin.js";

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
  return () => `t-${++n}`;
};
const build = (walls, extra) => {
  const makeId = ids();
  const r = addWalls(emptyPlan(extra), walls, makeId);
  assert.equal(r.added, true, r.error);
  return { plan: r.plan, makeId };
};
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const box = (x0, z0, x1, z1, extra = {}) => [
  wall("n", x0, z0, x1, z0, extra),
  wall("e", x1, z0, x1, z1, extra),
  wall("s", x1, z1, x0, z1, extra),
  wall("w", x0, z1, x0, z0, extra),
];
const roomAreas = (plan) => plan.rooms.filter((r) => r.wallBound).map(areaOf).sort((a, b) => a - b);

test("offset: a parallel copy at the distance, towards the picked side, splitting the room", () => {
  const { plan, makeId } = build(box(0, 0, 6, 4));
  const r = offsetWalls(plan, ["w"], 2, makeId, { toward: { x: 3, z: 2 } });
  assert.equal(r.error, undefined);
  const copy = r.plan.interiorWalls.find((w) => w.id === r.ids[0]);
  assert.ok(near(+copy.x1, 2) && near(+copy.x2, 2));
  assert.equal(copy.material, "brick");
  assert.deepEqual(roomAreas(r.plan), [8, 16]);
  assert.ok(offsetWalls(plan, ["w"], 0, makeId).error);
});

test("mirror: copies keep their properties and doors; moving mirrors in place", () => {
  const door = { id: "d", floorId: "f1", wallId: "p", offset: 0.5, width: 0.9, height: 2.1 };
  const { plan, makeId } = build([wall("p", 1, 0, 1, 3, { material: "glass", thickness: 0.1 })], { doors: [door] });
  const axis = { a: { x: 3, z: 0 }, b: { x: 3, z: 5 } };
  const copy = mirrorWalls(plan, ["p"], axis, makeId, { copy: true });
  assert.equal(copy.error, undefined);
  const m = copy.plan.interiorWalls.find((w) => w.id === copy.ids[0]);
  assert.ok(near(+m.x1, 5) && near(+m.x2, 5));
  assert.equal(m.material, "glass");
  assert.equal(m.thickness, 0.1);
  const doors = copy.plan.doors.filter((d) => d.wallId === m.id);
  assert.equal(doors.length, 1);
  // the copied door sits at the mirror image of the original (z 0.5 .. 1.4)
  const len = Math.hypot(m.x2 - m.x1, m.z2 - m.z1);
  const zAt = (o) => +m.z1 + ((m.z2 - m.z1) * o) / len;
  const span = [zAt(doors[0].offset), zAt(doors[0].offset + doors[0].width)].sort((a, b) => a - b);
  assert.ok(near(span[0], 0.5) && near(span[1], 1.4));
  // in place: the original moves, the door stays on it
  const moved = mirrorWalls(plan, ["p"], axis, makeId, { copy: false });
  const p = moved.plan.interiorWalls.find((w) => w.id === "p");
  assert.ok(near(+p.x1, 5));
  assert.equal(moved.plan.doors[0].wallId, "p");
  assert.equal(moved.plan.interiorWalls.length, 1);
});

test("extend: a wall end runs to the next wall and the new room appears", () => {
  const { plan, makeId } = build([
    wall("a", 0, 0, 6, 0),
    wall("b", 6, 0, 6, 4),
    wall("c", 6, 4, 0, 4),
    wall("d", 0, 4, 0, 1), // stops 1 m short
  ]);
  assert.equal(plan.rooms.length, 0);
  const r = extendWall(plan, "d", { x: 0, z: 1.2 }, makeId);
  assert.equal(r.error, undefined);
  assert.ok(near(r.length, 1));
  assert.deepEqual(roomAreas(r.plan), [24]);
  assert.ok(extendWall(plan, "a", "end", makeId).error, "nothing ahead");
});

test("trim: the picked stretch between crossings goes; rooms merge; doors stop it", () => {
  const { plan, makeId } = build([...box(0, 0, 6, 4), wall("p", 3, -1, 3, 5)]);
  assert.deepEqual(roomAreas(plan), [12, 12]);
  // trim the overhang above the box
  const pid = wallAt(plan, "f1", { x: 3, z: -0.5 }).wall.id;
  const top = trimWall(plan, pid, { x: 3, z: -0.5 }, makeId);
  assert.equal(top.error, undefined);
  assert.ok(near(top.removedLength, 1));
  assert.deepEqual(roomAreas(top.plan), [12, 12]);
  // trim the partition inside: rooms merge
  const inner = wallAt(top.plan, "f1", { x: 3, z: 2 }).wall.id;
  const merged = trimWall(top.plan, inner, { x: 3, z: 2 }, makeId);
  assert.deepEqual(roomAreas(merged.plan), [24]);
  // a door in the stretch: refused, nothing changes
  const withDoor = {
    ...top.plan,
    doors: [{ id: "dd", floorId: "f1", wallId: inner, offset: 1, width: 0.9, height: 2 }],
  };
  const refused = trimWall(withDoor, inner, { x: 3, z: 2 }, makeId);
  assert.match(refused.error, /door or window/);
  assert.equal(refused.plan, withDoor);
  // a lone wall: nothing to trim against
  const lone = build([wall("x", 0, 0, 2, 0)]);
  assert.ok(trimWall(lone.plan, "x", { x: 1, z: 0 }, lone.makeId).error);
});

test("align: a skewed wall turns parallel; a parallel one moves onto the reference line", () => {
  const { plan, makeId } = build([wall("ref", 0, 0, 10, 0), wall("skew", 2, 3, 6, 3.4), wall("par", 2, 0.2, 5, 0.2)]);
  const r = alignWalls(plan, ["skew", "par"], "ref", makeId);
  assert.equal(r.error, undefined);
  const skew = r.plan.interiorWalls.find((w) => w.id === "skew");
  assert.ok(near(+skew.z1, +skew.z2), "parallel to the reference");
  assert.ok(near(Math.hypot(skew.x2 - skew.x1, skew.z2 - skew.z1), Math.hypot(4, 0.4)), "length kept");
  // the parallel wall now lies on the reference line (it overlaps it: merged)
  assert.ok(r.plan.interiorWalls.every((w) => near(+w.z1, 0) || w.id === "skew" || near(+w.z1, +skew.z1)));
  assert.ok(alignWalls(plan, ["ref"], "ref", makeId).error);
});

test("curved walls: chords within 1 cm of the arc, one curve record, rooms close against them", () => {
  const c = circleThrough({ x: 0, z: 0 }, { x: 2, z: 2 }, { x: 4, z: 0 });
  assert.ok(near(c.x, 2) && near(c.z, 0) && near(c.r, 2));
  const arc = arcPoints({ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 2, z: -2 });
  // every chord's middle is within 1 cm of the circle
  for (let i = 0; i + 1 < arc.points.length; i++) {
    const p = arc.points[i],
      q = arc.points[i + 1];
    const mx = (p.x + q.x) / 2,
      mz = (p.z + q.z) / 2;
    assert.ok(2 - Math.hypot(mx - 2, mz) <= 0.01 + 1e-9);
  }
  // all points on the side of the through point
  assert.ok(arc.points.every((p) => p.z <= 1e-9));
  assert.equal(arcPoints({ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 2, z: 0 }), null);
  // a half-round bay closing a room with a straight wall
  const makeId = ids();
  const base = addWalls(emptyPlan(), [wall("line", 0, 0, 4, 0, { material: "concrete" })], makeId).plan;
  const r = addArcWall(base, { floorId: "f1", material: "glass", height: 3 }, { x: 0, z: 0 }, { x: 4, z: 0 }, { x: 2, z: -2 }, makeId);
  assert.equal(r.error, undefined);
  assert.equal(r.plan.rooms.length, 1);
  // the room is the half disc (π r² / 2 = 6.283), within the chord error
  assert.ok(Math.abs(areaOf(r.plan.rooms[0]) - Math.PI * 2) < 0.06);
  const arcWalls = r.plan.interiorWalls.filter((w) => w.curve);
  assert.ok(arcWalls.length >= 8);
  assert.ok(arcWalls.every((w) => w.curve.id === r.curve.id && w.material === "glass"));
  assert.deepEqual(curveWallIds(r.plan, arcWalls[0].id).sort(), arcWalls.map((w) => w.id).sort());
  assert.ok(addArcWall(base, { floorId: "f1" }, { x: 0, z: 0 }, { x: 4, z: 0 }, { x: 2, z: 0 }, makeId).error);
});

test("curved wall controls edit through-point and radius as one logical wall", () => {
  const makeId = ids();
  const initial = addArcWall(
    emptyPlan(),
    { floorId: "f1", material: "glass" },
    { x: 0, z: 0 },
    { x: 4, z: 0 },
    { x: 2, z: -2 },
    makeId,
  );
  assert.equal(initial.error, undefined);
  const selectedId = initial.ids[0];
  const throughEdit = editArcWall(initial.plan, selectedId, { through: { x: 2, z: -3 } }, makeId);
  assert.equal(throughEdit.error, undefined);
  assert.ok(near(throughEdit.curve.radius, 13 / 6));
  assert.deepEqual(throughEdit.curve.start, { x: 0, z: 0 });
  assert.deepEqual(throughEdit.curve.end, { x: 4, z: 0 });
  assert.ok(throughEdit.ids.includes(selectedId), "stable chord id is retained");
  assert.ok(throughEdit.plan.interiorWalls.filter((w) => w.curve?.id === throughEdit.curve.id).every((w) => w.material === "glass"));

  const radiusEdit = editArcWall(throughEdit.plan, selectedId, { radius: 3 }, makeId);
  assert.equal(radiusEdit.error, undefined);
  assert.ok(near(radiusEdit.curve.radius, 3));
  assert.equal(Math.sign(radiusEdit.curve.through.z), -1, "radius editing preserves the arc side");
  const handle = { x: 2, z: -1 };
  assert.ok(near(radiusFromSagitta({ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 2, z: -2 }, handle), 2.5));
  const invalid = editArcWall(radiusEdit.plan, selectedId, { radius: 1 }, makeId);
  assert.ok(invalid.error);
  assert.equal(invalid.plan, radiusEdit.plan, "invalid radius leaves geometry untouched");
});

test("a curve renders as one smooth run and moves together when dragged by one piece", () => {
  const makeId = ids();
  const result = addArcWall(emptyPlan(), { floorId: "f1" }, { x: 0, z: 0 }, { x: 4, z: 0 }, { x: 2, z: -2 }, makeId);
  const [run] = curvedWallRuns(result.plan, "f1");
  assert.equal(run.ids.length, result.ids.length);
  assert.match(run.path, /^M.* A/);
  const pastOpening = curvedWallRuns(result.plan, "f1", new Set([run.ids[2]]));
  assert.equal(pastOpening.length, 2);
  const moved = moveWalls(result.plan, [run.ids[1]], 5, 2);
  assert.deepEqual(moved.interiorWalls[0].curve.start, { x: 5, z: 2 });
  const [movedRun] = curvedWallRuns(moved, "f1");
  assert.equal(movedRun.ids.length, run.ids.length);
  assert.ok(near(movedRun.centre.x, 7) && near(movedRun.centre.z, 2));
  const turned = rotateInteriorWall(moved, run.ids[1], 90);
  const [turnedRun] = curvedWallRuns(turned, "f1");
  assert.equal(turnedRun.ids.length, run.ids.length);
  assert.ok(near(turnedRun.radius, run.radius));
});

test("joining straight fragments closes a gap and preserves a door from a reversed piece", () => {
  const plan = emptyPlan({
    interiorWalls: [wall("a", 0, 0, 2, 0), wall("b", 5, 0.08, 2.45, 0), wall("c", 5.3, 0.08, 7, 0)],
    doors: [{ id: "door", wallId: "b", floorId: "f1", offset: 0.5, width: 0.9, height: 2.1 }],
  });
  const result = joinWallFragments(plan, ["a", "b", "c"], "straight", ids());
  assert.equal(result.error, undefined);
  assert.deepEqual(result.ids, ["a"]);
  const [joined] = result.plan.interiorWalls;
  assert.deepEqual([joined.x1, joined.z1, joined.x2, joined.z2], [0, 0, 7, 0]);
  assert.equal(result.plan.doors[0].wallId, "a");
  assert.ok(near(result.plan.doors[0].offset, 3.6, 0.002));
  assert.equal(plan.interiorWalls.length, 3);
});

test("joining a broken curved run finds one arc without changing unrelated walls", () => {
  const at = (a) => ({ x: 4 * Math.cos(a), z: 4 * Math.sin(a) });
  const segment = (id, a, b) => {
    const p = at(a), q = at(b);
    return wall(id, p.x, p.z, q.x, q.z);
  };
  const unrelated = wall("left", 10, 0, 10, 5);
  const plan = emptyPlan({ interiorWalls: [segment("mid", 0.9, 0.55), unrelated, segment("end", 1.0, 1.35), segment("start", 0, 0.4)] });
  const result = joinWallFragments(plan, ["mid", "end", "start"], "curve", ids());
  assert.equal(result.error, undefined);
  assert.equal(result.plan.interiorWalls.find((w) => w.id === "left"), unrelated);
  const [run] = curvedWallRuns(result.plan, "f1");
  assert.ok(near(run.radius, 4));
  assert.deepEqual(new Set(result.ids), new Set(run.ids));
  const invalid = joinWallFragments(plan, ["start", "left"], "straight", ids());
  assert.ok(invalid.error);
  assert.equal(invalid.plan, plan);
});

test("connecting a straight wall to an arc extends the closest end and preserves openings and the curve", () => {
  const makeId = ids();
  const straight = wall("line", 0, 0, -5, 0);
  const branch = wall("branch", -5, 0, -5, 3);
  const base = emptyPlan({ interiorWalls: [straight, branch],
    doors: [{ id: "entry", wallId: straight.id, floorId: "f1", offset: 1, width: 0.9, height: 2.1 }] });
  const arc = addArcWall(base, { floorId: "f1" }, { x: 1, z: 0 }, { x: 4, z: 3 }, { x: 3.4, z: 1.2 }, makeId);
  const result = connectWallEnds(arc.plan, straight, arc.curve, makeId);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.plan.interiorWalls.find((item) => item.id === straight.id), { ...straight, x1: 1 });
  assert.deepEqual(result.plan.interiorWalls.find((item) => item.id === branch.id), branch);
  assert.equal(result.plan.doors[0].offset, 2);
  assert.deepEqual(curvedWallRuns(result.plan, "f1"), curvedWallRuns(arc.plan, "f1"));
  const repeated = connectWallEnds(result.plan, result.plan.interiorWalls.find((item) => item.id === straight.id), arc.curve, makeId);
  assert.match(repeated.error, /already meet/);
  assert.equal(repeated.plan, result.plan);
});

test("connecting an offset arc fills the gap while preserving both wall shapes", () => {
  const makeId = ids();
  const straight = wall("line", -5, 0, 0, 0, { thickness: 0.25 });
  const arc = addArcWall(emptyPlan({ interiorWalls: [straight] }), { floorId: "f1" },
    { x: 1, z: 0.5 }, { x: 4, z: 3 }, { x: 3.4, z: 1.2 }, makeId);
  const result = connectWallEnds(arc.plan, straight, arc.curve, makeId);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.plan.interiorWalls.find((item) => item.id === straight.id), straight);
  const connector = result.plan.interiorWalls.find((item) => item.id === result.ids[0]);
  assert.deepEqual([connector.x1, connector.z1, connector.x2, connector.z2], [0, 0, 1, 0.5]);
  assert.equal(connector.thickness, straight.thickness);
  assert.deepEqual(curvedWallRuns(result.plan, "f1"), curvedWallRuns(arc.plan, "f1"));
});

test("curved wall endpoint editing moves connected walls and hosted openings atomically", () => {
  const makeId = ids();
  const withLine = addWalls(emptyPlan(), [wall("join", 0, 0, 0, 3)], makeId).plan;
  const arc = addArcWall(withLine, { floorId: "f1" }, { x: 0, z: 0 }, { x: 4, z: 0 }, { x: 2, z: -2 }, makeId);
  const first = arc.plan.interiorWalls.find((w) => w.id === arc.ids[0]);
  const withDoor = { ...arc.plan, doors: [{ id: "door", wallId: first.id, offset: 0.1, width: 0.2, height: 2 }] };
  const edited = editArcWall(withDoor, first.id, { start: { x: 1, z: 0 } }, makeId);
  assert.equal(edited.error, undefined);
  const joined = edited.plan.interiorWalls.find((w) => w.id === "join");
  assert.ok(near(joined.x1, 1) && near(joined.z1, 0), "adjacent wall junction follows the endpoint");
  assert.equal(edited.plan.doors.length, 1);
  assert.ok(edited.plan.interiorWalls.some((w) => w.id === edited.plan.doors[0].wallId));
});

test("wall-chain vertex handles cover the connected chain once and ignore disconnected or curved walls", () => {
  const plan = emptyPlan({
    interiorWalls: [
      wall("a", 0, 0, 1, 0),
      wall("b", 1.02, 0, 1, 1),
      wall("c", 1, 1, 2, 1),
      wall("separate", 8, 8, 9, 8),
      wall("arc-segment", 2, 1, 3, 1, { curve: { id: "arc", start: { x: 2, z: 1 }, end: { x: 3, z: 1 }, through: { x: 2.5, z: 0.5 } } }),
    ],
  });
  const vertices = wallChainVertices(plan, "a");
  assert.equal(vertices.length, 4);
  assert.ok(vertices.every((v) => ["a", "b", "c"].includes(v.wallId)));
  assert.deepEqual(wallChainVertices(plan, "separate").map((v) => v.wallId), ["separate", "separate"]);
  assert.deepEqual(wallChainVertices(plan, "arc-segment"), []);
});

test("each tool is one undo step", () => {
  const { plan, makeId } = build(box(0, 0, 6, 4));
  const h = createHistory();
  let current = plan;
  recordEdit(h, current, { now: 1000 });
  current = offsetWalls(current, ["w"], 2, makeId, { toward: { x: 3, z: 2 } }).plan;
  assert.equal(current.rooms.length, 2);
  const back = stepHistory(h, "past", current);
  assert.equal(back, plan);
  assert.equal(back.rooms.length, 1);
});

test("parallel and extension snapping", () => {
  const plan = emptyPlan({ interiorWalls: [wall("slant", 0, 0, 4, 1)] });
  const targets = snapTargets(plan, "f1");
  const settings = snapSettings({}, { grid: 0.01 });
  // drawing from (0, 5) roughly along the slanted wall's direction
  const par = snapPoint({ x: 4, z: 6.03 }, targets, { settings, from: { x: 0, z: 5 }, metresPerPixel: 0.001 });
  assert.equal(par.kind, "parallel");
  assert.ok(near((par.z - 5) / (par.x - 0), 0.25, 1e-3));
  // past the end of the wall, on its line
  const ext = snapPoint({ x: 6, z: 1.52 }, targets, { settings, metresPerPixel: 0.005 });
  assert.equal(ext.kind, "extension");
  assert.ok(near(ext.z, ext.x / 4, 1e-9), "on the wall's line");
  assert.ok(Math.hypot(ext.x - 6, ext.z - 1.52) < 0.03);
  // turned off, the grid applies
  const off = snapPoint({ x: 6, z: 1.52 }, targets, {
    settings: { ...settings, extension: false },
    metresPerPixel: 0.005,
  });
  assert.equal(off.kind, "grid");
});

test("equipment snapping: cable bends land on access points / parts, before wall ends", () => {
  const plan = emptyPlan({
    interiorWalls: [wall("a", 0, 0, 4, 0)],
    sources: [
      { id: "ap", floorId: "f1", kind: "wifi", x: 0.05, z: 0.05 },
      { id: "other", floorId: "f2", kind: "wifi", x: 9, z: 9 },
    ],
  });
  const plain = snapTargets(plan, "f1");
  assert.equal(plain.points.some((p) => p.kind === "equipment"), false, "not for drawing walls");
  const withParts = snapTargets(plan, "f1", { equipment: true });
  assert.deepEqual(
    withParts.points.filter((p) => p.kind === "equipment").map((p) => p.id),
    ["ap"],
  );
  const s = snapPoint({ x: 0.06, z: 0.02 }, withParts, { settings: snapSettings({}), metresPerPixel: 0.01 });
  assert.equal(s.kind, "equipment");
  assert.ok(near(s.x, 0.05) && near(s.z, 0.05));
  assert.equal(snapTargets(plan, "f1", { equipment: true, excludeId: "ap" }).points.some((p) => p.kind === "equipment"), false);
});

test("copying a floor copies its dimensions and conflict records with the walls", async () => {
  const { duplicateFloor } = await import("../src/utils/duplicateFloor.js");
  const makeId = ids();
  const base = addWalls(emptyPlan(), [wall("a", 0, 0, 4, 0, { material: "drywall" })], makeId).plan;
  const withConflict = addWalls(base, [wall("dup", 0, 0, 4, 0, { material: "concrete" })], makeId).plan;
  const plan = { ...withConflict, dimensions: [{ id: "dim", floorId: "f1", x1: 0, z1: 0, x2: 4, z2: 0 }] };
  const copy = duplicateFloor(plan, "f1", { id: "f2", name: "L2", elevation: 3 }, makeId);
  const dims = copy.dimensions.filter((d) => d.floorId === "f2");
  assert.equal(dims.length, 1);
  assert.notEqual(dims[0].id, "dim");
  const c2 = copy.wallConflicts.find((c) => c.floorId === "f2");
  const w2 = copy.interiorWalls.find((w) => w.floorId === "f2");
  assert.equal(c2.keptId, w2.id);
});
