import "./helpers/jsx.js";
import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { validateBuilding, applyGeometryFixes, repairFloors } from "../src/utils/buildingValidation.js";
import { repairRecord, undoRepair } from "../src/utils/geometryRepair.js";
import { syncWallBoundRooms } from "../src/utils/geometryTopology.js";
import { areaOf } from "../src/utils/geometry.js";

const rect = (id, name, extra = {}) => ({
  id, name, floorId: "f1", shape: "rectangle", height: 3,
  points: [{ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 3 }, { x: 0, z: 3 }],
  x: 0, z: 0, width: 4, depth: 3, ...extra,
});
const base = () => ({
  floors: [{ id: "f1", name: "Level2" }],
  rooms: [rect("r1", "Floor", { wallBound: true }), rect("r2", "Room 5")],
  doors: [{ id: "d1", floorId: "f1", roomId: "gone", offset: 0, width: 0.9 },
    { id: "d2", floorId: "f1", wallId: "w2", offset: 1, width: 0.9 }],
  windows: [],
  sources: [],
  interiorWalls: [
    { id: "w0", floorId: "f1", name: "Wall 14", x1: 1, z1: 1, x2: 1.03, z2: 1 },
    { id: "w1", floorId: "f1", name: "Wall 41", x1: 5, z1: 0, x2: 9, z2: 0 },
    { id: "w2", floorId: "f1", name: "Wall 48", x1: 9, z1: 0, x2: 5, z2: 0 },
  ],
});

test("every safe geometry error carries a fix", () => {
  const v = validateBuilding(base(), "f1");
  assert.equal(v.errors.length, v.errorFixes.length);
  const labels = v.errorFixes.filter(Boolean).map((f) => f.label);
  assert.ok(labels.includes("Delete Room 5 (keep Floor)"));
  assert.ok(labels.includes("Delete the door"));
  assert.ok(labels.includes("Delete Wall 14"));
  assert.ok(labels.includes("Delete the copy of Wall 41"));
});

test("applying every fix leaves no error and keeps the door on the kept wall", () => {
  const plan = base();
  const fixed = applyGeometryFixes(plan, validateBuilding(plan, "f1").errorFixes);
  assert.deepEqual(validateBuilding(fixed, "f1").errors, []);
  assert.deepEqual(fixed.rooms.map((r) => r.id), ["r1"]);
  assert.deepEqual(fixed.interiorWalls.map((w) => w.id), ["w1"]);
  const d2 = fixed.doors.find((d) => d.id === "d2");
  assert.equal(d2.wallId, "w1");
  assert.ok(Math.abs(d2.offset - 2.1) < 1e-9); // reversed copy: offset flipped
  assert.equal(plan.rooms.length, 2); // input not mutated
});

test("a used duplicate room is reported without a fix", () => {
  const plan = base();
  plan.sources = [{ id: "a1", roomId: "r2" }];
  const v = validateBuilding(plan, "f1");
  const i = v.errors.findIndex((e) => e.includes("drawn twice") && e.includes("Room 5"));
  assert.equal(v.errorFixes[i], null);
});

test("Run blockers list the reasons with Fix buttons", async () => {
  const RunBlockers = (await import("../src/components/planner/RunBlockers.jsx")).default;
  const report = { blocking: true, findings: [
    { severity: "error", code: "geometry", message: "Level2: Wall 14 has almost no length.", fix: { label: "Delete Wall 14", remove: { interiorWalls: ["w0"] } } },
    { severity: "error", code: "geometry", message: "Level2: A door belongs to a room that no longer exists.", fix: { label: "Delete the door", remove: { doors: ["d1"] } } },
    { severity: "error", code: "rf", message: "No carrier." },
    { severity: "warning", code: "x", message: "ignored" },
  ] };
  const html = renderToStaticMarkup(React.createElement(RunBlockers, { plan: base(), report, mutate: () => {} }));
  assert.match(html, /3 problems to fix first/);
  assert.equal((html.match(/data-run-fix="true"/g) || []).length, 2);
  assert.match(html, /Fix all 2/);
  assert.match(html, /The others need a change from you/);
  assert.doesNotMatch(html, /ignored/);
  assert.equal(renderToStaticMarkup(React.createElement(RunBlockers, { report: { blocking: false, findings: [] } })), "");
});

