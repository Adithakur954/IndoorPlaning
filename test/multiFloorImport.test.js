import test from "node:test";
import assert from "node:assert/strict";
import { naturalCompare, orderFloors, parseFloorName, typicalRange, uniqueName } from "../src/utils/floorNaming.js";
import { elevationIssues, stackElevations } from "../src/utils/floorElevations.js";
import {
  applyBatchImport, batchFloors, batchIssues, batchProgress, calibrationFromPoints, copyCalibration, dedupeNames,
  draftSummary, drawingSize, engineeringReady, newDrawing, nextToProcess, replacementImpact,
  scaleFromSize, statusAfterCalibration, suggestTargets, workerScale,applyDrawingCalibration,finishDrawingReading,
} from "../src/utils/batchImport.js";
import { importRowAction, readyToRead, scaleToCheck } from "../src/utils/floorImportFlow.js";
import { extentOverlap, fitRigid, geometryExtent, imageCentre, movePoint, moveDraft } from "../src/utils/floorAlignment.js";
import { buildingPreview, floorArea } from "../src/utils/buildingPreview.js";
import { buildingStamp, planStamp } from "../src/utils/savedResults.js";
import { pointsOf } from "../src/utils/geometry.js";
import { migratePlan } from "../src/utils/planSchema.js";
import { createHistory, recordEdit, stepHistory } from "../src/utils/editHistory.js";

// ---- fixtures ---------------------------------------------------------------------------------------------------
let n = 0;
const newId = () => `id-${(n += 1)}`;
const deepFreeze = (o) => {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};

// a project with one ground floor that already has rooms, a BTS, an antenna and a cable
const project = () => ({
  schemaVersion: 2,
  floors: [{ id: "gf", name: "Ground", elevation: 0 }],
  rooms: [{ id: "r1", floorId: "gf", name: "Lobby", shape: "rectangle", x: 0, z: 0, width: 20, depth: 10, height: 3 }],
  interiorWalls: [{ id: "w1", floorId: "gf", x1: 10, z1: 0, x2: 10, z2: 10, height: 3 }],
  doors: [{ id: "d1", floorId: "gf", roomId: "r1", wallSide: "north", offset: 2, width: 1 }],
  windows: [],
  furniture: [],
  boundaries: [],
  sources: [
    { id: "bts1", floorId: "gf", kind: "cellular", name: "BTS-1", x: 2, z: 2 },
    { id: "ant1", floorId: "gf", kind: "das", dasType: "antenna", name: "ANT-1", x: 8, z: 5 },
  ],
  cellular: { cables: [{ id: "c1", from: "bts1", to: "ant1", points: [{ floorId: "gf", x: 2, z: 2 }, { floorId: "gf", x: 8, z: 5 }] }] },
  images: { gf: { url: "data:image/png;base64,AAA", widthM: 30, heightM: 20 } },
  wallTypes: { "r1:north": "concrete" },
  wallThickness: 0.2,
  logs: [{ id: "log1", floorId: "gf", rsrp: -80 }],
});

const drawing = (over) => ({
  ...newDrawing({ key: over.key, fileName: over.fileName || `${over.key}.png`, fileType: "image", pixelWidth: 2000, pixelHeight: 1000 }),
  calibration: { status: "verified", source: "A-B and C-D", xPxPerM: 50, yPxPerM: 50 },
  status: "review-required",
  image: { url: "data:image/webp;base64,BBB", widthM: 40, heightM: 20, fileName: over.fileName || `${over.key}.png` },
  ...over,
});

const draftRooms = (floorId = "draft") => ({
  rooms: [{ id: "dr1", floorId, name: "Hall", shape: "rectangle", x: 1, z: 1, width: 10, depth: 8, height: 3, confidence: 0.9 }],
  interiorWalls: [{ id: "dw1", floorId, x1: 0, z1: 0, x2: 12, z2: 0, height: 3, confidence: 0.8 }],
  doors: [{ id: "dd1", floorId, wallId: "dw1", offset: 2, width: 1 }],
  windows: [],
  furniture: [],
  boundaries: [],
});

