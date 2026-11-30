// Copy / paste and groups (CAD editing milestone): one transaction each,
// relinked ids, topology through addWalls, groups moving / turning as one.
import assert from "node:assert/strict";
import test from "node:test";
import { addWalls, isWallBound } from "../src/utils/geometryTopology.js";
import { areaOf } from "../src/utils/geometry.js";
import { copySelection, pasteClipboard } from "../src/utils/clipboard.js";
import {
  deleteItems,
  expandSelection,
  followGroupEdits,
  groupItems,
  groupOf,
  moveItems,
  pruneGroups,
  rotateItems,
  ungroup,
} from "../src/utils/groups.js";
import { createHistory, recordEdit, stepHistory } from "../src/utils/editHistory.js";

const wall = (id, x1, z1, x2, z2, extra = {}) => ({ id, floorId: "f1", name: id, x1, z1, x2, z2, material: "brick", height: 3, ...extra });
const box = (p, x0, z0, x1, z1, extra = {}) => [
  wall(`${p}n`, x0, z0, x1, z0, extra),
  wall(`${p}e`, x1, z0, x1, z1, extra),
  wall(`${p}s`, x1, z1, x0, z1, extra),
  wall(`${p}w`, x0, z1, x0, z0, extra),
];
const emptyPlan = (extra = {}) => ({
  floors: [
    { id: "f1", name: "L1", elevation: 0 },
    { id: "f2", name: "L2", elevation: 3.5 },
  ],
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
  return () => `n${++n}`;
};
const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `expected ${b}, got ${a}`);

function roomPlan() {
  const makeId = ids();
  const r = addWalls(emptyPlan(), box("a", 0, 0, 4, 3, { material: "concrete", height: 3.2, thickness: 0.25 }), makeId);
  let plan = r.plan;
  plan = {
    ...plan,
    rooms: plan.rooms.map((x) => ({ ...x, name: "Office", apMounting: "excluded" })),
    doors: [{ id: "d1", floorId: "f1", wallId: "as", offset: 1, width: 0.9, height: 2.1 }],
    furniture: [{ id: "desk", floorId: "f1", name: "Desk", x: 1, z: 1, width: 1.2, depth: 0.6, height: 0.75 }],
    sources: [
      { id: "ap", floorId: "f1", kind: "wifi", name: "AP", x: 2, z: 1.5, heightM: 2.7, txPowerDbm: 18 },
      { id: "sp", floorId: "f1", kind: "das", dasType: "splitter", name: "Sp", x: 3, z: 2 },
    ],
    cellular: { cables: [{ id: "cab", from: "ap", to: "sp", points: [{ floorId: "f1", x: 2.5, z: 2 }] }] },
  };
  return { plan, makeId };
}

test("copy a room found from walls: its walls once, its door, its settings; paste makes the room again", () => {
  const { plan, makeId } = roomPlan();
  const room = plan.rooms[0];
  const clip = copySelection(plan, [{ type: "room", id: room.id }, { type: "wall", id: "an" }]);
  assert.equal(clip.walls.length, 4, "a wall selected twice is copied once");
  assert.equal(clip.rooms.length, 0, "the room itself comes back from its walls");
  assert.equal(clip.doors.length, 1);
  const out = pasteClipboard(plan, clip, { floorId: "f1", dx: 10, dz: 0, makeId });
  assert.equal(out.error, undefined);
  const pasted = out.plan.rooms.filter((r) => !plan.rooms.some((o) => o.id === r.id));
  assert.equal(pasted.length, 1);
  assert.ok(isWallBound(pasted[0]));
  near(areaOf(pasted[0]), 12);
  assert.equal(pasted[0].name, "Office (copy)");
  assert.equal(pasted[0].apMounting, "excluded");
  // new ids, properties kept, door relinked to the copied wall
  const newWalls = out.plan.interiorWalls.filter((w) => !plan.interiorWalls.some((o) => o.id === w.id));
  assert.equal(newWalls.length, 4);
  assert.ok(newWalls.every((w) => w.material === "concrete" && w.height === 3.2 && w.thickness === 0.25));
  const door = out.plan.doors.find((d) => d.id !== "d1");
  assert.ok(newWalls.some((w) => w.id === door.wallId), "door on the pasted wall");
  near(door.offset, 1);
  assert.ok(out.items.some((i) => i.type === "room" && i.id === pasted[0].id));
});

test("pasted walls go through the topology: a pasted partition splits the room it lands in", () => {
  const { plan, makeId } = roomPlan();
  const withPart = addWalls(plan, [wall("p", 6, 0, 6, 3)], makeId).plan;
  const clip = copySelection(withPart, [{ type: "wall", id: "p" }]);
  const out = pasteClipboard(withPart, clip, { floorId: "f1", dx: -4, dz: 0, makeId });
  assert.equal(out.error, undefined);
  const bound = out.plan.rooms.filter(isWallBound).map(areaOf).sort((a, b) => a - b);
  assert.deepEqual(bound, [6, 6]);
});

test("furniture, equipment and the DAS cable between copied parts are pasted and relinked, on another floor too", () => {
  const { plan, makeId } = roomPlan();
  const clip = copySelection(plan, [
    { type: "furniture", id: "desk" },
    { type: "source", id: "ap" },
    { type: "source", id: "sp" },
  ]);
  const out = pasteClipboard(plan, clip, { floorId: "f2", dx: 0, dz: 0, makeId });
  const ap = out.plan.sources.find((s) => s.floorId === "f2" && s.kind === "wifi");
  const sp = out.plan.sources.find((s) => s.floorId === "f2" && s.kind === "das");
  assert.ok(ap && sp && ap.id !== "ap");
  assert.equal(ap.txPowerDbm, 18);
  const cable = out.plan.cellular.cables.find((c) => c.id !== "cab");
  assert.equal(cable.from, ap.id);
  assert.equal(cable.to, sp.id);
  assert.equal(cable.points[0].floorId, "f2");
  assert.ok(out.plan.furniture.some((f) => f.floorId === "f2" && f.name === "Desk" && f.id !== "desk"));
  // a cable to a part that was not copied is not copied
  assert.equal(copySelection(plan, [{ type: "source", id: "ap" }]).cables.length, 0);
});

