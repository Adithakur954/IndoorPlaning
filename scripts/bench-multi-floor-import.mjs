// Multi-floor import benchmark: 5, 10 and 20 floors.
//
//   node scripts/bench-multi-floor-import.mjs [outDir]
//
// Server side runs in this process against a temporary data folder (the API,
// the Python worker, SQLite project storage and the IDA export / import), so the
// user's projects are not touched. Drawings and the worker's peak memory come
// from worker/tests/bench_building.py (synthetic 46 x 30 m office floors at
// 40 px/m, multi-page PDF sets and one A1 sheet).
//
// With APP and API (a running app and its API) it also opens each built
// project in headless Chrome and times the first 2D render with every floor tab,
// the 3D building view and the browser's JS heap; the projects are deleted after.
//
// Results: <outDir>/benchmark.json and benchmark.md.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

const OUT = resolve(process.argv[2] || "worker/out/multi-floor-import");
const BENCH = join(OUT, "bench");
mkdirSync(BENCH, { recursive: true });
const SIZES = (process.env.SIZES || "5,10,20").split(",").map(Number);
const python = resolve("worker/.venv/Scripts/python.exe");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ms = (t) => Math.round(performance.now() - t);
const kb = (n) => Math.round(n / 102.4) / 10;

// ---- drawings and worker memory ----------------------------------------------------------------------------------------
console.log("making drawings and measuring worker memory…");
const made = spawnSync(existsSync(python) ? python : "python", ["-m", "tests.bench_building", BENCH, String(Math.max(...SIZES))], { cwd: "worker", encoding: "utf8", maxBuffer: 1 << 24 });
if (made.status !== 0) throw new Error(made.stderr);
const drawings = JSON.parse(made.stdout.trim().split("\n").pop());
const inWorker = (p) => resolve("worker", p);