// ---- names and order ----------------------------------------------------------------------------------------------
test("floor names are read from the usual drawing file names", () => {
  const cases = {
    "B2.pdf": ["B2", -2], "Tower_B1_rev3.pdf": ["B1", -1], "Basement 1.png": ["B1", -1], "Level -1.png": ["B1", -1],
    "GF.png": ["GF", 0], "Ground Floor.pdf": ["GF", 0], "G.jpg": ["GF", 0], "LGF.png": ["LGF", -0.5], "UGF.png": ["UGF", 0.5],
    "MZ.png": ["MZ", 0.5], "Mezzanine.pdf": ["MZ", 0.5], "F1.png": ["F1", 1], "Floor_01.jpg": ["F1", 1],
    "First Floor.pdf": ["F1", 1], "Level 3.png": ["F3", 3], "2nd floor plan.pdf": ["F2", 2], "Office_3F.png": ["F3", 3],
    "Terrace.png": ["Terrace", null], "Roof.pdf": ["Roof", null],
  };
  for (const [file, [name, level]] of Object.entries(cases)) {
    const p = parseFloorName(file);
    assert.equal(p.name, name, file);
    assert.equal(p.level, level, file);
  }
  const unknown = parseFloorName("site plan_rev2.png");
  assert.equal(unknown.kind, "unknown");
  assert.equal(unknown.level, null);
  assert.equal(unknown.name, "site plan_rev2");
  assert.deepEqual(typicalRange("Typical Floor 3-10.pdf"), { from: 3, to: 10 });
  assert.equal(typicalRange("F1.png"), null);
});

test("drawings are ordered by level, never by upload order; unknown names follow in natural order", () => {
  const uploaded = ["Roof.pdf", "F10.png", "F2.png", "B1.png", "GF.png", "Terrace.png", "sheet 10.png", "sheet 9.png"].map((f, i) => ({
    key: i, fileName: f, ...parseFloorName(f),
  }));
  assert.deepEqual(orderFloors(uploaded).map((r) => r.name), ["B1", "GF", "F2", "F10", "Terrace", "Roof", "sheet 9", "sheet 10"]);
  const ordered = orderFloors(uploaded);
  assert.equal(ordered.find((r) => r.name === "Terrace").level, 11);
  assert.equal(ordered.find((r) => r.name === "Roof").level, 12);
  assert.ok(naturalCompare("F2", "F10") < 0);
  assert.equal(uniqueName("GF", ["gf", "GF (2)"]), "GF (3)");
});

// ---- elevations ----------------------------------------------------------------------------------------------------
test("elevations stack from the ground floor with separate basement spacing", () => {
  const rows = ["B2", "B1", "GF", "F1"].map((f) => parseFloorName(f));
  assert.deepEqual(stackElevations(rows).map((r) => r.elevationM), [-6.4, -3.2, 0, 3.2]);
  const deep = stackElevations(rows, { basementSpacingM: 3.6, floorSpacingM: 4, groundElevationM: 1.5 });
  assert.deepEqual(deep.map((r) => r.elevationM), [-5.7, -2.1, 1.5, 5.5]);
  // missing storeys are whole spacings; a mezzanine is half a storey
  assert.deepEqual(stackElevations(["GF", "MZ", "F1", "F3"].map(parseFloorName)).map((r) => r.elevationM), [0, 1.6, 3.2, 9.6]);
  // irregular storeys: a 4.5 m podium, then an override that later floors follow
  const irregular = stackElevations([
    { ...parseFloorName("GF"), floorToFloorM: 4.5 }, parseFloorName("F1"), { ...parseFloorName("F2"), elevationM: 10 }, parseFloorName("F3"),
  ]);
  assert.deepEqual(irregular.map((r) => [r.elevationM, r.source]), [[0, "level"], [4.5, "override"], [10, "override"], [13.2, "level"]]);
  // structural spacing and clear height are separate numbers
  const clear = stackElevations([{ level: 0, kind: "ground", clearHeightM: 2.7 }, { level: 1 }], { clearHeightM: 2.9 });
  assert.deepEqual(clear.map((r) => [r.floorToFloorM, r.clearHeightM]), [[3.2, 2.7], [null, 2.9]]);
});

test("duplicate levels are errors unless one is a split level; a clear height taller than the storey is a warning", () => {
  const dup = elevationIssues([
    { key: "a", name: "GF", elevationM: 0, floorToFloorM: 0, clearHeightM: 3 },
    { key: "b", name: "GF east", elevationM: 0, floorToFloorM: 3.2, clearHeightM: 3 },
  ]);
  assert.equal(dup.filter((i) => i.level === "error").length, 1);
  const split = elevationIssues([
    { key: "a", name: "GF", elevationM: 0, floorToFloorM: 0, clearHeightM: 3 },
    { key: "b", name: "GF east", elevationM: 0, floorToFloorM: 3.2, clearHeightM: 3, splitLevel: true },
  ]);
  assert.equal(split.filter((i) => i.level === "error").length, 0);
  const tall = elevationIssues([{ key: "a", name: "F1", elevationM: 3, floorToFloorM: 2.8, clearHeightM: 3 }]);
  assert.equal(tall[0].level, "warning");
});