const ring = (id, name, points, extra = {}) => ({ id, name, floorId: "f1", height: 3, shape: "polygon",
  polygonPoints: points.map(([x, z]) => ({ x, z })), ...extra });
const floorOf = (rooms, doors = [], windows = []) => ({ floors: [{ id: "f1", name: "G" }], rooms, doors, windows, sources: [], interiorWalls: [] });
// a 10 x 8 m room whose outline overshoots the corner (10, 8) into a small crossed loop
const crossed = [[0, 0], [10, 0], [10, 9], [11, 9], [11, 8], [0, 8]];

test("a crossed outline is repaired to its largest loop, and the area removed is named", () => {
  const plan = floorOf([ring("r1", "Hall", crossed)]);
  const [fix] = validateBuilding(plan, "f1").errorFixes;
  assert.match(fix.label, /Repair the outline \(removes a 1\.0 m² loop\)/);
  const { plan: next, left } = repairFloors(plan, ["f1"], syncWallBoundRooms);
  assert.equal(left, 0);
  assert.ok(Math.abs(areaOf(next.rooms[0]) - 80) < 0.01);
  // the same loop drawn as another room is not area lost
  const shared = floorOf([ring("r1", "Hall", crossed), ring("r2", "Closet", [[10, 8], [11, 8], [11, 9], [10, 9]])]);
  assert.equal(validateBuilding(shared, "f1").errorFixes[0].label, "Repair the outline");
});

test("a room that follows walls stays repaired after the next edit, and adds no walls", () => {
  const plan = floorOf([ring("r1", "Hall", crossed, { wallBound: true, wallIds: ["w"] })]);
  const { plan: next } = repairFloors(plan, ["f1"], syncWallBoundRooms);
  assert.equal(next.rooms[0].walls, false);
  assert.equal("wallBound" in next.rooms[0], false);
  assert.deepEqual(validateBuilding(syncWallBoundRooms({ ...next, rooms: [...next.rooms] }, next), "f1").errors, []);
});

test("misplaced openings: fitted when partly on the wall, deleted when past its end or doubled", () => {
  const room = ring("r1", "Hall", [[0, 0], [3, 0], [3, 4], [0, 4]]);
  const door = (id, offset, width) => ({ id, floorId: "f1", roomId: "r1", edgeIndex: 0, offset, width });
  const fix = (doors) => repairFloors(floorOf([room], doors), ["f1"]).plan.doors;
  assert.deepEqual(fix([door("a", 2.5, 1)]).map((d) => [d.id, d.offset, d.width]), [["a", 2, 1]]);
  assert.deepEqual(fix([door("a", 3, 2.3), door("b", 3, 2.4)]), []);
  assert.deepEqual(fix([door("a", 0.5, 1), door("b", 0.6, 1)]).map((d) => d.id), ["a"]);
  // past the end: deleted first, or moved onto the wall
  const [past] = validateBuilding(floorOf([room], [door("a", 3, 1)]), "f1").errorFixes;
  assert.equal(past.label, "Delete the door");
  assert.equal(applyGeometryFixes(floorOf([room], [door("a", 3, 1)]), [past.alt]).doors[0].offset, 2);
});

test("undoing a repair brings back only what it changed", () => {
  const plan = floorOf([ring("r1", "Hall", crossed)], [{ id: "d", floorId: "f1", roomId: "gone", offset: 0, width: 1 }]);
  const { plan: next } = repairFloors(plan, ["f1"]);
  const later = { ...next, sources: [{ id: "a1" }], rooms: [...next.rooms, rect("r9", "New")] };
  const back = undoRepair(later, repairRecord(plan, next));
  assert.equal(back.rooms[0], plan.rooms[0]);
  assert.deepEqual(back.doors, plan.doors);
  assert.deepEqual([back.rooms.length, back.sources.length], [2, 1]);
});
