import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultImportDestination,
  setImportDestination,
  importRowReady,
  importRowAction,
} from "../src/utils/floorImportFlow.js";
import {
  newDrawing,
  batchFloors,
  batchIssues,
  applyBatchImport,
} from "../src/utils/batchImport.js";
import { initialPlan } from "../src/models/plan.js";
import { DEFAULT_LEVELS } from "../src/utils/floorElevations.js";
import { buildingPreview } from "../src/utils/buildingPreview.js";

const drawing = (name = "drawing.png") =>
  newDrawing({
    key: name,
    fileName: name,
    fileType: "image",
    pixelWidth: 1000,
    pixelHeight: 500,
  });
const planned = () => ({
  ...initialPlan(),
  floors: [
    { id: "g", name: "Ground", elevation: 0 },
    { id: "f", name: "First", elevation: 3.2 },
  ],
  rooms: [
    {
      id: "room",
      floorId: "g",
      name: "Hall",
      shape: "rectangle",
      x: 0,
      z: 0,
      width: 10,
      depth: 8,
    },
  ],
  sources: [
    { id: "bts", floorId: "g", kind: "das", dasType: "source", x: 1, z: 1 },
  ],
  cellular: { cables: [{ id: "c", from: "bts", to: "a" }] },
});
const ready = (row) => ({
  ...row,
  status: "review-required",
  review: "approved",
  calibration: { status: "verified", xPxPerM: 10, yPxPerM: 10 },
  image: { url: "data:image/png;base64,AA", widthM: 100, heightM: 50 },
  draft: {
    rooms: [
      {
        id: "newroom",
        name: "New hall",
        shape: "rectangle",
        x: 0,
        z: 0,
        width: 10,
        depth: 8,
      },
    ],
    interiorWalls: [],
    doors: [],
    windows: [],
    furniture: [],
  },
});

test("a new project uses its empty initial floor, while planned floors default to adding above", () => {
  const first = defaultImportDestination(drawing(), initialPlan());
  assert.equal(first.placement, "first");
  assert.equal(first.target, "existing");
  assert.equal(first.targetFloorId, "level-1");
  const above = defaultImportDestination(drawing(), planned());
  assert.equal(above.placement, "above");
  assert.equal(above.relativeTo, "f");
});
test("adding multiple drawings above or below uses distinct elevations and preserves existing planning", () => {
  for (const placement of ["above", "below"]) {
    const plan = planned(),
      before = structuredClone(plan);
    const rows = [drawing("New A"), drawing("New B")].map((r) =>
      ready(
        setImportDestination(
          r,
          placement,
          placement === "above" ? "f" : "g",
          plan,
        ),
      ),
    );
    const elevations = batchFloors(rows, DEFAULT_LEVELS, plan)
      .map((f) => f.elevationM)
      .sort((a, b) => a - b);
    assert.deepEqual(
      elevations,
      placement === "above" ? [6.4, 9.6] : [-6.4, -3.2],
    );
    let i = 0;
    const result = applyBatchImport(plan, rows, {
      settings: DEFAULT_LEVELS,
      newId: () => `new${++i}`,
    });
    assert.equal(result.plan.floors.length, 4);
    assert.deepEqual(result.plan.sources, plan.sources);
    assert.deepEqual(result.plan.cellular, plan.cellular);
    assert.deepEqual(
      result.plan.floors.filter((f) => ["g", "f"].includes(f.id)),
      plan.floors,
    );
    assert.deepEqual(plan, before);
  }
});
test("relative floor collisions are blocked instead of silently moving existing floors", () => {
  const plan = planned();
  const row = setImportDestination(drawing("Collision"), "above", "g", plan);
  assert.ok(
    batchIssues([row], DEFAULT_LEVELS, plan).some(
      (i) => i.level === "error" && i.text.includes("overlap First"),
    ),
  );
});
test("successive relative floors accumulate their individual spacing", () => {
  const plan = planned();
  const rows = [drawing("New A"), drawing("New B")].map((r, i) => ({
    ...setImportDestination(r, "above", "f", plan),
    floorToFloorM: i === 0 ? 4 : 3,
  }));
  assert.deepEqual(
    batchFloors(rows, DEFAULT_LEVELS, plan).map((f) => f.elevationM),
    [7.2, 10.2],
  );
});
test("a floor containing only furniture is already planned and is not reused implicitly", () => {
  const plan = {
    ...initialPlan(),
    furniture: [{ id: "desk", floorId: "level-1", x: 1, z: 1 }],
  };
  assert.equal(defaultImportDestination(drawing(), plan).placement, "above");
});
test("replacement needs explicit confirmation and keeps equipment and cables", () => {
  const plan = planned(),
    row = ready(setImportDestination(drawing(), "replace", "g", plan));
  assert.ok(
    batchIssues([row], DEFAULT_LEVELS, plan).some(
      (i) => i.level === "error" && i.text.includes("confirm"),
    ),
  );
  row.confirmReplace = true;
  let i = 0;
  const result = applyBatchImport(plan, [row], {
    settings: DEFAULT_LEVELS,
    newId: () => `new${++i}`,
  });
  assert.equal(result.plan.floors.length, 2);
  assert.ok(!result.plan.rooms.some((r) => r.id === "room"));
  assert.deepEqual(result.plan.sources, plan.sources);
  assert.deepEqual(result.plan.cellular, plan.cellular);
});
test("a pixel-only result cannot advance, while completed metric geometry is ready", () => {
  const row = drawing();
  assert.equal(importRowAction(row), "Set dimensions");
  assert.equal(importRowReady(row), false);
  const metric = ready(row);
  assert.equal(importRowAction(metric), "Ready");
  assert.equal(importRowReady(metric), true);
  assert.equal(importRowReady({ ...metric, calibrationPending: true }), false);
});
test("excluded drawings keep stack offsets through final validation and import", () => {
  const plan = planned();
  const rows = [drawing("New A"), drawing("New B")].map((r) =>
    ready(setImportDestination(r, "above", "g", plan)),
  );
  rows[0].status = "skipped";
  assert.equal(
    batchIssues(rows, DEFAULT_LEVELS, plan).filter((i) => i.level === "error")
      .length,
    0,
  );
  let i = 0;
  const result = applyBatchImport(plan, rows, {
    settings: DEFAULT_LEVELS,
    newId: () => `new${++i}`,
  });
  assert.equal(result.plan.floors.length, 3);
  assert.equal(
    result.plan.floors.find((f) => f.name === "New B").elevation,
    6.4,
  );
});
test("the first floor preview includes the height of incoming rooms", () => {
  const plan = initialPlan(),
    row = ready(defaultImportDestination(drawing(), plan));
  row.draft.rooms[0].height = 3;
  const preview = buildingPreview(plan, [row], DEFAULT_LEVELS);
  assert.equal(preview.floors[0].clearHeightM, 3);
  assert.equal(preview.heightM, 3);
});