// ---- scale ---------------------------------------------------------------------------------------------------------
test("calibration: two lengths, typed size with aspect correction, copies stay suggested", () => {
  const d = drawing({ key: "a", calibration: { status: "uncalibrated" } });
  assert.equal(drawingSize(d), null);
  assert.equal(statusAfterCalibration({ ...d, status: "waiting" }), "calibration-required");
  const c = calibrationFromPoints({ pointA: [0, 0], pointB: [1000, 0], lengthM: 20, pointC: [0, 0], pointD: [0, 600], heightM: 10 });
  assert.equal(c.status, "verified");
  assert.equal(c.xPxPerM, 50);
  assert.equal(c.yPxPerM, 60);
  const sized = { ...d, calibration: c };
  assert.deepEqual(drawingSize(sized), { widthM: 40, heightM: 1000 / 60 });
  assert.ok(engineeringReady(sized));
  assert.deepEqual(workerScale(c), c.scale);
  const typed = scaleFromSize(d, 40, 25);
  assert.equal(typed.xPxPerM, 50);
  assert.equal(typed.yPxPerM, 40);
  assert.ok(typed.stretchPct > 20);
  // a scale typed or read off the sheet is not verified; px/m both ways go to the worker as two lengths
  const ws = workerScale({ xPxPerM: 50, yPxPerM: 40 });
  assert.deepEqual([ws.pointB[0] / ws.lengthM, ws.pointD[1] / ws.heightM], [50, 40]);
  const copy = copyCalibration(sized, drawing({ key: "b", calibration: { status: "uncalibrated" }, status: "calibration-required" }));
  assert.equal(copy.calibration.status, "suggested");
  assert.equal(copy.status, "calibrated");
  assert.equal(engineeringReady(copy), false);
  assert.throws(() => copyCalibration(copy, d), /user-verified/);
  assert.equal(calibrationFromPoints({ pointA: [0, 0], pointB: [1000, 0], lengthM: 20, pointC: [0, 0], pointD: [900, 10], heightM: 10 }), null);
});

// ---- queue ---------------------------------------------------------------------------------------------------------
test("the queue runs a bounded number of drawings and can be paused", () => {
  const rows = ["a", "b", "c", "d"].map((key) => drawing({ key, status: "calibrated", queued: true }));
  assert.deepEqual(nextToProcess(rows, { concurrency: 2 }).map((d) => d.key), ["a", "b"]);
  rows[0] = { ...rows[0], status: "reconstructing" };
  assert.deepEqual(nextToProcess(rows, { concurrency: 2 }).map((d) => d.key), ["b"]);
  assert.deepEqual(nextToProcess(rows, { concurrency: 2, paused: true }), []);
  rows[1] = { ...rows[1], status: "failed" };
  rows[2] = { ...rows[2], status: "skipped" };
  const p = batchProgress(rows);
  assert.deepEqual([p.total, p.done, p.failed, p.busy], [3, 1, 1, 1]);
});

// ---- floors from a batch -------------------------------------------------------------------------------------------
test("five drawings make five floors in level order around an existing floor", () => {
  const plan = deepFreeze(project());
  const rows = [
    drawing({ key: "b1", fileName: "B1.png", target: "new" }),
    drawing({ key: "gf", fileName: "GF.png", target: "existing", targetFloorId: "gf" }),
    drawing({ key: "f1", fileName: "F1.png" }),
    drawing({ key: "f2", fileName: "F2.png" }),
    drawing({ key: "f3", fileName: "F3.png" }),
  ];
  const floors = batchFloors(rows, {}, plan);
  assert.deepEqual(floors.map((f) => [f.name, f.elevationM, f.isNew]), [
    ["B1", -3.2, true], ["Ground", 0, false], ["F1", 3.2, true], ["F2", 6.4, true], ["F3", 9.6, true],
  ]);
  assert.deepEqual(batchIssues(rows, {}, plan), []);
});

test("accidental duplicates are blocked: same name, same target, replace without confirmation", () => {
  const plan = deepFreeze(project());
  const sameName = [drawing({ key: "x", fileName: "Ground.png", name: "Ground", level: 0, kind: "ground" })];
  assert.ok(batchIssues(sameName, {}, plan).some((i) => i.level === "error" && /already exists/.test(i.text)));
  const twice = [
    drawing({ key: "a", target: "background", targetFloorId: "gf" }),
    drawing({ key: "b", target: "existing", targetFloorId: "gf" }),
  ];
  assert.ok(batchIssues(twice, {}, plan).some((i) => /same floor/.test(i.text)));
  const replace = [drawing({ key: "r", target: "reconstruct", targetFloorId: "gf", reconstructMode: "replace", importMode: "advanced", draft: draftRooms() })];
  assert.ok(batchIssues(replace, {}, plan).some((i) => /confirm/.test(i.text)));
  assert.throws(() => applyBatchImport(plan, [{ ...replace[0], review: "approved" }], { newId }), /confirm/);
  const deduped = dedupeNames([drawing({ key: "g", name: "Ground" })], plan);
  assert.equal(deduped[0].name, "Ground (2)");
});