test("a room drawn with the room tools is copied with its openings and side materials", () => {
  const makeId = ids();
  const plan = emptyPlan({
    rooms: [{ id: "L", floorId: "f1", name: "Lab", shape: "rectangle", x: 0, z: 0, width: 5, depth: 4, height: 3 }],
    wallTypes: { "L:north": "glass" },
    windows: [{ id: "w", floorId: "f1", roomId: "L", wallSide: "north", offset: 1, width: 1, height: 1, sillHeight: 1 }],
  });
  const out = pasteClipboard(plan, copySelection(plan, [{ type: "room", id: "L" }]), { floorId: "f1", dx: 8, dz: 0, makeId });
  const copy = out.plan.rooms.find((r) => r.id !== "L");
  assert.equal(copy.x, 8);
  assert.equal(out.plan.wallTypes[`${copy.id}:north`], "glass");
  assert.equal(out.plan.windows.find((w) => w.id !== "w").roomId, copy.id);
});

test("pasting walls exactly on themselves is refused and changes nothing", () => {
  const { plan, makeId } = roomPlan();
  const out = pasteClipboard(plan, copySelection(plan, [{ type: "wall", id: "an" }]), { floorId: "f1", dx: 0, dz: 0, makeId });
  assert.ok(out.error);
  assert.equal(out.plan, plan);
});

test("groups: select as one, move together keeping walls and doors, turn, copy, ungroup, delete", () => {
  const { plan, makeId } = roomPlan();
  const room = plan.rooms[0];
  const g = groupItems(
    plan,
    [
      { type: "room", id: room.id },
      { type: "furniture", id: "desk" },
      { type: "source", id: "ap" },
    ],
    makeId,
  );
  assert.equal(g.error, undefined);
  const p = g.plan;
  assert.equal(groupOf(p, { type: "furniture", id: "desk" }).id, g.group.id);
  assert.equal(expandSelection(p, [{ type: "source", id: "ap" }]).length, 3, "one member selects the group");
  // move: the room's walls, the desk and the AP move together; the door stays on its wall
  const moved = moveItems(p, [{ type: "source", id: "ap" }], 2, 1);
  const desk = moved.furniture.find((f) => f.id === "desk");
  near(desk.x, 3);
  near(desk.z, 2);
  near(+moved.interiorWalls.find((w) => w.id === "as").z1, 4);
  assert.equal(moved.doors[0].wallId, "as");
  near(moved.doors[0].offset, 1);
  assert.equal(moved.sources.find((s) => s.id === "sp").x, 3, "not a member: stays");
  // turn 90° about the group's centre, topology committed in the same step
  const turned = rotateItems(p, [{ type: "group", id: g.group.id }], 90, makeId);
  near(areaOf(turned.rooms.find((r) => isWallBound(r))), 12);
  // copying a member copies the group; the paste is grouped too
  const clip = copySelection(p, expandSelection(p, [{ type: "furniture", id: "desk" }]));
  const pasted = pasteClipboard(p, clip, { floorId: "f1", dx: 10, dz: 0, makeId });
  assert.equal(pasted.plan.groups.length, 2);
  assert.ok(pasted.plan.groups[1].members.length >= 2);
  // ungroup and delete
  assert.equal(ungroup(p, g.group.id).groups.length, 0);
  const del = deleteItems(p, [{ type: "furniture", id: "desk" }], makeId);
  assert.equal(del.furniture.length, 0);
  assert.equal(del.sources.some((s) => s.id === "ap"), false);
  assert.equal(del.rooms.filter(isWallBound).length, 0, "its walls went, so the room went");
  assert.equal((del.groups || []).length, 0);
  assert.equal(del.cellular.cables.length, 0, "the cable to the deleted AP went with it");
  // fewer than two members is refused
  assert.ok(groupItems(plan, [{ type: "furniture", id: "desk" }], makeId).error);
});

test("a grouped wall split by a later wall keeps all its pieces in the group; deleted members leave it", () => {
  const { plan, makeId } = roomPlan();
  const g = groupItems(plan, [{ type: "wall", id: "an" }, { type: "furniture", id: "desk" }], makeId).plan;
  const split = addWalls(g, [wall("x", 2, -1, 2, 1)], makeId).plan;
  const after = followGroupEdits(g, split);
  assert.equal(after.groups[0].members.filter((m) => m.type === "wall").length, 2, "both pieces of the split wall");
  const pruned = pruneGroups({ ...after, furniture: [] });
  assert.equal(pruned.groups[0].members.length, 2);
});

test("paste is one undo step", () => {
  const { plan, makeId } = roomPlan();
  const h = createHistory();
  recordEdit(h, plan, { now: 1000 });
  const pasted = pasteClipboard(plan, copySelection(plan, [{ type: "room", id: plan.rooms[0].id }]), {
    floorId: "f1",
    dx: 10,
    dz: 0,
    makeId,
  }).plan;
  assert.notEqual(pasted, plan);
  assert.equal(stepHistory(h, "past", pasted), plan);
});
