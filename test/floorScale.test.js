import "./helpers/jsx.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { floorExtent, floorScaleFactors, scaleFloors, undoFloorScale } from "../src/utils/floorScale.js";

const near = (a, b, tol = 1e-4) => assert.ok(Math.abs(a - b) < tol, `${a} is not ${b}`);
const base = () => ({
  floors: [{ id: "g", name: "Ground" }, { id: "l1", name: "Level 1" }],
  wallThickness: 0.2,
  rooms: [
    { id: "r1", floorId: "g", shape: "rectangle", x: 0, z: 0, width: 20, depth: 10, height: 3 },
    { id: "r2", floorId: "g", shape: "polygon", x: 20, z: 0, width: 10, depth: 10, polygonPoints: [{ x: 20, z: 0 }, { x: 30, z: 0 }, { x: 30, z: 10 }, { x: 20, z: 10 }] },
    { id: "c", floorId: "g", shape: "circle", x: 2, z: 2, width: 4, depth: 4, radius: 2 },
    { id: "u", floorId: "l1", shape: "rectangle", x: 0, z: 0, width: 20, depth: 10 },
  ],
  interiorWalls: [{ id: "w", floorId: "g", x1: 10, z1: 0, x2: 10, z2: 10, height: 3, thickness: 0.1 }],
  doors: [
    { id: "d1", floorId: "g", roomId: "r1", wallSide: "north", offset: 4, width: 2, height: 2.1 },
    { id: "d2", floorId: "g", roomId: "r2", edgeIndex: 1, offset: 4, width: 2 },
    { id: "d3", floorId: "g", wallId: "w", offset: 4, width: 2 },
  ],
  windows: [],
  furniture: [{ id: "f", floorId: "g", x: 4, z: 4, width: 2, depth: 2, height: 1 }],
  boundaries: [],
  sources: [
    { id: "a", floorId: "g", kind: "cellular", x: 10, z: 8, heightM: 2.8, azimuthDeg: 30 },
    { id: "b", floorId: "l1", kind: "das", x: 10, z: 8 },
  ],
  images: { g: { url: "x", widthM: 30, heightM: 10 }, l1: { url: "y", widthM: 20, heightM: 10 } },
  cellular: { cables: [{ id: "k", from: "b", to: "a", specifiedLengthM: 7, points: [{ floorId: "l1", x: 10, z: 8 }, { floorId: "g", x: 10, z: 8 }] }] },
  cabling: {
    risers: [{ id: "s", name: "Shaft", x: 10, z: 10, floorIds: ["g", "l1"] }],
    pathway: { trays: [{ id: "t", floorId: "g", points: [{ x: 10, z: 4 }] }], wallOverrides: { "g|10.00,0.00|10.00,10.00": "sleeve" }, routeEdits: { a: { waypoints: [{ x: 10, z: 4 }] } } },
  },
});

test("two lengths give a factor per direction, one length gives one for both", () => {
  const lines = { A: { x: 0, z: 0 }, B: { x: 30, z: 0 }, C: { x: 0, z: 0 }, D: { x: 0, z: 10 } };
  const two = floorScaleFactors({ ...lines, ab: 15, cd: 2.5 });
  near(two.kx, 0.5);
  near(two.kz, 0.25);
  assert.deepEqual(floorScaleFactors({ ...lines, ab: 15, cd: 0 }), { kx: 0.5, kz: 0.5 });
  assert.equal(floorScaleFactors({ ...lines, ab: 0, cd: 0 }), null);
});