test("apply: new floors with geometry and pictures in one plan change; existing floors and equipment untouched", () => {
  const plan = deepFreeze(project());
  const rows = [
    drawing({ key: "b1", fileName: "B1.png", importMode: "advanced", draft: draftRooms(), review: "approved" }),
    drawing({ key: "f1", fileName: "F1.png", importMode: "advanced", draft: draftRooms(), review: "approved" }),
    drawing({ key: "f2", fileName: "F2.png", importMode: "image", review: "approved" }),
    drawing({ key: "f3", fileName: "F3.png", review: "rejected" }),
  ];
  const { plan: next, floors, records } = applyBatchImport(plan, rows, { newId, now: "2026-12-04T00:00:00Z", batchId: "t1" });
  assert.deepEqual(next.floors.map((f) => [f.name, f.elevation]), [["B1", -3.2], ["Ground", 0], ["F1", 3.2], ["F2", 6.4]]);
  assert.equal(floors.length, 3);
  const b1 = floors[0].floorId;
  assert.equal(next.rooms.filter((r) => r.floorId === b1).length, 1);
  assert.equal(next.interiorWalls.filter((w) => w.floorId === b1).length, 1);
  // the door follows its copied wall
  const door = next.doors.find((d) => d.floorId === b1);
  assert.equal(door.wallId, next.interiorWalls.find((w) => w.floorId === b1).id);
  // the picture-only floor has a picture and no geometry
  const f2 = floors[2].floorId;
  assert.ok(next.images[f2]);
  assert.equal(next.rooms.filter((r) => r.floorId === f2).length, 0);
  // nothing of the existing floor changed
  for (const key of ["rooms", "interiorWalls", "doors", "sources", "logs"])
    assert.deepEqual(next[key].filter((x) => x.floorId === "gf"), plan[key].filter((x) => x.floorId === "gf"), key);
  assert.equal(next.cellular, plan.cellular);
  assert.equal(next.images.gf, plan.images.gf);
  assert.equal(next.wallThickness, 0.2);
  // no equipment is made from drawings
  assert.equal(next.sources.length, plan.sources.length);
  // provenance
  assert.equal(records.length, 3);
  assert.equal(next.floorImports.length, 3);
  assert.equal(records[0].engineeringReady, true);
  assert.equal(records[2].engineeringReady, false); // a picture is never engineering geometry
  // applying the same batch again adds nothing
  const again = applyBatchImport(next, rows, { newId, batchId: "t1" });
  assert.equal(again.plan.floors.length, next.floors.length);
  assert.equal(again.skipped.length, 3);
});

test("typical floors: one drawing, several floors, architectural copies without equipment", () => {
  const plan = deepFreeze(project());
  const row = drawing({ key: "t", fileName: "Typical Floor 3-6.pdf", importMode: "advanced", draft: draftRooms(), review: "approved" });
  assert.equal(row.target, "typical");
  const named = { ...row, typical: { from: 3, to: 6, names: ["L3", "", "L5"] } };
  const { plan: next, floors } = applyBatchImport(plan, [named], { newId, batchId: "t2" });
  assert.equal(next.selectedFloorId, floors[0].floorId);
  assert.deepEqual(next.floors.slice(1).map((f) => [f.name, f.elevation]), [["L3", 9.6], ["F4", 12.8], ["L5", 16], ["F6", 19.2]]);
  assert.equal(floors.length, 4);
  for (const f of floors) {
    assert.equal(next.rooms.filter((r) => r.floorId === f.floorId).length, 1);
    assert.ok(next.images[f.floorId]);
    assert.equal(next.sources.filter((s) => s.floorId === f.floorId).length, 0);
  }
  const roomIds = next.rooms.map((r) => r.id);
  assert.equal(new Set(roomIds).size, roomIds.length, "every copy has its own ids");
});

test("replace background only keeps the floor's geometry and equipment", () => {
  const plan = deepFreeze(project());
  const row = drawing({ key: "bg", target: "background", targetFloorId: "gf", review: "approved" });
  const { plan: next, records } = applyBatchImport(plan, [row], { newId, batchId: "t3" });
  assert.notEqual(next.images.gf, plan.images.gf);
  assert.equal(next.images.gf.url, row.image.url);
  for (const key of ["rooms", "interiorWalls", "doors", "sources", "floors"]) assert.deepEqual(next[key], plan[key], key);
  assert.equal(next.selectedFloorId, "gf"); // the floor that received the drawing is shown
  assert.equal(records[0].replacedPicture, true);
  // a picture is not RF geometry: predictions stay valid
  assert.equal(buildingStamp(next), buildingStamp(plan));
  assert.equal(planStamp(next), planStamp(plan));
});

