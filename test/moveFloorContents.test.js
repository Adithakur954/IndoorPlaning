import "./helpers/jsx.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { moveFloorContents, moveKind, floorContents, floorsInOrder } from "../src/utils/moveFloorContents.js";

// A drawing imported onto Level 1 that belongs on Level 2, with a radio unit on the terrace
// cabled to antennas on Level 1 (the shape of a real project).
const base = () => ({
  floors: [
    { id: "l1", name: "Level 1", elevation: 0 },
    { id: "l2", name: "Level 2", elevation: 3.2 },
    { id: "t", name: "terrace", elevation: 25.6 },
  ],
  selectedFloorId: "l1",
  rooms: [{ id: "r1", floorId: "l1", name: "Lobby", wallIds: ["w1"] }],
  interiorWalls: [{ id: "w1", floorId: "l1", x1: 0, z1: 0, x2: 5, z2: 0 }],
  doors: [{ id: "d1", floorId: "l1", wallId: "w1", roomId: "r1" }],
  windows: [],
  furniture: [{ id: "f1", floorId: "l1" }],
  boundaries: [],
  dimensions: [{ id: "m1", floorId: "l1" }],
  logs: [{ id: "log1", floorId: "l1" }],
  sources: [
    { id: "a1", floorId: "l1", kind: "cellular", wallId: "w1" },
    { id: "sp1", floorId: "l1", kind: "das" },
    { id: "ru", floorId: "t", kind: "das" },
  ],
  groups: [{ id: "g1", floorId: "l1", members: [{ type: "wall", id: "w1" }, { type: "source", id: "a1" }, { type: "furniture", id: "f1" }] }],
  images: { l1: { url: "data:x", widthM: 40, heightM: 20 } },
  cellular: { cables: [{ id: "c1", from: "ru", to: "sp1", points: [{ floorId: "t", x: 1, z: 1 }, { floorId: "l1", x: 1, z: 1 }] }, { id: "c2", from: "sp1", to: "a1" }] },
  designPlan: { version: 2, pos: { sp1: { floorId: "l1", x: 1 }, ru: { floorId: "t", x: 2 } }, hidden: [] },
  cabling: { racks: [{ id: "k1", floorId: "l1" }], pathway: { trays: [{ id: "tr1", floorId: "l1" }], noGo: [] } },
  capacity: { zones: [{ id: "z1", floorId: "l1" }] },
  predictionHistory: [{ floors: [{ floorId: "l1" }] }],
  alignment: { referenceFloorId: "l1" },
});

test("moving everything from Level 1 to an empty Level 2 moves every part and keeps the terrace", () => {
  const plan = base();
  assert.equal(moveKind(plan, "l1", "l2", { building: true, picture: true, equipment: true }), "move");
  const out = moveFloorContents(plan, "l1", "l2", { building: true, picture: true, equipment: true });
  for (const key of ["rooms", "interiorWalls", "doors", "furniture", "dimensions", "logs"]) assert.ok(out[key].every((x) => x.floorId === "l2"), key);
  assert.deepEqual(out.sources.map((s) => s.floorId), ["l2", "l2", "t"]);
  assert.equal(out.sources[0].wallId, "w1"); // still mounted on its wall
  assert.deepEqual(Object.keys(out.images), ["l2"]);
  assert.deepEqual(out.cellular.cables[0].points.map((p) => p.floorId), ["t", "l2"]);
  assert.equal(out.cellular.cables.length, 2);
  assert.deepEqual(out.designPlan.pos, { sp1: { floorId: "l2", x: 1 }, ru: { floorId: "t", x: 2 } });
  assert.equal(out.cabling.racks[0].floorId, "l2");
  assert.equal(out.cabling.pathway.trays[0].floorId, "l2");
  assert.equal(out.capacity.zones[0].floorId, "l2");
  assert.equal(out.groups[0].floorId, "l2");
  assert.equal(out.groups[0].members.length, 3);
  // floors themselves, history and the record of what was are not changed
  assert.deepEqual(out.floors, plan.floors);
  assert.deepEqual(out.predictionHistory, plan.predictionHistory);
  assert.deepEqual(out.alignment, plan.alignment);
  assert.equal(out.selectedFloorId, "l2");
  assert.deepEqual(floorContents(out, "l1"), { building: 0, picture: 0, equipment: 0 });
  // the input plan is untouched (undo keeps it)
  assert.equal(plan.rooms[0].floorId, "l1");
  assert.ok(plan.images.l1);
});

