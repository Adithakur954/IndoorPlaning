// The dirty-region re-derivation used on drag frames gives exactly the rooms
// the whole-floor computation gives (roadmap priority 5).
import assert from "node:assert/strict";
import test from "node:test";
import {
  addWalls,
  applyTopology,
  moveWallEnds,
  moveWalls,
  syncWallBoundRooms,
} from "../src/utils/geometryTopology.js";

const wall = (id, x1, z1, x2, z2) => ({ id, floorId: "f", x1, z1, x2, z2, material: "brick", height: 3 });
const grid = (n, s = 4) => {
  const walls = [];
  for (let i = 0; i <= n; i++) {
    walls.push(wall(`h${i}`, 0, i * s, n * s, i * s));
    walls.push(wall(`v${i}`, i * s, 0, i * s, n * s));
  }
  // a shaft inside one room (a hole)
  walls.push(wall("s1", 5, 5, 7, 5), wall("s2", 7, 5, 7, 7), wall("s3", 7, 7, 5, 7), wall("s4", 5, 7, 5, 5));
  let k = 0;
  const r = addWalls(
    { floors: [{ id: "f", elevation: 0 }], interiorWalls: [], rooms: [], doors: [], windows: [], boundaries: [] },
    walls,
    () => `g${++k}`,
  );
  return r.plan;
};
const full = (moved) => applyTopology(moved, "f", { preview: true }).plan.rooms;
const strip = (rooms) => JSON.stringify(rooms.map((r) => [r.id, r.polygonPoints, r.holes || null, [...(r.wallIds || [])].sort()]));

test("drag frames: the dirty region gives the same rooms as the whole floor", () => {
  const plan = grid(6);
  const walls = plan.interiorWalls;
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 25; i++) {
    const w = walls[Math.floor(rnd() * walls.length)];
    const dx = (rnd() - 0.5) * 0.8,
      dz = (rnd() - 0.5) * 0.8;
    const moved = i % 2 ? moveWalls(plan, [w.id], dx, dz) : moveWallEnds(plan, "f", [{ x: +w.x1, z: +w.z1, dx, dz }]);
    assert.equal(strip(syncWallBoundRooms(moved, plan).rooms), strip(full(moved)), `step ${i} (${w.id})`);
  }
});

test("a frame that touches no room leaves the plan as it is", () => {
  const plan = grid(2);
  const lone = addWalls(plan, [wall("lone", 30, 30, 34, 30)], (() => { let k = 0; return () => `x${++k}`; })()).plan;
  const moved = moveWalls(lone, ["lone"], 0.5, 0);
  assert.equal(syncWallBoundRooms(moved, lone).rooms, moved.rooms);
});

import { inside, isNestedIn, nestedRooms, overlapWarnings } from "../src/utils/geometry.js";

test("overlap and nesting checks: the sweep finds exactly what the all-pairs check found", () => {
  // the former all-pairs implementation, kept here as the reference
  const box = (r) => {
    const p = r.shape === "polygon" ? r.polygonPoints : [{ x: r.x, z: r.z }, { x: r.x + r.width, z: r.z + r.depth }];
    return { minX: Math.min(...p.map((q) => q.x)), maxX: Math.max(...p.map((q) => q.x)), minZ: Math.min(...p.map((q) => q.z)), maxZ: Math.max(...p.map((q) => q.z)) };
  };
  const overlaps = (ra, rb) => {
    const a = box(ra), b = box(rb);
    const loX = Math.max(a.minX, b.minX), hiX = Math.min(a.maxX, b.maxX), loZ = Math.max(a.minZ, b.minZ), hiZ = Math.min(a.maxZ, b.maxZ);
    if (hiX - loX <= 0.03 || hiZ - loZ <= 0.03) return false;
    for (let u = 0; u < 9; u++) for (let v = 0; v < 9; v++) {
      const x = loX + ((u + 0.5) * (hiX - loX)) / 9, z = loZ + ((v + 0.5) * (hiZ - loZ)) / 9;
      if (inside(x, z, ra) && inside(x, z, rb)) return true;
    }
    return false;
  };
  const refNested = (rooms) => {
    const pairs = [];
    for (let i = 0; i < rooms.length; i++) for (let j = 0; j < rooms.length; j++) {
      if (i === j || !overlaps(rooms[i], rooms[j])) continue;
      if (!isNestedIn(rooms[i], rooms[j]) || isNestedIn(rooms[j], rooms[i])) continue;
      pairs.push([rooms[i], rooms[j]]);
    }
    return pairs;
  };
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const rooms = [];
  for (let i = 0; i < 60; i++) {
    const x = Math.round(rnd() * 30), z = Math.round(rnd() * 30), w = 1 + Math.round(rnd() * 8), d = 1 + Math.round(rnd() * 8);
    rooms.push({ id: `r${i}`, name: `R${i}`, shape: "rectangle", x, z, width: w, depth: d });
  }
  rooms.push({ ...rooms[3], id: "dup", name: "Dup" }); // identical: an overlap, not nesting
  rooms.push({ id: "shell", name: "Shell", shape: "rectangle", x: -1, z: -1, width: 50, depth: 50 });
  assert.deepEqual(nestedRooms(rooms).map(([a, b]) => `${a.id}<${b.id}`), refNested(rooms).map(([a, b]) => `${a.id}<${b.id}`));
  const ref = [];
  const nestedKeys = new Set(refNested(rooms).flatMap(([a, b]) => [`${a.id}:${b.id}`, `${b.id}:${a.id}`]));
  for (let i = 0; i < rooms.length; i++) for (let j = i + 1; j < rooms.length; j++)
    if (!nestedKeys.has(`${rooms[i].id}:${rooms[j].id}`) && overlaps(rooms[i], rooms[j])) ref.push(`${rooms[i].name} overlaps ${rooms[j].name}`);
  assert.deepEqual(overlapWarnings(rooms), ref);
  assert.ok(ref.length > 5);
});