test("reconstructing an existing floor: append keeps everything; replace swaps rooms and walls and lists equipment to review", () => {
  const plan = deepFreeze(project());
  const append = drawing({ key: "ap", target: "reconstruct", targetFloorId: "gf", importMode: "advanced", draft: draftRooms(), review: "approved" });
  const appended = applyBatchImport(plan, [append], { newId, batchId: "t4" }).plan;
  assert.equal(appended.rooms.filter((r) => r.floorId === "gf").length, 2);
  assert.notEqual(buildingStamp(appended), buildingStamp(plan)); // RF geometry changed

  const impact = replacementImpact(plan, "gf");
  assert.deepEqual(impact.removes, { rooms: 1, interiorWalls: 1, doors: 1, windows: 0, furniture: 0 });
  assert.deepEqual(impact.equipmentToReview, ["bts1", "ant1"]);
  const replace = { ...append, key: "rp", reconstructMode: "replace", confirmReplace: true };
  const { plan: replaced, records } = applyBatchImport(plan, [replace], { newId, batchId: "t5" });
  assert.deepEqual(replaced.rooms.filter((r) => r.floorId === "gf").map((r) => r.name), ["Hall"]);
  assert.equal(replaced.doors.filter((d) => d.roomId === "r1").length, 0);
  assert.deepEqual(replaced.sources, plan.sources);
  assert.deepEqual(replaced.cellular, plan.cellular);
  assert.deepEqual(replaced.wallTypes, {});
  assert.deepEqual(records[0].equipmentToReview, ["bts1", "ant1"]);
});

test("unverified geometry needs explicit acceptance and is recorded as not engineering-ready", () => {
  const plan = deepFreeze(project());
  const row = drawing({ key: "u", importMode: "advanced", draft: draftRooms(), review: "approved", calibration: { status: "estimated", xPxPerM: 50, yPxPerM: 50 } });
  assert.throws(() => applyBatchImport(plan, [row], { newId }), /not engineering-ready/);
  const { records } = applyBatchImport(plan, [{ ...row, acceptUnverified: true }], { newId, batchId: "t6" });
  assert.equal(records[0].engineeringReady, false);
  assert.equal(records[0].calibration.status, "estimated");
});

test("one Undo takes the whole import back; the plan given in is never changed", () => {
  const plan = deepFreeze(project());
  const history = createHistory({ gapMs: 0 });
  const rows = ["B1", "F1", "F2"].map((f) => drawing({ key: f, fileName: `${f}.png`, review: "approved" }));
  recordEdit(history, plan, { merge: false });
  const { plan: next } = applyBatchImport(plan, rows, { newId, batchId: "t7" });
  const back = stepHistory(history, "past", next);
  assert.equal(back, plan);
  assert.equal(back.floors.length, 1);
});

test("the imported plan survives migration with its floors, pictures and provenance", () => {
  const plan = deepFreeze(project());
  const rows = [drawing({ key: "f1", fileName: "F1.png", importMode: "advanced", draft: draftRooms(), review: "approved" })];
  const { plan: next } = applyBatchImport(plan, rows, { newId, batchId: "t8" });
  const reopened = migratePlan(JSON.parse(JSON.stringify(next))).plan;
  assert.deepEqual(reopened.floors, next.floors);
  assert.deepEqual(reopened.floorImports, next.floorImports);
  assert.deepEqual(Object.keys(reopened.images), Object.keys(next.images));
  const ids = [...reopened.rooms, ...reopened.interiorWalls, ...reopened.doors].map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length);
});

// ---- alignment ------------------------------------------------------------------------------------------------------
test("rigid alignment: shift and turn from reference points, scale never changed", () => {
  const centre = { x: 20, z: 10 };
  const truth = { dx: 3, dz: -2, rotationDeg: 90 };
  const from = [{ x: 0, z: 0 }, { x: 40, z: 0 }, { x: 40, z: 20 }];
  const pairs = from.map((p) => ({ from: p, to: movePoint(p, truth, centre) }));
  const fit = fitRigid(pairs, centre);
  assert.ok(Math.abs(fit.rotationDeg - 90) < 1e-6);
  assert.ok(Math.abs(fit.dx - 3) < 1e-6 && Math.abs(fit.dz + 2) < 1e-6);
  assert.ok(fit.residualM < 1e-6);
  assert.equal(fit.scaleRatio, 1);
  // one pair is a shift only
  assert.deepEqual(fitRigid([{ from: { x: 1, z: 1 }, to: { x: 4, z: 5 } }]), { dx: 3, dz: 4, rotationDeg: 0, scaleRatio: null, residualM: 0 });
  // drawings at different scales are reported, not rescaled
  const scaled = fitRigid([{ from: { x: 0, z: 0 }, to: { x: 0, z: 0 } }, { from: { x: 10, z: 0 }, to: { x: 12, z: 0 } }]);
  assert.equal(scaled.scaleRatio, 1.2);
  assert.throws(() => fitRigid([]), /at least one/);
});

