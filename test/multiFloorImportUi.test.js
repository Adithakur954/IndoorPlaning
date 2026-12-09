import "./helpers/jsx.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { newDrawing, batchFloors, batchIssues } from "../src/utils/batchImport.js";
import { DEFAULT_LEVELS } from "../src/utils/floorElevations.js";
import { parsePageRange, screenFiles } from "../src/services/drawingFiles.js";

// Every stage of the multi-floor import rendered with realistic batch data
// (server render: catches undefined names and broken props in the JSX).
const plan = {
  floors: [{ id: "gf", name: "Ground", elevation: 0 }],
  rooms: [{ id: "r1", floorId: "gf", name: "Lobby", shape: "rectangle", x: 0, z: 0, width: 20, depth: 10, height: 3 }],
  interiorWalls: [], doors: [], windows: [], furniture: [], boundaries: [],
  sources: [{ id: "bts1", floorId: "gf", kind: "cellular", x: 1, z: 1 }],
  images: { gf: { url: "data:image/png;base64,AA", widthM: 30, heightM: 20 } },
};
const draft = {
  rooms: [{ id: "d1", name: "Hall", shape: "rectangle", x: 1, z: 1, width: 10, depth: 8, confidence: 0.9 }],
  interiorWalls: [{ id: "w1", x1: 0, z1: 0, x2: 12, z2: 0, confidence: 0.7, needsReview: true }],
  doors: [], windows: [], furniture: [], boundaries: [],
};
const image = { url: "data:image/png;base64,BB", widthM: 40, heightM: 20 };
const row = (key, fileName, over = {}) => ({
  ...newDrawing({ key, fileName, fileType: /pdf$/.test(fileName) ? "pdf" : "image", pixelWidth: 2000, pixelHeight: 1000, page: over.page || 0, pageCount: over.pageCount || 1 }),
  fileKey: "f1",
  ...over,
});
const rows = [
  row("a", "B1.png", { calibration: { status: "verified", source: "A-B and C-D", xPxPerM: 50, yPxPerM: 50 }, status: "review-required", importMode: "advanced", draft, image, selected: true }),
  row("b", "GF.png", { target: "reconstruct", targetFloorId: "gf", reconstructMode: "replace", status: "calibrated", calibration: { status: "suggested", source: "copied", xPxPerM: 50, yPxPerM: 50 } }),
  row("c", "Tower set.pdf", { page: 2, pageCount: 4, status: "calibration-required", pageUpload: { id: "x", width: 1800, height: 900, previewScale: 0.5 } }),
  row("d", "Typical Floor 3-6.pdf", { status: "ready", review: "approved", importMode: "image", image, calibration: { status: "estimated", xPxPerM: 50, yPxPerM: 50 } }),
  row("e", "F2.png", { status: "failed", error: "The worker could not read the file." }),
];

const render = async (element) => {
  const { renderToString } = await import("react-dom/server");
  return renderToString(element).replace(/<!-- -->/g, "");
};