// ---- in-process server on a temporary data folder ----------------------------------------------------------------------
const dataDir = mkdtempSync(join(tmpdir(), "stracer-bench-"));
process.env.INDOOR_DATA_DIR = dataDir;
process.env.INDOOR_LICENSE_MODE = "development";
process.env.INDOOR_DEV_LICENSE_BYPASS = "1"; // the dev bypass (as npm run dev); never in production builds
const { app } = await import("../server/app.js");
const { MAX_RUNNING } = await import("../server/services/floorplanService.js");
const { reconstructionToPlan } = await import("../src/utils/reconstruction.js");
const { newDrawing, applyBatchImport } = await import("../src/utils/batchImport.js");
const { migratePlan } = await import("../src/utils/planSchema.js");
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const BASE = `http://127.0.0.1:${server.address().port}/api`;
const post = async (url, body, raw = false) => {
  const r = await fetch(BASE + url, raw
    ? { method: "POST", headers: { "content-type": "application/octet-stream" }, body }
    : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
  if (!r.ok) throw new Error(`${url}: ${r.status} ${await r.text()}`);
  return r.json();
};
const get = async (url) => (await fetch(BASE + url)).json();

const basePlan = () => migratePlan({
  floors: [{ id: "g0", name: "Ground", elevation: 0 }], rooms: [], interiorWalls: [], doors: [], windows: [], furniture: [], sources: [], workspace: "cellular", selectedFloorId: "g0",
}).plan;
const jpegUrl = (p) => `data:image/jpeg;base64,${readFileSync(inWorker(p)).toString("base64")}`;
let counter = 0;
const newId = () => `b${(++counter).toString(36)}`;

const results = { generatedAt: new Date().toISOString(), machine: { platform: process.platform, node: process.version, workers: MAX_RUNNING }, workerMemory: drawings.memory, a1Pixels: drawings.a1Pixels, runs: [] };
const plans = {};

try {
  for (const n of SIZES) {
    console.log(`\n== ${n} floors ==`);
    const run = { floors: n };
    const pngs = drawings.png.slice(0, n);

    // 1. load: the pictures uploaded to the worker service (as the advanced mode does), one after the other
    let t = performance.now();
    const uploads = [];
    for (const [i, p] of pngs.entries()) {
      uploads.push(await post("/floorplan/uploads", { name: `floor-${i + 1}.png`, dataBase64: readFileSync(inWorker(p)).toString("base64") }));
    }
    run.uploadMs = ms(t);
    run.inputBytes = pngs.reduce((s, p) => s + statSync(inWorker(p)).size, 0);

    // 2. PDF: an n-page set, its thumbnails, then every page as a drawing of its own (rendered preview)
    t = performance.now();
    const set = await post("/floorplan/uploads", { name: `set-${n}.pdf`, dataBase64: readFileSync(inWorker(drawings.sets[n])).toString("base64") });
    run.pdfUploadAndThumbnailsMs = ms(t);
    run.pdfPages = set.pages;
    t = performance.now();
    const pageIds = [];
    for (let page = 0; page < set.pages; page++) pageIds.push((await post(`/floorplan/uploads/${set.id}/pages`, { page })).id);
    run.pdfPageRenderMs = ms(t);
    run.pdfPageRenderPerPageMs = Math.round(run.pdfPageRenderMs / set.pages);

    // 3. advanced reconstruction of every picture, queued together (the server runs MAX_RUNNING at once)
    t = performance.now();
    const opts = { scale: { imageWidthM: 46 }, options: { ocr: false, engine: "auto", wall_style: "auto" } };
    for (const u of uploads) await post(`/floorplan/jobs/${u.id}/run`, opts);
    const done = new Map();
    while (done.size < uploads.length) {
      for (const u of uploads) {
        if (done.has(u.id)) continue;
        const s = await get(`/floorplan/jobs/${u.id}`);
        if (s.status === "done" || s.status === "failed") done.set(u.id, s);
      }
      await sleep(300);
    }
    run.reconstructionMs = ms(t);
    run.reconstructionPerDrawingMs = Math.round(run.reconstructionMs / n);
    run.failed = [...done.values()].filter((s) => s.status !== "done").length;

    // 4. the batch as the wizard holds it, then one apply
    const rows = uploads.map((u, i) => {
      const result = done.get(u.id).result;
      const conv = reconstructionToPlan(result, `draft:r${i}`, { height: 3 });
      const name = i === 0 ? "B1" : `F${i}`;
      return {
        ...newDrawing({ key: `r${i}`, fileName: `${name}.png`, fileType: "image", pixelWidth: 1840, pixelHeight: 1200 }),
        name, importMode: "advanced", status: "review-required", review: "approved",
        calibration: { status: "verified", source: "A-B and C-D", xPxPerM: 40, yPxPerM: 40 },
        image: { url: jpegUrl(drawings.jpg[i]), widthM: conv.image.widthM, heightM: conv.image.heightM, fileName: `${name}.png` },
        draft: { rooms: conv.rooms, interiorWalls: conv.interiorWalls, doors: conv.doors, windows: conv.windows, furniture: conv.furniture, boundaries: [], wallTypes: conv.wallTypes },
      };
    });
    t = performance.now();
    const applied = applyBatchImport(basePlan(), rows, { newId, batchId: `bench-${n}` });
    run.applyMs = ms(t);
    const plan = applied.plan;
    run.result = { floors: plan.floors.length, rooms: plan.rooms.length, walls: plan.interiorWalls.length, doors: plan.doors.length, windows: plan.windows.length };
    const json = JSON.stringify(plan);
    run.planJsonKB = kb(json.length);
    run.picturesKB = kb(Object.values(plan.images).reduce((s, im) => s + im.url.length, 0));

    // 5. storage: save into SQLite, read back (reopen) and migrate
    t = performance.now();
    const created = await post("/projects", { name: `Bench ${n} floors`, plan });
    run.saveMs = ms(t);
    t = performance.now();
    const reopened = migratePlan((await get(`/projects/${created.id}`)).plan).plan;
    run.reopenMs = ms(t);
    run.reopenSame = reopened.floors.length === plan.floors.length && reopened.rooms.length === plan.rooms.length && Object.keys(reopened.images).length === n;

    // 6. IDA export and re-import
    t = performance.now();
    const ida = Buffer.from(await (await fetch(`${BASE}/projects/${created.id}/portable`)).arrayBuffer());
    run.idaExportMs = ms(t);
    run.idaKB = kb(ida.length);
    t = performance.now();
    const back = await post("/projects/portable/import?conflict=new", ida, true);
    run.idaImportMs = ms(t);
    run.idaSame = (await get(`/projects/${back.project.id}`)).plan.floors.length === plan.floors.length;

    for (const id of [...uploads.map((u) => u.id), set.id, ...pageIds]) await fetch(`${BASE}/floorplan/jobs/${id}`, { method: "DELETE" });
    plans[n] = plan;
    results.runs.push(run);
    console.log(run);
  }
} finally {
  server.close();
}

// ---- rendering in the browser (optional: needs a running app) ----------------------------------------------------------
const APP = process.env.APP, API = process.env.API;
if (APP && API) {
  const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
  const PORT = 9343;
  const profile = join(tmpdir(), `multi-floor-bench-${process.pid}`);
  const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--window-size=1600,1000",
    "--enable-unsafe-swiftshader", "--no-first-run", "--remote-allow-origins=*", "--enable-precise-memory-info", "about:blank"], { stdio: "ignore" });
  const projectIds = [];
  let ws;
  try {
    let target;
    for (let i = 0; i < 150 && !target; i++) {
      await sleep(200);
      try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((x) => x.type === "page"); } catch {}
    }
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener("open", r, { once: true }));
    let seq = 0;
    const pending = new Map();
    ws.addEventListener("message", (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    });
    const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, (msg) => res(msg.result)); ws.send(JSON.stringify({ id, method, params })); });
    const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }))?.result?.value;
    const waitFor = async (expression, limit = 60000) => {
      const end = Date.now() + limit;
      while (Date.now() < end) { if (await evaluate(expression)) return true; await sleep(50); }
      return false;
    };
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Performance.enable");
    for (const n of SIZES) {
      const r = await (await fetch(`${API}/projects`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: `Bench ${n} floors (temporary)`, plan: plans[n] }) })).json();
      projectIds.push(r.id);
      const run = results.runs.find((x) => x.floors === n);
      await send("Page.navigate", { url: "about:blank" });
      await sleep(300);
      let t = performance.now();
      await send("Page.navigate", { url: `${APP}/projects/${r.id}/design` });
      const tabs = await waitFor(`document.querySelectorAll("button.floor-tab:not(.floor-tab-plan):not(.floor-tab-add)").length === ${plans[n].floors.length} && !!document.querySelector(".plan2d svg image")`);
      run.browser2dFirstRenderMs = tabs ? ms(t) : null;
      t = performance.now();
      await evaluate(`document.querySelector('[aria-label="3D view"]')?.click()`);
      await waitFor(`!!document.querySelector("canvas")`);
      await evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Building")?.click()`);
      await sleep(100);
      await evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
      run.browser3dBuildingMs = ms(t);
      const metrics = (await send("Performance.getMetrics")).metrics;
      run.browserJsHeapMB = Math.round((metrics.find((m) => m.name === "JSHeapUsedSize")?.value || 0) / 2 ** 20);
      const { data } = await send("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(OUT, `bench-3d-${n}-floors.png`), Buffer.from(data, "base64"));
      console.log(`browser ${n}: 2D ${run.browser2dFirstRenderMs} ms, 3D ${run.browser3dBuildingMs} ms, heap ${run.browserJsHeapMB} MB`);
    }
  } finally {
    try { ws?.close(); } catch {}
    chrome.kill();
    for (const id of projectIds) await fetch(`${API}/projects/${id}`, { method: "DELETE" }).catch(() => {});
    await sleep(500);
    try { rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}

// ---- report ------------------------------------------------------------------------------------------------------------
try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
writeFileSync(join(OUT, "benchmark.json"), JSON.stringify(results, null, 2));
const cols = [
  ["floors", "Floors"], ["uploadMs", "Upload (ms)"], ["pdfUploadAndThumbnailsMs", "PDF + thumbs (ms)"], ["pdfPageRenderPerPageMs", "PDF page render / page (ms)"],
  ["reconstructionMs", "Reconstruction (ms)"], ["reconstructionPerDrawingMs", "per drawing (ms)"], ["applyMs", "Apply (ms)"], ["planJsonKB", "Plan JSON (KB)"],
  ["picturesKB", "of which pictures (KB)"], ["saveMs", "Save (ms)"], ["reopenMs", "Reopen (ms)"], ["idaKB", "IDA (KB)"],
  ["idaExportMs", "IDA export (ms)"], ["idaImportMs", "IDA import (ms)"], ["browser2dFirstRenderMs", "Browser 2D open (ms)"], ["browser3dBuildingMs", "Browser 3D building (ms)"], ["browserJsHeapMB", "Browser JS heap (MB)"],
];
const md = [
  `# Multi-floor import benchmark (${results.generatedAt})`, "",
  `${results.machine.platform}, Node ${results.machine.node}, ${results.machine.workers} worker slots. Synthetic 46 x 30 m office floors (1840 x 1200 px PNG).`, "",
  `| ${cols.map((c) => c[1]).join(" | ")} |`, `|${cols.map(() => "---").join("|")}|`,
  ...results.runs.map((r) => `| ${cols.map(([k]) => r[k] ?? "—").join(" | ")} |`), "",
  `Worker peak memory: one floor picture ${drawings.memory.floorPicture.peakMB} MB in ${drawings.memory.floorPicture.seconds} s; one A1 sheet at 200 dpi (${drawings.a1Pixels.join(" x ")} px) ${drawings.memory.a1Sheet200dpi.peakMB} MB in ${drawings.memory.a1Sheet200dpi.seconds} s.`,
];
writeFileSync(join(OUT, "benchmark.md"), md.join("\n") + "\n");
console.log(`\n${md.join("\n")}`);
process.exit(0);