test("moving a draft moves its picture with it and keeps sizes", () => {
  const image = { url: "x", widthM: 40, heightM: 20 };
  assert.deepEqual(imageCentre(image), { x: 20, z: 10 });
  const t = { dx: 5, dz: 1, rotationDeg: 90 };
  const { draft, image: moved } = moveDraft(draftRooms(), image, t);
  assert.deepEqual([moved.offsetX, moved.offsetZ, moved.rotationDeg], [5, 1, 90]);
  assert.equal(moved.widthM, 40);
  const room = draft.rooms[0];
  assert.equal(room.shape, "polygon");
  assert.ok(Math.abs(room.width - 8) < 1e-9 && Math.abs(room.depth - 10) < 1e-9);
  const wall = draft.interiorWalls[0];
  assert.ok(Math.abs(Math.hypot(wall.x2 - wall.x1, wall.z2 - wall.z1) - 12) < 1e-9);
  assert.deepEqual(draft.doors, draftRooms().doors);
  // a pure shift keeps rectangles
  const shifted = moveDraft(draftRooms(), image, { dx: 1, dz: 0, rotationDeg: 0 }).draft.rooms[0];
  assert.equal(shifted.shape, "rectangle");
  assert.equal(shifted.x, 2);
});

// ---- building preview -------------------------------------------------------------------------------------------------
test("building preview: floors by elevation, area from geometry not from the sheet, alignment warnings", () => {
  const plan = deepFreeze(project());
  const aligned = drawing({ key: "f1", fileName: "F1.png", importMode: "advanced", draft: draftRooms() });
  const picture = drawing({ key: "f2", fileName: "F2.png", importMode: "image" });
  const elsewhere = drawing({
    key: "b1", fileName: "B1.png", importMode: "advanced",
    draft: { ...draftRooms(), rooms: [{ id: "far", shape: "rectangle", x: 500, z: 500, width: 10, depth: 10 }], interiorWalls: [] },
  });
  const p = buildingPreview(plan, [elsewhere, aligned, picture], {});
  assert.deepEqual(p.floors.map((f) => f.name), ["B1", "Ground", "F1", "F2"]);
  assert.equal(p.total, 4);
  assert.equal(p.basements, 1);
  assert.equal(p.newFloors, 3);
  assert.equal(p.heightM, 6.4 + 3 + 3.2);
  const f2 = p.floors.find((f) => f.name === "F2");
  assert.equal(f2.areaM2, null);
  assert.match(f2.basis, /picture only/);
  assert.equal(p.floors.find((f) => f.name === "F1").areaM2, 80);
  assert.equal(p.floors.find((f) => f.name === "Ground").basis, "sum of rooms");
  assert.ok(p.warnings.some((w) => /B1 overlaps/.test(w)));
  assert.ok(p.warnings.some((w) => /F2: no geometry/.test(w)));
  assert.equal(floorArea({ boundaries: [{ points: [{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: 10 }, { x: 0, z: 10 }] }] }).basis, "building outline");
  assert.equal(extentOverlap(geometryExtent(draftRooms()), { x: 100, z: 100, width: 1, depth: 1 }), 0);
});

test("upper floors added later stack on the project's floors, not from the ground", () => {
  const plan = deepFreeze({ ...project(), floors: [{ id: "gf", name: "Ground", elevation: 0 }, { id: "f3", name: "F3", elevation: 10.4 }] });
  const rows = [drawing({ key: "p2", fileName: "set.pdf", name: "F4", level: 4, kind: "floor" }), drawing({ key: "p4", fileName: "set.pdf", name: "F5", level: 5, kind: "floor" })];
  assert.deepEqual(batchFloors(rows, {}, plan).map((f) => f.elevationM), [13.6, 16.8]);
  // a basement batch has nothing below it to stand on: it hangs from the ground datum
  assert.deepEqual(batchFloors([drawing({ key: "b", fileName: "B2.png" })], {}, plan).map((f) => f.elevationM), [-6.4]);
});