test("multi-floor import stages render with a realistic batch", async () => {
  const React = await import("react");
  const h = React.createElement;
  const { FilesStage, ConfigureStage, StatusBadge, CalibrationBadge } = await import("../src/components/planner/multiFloor/MultiFloorImport.jsx");
  const { ReviewStage, AlignStage, ImportStage } = await import("../src/components/planner/multiFloor/ReviewStages.jsx");
  const CalibrateStage = (await import("../src/components/planner/multiFloor/CalibrateStage.jsx")).default;
  const noop = () => {};
  const settings = DEFAULT_LEVELS;
  const floorsByRow = new Map(batchFloors(rows, settings, plan).map((f) => [f.rowKey, f]));
  const issues = batchIssues(rows, settings, plan);

  const files = await render(h(FilesStage, {
    files: [
      { key: "f1", name: "Tower set.pdf", kind: "pdf", status: "ready", thumbUrl: "t0", upload: { id: "x", pages: 4 }, pages: [0, 1, 2, 3].map((page) => ({ page, selected: page > 0, thumbUrl: `t${page}` })) },
      { key: "f2", name: "GF.png", kind: "image", status: "ready", pixelWidth: 2000, pixelHeight: 1000, pages: [{ page: 0, selected: true }] },
      { key: "f3", name: "broken.png", kind: "image", status: "failed", error: "The file could not be read as a picture.", pages: [] },
    ],
    dragOver: false, setDragOver: noop, addFiles: noop, setPages: noop, removeFile: noop,
  }));
  assert.match(files, /Drop floor drawings here/);
  assert.match(files, /PDF, 4 pages · 3 selected/);
  assert.match(files, /Use page 4 of Tower set.pdf/);
  assert.match(files, /could not be read/);

  const configure = await render(h(ConfigureStage, { plan, rows, setRows: noop, patch: noop, settings, setSettings: noop, floorsByRow, issues, setRotation: noop, workspace: "cellular" }));
  assert.match(configure, /Ground floor elevation/);
  assert.match(configure, /Reconstruct floor plan/);
  assert.doesNotMatch(configure, /Quick scan|Advanced reconstruction/);
  assert.match(configure, /page 3 of 4/);
  assert.match(configure, /Replace 1 rooms, 0 walls/);
  assert.match(configure, /1 equipment item\(s\)/);
  assert.match(configure, /storeys/);
  assert.match(configure, /Width of B1/);
  assert.match(configure, /No antennas, radio units or cables are made from drawings/);
  assert.match(configure, /confirm that the existing rooms and walls/);

  const calibrate = await render(h(CalibrateStage, { rows, setRows: noop, patch: noop, current: "a", setCurrent: noop, previewOf: async () => null, created: { current: new Set() } }));
  assert.match(calibrate, /Use as verified scale/);
  assert.match(calibrate, /User-verified/);

  const review = await render(h(ReviewStage, { rows, setRows: noop, patch: noop, current: "a", setCurrent: noop, paused: false, setPaused: noop, queue: noop, cancel: noop, retry: noop,
    progress: { total: 5, done: 3, failed: 1, busy: 0, fraction: 0.6 }, onRecalibrate: noop, floorsByRow }));
  assert.match(review, /Approve all ready/);
  assert.match(review, /<strong>1<\/strong> rooms/);
  assert.match(review, /confidence <strong>80 %/);
  assert.match(review, /-3.20 m/);

  const align = await render(h(AlignStage, { plan, rows, aligned: rows, patch: noop, current: "a", setCurrent: noop }));
  assert.match(align, /Reference floor/);
  assert.match(align, /Ground \(in the project\)/);
  assert.match(align, /Overlay opacity/);

  const approved = rows.map((r) => (r.key === "a" ? { ...r, review: "approved" } : r));
  const imp = await render(h(ImportStage, { plan, rows: approved, settings, issues: batchIssues(approved, settings, plan), onImport: noop }));
  assert.match(imp, /Import 2 approved drawings/);
  assert.match(imp, /<strong>1<\/strong> basement</);
  assert.match(imp, /sum of rooms/);
  assert.match(imp, /no geometry \(picture only\)/);
  // Reconstruct step: a drawing the model read without a scale shows what was found and asks for the scale; no approval yet
  const pixelRow = row("p", "img_008.png", { status: "calibration-required", workerId: "w1", detected: { walls: 14, rooms: 6, openings: 9 } });
  const reading = await render(h(ReviewStage, { phase: "process", rows: [pixelRow, rows[0]], setRows: noop, patch: noop, current: "p", setCurrent: noop, paused: false, setPaused: noop,
    queue: noop, cancel: noop, retry: noop, progress: { total: 2, done: 2, failed: 0, busy: 0, fraction: 1 }, onRecalibrate: noop, floorsByRow }));
  assert.match(reading, /Found <strong>14<\/strong> walls, <strong>6<\/strong> rooms/);
  assert.match(reading, /overlay\.png/);
  assert.match(reading, /read by the model, but no size is\s+printed on the drawing/);
  assert.match(reading, />Set the scale</);
  assert.doesNotMatch(reading, /Approve all ready|data-approve/);
  // while the model reads: the drawing, a spinner, what is happening and a clock (not an empty box)
  const busyRow = row("q", "img_009.png", { status: "reconstructing", workerId: "w2", startedAt: Date.now() - 65_000 });
  const busy = await render(h(ReviewStage, { phase: "process", rows: [busyRow], setRows: noop, patch: noop, current: "q", setCurrent: noop, paused: false, setPaused: noop,
    queue: noop, cancel: noop, retry: noop, progress: { total: 1, done: 0, failed: 0, busy: 1, fraction: 0 }, onRecalibrate: noop, floorsByRow }));
  assert.match(busy, /data-working="reconstructing"/);
  assert.match(busy, /The model is reading walls, rooms, doors and windows…/);
  assert.match(busy, /animate-spin/);
  assert.match(busy, />1:0[45]</);
  assert.match(busy, /jobs\/w2\/files\/preview\.png|w2/);
  assert.doesNotMatch(busy, /Process \d* ?waiting/);
  assert.match(await render(h(CalibrateStage, { rows: [pixelRow], setRows: noop, patch: noop, current: "p", setCurrent: noop, previewOf: async () => null, created: { current: new Set() } })),
    /The model has read this drawing: 14 walls, 6 rooms/);
  assert.match(await render(h(StatusBadge, { status: "review-required" })), /Review required/);
  assert.match(await render(h(CalibrationBadge, { calibration: { status: "suggested" } })), /Suggested/);
});

test("file screening and page ranges", () => {
  const f = (name, size) => ({ name, size });
  const { ok, rejected } = screenFiles([f("GF.png", 10), f("plan.JPEG", 10), f("set.pdf", 10), f("notes.docx", 10), f("empty.png", 0), f("huge.pdf", 61 * 1024 * 1024)]);
  assert.deepEqual(ok.map((x) => x.name), ["GF.png", "plan.JPEG", "set.pdf"]);
  assert.deepEqual(rejected.map((x) => x.reason), ["not a PNG, JPG or PDF", "the file is empty", "larger than 60 MB"]);
  assert.deepEqual(parsePageRange("2-4, 7", 8), [1, 2, 3, 6]);
  assert.throws(() => parsePageRange("0-2", 8), /not in this document/);
  assert.throws(() => parsePageRange("5-9", 8), /not in this document/);
  assert.throws(() => parsePageRange("a", 8), /not a page/);
});


test("returning to calibration restores points safely before its preview loads",async()=>{
  const React=await import("react");
  const Calibrate=(await import("../src/components/planner/multiFloor/CalibrateStage.jsx")).default;
  const drawing=row("saved","drawing.png",{status:"reconstructing",calibration:{status:"verified",points:{A:[0,0],B:[100,0],C:[0,0],D:[0,100]},lengths:{ab:"90",cd:"40"}}});
  const html=await render(React.createElement(Calibrate,{rows:[drawing],current:drawing.key,setCurrent:()=>{},setRows:()=>{},patch:()=>{},created:{current:new Set()},previewOf:()=>new Promise(()=>{})}));
  assert.match(html,/Loading the drawing/);
  assert.match(html,/value="90"/);assert.match(html,/value="40"/);
  assert.match(html,/data-apply-points="true"[^>]*disabled=""/);
});
