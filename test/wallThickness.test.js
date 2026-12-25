// Each wall keeps the thickness measured on the imported drawing (worker wall_thickness.py): loose walls get their
// own, room edges get the wall they lie on, the merged wall model and the radio export use it, a thickness typed by
// the user is "manual", and the plan-wide default follows the drawing unless the user set it.
import "./helpers/jsx.js";
import test from "node:test";
import assert from "node:assert/strict";
import { initialPlan } from "../src/models/plan.js";
import { applyReconstruction, reconstructionToPlan, wallThicknessFrom } from "../src/utils/reconstruction.js";
import { buildWalls } from "../src/utils/wallGraph.js";
import { buildSceneFiles } from "../src/utils/sceneExport.js";
import { wallThicknessOf, withManualThickness } from "../src/utils/wallSolids.js";

const PX = 20; // 5 cm a pixel: too coarse for the picture's own width
const wall = (a, b, extra) => ({
  a: [a[0] * PX, a[1] * PX], b: [b[0] * PX, b[1] * PX], aM: a, bM: b, confidence: 0.95, anchored: true, ...extra,
});
const result = {
  scale: { pxPerM: PX, widthM: 20, heightM: 10 },
  rooms: [{ id: "r0", label: "PLANT", confidence: 0.9, notes: [], polygonM: [[0, 0], [6, 0], [6, 4], [0, 4]] }],
  walls: [
    // the room's top edge: a concrete wall measured on the PDF's lines
    wall([0, 0], [6, 0], { role: "exterior", thicknessM: 0.626, thicknessSource: "pdf-lines", thicknessConfidence: 0.97 }),
    // its right edge: only the coarse picture's width, not used
    wall([6, 0], [6, 4], { role: "interior", thicknessM: 0.25, thicknessSource: "picture", thicknessConfidence: null }),
    // loose partitions
    wall([9, 0], [9, 4], { role: "free", thicknessM: 0.169, thicknessSource: "pdf-lines", thicknessConfidence: 1 }),
    wall([12, 0], [12, 4], { role: "free", thicknessM: 0.3, thicknessSource: "picture", thicknessConfidence: null, thicknessNote: "two walls" }),
  ],
  openings: [],
};
const plan = () => ({ ...initialPlan(), floors: [{ id: "f", name: "Level 1", elevation: 0 }] });

test("only a sure measurement on the drawing's lines is used; a coarse picture's width is not", () => {
  assert.deepEqual(wallThicknessFrom(result.walls[0], 1 / PX), { m: 0.626, source: "pdf-lines", confidence: 0.97, status: "measured" });
  assert.equal(wallThicknessFrom(result.walls[1], 1 / PX), null);
  assert.equal(wallThicknessFrom({ ...result.walls[0], thicknessConfidence: 0.4 }, 1 / PX), null);
  // a fine picture (1 cm a pixel): its width is an estimate to check
  assert.equal(wallThicknessFrom(result.walls[1], 0.01).status, "estimated");
});

test("each loose wall keeps its own measured thickness; a doubtful one is sent to review", () => {
  const c = reconstructionToPlan(result, "f");
  const [w9, w12] = c.interiorWalls;
  assert.equal(w9.thickness, 0.169);
  assert.equal(w9.thicknessStatus, "measured");
  assert.equal(w12.thickness, undefined);
  assert.ok(w12.needsReview && w12.reviewNotes.some((n) => /two walls/.test(n)));
});

test("a room edge takes the thickness of the wall it lies on; the merged wall and the export use it", async () => {
  const c = reconstructionToPlan(result, "f");
  const room = c.rooms[0];
  assert.equal(room.edgeThickness.length, 4);
  assert.equal(room.edgeThickness[0].m, 0.626); // top
  assert.equal(room.edgeThickness[1], null); // right: not measured, the material's thickness
  const p = applyReconstruction(plan(), c, "f");
  const walls = buildWalls(p, "f");
  const top = walls.find((w) => Math.abs(w.a.z) < 1e-6 && Math.abs(w.b.z) < 1e-6);
  assert.equal(top.thickness, 0.626);
  assert.equal(wallThicknessOf(top, p), 0.626);
  const right = walls.find((w) => Math.abs(w.a.x - 6) < 1e-6 && Math.abs(w.b.x - 6) < 1e-6);
  assert.equal(right.thickness, undefined);
  const files = await buildSceneFiles(p, {});
  const materials = JSON.stringify(files.config);
  assert.match(materials, /t626mm/);
  assert.match(materials, /t169mm/);
});

test("a room whose edges changed no longer uses the imported edge thicknesses", () => {
  const c = reconstructionToPlan(result, "f");
  const p = applyReconstruction(plan(), c, "f");
  const room = p.rooms[0];
  const changed = {
    ...p,
    rooms: [{ ...room, shape: "polygon", polygonPoints: [{ x: 0, z: 0 }, { x: 6, z: 0 }, { x: 6, z: 4 }, { x: 3, z: 5 }, { x: 0, z: 4 }] }],
  };
  assert.ok(buildWalls(changed, "f").every((w) => w.thickness === undefined));
});

test("the plan default follows the drawing unless set by hand; a typed wall thickness is manual", () => {
  const c = reconstructionToPlan(result, "f");
  const p = applyReconstruction(plan(), c, "f");
  assert.equal(p.wallThickness, c.wallThickness);
  assert.equal(p.wallThicknessSource, "drawing");
  const mine = applyReconstruction({ ...plan(), wallThickness: 0.3, wallThicknessSource: "manual" }, c, "f");
  assert.equal(mine.wallThickness, 0.3);
  const w = withManualThickness(p.interiorWalls[0], 0.2);
  assert.equal(w.thickness, 0.2);
  assert.equal(w.thicknessSource, "manual");
  assert.equal(w.thicknessConfidence, undefined);
  const cleared = withManualThickness(w, null);
  assert.equal(cleared.thickness, undefined);
  assert.equal(cleared.thicknessSource, undefined);
});

test("a room's own wall thickness (Properties) is used by its walls and shown in Properties", async () => {
  const { roomWallThickness } = await import("../src/components/planner/PropertiesRibbon.jsx");
  const room = { id: "r", floorId: "f", shape: "rectangle", x: 0, z: 0, width: 4, depth: 3, height: 3, material: "brick" };
  const base = { ...plan(), wallThickness: 0.2, rooms: [room] };
  assert.equal(roomWallThickness(room, base).label, "Wall thickness (default)");
  assert.ok(buildWalls(base, "f").every((w) => w.thickness == null));
  const set = { ...room, wallThickness: 0.35 };
  const withSet = { ...base, rooms: [set] };
  assert.ok(buildWalls(withSet, "f").every((w) => wallThicknessOf(w, withSet) === 0.35));
  assert.deepEqual(roomWallThickness(set, withSet), { value: 0.35, label: "Wall thickness (set)" });
  // a room found from walls shows its walls' thickness, "" when they differ
  const walls = [{ id: "a", thickness: 0.1 }, { id: "b", thickness: 0.1 }];
  assert.equal(roomWallThickness({ wallBound: true, wallIds: ["a", "b"] }, { ...base, interiorWalls: walls }).value, 0.1);
  assert.equal(roomWallThickness({ wallBound: true, wallIds: ["a", "b"] }, { ...base, interiorWalls: [walls[0], { id: "b", thickness: 0.3 }] }).value, "");
});