test("turning a draft moves rectangle openings onto polygon edges at the same place", () => {
  const room = { id: "r", shape: "rectangle", x: 0, z: 0, width: 10, depth: 6 };
  const doors = ["north", "east", "south", "west"].map((wallSide, i) => ({ id: `d${i}`, roomId: "r", wallSide, offset: 1, width: 1 }));
  const where = (r, o) => {
    // the opening's start point in plan metres: rectangle sides as the editor reads them
    const p = pointsOf(r);
    if (o.wallSide) {
      const i = ["north", "east", "south", "west"].indexOf(o.wallSide);
      const [a, b] = i >= 2 ? [p[(i + 1) % 4], p[i]] : [p[i], p[(i + 1) % 4]];
      const l = Math.hypot(b.x - a.x, b.z - a.z);
      return { x: a.x + ((b.x - a.x) * o.offset) / l, z: a.z + ((b.z - a.z) * o.offset) / l, e: { x: a.x + ((b.x - a.x) * (o.offset + o.width)) / l, z: a.z + ((b.z - a.z) * (o.offset + o.width)) / l } };
    }
    const a = p[o.edgeIndex], b = p[(o.edgeIndex + 1) % p.length];
    const l = Math.hypot(b.x - a.x, b.z - a.z);
    return { x: a.x + ((b.x - a.x) * o.offset) / l, z: a.z + ((b.z - a.z) * o.offset) / l, e: { x: a.x + ((b.x - a.x) * (o.offset + o.width)) / l, z: a.z + ((b.z - a.z) * (o.offset + o.width)) / l } };
  };
  const t = { dx: 0, dz: 0, rotationDeg: 7 };
  const image = { url: "x", widthM: 10, heightM: 6 };
  const { draft } = moveDraft({ rooms: [room], doors, windows: [], wallTypes: { "r:north": "glass" } }, image, t);
  assert.deepEqual(draft.wallTypes, {});
  draft.doors.forEach((d, i) => {
    assert.equal(d.wallSide, undefined);
    assert.equal(d.edgeIndex, i);
    // the same opening (as a segment) before the turn, turned, and after
    const before = where(room, doors[i]);
    const after = where(draft.rooms[0], d);
    const turned = [movePoint(before, t, imageCentre(image)), movePoint(before.e, t, imageCentre(image))];
    const ends = [after, after.e].map((p) => [p.x, p.z]).sort();
    const want = turned.map((p) => [p.x, p.z]).sort();
    ends.forEach((p, k) => assert.ok(Math.hypot(p[0] - want[k][0], p[1] - want[k][1]) < 1e-6, `${doors[i].wallSide}`));
  });
  // a shift-only fit ignores the turn the points suggest
  const pairs = [{ from: { x: 0, z: 0 }, to: { x: 1, z: 1 } }, { from: { x: 10, z: 0 }, to: { x: 11, z: 1.2 } }];
  assert.equal(fitRigid(pairs, { x: 0, z: 0 }, { rotate: false }).rotationDeg, 0);
  assert.notEqual(fitRigid(pairs, { x: 0, z: 0 }).rotationDeg, 0);
});

// ---- a plain file name in a project that has floors (the case reported from the app) ---------------------------------
const DEFAULTS = {};
const twoFloors = () => ({
  ...project(),
  floors: [{ id: "l1", name: "Level 1", elevation: 0 }, { id: "l2", name: "Level 2", elevation: 3.2 }],
  rooms: [{ id: "r1", floorId: "l1", name: "Lobby", shape: "rectangle", x: 0, z: 0, width: 20, depth: 10, height: 3 }],
  interiorWalls: [], doors: [], wallTypes: {},
  images: { l1: { url: "data:image/png;base64,AAA", widthM: 30, heightM: 20 } },
});
const plain = (key, fileName) => newDrawing({ key, fileName, fileType: "image", pixelWidth: 1045, pixelHeight: 797 });

test("a drawing is read by the model unless another mode is chosen", () => {
  assert.equal(plain("a", "img_008.png").importMode, "advanced");
});

test("a drawing whose name gives no level goes to the empty existing floor, never to 0 m on another floor", () => {
  const plan = twoFloors();
  const [row] = suggestTargets([plain("a", "img_008_1045x797.png")], plan);
  assert.deepEqual([row.target, row.targetFloorId, row.suggestedTarget], ["existing", "l2", true]);
  const floors = batchFloors([row], DEFAULTS, plan);
  assert.deepEqual([floors[0].isNew, floors[0].elevationM, floors[0].name], [false, 3.2, "Level 2"]);
  assert.equal(batchIssues([row], DEFAULTS, plan).filter((i) => /would be a new floor|already exists/.test(i.text)).length, 0);
  // two plain drawings: the empty floor takes the first, the second is a new floor above the top one
  const two = suggestTargets([plain("a", "img_008.png"), plain("b", "img_009.png")], plan);
  assert.deepEqual(two.map((r) => r.target), ["existing", "new"]);
  const levels = batchFloors(two, DEFAULTS, plan);
  assert.deepEqual(levels.map((f) => f.elevationM), [3.2, 6.4]);
  // named drawings keep what their names say
  assert.equal(suggestTargets([plain("c", "F3.png")], plan)[0].target, "new");
});

test("with no empty floor, plain-named drawings stack above the top floor", () => {
  const plan = { ...twoFloors(), images: { l1: { url: "x" }, l2: { url: "y" } } };
  const rows = suggestTargets([plain("a", "scan.png"), plain("b", "scan (2).png")], plan);
  assert.deepEqual(rows.map((r) => r.target), ["new", "new"]);
  assert.deepEqual(batchFloors(rows, DEFAULTS, plan).map((f) => f.elevationM), [6.4, 9.6]);
  assert.equal(batchIssues(rows, DEFAULTS, plan).filter((i) => i.level === "error").length, 0);
});