test("everything on the floor follows, other floors and heights do not", () => {
  const plan = base();
  const { plan: out, warnings } = scaleFloors(plan, ["g"], { kx: 0.5, kz: 0.25 });
  assert.deepEqual(floorExtent(out, "g"), { x: 0, z: 0, width: 15, depth: 2.5 });
  const [r1, r2, c, u] = out.rooms;
  assert.deepEqual([r1.width, r1.depth, r1.height], [10, 2.5, 3]);
  assert.deepEqual(r2.polygonPoints[2], { x: 15, z: 2.5 });
  assert.equal(c.shape, "polygon"); // stretched: no longer a circle
  assert.equal(u, plan.rooms[3]);
  assert.deepEqual(out.doors.map((d) => [d.offset, d.width]), [[2, 1], [1, 0.5], [1, 0.5]]);
  assert.equal(out.doors[0].height, 2.1);
  assert.deepEqual([out.interiorWalls[0].x1, out.interiorWalls[0].z2, out.interiorWalls[0].thickness], [5, 2.5, 0.1]);
  assert.deepEqual([out.furniture[0].x, out.furniture[0].width, out.furniture[0].depth], [2, 1, 0.5]);
  assert.deepEqual([out.sources[0].x, out.sources[0].z, out.sources[0].heightM, out.sources[0].azimuthDeg], [5, 2, 2.8, 30]);
  assert.equal(out.sources[1], plan.sources[1]);
  assert.deepEqual([out.images.g.widthM, out.images.g.heightM], [15, 2.5]);
  assert.equal(out.images.l1, plan.images.l1);
  const cable = out.cellular.cables[0];
  assert.equal(cable.specifiedLengthM, 7);
  assert.deepEqual(cable.points.map((p) => [p.x, p.z]), [[10, 8], [5, 2]]);
  assert.deepEqual(out.cabling.pathway.trays[0].points[0], { x: 5, z: 1 });
  assert.deepEqual(out.cabling.pathway.routeEdits.a.waypoints[0], { x: 5, z: 1 });
  assert.deepEqual(out.cabling.pathway.wallOverrides, { "g|5.00,0.00|5.00,2.50": "sleeve" });
  assert.equal(out.cabling.risers[0].x, 10);
  assert.equal(warnings.length, 2); // the shaft and the cable between the floors
  const back = undoFloorScale(out, plan, out);
  for (const key of Object.keys(plan)) assert.equal(back[key], plan[key], key);
});

test("floors ticked together stay lined up, shafts included", () => {
  const { plan: out, warnings } = scaleFloors(base(), ["g", "l1"], { kx: 0.5, kz: 0.5 });
  assert.deepEqual(warnings, []);
  assert.deepEqual([out.cabling.risers[0].x, out.cabling.risers[0].z], [5, 5]);
  assert.deepEqual([out.rooms[2].shape, out.rooms[2].radius, out.rooms[3].width], ["circle", 1, 10]);
});

test("a turned picture: quarter turns keep both directions, other angles only one", () => {
  const plan = base();
  plan.images.g.rotationDeg = 90;
  const { plan: out } = scaleFloors(plan, ["g"], { kx: 0.5, kz: 0.25 });
  assert.deepEqual([out.images.g.widthM, out.images.g.heightM], [7.5, 5]);
  plan.images.g.rotationDeg = 20;
  assert.match(scaleFloors(plan, ["g"], { kx: 0.5, kz: 0.25 }).error, /turned/);
  assert.ok(scaleFloors(plan, ["g"], { kx: 0.5, kz: 0.5 }).plan);
});

test("the window opens with the size typed on a room", async () => {
  const React = (await import("react")).default;
  const { renderToString } = await import("react-dom/server");
  const Dialog = (await import("../src/components/planner/FloorSizeDialog.jsx")).default;
  const html = renderToString(React.createElement(Dialog, { plan: base(), start: { floorId: "g", box: { x: 0, z: 0, width: 20, depth: 10 }, ab: 10, cd: 5 }, onApply() {}, onClose() {} })).replace(/<!-- -->/g, "");
  assert.match(html, /Correct floor size: Ground/);
  assert.match(html, /value="10"/);
  assert.match(html, /Level 1/);
});

test("a wall leaving a straight wall at a very small angle is drawn without a spike", async () => {
  const { wallFootprints } = await import("../src/utils/wallSolids.js");
  const seg = (id, ax, az, bx, bz) => ({ id, a: { x: ax, z: az }, b: { x: bx, z: bz }, thickness: 0.2 });
  const shapes = wallFootprints([seg("h1", -3, 0, 0, 0), seg("h2", 0, 0, 3, 0), seg("s", 0, 0, 1.03, 0.067)]);
  for (const p of shapes.get("s").polygon) assert.ok(p.x > -0.5 && p.x < 1.5, `corner at ${p.x}`);
});