test("moving only the drawing leaves the equipment and unhooks what crossed floors", () => {
  const out = moveFloorContents(base(), "l1", "l2", { building: true, picture: true, equipment: false });
  assert.equal(out.rooms[0].floorId, "l2");
  assert.equal(out.doors[0].wallId, "w1"); // the door moved with its wall
  assert.deepEqual(out.sources.map((s) => s.floorId), ["l1", "l1", "t"]);
  assert.equal(out.sources[0].wallId, undefined); // its wall left the floor
  assert.deepEqual(out.cellular.cables[0].points.map((p) => p.floorId), ["t", "l1"]);
  assert.deepEqual(out.groups[0].members.map((m) => m.id), ["w1", "f1"]); // the antenna left the group
  assert.ok(out.images.l2 && !out.images.l1);
});

test("moving onto a floor that has contents swaps them, nothing is lost", () => {
  const plan = base();
  plan.rooms.push({ id: "r2", floorId: "l2", name: "Office" });
  plan.images.l2 = { url: "data:y" };
  const parts = { building: true, picture: true, equipment: false };
  assert.equal(moveKind(plan, "l1", "l2", parts), "swap");
  const out = moveFloorContents(plan, "l1", "l2", parts);
  assert.deepEqual(out.rooms.map((r) => [r.id, r.floorId]), [["r1", "l2"], ["r2", "l1"]]);
  assert.equal(out.images.l1.url, "data:y");
  assert.equal(out.images.l2.url, "data:x");
  // swapping back restores the plan
  const back = moveFloorContents(out, "l2", "l1", parts);
  assert.deepEqual(back.rooms, plan.rooms);
  assert.deepEqual(back.images, plan.images);
});

test("bad moves are refused and floors list in building order", () => {
  assert.throws(() => moveFloorContents(base(), "l1", "l1", { building: true }), /different floor/);
  assert.throws(() => moveFloorContents(base(), "l1", "x", { building: true }), /must be in the project/);
  assert.throws(() => moveFloorContents(base(), "l1", "l2", {}), /Choose what to move/);
  const floors = [{ id: "a", elevation: 6 }, { id: "b", elevation: -3 }, { id: "c", elevation: 0 }, { id: "d", elevation: 0 }];
  assert.deepEqual(floorsInOrder(floors).map((f) => f.id), ["b", "c", "d", "a"]);
});

test("the move dialog suggests the empty floor and says what moves", async () => {
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  const MoveFloorDialog = (await import("../src/components/planner/MoveFloorDialog.jsx")).default;
  const html = renderToString(React.createElement(MoveFloorDialog, { plan: base(), currentFloorId: "l1", onMove() {}, onClose() {} })).replace(/<!-- -->/g, "");
  assert.match(html, /Move floor contents/);
  assert.match(html, /<option value="l2" selected="">Level 2 \(empty\)<\/option>/);
  assert.match(html, /Moves 6 building objects, the floor picture, 2 equipment items from Level 1 to Level 2/);
  assert.match(html, />Move to Level 2</);
  assert.match(html, /data-move-floor="move"/);
  const used = base();
  used.rooms.push({ id: "r2", floorId: "t" });
  const swap = renderToString(React.createElement(MoveFloorDialog, { plan: { ...used, floors: used.floors.filter((f) => f.id !== "l2") }, currentFloorId: "l1", onMove() {}, onClose() {} })).replace(/<!-- -->/g, "");
  assert.match(swap, />Swap with terrace</);
  assert.match(swap, /terrace already has 1 building object, 1 equipment item; that moves to Level 1/);
});