test("a drawing without a scale is read first (waiting), then again once it has one", () => {
  const rows = [
    { ...plain("a", "img_008.png"), status: "waiting", queued: true },
    { ...plain("b", "img_009.png"), status: "calibration-required", queued: false },
  ];
  assert.deepEqual(nextToProcess(rows, { concurrency: 2 }).map((d) => d.key), ["a"]);
});


test("calibration applied while processing survives old pixel-only results and queues latest lengths",()=>{
  const row={key:"r",status:"reconstructing",pixelWidth:10000,pixelHeight:5000,calibration:{status:"uncalibrated"}};
  const calibration={status:"verified",xPxPerM:100,yPxPerM:100,scale:{pointA:[0,0],pointB:[9000,0],lengthM:90,pointC:[0,0],pointD:[0,4000],heightM:40}};
  const applied=applyDrawingCalibration(row,calibration);
  assert.equal(applied.status,"reconstructing");assert.equal(applied.calibrationPending,true);
  const completed=finishDrawingReading(applied,null,{status:"calibration-required",draft:null});
  assert.equal(completed.status,"calibrated");assert.equal(completed.queued,true);assert.deepEqual(completed.calibration,calibration);
  const latest=finishDrawingReading(completed,workerScale(calibration),{status:"review-required",draft:{rooms:[]}});
  assert.equal(latest.status,"review-required");assert.equal(latest.calibrationPending,false);
  assert.deepEqual(latest.draft,{rooms:[]});
});

// ---- advanced reconstruction: antennas and RF devices found on a drawing ---------------------------------------
test("detected antennas and RF devices are added as equipment to check (advanced reconstruction only)", () => {
  const plan = deepFreeze(project());
  const devices = [{ kind: "antenna", x: 4, z: 3 }, { kind: "antenna", x: 9, z: 6 }, { kind: "rfDevice", x: 6, z: 2 }];
  const row = drawing({ key: "dev", fileName: "L1.png", draft: { ...draftRooms(), devices }, review: "approved" });
  const cellular = applyBatchImport(plan, [row], { newId, batchId: "d1", workspace: "cellular" });
  const floorId = cellular.floors[0].floorId;
  const added = cellular.plan.sources.filter((s) => s.floorId === floorId);
  assert.equal(added.filter((s) => s.kind === "cellular").length, 2);
  const part = added.find((s) => s.kind === "das");
  assert.equal(part.dasType, "splitter");
  assert.ok(added.every((s) => s.origin === "detected" && s.typeToCheck && s.note));
  assert.equal(new Set(added.map((s) => s.name)).size, 3, "every detected item gets its own name");

  const wifi = applyBatchImport(plan, [row], { newId, batchId: "d2", workspace: "wifi" });
  const aps = wifi.plan.sources.filter((s) => s.floorId === wifi.floors[0].floorId);
  assert.deepEqual(aps.map((s) => s.kind), ["wifi", "wifi"], "Wi-Fi: antenna symbols become APs, RF devices are left out");

  // a drawing read with the current reconstruction has no devices: no equipment is made from it
  const current = applyBatchImport(plan, [drawing({ key: "cur", fileName: "L2.png", draft: draftRooms(), review: "approved" })],
    { newId, batchId: "d3", workspace: "cellular" });
  assert.equal(current.plan.sources.length, plan.sources.length);
});

// ---- the drawing is read first, the scale is checked afterwards ------------------------------------------------
test("a drawing is read without any length; a scale found on it is confirmed once", () => {
  const fresh = { importMode: "reconstruct", status: "calibration-required", pixelWidth: 800, fileType: "image" };
  assert.equal(readyToRead(fresh), true);
  for (const no of [{ importMode: "image" }, { queued: true }, { detected: {} }, { pixelWidth: 0 }, { review: "rejected" }, { status: "cancelled" }])
    assert.equal(readyToRead({ ...fresh, ...no }), false, JSON.stringify(no));
  const read = { ...fresh, status: "review-required", draft: draftRooms(), image: {}, calibration: { xPxPerM: 10, yPxPerM: 10, status: "suggested" } };
  assert.equal(scaleToCheck(read), true);
  assert.equal(importRowAction(read), "Check the scale");
  assert.equal(scaleToCheck({ ...read, calibration: { ...read.calibration, status: "verified" } }), false);
});

test("access point symbols on a drawing are Wi-Fi equipment: a cellular project gets none", () => {
  const plan = deepFreeze(project());
  const row = drawing({ key: "ap", fileName: "L1.png", draft: { ...draftRooms(), devices: [{ kind: "ap", x: 4, z: 3 }] }, review: "approved" });
  const added = (workspace, batchId) => applyBatchImport(plan, [row], { newId, batchId, workspace }).plan.sources.slice(plan.sources.length);
  assert.deepEqual(added("cellular", "c1"), []);
  assert.deepEqual(added("wifi", "w1").map((s) => s.kind), ["wifi"]);
});
