// Browser test of the multi-floor image and PDF import: headless Chrome over the
// DevTools protocol against the running app (APP, default http://127.0.0.1:5173)
// and its API (API, default http://127.0.0.1:3001/api) with the floor-plan worker.
//
// Opens a temporary cellular project (Ground and First floors with BTS, radio
// units, a riser, a splitter, antennas and cables), chooses five drawings (plus a
// corrupt file that must be refused): B1 (new basement, picture only), GF (into
// the existing Ground, advanced reconstruction added to it), First Floor.jpg
// (background only of the existing First), F2 (new, advanced, drawn from another
// origin) and F3 (new, picture only). Calibrates each (GF by A-B / C-D clicks),
// processes the batch, reviews, aligns F2 on GF by reference points, imports,
// undoes and redoes, opens every floor in 2D and the building in 3D, places a
// splitter pair and a cable on an imported floor, checks the Design Plan bands,
// reloads, exports and re-imports the IDA, then imports pages 2 and 4 of a
// five-page drawing set PDF. Screenshots go to OUT; the projects are deleted.
//   node scripts/e2e-multi-floor-import.mjs [outDir]
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { multiOperator } from "../test/helpers/rfPlans.js";

const OUT = process.argv[2] || "worker/out/multi-floor-import";
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || "http://127.0.0.1:5173";
const API = process.env.API || "http://127.0.0.1:3001/api";
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9341;
const profile = join(tmpdir(), `multi-floor-test-${process.pid}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};
const timings = {};
const timed = async (name, fn) => {
  const t = Date.now();
  const v = await fn();
  timings[name] = Date.now() - t;
  return v;
};

// ---- drawings --------------------------------------------------------------------------------------------------------
const DRAWINGS = resolve(OUT, "drawings");
const python = resolve("worker/.venv/Scripts/python.exe");
const made = spawnSync(existsSync(python) ? python : "python", ["-m", "tests.make_building_set", DRAWINGS], { cwd: "worker", encoding: "utf8" });
if (made.status !== 0) throw new Error(made.stderr);
const files = JSON.parse(made.stdout.trim().split("\n").pop());
const abs = (p) => resolve("worker", p).replaceAll("\\", "/");
const picks = [files.floors.F3, files.floors.F1, files.corrupt, files.floors.GF, files.floors.F2, files.floors.B1].map((p) => (/^[A-Z]:/i.test(p) ? p : abs(p)));

// ---- the existing project ------------------------------------------------------------------------------------------------
const original = { ...multiOperator(), workspace: "cellular", selectedFloorId: "f0" };
const createdIds = [];
const create = async (name, plan) => {
  const r = await (await fetch(`${API}/projects`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, plan }) })).json();
  createdIds.push(r.id);
  return r.id;
};
const projectId = await create("Multi-floor import test (temporary)", original);
console.log("project", projectId);
const saved = async (id = projectId) => (await (await fetch(`${API}/projects/${id}`)).json()).plan;
const savedWhen = async (test, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const p = await saved();
    if (test(p)) return p;
    await sleep(400);
  }
  return null;
};

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--window-size=1600,1000",
  "--enable-unsafe-swiftshader", "--no-first-run", "--no-default-browser-check", "--remote-allow-origins=*", "about:blank",
], { stdio: "ignore" });
let ws;
const cleanup = async () => {
  try {
    ws?.close();
  } catch {}
  chrome.kill();
  for (const id of createdIds) await fetch(`${API}/projects/${id}`, { method: "DELETE" }).catch(() => {});
  await sleep(500);
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {}
};

try {
  let target;
  for (let i = 0; i < 150 && !target; i++) {
    await sleep(200);
    try {
      target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === "page");
    } catch {}
  }
  if (!target) throw new Error("Chrome did not start");
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let seq = 0;
  const pending = new Map();
  const pageErrors = [];
  ws.addEventListener("message", (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method === "Runtime.exceptionThrown") pageErrors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${method}: timed out`));
    }, 30000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
      else resolve(msg.result);
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || "evaluate failed");
    return r.result.value;
  };
  const waitFor = async (expression, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await evaluate(expression).catch(() => false)) return true;
      await sleep(200);
    }
    return false;
  };
  await send("Runtime.enable");
  await send("Page.enable");
  await send("DOM.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  const shot = async (name) => {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(OUT, name), Buffer.from(data, "base64"));
  };
  const J = JSON.stringify;
  const clickButton = async (pattern, scope = "button") => {
    const ok = await evaluate(`(() => { const b = [...document.querySelectorAll(${J(scope)})].find((x) => new RegExp(${J(pattern)}).test(x.textContent.trim()) && !x.disabled); if (!b) return false; b.scrollIntoView({ block: "center" }); b.click(); return true; })()`);
    await sleep(250);
    return ok;
  };
  const clickSel = async (selector) => {
    const ok = await evaluate(`(() => { const b = document.querySelector(${J(selector)}); if (!b || b.disabled) return false; b.scrollIntoView({ block: "center" }); b.click(); return true; })()`);
    await sleep(250);
    return ok;
  };
  // React-controlled fields: the native setter, then the event React listens to
  const setField = async (label, value) => {
    const ok = await evaluate(`(() => { const el = document.querySelector('[aria-label=' + ${J(J(label))} + ']'); if (!el) return false;
      const proto = el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${J(String(value))});
      el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
      return true; })()`);
    await sleep(200);
    return ok;
  };
  const selectOption = async (label, textPattern) => {
    const value = await evaluate(`(() => { const el = document.querySelector('[aria-label=' + ${J(J(label))} + ']'); const o = el && [...el.options].find((x) => new RegExp(${J(textPattern)}).test(x.textContent)); return o ? o.value : null; })()`);
    return value != null && setField(label, value);
  };
  const setFiles = async (selector, paths) => {
    const { root } = await send("DOM.getDocument", { depth: -1, pierce: true });
    const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector });
    if (!nodeId) return false;
    await send("DOM.setFileInputFiles", { nodeId, files: paths });
    return true;
  };
  const mouseClick = async (x, y) => {
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
      await send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
    await sleep(200);
  };
  const key = async (k, code, keyCode, modifiers = 0) => {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, modifiers, windowsVirtualKeyCode: keyCode });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, modifiers, windowsVirtualKeyCode: keyCode });
    await sleep(300);
  };
  const dialogOpen = () => evaluate(`!!document.querySelector("dialog[open]")`);
  const rowStatuses = () => evaluate(`[...document.querySelectorAll("dialog[open] li")].map((li) => [li.querySelector("strong")?.textContent, li.querySelector("[data-status]")?.dataset.status]).filter(([n]) => n)`);
  const listClick = (name) => evaluate(`(() => { const b = [...document.querySelectorAll("dialog[open] li button")].find((x) => x.querySelector("strong")?.textContent === ${J(name)}); if (!b) return false; b.click(); return true; })()`);

  // ======== 1. Open the project, choose the drawings ========
  await send("Page.navigate", { url: `${APP}/projects/${projectId}/data` });
  check("project opens on Imports & logs", await waitFor(`!!document.querySelector('[aria-label="Floor drawings for several floors"]')`, 30000));
  await shot("01-imports-entry.png");
  await timed("open 6 files (5 drawings + 1 corrupt)", async () => {
    await setFiles('input[aria-label="Floor drawings for several floors"]', picks);
    check("batch dialog opens with the files", await waitFor(`document.querySelectorAll("dialog[open] [data-file]").length === 6`, 20000));
    await waitFor(`![...document.querySelectorAll("dialog[open] [data-file]")].some((s) => /Reading/.test(s.textContent))`, 30000);
  });
  check("corrupt picture refused with a reason", await evaluate(`/corrupt.png/.test([...document.querySelectorAll("dialog[open] [data-file]")].find((s) => s.dataset.file === "corrupt.png")?.textContent) && !!document.querySelector('dialog[open] [data-file="corrupt.png"] .text-error-strong')`));
  await shot("02-files.png");
  await clickSel('dialog[open] [aria-label="Remove corrupt.png"]');
  check("corrupt file removed", await waitFor(`document.querySelectorAll("dialog[open] [data-file]").length === 5`));
  await clickSel("[data-next-stage]");

  // ======== 2. Configure ========
  check("configure table", await waitFor(`document.querySelectorAll("[data-batch-table] tr[data-row]").length === 5`));
  const order = await evaluate(`[...document.querySelectorAll("[data-batch-table] tr[data-row]")].map((r) => r.dataset.row)`);
  check("ordered by level, not by the order chosen", J(order) === J(["B1", "GF", "F1", "F2", "F3"]), order.join(","));
  const defaults = await evaluate(`[...document.querySelectorAll('[data-batch-table] select[aria-label^="Import mode of"]')].map((s) => s.value)`);
  check("every drawing is read by the model by default", defaults.length === 5 && defaults.every((v) => v === "advanced"), J(defaults));
  for (const n of ["B1", "F3"]) await setField(`Import mode of ${n}`, "image");
  await setField("Target of GF", "existing");
  await setField("Existing floor for GF", "f0");
  await setField("Import mode of GF", "advanced");
  await setField("Target of F1", "background");
  await setField("Existing floor for F1", "f1");
  await setField("Import mode of F1", "image");
  await sleep(300);
  const elevations = await evaluate(`["B1", "F2", "F3"].map((n) => document.querySelector('[aria-label="Elevation of ' + n + '"]').placeholder)`);
  check("elevations stack around the existing floors (B1 -3.2, F2 7.2, F3 10.4)", J(elevations) === J(["-3.2", "7.2", "10.4"]), elevations.join(","));
  const blocking = await evaluate(`[...document.querySelectorAll("[data-batch-table] p.text-error-strong")].map((x) => x.textContent).join(" | ")`);
  check("no blocking problems in the configuration", !blocking, blocking);
  await shot("03-configure.png");
  await clickSel("[data-next-stage]");

  // ======== 3. Reconstruct: the model reads GF and F2 before any scale is set (it finds the sizes printed on them) ========
  const steps = await evaluate(`[...document.querySelectorAll('nav[aria-label="Import steps"] button')].map((b) => b.textContent.replace(/^\\d+\\. /, ""))`);
  check("steps: the model runs before calibration", J(steps) === J(["Select files", "Configure", "Reconstruct", "Calibrate", "Review", "Align", "Import"]), steps.join(" > "));
  const readFirst = await timed("model reads 2 drawings without a scale", () =>
    waitFor(`(() => { const s = Object.fromEntries([...document.querySelectorAll("dialog[open] li")].map((li) => [li.querySelector("strong")?.textContent, li.querySelector("[data-status]")?.dataset.status])); return s.GF === "review-required" && s.F2 === "review-required"; })()`, 240000));
  await listClick("GF");
  await sleep(500);
  const gfRead = await evaluate(`({ counts: document.querySelector("[data-counts]")?.textContent || "", scale: document.querySelector('[data-review] [data-calibration]')?.dataset.calibration,
    sheet: [...document.querySelectorAll("[data-review] span")].map((x) => x.textContent).find((t) => /sheet /.test(t)) || "" })`);
  check("the model read GF before any scale and took the scale from the printed sizes (suggested, 46 × 30 m)",
    readFirst && gfRead.scale === "suggested" && /sheet 46\.\d+ m × 30\.\d+ m/.test(gfRead.sheet) && +(gfRead.counts.match(/(\d+) rooms/)?.[1] || 0) >= 8, J(gfRead));
  check("no approval before the scale is set", !(await evaluate(`!!document.querySelector("[data-approve-all], [data-approve]")`)));
  await shot("03b-reconstruct-before-scale.png");
  await clickSel("[data-next-stage]");

  // ======== 4. Calibrate ========
  check("calibrate stage", await waitFor(`!!document.querySelector("[data-calibration-canvas]")`));
  const sheet = { B1: [46, 30], F1: [46, 30], F2: [49, 33], F3: [46, 30] };
  for (const [name, [w, h]] of Object.entries(sheet)) {
    await listClick(name);
    await waitFor(`document.querySelector("dialog[open] strong.text-ui-base")?.textContent === ${J(name)}`);
    await setField("Sheet width", w);
    await setField("Sheet height", h);
    await evaluate(`(() => { const l = [...document.querySelectorAll("dialog[open] label")].find((x) => /I checked this size/.test(x.textContent)); const c = l.querySelector("input"); if (!c.checked) c.click(); })()`);
    await sleep(150);
    await clickSel("[data-apply-size]");
  }
  // GF: A-B across and C-D up-down clicked on the drawing
  await listClick("GF");
  await waitFor(`!!document.querySelector('dialog[open] img[alt="Drawing GF"]')`, 15000);
  await waitFor(`document.querySelector('dialog[open] img[alt="Drawing GF"]').complete && document.querySelector('dialog[open] img[alt="Drawing GF"]').naturalWidth > 0`);
  check("the printed sizes are placed as A-B / C-D for checking", /Found on the drawing: 40\.00 m across/.test(await evaluate(`document.querySelector("dialog[open]").textContent`)));
  await clickButton("^Clear points$"); // the test calibrates GF by its own clicks
  await evaluate(`document.querySelector('dialog[open] img[alt="Drawing GF"]').scrollIntoView({ block: "start" })`);
  await sleep(300);
  const box = await evaluate(`(() => { const r = document.querySelector('dialog[open] img[alt="Drawing GF"]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  for (const [fx, fy] of [[0.1, 0.5], [0.9, 0.5], [0.5, 0.15], [0.5, 0.75]]) await mouseClick(box.x + fx * box.w, box.y + fy * box.h);
  await setField("Length A-B", 36.8);
  await setField("Length C-D", 18);
  await clickSel("[data-apply-points]");
  await shot("04-calibrate-gf.png");
  const cal = await evaluate(`[...document.querySelectorAll('ul[aria-label="Drawings to calibrate"] li')].map((li) => [li.querySelector("strong").textContent, li.querySelector("[data-calibration]").dataset.calibration])`);
  check("every drawing user-verified", cal.length === 5 && cal.every(([, s]) => s === "verified"), J(cal));
  const gfSheet = await evaluate(`[...document.querySelectorAll("dialog[open] span")].map((s) => s.textContent).find((t) => /^Sheet /.test(t)) || ""`);
  const gfWH = (gfSheet.match(/Sheet ([\d.]+) m × ([\d.]+) m/) || []).slice(1).map(Number);
  check("GF sheet from the clicked lengths is 46 × 30 m (within click precision)", gfWH.length === 2 && Math.abs(gfWH[0] - 46) < 0.6 && Math.abs(gfWH[1] - 30) < 0.6, gfSheet);
  await clickSel("[data-next-stage]");

  // ======== 5. Review: the model ran again with the scales ========
  const processed = await timed("process 5 drawings (2 advanced, again with the scale)", () =>
    waitFor(`(() => { const s = [...document.querySelectorAll("dialog[open] li [data-status]")].map((b) => b.dataset.status); return s.length === 5 && s.every((x) => ["review-required", "ready", "failed"].includes(x)); })()`, 240000));
  check("batch processed", processed, J(await rowStatuses()));
  const statuses = Object.fromEntries(await rowStatuses());
  check("advanced drawings wait for review, pictures are ready", statuses.GF === "review-required" && statuses.F2 === "review-required" && statuses.B1 === "ready" && statuses.F3 === "ready" && statuses.F1 === "ready", J(statuses));
  await listClick("GF");
  await sleep(400);
  const counts = await evaluate(`document.querySelector("[data-counts]")?.textContent || ""`);
  check("GF reconstruction found walls and rooms", /(\d+) rooms/.test(counts) && +counts.match(/(\d+) rooms/)[1] >= 8 && +counts.match(/(\d+) walls/)[1] >= 10, counts);
  await shot("05-review-gf.png");
  await clickSel("[data-approve-all]");
  check("all approved", await waitFor(`[...document.querySelectorAll("dialog[open] li")].filter((li) => /Approved/.test(li.textContent)).length === 5`));
  await clickSel("[data-next-stage]");

  // ======== 5. Align F2 on GF by two building corners ========
  check("align stage", await waitFor(`!!document.querySelector("[data-align]")`));
  await listClick("F2");
  await waitFor(`document.querySelector("[data-align]")?.dataset.align === "F2"`);
  await selectOption("Reference floor", "^GF \\(this import\\)");
  await sleep(400);
  const corners = await evaluate(`(() => {
    const svg = document.querySelector("[data-align] svg[data-drawing-view]");
    // the reference layer is the first group, the drawing being aligned the second: their rooms' outer corners
    const ext = (g) => { const pts = [...g.querySelectorAll("polygon")].flatMap((p) => p.getAttribute("points").trim().split(" ").map((xy) => xy.split(",").map(Number))); const xs = pts.map((p) => p[0]), zs = pts.map((p) => p[1]); return { x0: Math.min(...xs), z0: Math.min(...zs), x1: Math.max(...xs), z1: Math.max(...zs) }; };
    const [refLayer, ownLayer] = svg.querySelectorAll(":scope > g");
    const toScreen = (x, z) => { const p = svg.createSVGPoint(); p.x = x; p.y = z; const q = p.matrixTransform(svg.getScreenCTM()); return { x: q.x, y: q.y }; };
    svg.scrollIntoView({ block: "center" });
    const b = ext(ownLayer), r = ext(refLayer);
    return { b, r, pts: [toScreen(b.x0, b.z0), toScreen(r.x0, r.z0), toScreen(b.x1, b.z1), toScreen(r.x1, r.z1)] };
  })()`);
  for (const p of corners.pts) await mouseClick(p.x, p.y);
  await clickButton("^Align from the points$");
  const shift = await evaluate(`["Shift X (m)", "Shift Z (m)", "Turn (°)"].map((l) => +document.querySelector('[aria-label="' + l + '"]').value)`);
  check("F2 shifted about 3 m left and 3 m up, not turned", Math.abs(shift[0] + 3) < 0.35 && Math.abs(shift[1] + 3) < 0.35 && Math.abs(shift[2]) < 0.5, `${J(shift)} from ${J(corners.b)} → ${J(corners.r)}`);
  await setField("Overlay opacity", 0.45);
  await shot("06-align-f2.png");
  await clickSel("[data-next-stage]");

  // ======== 6. Building preview and import ========
  check("building preview", await waitFor(`!!document.querySelector("[data-building-preview]")`));
  const previewFloors = await evaluate(`[...document.querySelectorAll("[data-preview-floor]")].map((r) => r.dataset.previewFloor)`);
  check("preview lists the floors top to bottom", J(previewFloors) === J(["F3", "F2", "First", "Ground", "B1"]), previewFloors.join(","));
  check("picture-only floors have no invented area", await evaluate(`[...document.querySelectorAll('[data-preview-floor="F3"] td')].some((t) => t.textContent === "unknown")`));
  await shot("07-building-preview.png");
  await timed("import (apply)", async () => {
    await clickSel("[data-import]");
    await waitFor(`!document.querySelector("dialog[open]")`);
  });
  const after = await savedWhen((p) => p.floors.length === 5, 20000);
  check("five floors saved", Boolean(after), after && after.floors.map((f) => `${f.name}@${f.elevation}`).join(","));
  if (after) {
    check("floors in elevation order with the configured levels", J(after.floors.map((f) => [f.name, f.elevation])) === J([["B1", -3.2], ["Ground", 0], ["First", 4], ["F2", 7.2], ["F3", 10.4]]));
    check("every floor has its own picture", after.floors.every((f) => after.images?.[f.id]?.url?.startsWith("data:image/")));
    check("First's picture replaced by the drawing", after.images.f1.fileName === "First Floor.jpg");
    check("existing equipment unchanged", J(after.sources) === J(original.sources));
    check("existing cables unchanged", J(after.cellular.cables) === J(original.cellular.cables));
    check("First keeps its rooms (background only)", J(after.rooms.filter((r) => r.floorId === "f1")) === J(original.rooms.filter((r) => r.floorId === "f1")));
    check("Ground keeps Hall and gains the reconstructed rooms", after.rooms.some((r) => r.id === "r0") && after.rooms.filter((r) => r.floorId === "f0").length >= 9);
    const f2 = after.floors.find((f) => f.name === "F2");
    const gfRooms = after.rooms.filter((r) => r.floorId === "f0" && r.id !== "r0");
    const f2Rooms = after.rooms.filter((r) => r.floorId === f2.id);
    const minX = (list) => Math.min(...list.map((r) => r.x));
    check("F2 geometry lines up with GF after alignment", f2Rooms.length >= 8 && Math.abs(minX(f2Rooms) - minX(gfRooms)) < 0.4, `${minX(f2Rooms)} vs ${minX(gfRooms)}`);
    const f2Openings = [...after.doors, ...after.windows].filter((o) => o.floorId === f2.id && o.roomId);
    check("F2 openings still sit on their rooms' walls", f2Openings.length > 0 && f2Openings.every((o) => {
      const r = after.rooms.find((x) => x.id === o.roomId);
      return r && (r.shape === "polygon" ? Number.isInteger(o.edgeIndex) : Boolean(o.wallSide));
    }), `${f2Openings.length} openings`);
    check("F2 picture moved with its geometry", Math.abs(after.images[f2.id].offsetX + 3) < 0.35);
    check("no equipment made from drawings", after.sources.length === original.sources.length);
    check("import provenance recorded", after.floorImports?.length === 5 && after.floorImports.filter((r) => r.engineeringReady).length === 2);
    check("new floor selected", after.selectedFloorId === after.floors.find((f) => f.name === "B1").id || after.floors.some((f) => f.id === after.selectedFloorId));
  }

  check("the editor shows the new floors after the import", await waitFor(`document.querySelectorAll("button.floor-tab:not(.floor-tab-plan):not(.floor-tab-add)").length === 5`));
  await shot("07b-after-import.png");
  // ======== undo / redo ========
  await evaluate(`document.activeElement?.blur?.()`);
  await key("z", "KeyZ", 90, 2);
  const undone = await savedWhen((p) => p.floors.length === 2, 15000);
  check("one Undo takes the whole import back", Boolean(undone) && J(undone.rooms.map((r) => r.id)) === J(original.rooms.map((r) => r.id)) && !undone.images?.f1?.fileName && !undone.floorImports?.length,
    undone ? `${undone.floors.length} floors, ${undone.rooms.length} rooms` : "not undone");
  await key("y", "KeyY", 89, 2);
  const redone = await savedWhen((p) => p.floors.length === 5, 15000);
  const ids = redone ? [...redone.floors, ...redone.rooms, ...redone.interiorWalls, ...redone.doors, ...redone.windows].map((x) => x.id) : [];
  check("Redo brings it back without duplicate ids", Boolean(redone) && new Set(ids).size === ids.length, `${ids.length} ids`);

  // ======== 2D: every floor ========
  await send("Page.navigate", { url: `${APP}/projects/${projectId}/design` });
  await waitFor(`!!document.querySelector(".plan2d svg")`, 30000);
  for (const f of redone.floors) {
    const opened = await evaluate(`(() => { const b = [...document.querySelectorAll("button.floor-tab:not(.floor-tab-plan):not(.floor-tab-add)")].find((x) => x.textContent.replace(/^\\W+/, "").trim() === ${J(f.name)}); if (!b) return false; b.click(); return true; })()`);
    await sleep(700);
    const href = await evaluate(`(document.querySelector(".plan2d svg image")?.getAttribute("href") || "").slice(0, 60)`);
    check(`2D ${f.name}: its own picture shown`, opened && href && redone.images[f.id].url.startsWith(href), href.slice(0, 30));
    await shot(`08-2d-${f.name}.png`);
  }
  // ======== 3D: the building ========
  const view3d = await clickSel('[aria-label="3D view"]') || await clickButton("^3D$");
  check("3D view opens", view3d && (await waitFor(`!!document.querySelector("canvas")`, 20000)));
  await clickButton("^Building$");
  await sleep(2500);
  check("3D building mode", await evaluate(`[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Building" && (b.getAttribute("aria-pressed") === "true" || /active/.test(b.className)))`));
  await shot("09-3d-building.png");
  const view2d = await clickSel('[aria-label="2D plan"]') || await clickButton("^2D$");
  await waitFor(`!!document.querySelector(".plan2d svg")`);

  // ======== DAS equipment on an imported floor, Design Plan sync ========
  const f2 = redone.floors.find((f) => f.name === "F2");
  await evaluate(`(() => { const b = [...document.querySelectorAll("button.floor-tab:not(.floor-tab-plan):not(.floor-tab-add)")].find((x) => x.textContent.replace(/^\\W+/, "").trim() === "F2"); b?.click(); })()`);
  await sleep(600);
  const screen = (x, z) => evaluate(`(() => { const s = document.querySelector(".plan2d svg"); const p = s.createSVGPoint(); p.x = ${x}; p.y = ${z}; const q = p.matrixTransform(s.getScreenCTM()); return { x: q.x, y: q.y }; })()`);
  await clickButton("^Network$", ".ribbon button, [role=tablist] button, button");
  check("Splitter tool (ribbon)", await clickSel('button.ribbon-big[title="Splitter"]'),
    await evaluate(`[...document.querySelectorAll("button.ribbon-big")].filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.title).join(",") + " | floor " + (document.querySelector("button.floor-tab.active")?.textContent || "")`));
  await shot("10a-splitter-tool.png");
  await clickButton("^OK$"); // the part to place (2-way splitter)
  check("no geometry errors on the aligned floor", !(await evaluate(`/is not on any wall/.test(document.body.innerText)`)));
  for (const [x, z] of [[8, 14], [24, 14]]) {
    const p = await screen(x, z);
    await mouseClick(p.x, p.y);
  }
  await key("v", "KeyV", 86);
  const placed = await savedWhen((p) => p.sources.filter((s) => s.floorId === f2.id && s.dasType === "splitter").length === 2, 15000);
  check("two splitters placed on imported F2", Boolean(placed));
  const [s1, s2] = placed ? placed.sources.filter((s) => s.floorId === f2.id) : [];
  if (s1 && s2) {
    await key("c", "KeyC", 67);
    const p1 = await screen(s1.x, s1.z);
    await mouseClick(p1.x, p1.y);
    await evaluate(`(() => { const b = [...document.querySelectorAll('.plan2d [role=dialog] button[data-port-status="compatible"]')].find((x) => /output/.test(x.textContent)); b?.click(); })()`);
    await sleep(300);
    const p2 = await screen(s2.x, s2.z);
    await mouseClick(p2.x, p2.y);
    await evaluate(`(() => { const b = [...document.querySelectorAll('.plan2d [role=dialog] button[data-port-status="compatible"]')].find((x) => /input/.test(x.textContent)); b?.click(); })()`);
    await sleep(300);
    await key("v", "KeyV", 86);
  }
  const cabled = await savedWhen((p) => p.cellular.cables.some((c) => c.from === s1?.id && c.to === s2?.id), 15000);
  check("cable drawn between them", Boolean(cabled));
  await shot("10-das-on-f2.png");
  await evaluate(`document.querySelector("button.floor-tab-plan")?.click()`);
  check("Design Plan opens", await waitFor(`document.querySelectorAll(".das-schematic g.das-node").length > 0`, 20000));
  const bands = await evaluate(`[...document.querySelectorAll(".das-schematic text.das-band-name")].map((t) => t.textContent)`);
  check("Design Plan has a band for every floor", ["B1", "Ground", "First", "F2", "F3"].every((n) => bands.includes(n)), bands.join(","));
  const nodes = await evaluate(`document.querySelectorAll(".das-schematic g.das-node").length`);
  check("new splitters shown automatically", nodes === original.sources.length + 2, `${nodes} nodes`);
  await shot("11-design-plan.png");

  // ======== reopen ========
  const reopenStart = Date.now();
  await send("Page.reload");
  await waitFor(`document.querySelectorAll("button.floor-tab:not(.floor-tab-plan):not(.floor-tab-add)").length === 5`, 30000);
  timings["reopen (reload to 5 floor tabs)"] = Date.now() - reopenStart;
  check("reopened with five floors", (await evaluate(`document.querySelectorAll("button.floor-tab:not(.floor-tab-plan):not(.floor-tab-add)").length`)) === 5);
  const final = await saved();
  writeFileSync(join(OUT, "sample-plan.json"), JSON.stringify(final)); // for scripts/bench-multi-floor-import.mjs

  // ======== IDA round trip ========
  const ida = Buffer.from(await (await fetch(`${API}/projects/${projectId}/portable`)).arrayBuffer());
  timings["IDA size (bytes)"] = ida.length;
  const imported = await (await fetch(`${API}/projects/portable/import?conflict=new`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: ida })).json();
  const copyId = imported.project?.id;
  if (copyId) createdIds.push(copyId);
  const copy = copyId && (await saved(copyId));
  check("IDA re-import keeps floors, pictures, geometry and provenance",
    copy && J(copy.floors) === J(final.floors) && J(Object.keys(copy.images)) === J(Object.keys(final.images)) && copy.rooms.length === final.rooms.length && copy.floorImports?.length === 5,
    `${ida.length} bytes`);
  timings["project JSON size (bytes)"] = JSON.stringify(final).length;

  // ======== multipage PDF: only pages 2 and 4 ========
  await send("Page.navigate", { url: `${APP}/projects/${projectId}/data` });
  await waitFor(`!!document.querySelector('[aria-label="Floor drawings for several floors"]')`, 30000);
  const pdf = /^[A-Z]:/i.test(files.pdf) ? files.pdf : abs(files.pdf);
  await timed("PDF upload + 5 thumbnails", async () => {
    await setFiles('input[aria-label="Floor drawings for several floors"]', [pdf]);
    await waitFor(`/PDF, 5 pages/.test(document.querySelector('dialog[open] [data-file]')?.textContent || "")`, 60000);
  });
  check("PDF read with five pages", await evaluate(`/PDF, 5 pages · 5 selected/.test(document.querySelector('dialog[open] [data-file]').textContent)`));
  await setField("Pages of Tower drawing set.pdf", "2, 4");
  await clickButton("^Select pages$");
  const chosen = await evaluate(`[...document.querySelectorAll('dialog[open] input[type=checkbox][aria-label^="Use page"]')].map((c) => c.checked)`);
  check("only pages 2 and 4 selected", J(chosen) === J([false, true, false, true, false]), J(chosen));
  await shot("12-pdf-pages.png");
  await clickSel("[data-next-stage]");
  await waitFor(`document.querySelectorAll("[data-batch-table] tr[data-row]").length === 2 && ![...document.querySelectorAll("[data-batch-table] [data-status]")].some((b) => b.dataset.status === "reading")`, 30000);
  const pdfRows = await evaluate(`[...document.querySelectorAll("[data-batch-table] tr[data-row]")].map((r) => r.textContent)`);
  check("two drawings, from pages 2 and 4", pdfRows.length === 2 && /page 2 of 5/.test(pdfRows[0]) && /page 4 of 5/.test(pdfRows[1]), pdfRows.map((t) => t.slice(0, 50)).join(" / "));
  const pdfNames = await evaluate(`[...document.querySelectorAll('[data-batch-table] input[aria-label^="Floor name of"]')].map((i) => i.getAttribute("aria-label"))`);
  await setField(pdfNames[0], "F4");
  await setField(pdfNames[1], "F5");
  await setField("Import mode of F4", "image");
  await setField("Import mode of F5", "image");
  await clickSel("[data-next-stage]");
  for (const name of ["F4", "F5"]) {
    await listClick(name);
    await sleep(300);
    await setField("Sheet width", 46);
    await setField("Sheet height", 30);
    await evaluate(`(() => { const l = [...document.querySelectorAll("dialog[open] label")].find((x) => /I checked this size/.test(x.textContent)); const c = l.querySelector("input"); if (!c.checked) c.click(); })()`);
    await clickSel("[data-apply-size]");
  }
  await shot("13-pdf-calibrate.png");
  await clickSel("[data-next-stage]"); // picture-only batch: straight to Align
  check("picture-only batch skips the reconstruction step", await waitFor(`!!document.querySelector("[data-align]") || /No processed drawings/.test(document.querySelector("dialog[open]")?.textContent || "")`, 15000)
    && !(await evaluate(`[...document.querySelectorAll('nav[aria-label="Import steps"] button')].some((b) => /Reconstruct/.test(b.textContent))`)));
  await waitFor(`document.querySelectorAll("[data-align] svg image, dialog[open] li").length >= 2 && [...document.querySelectorAll("dialog[open] li [data-status]")].every((b) => b.dataset.status === "ready")`, 30000);
  await clickSel("[data-next-stage]");
  await waitFor(`!!document.querySelector("[data-import]:not([disabled])")`, 15000);
  await clickSel("[data-import]");
  await waitFor(`!document.querySelector("dialog[open]")`);
  const withPdf = await savedWhen((p) => p.floors.length === 7, 20000);
  check("pages 2 and 4 became F4 and F5; nothing else", Boolean(withPdf) && J(withPdf.floors.slice(-2).map((f) => [f.name, f.elevation])) === J([["F4", 13.6], ["F5", 16.8]]),
    withPdf && withPdf.floors.map((f) => `${f.name}@${f.elevation}`).join(","));
  if (withPdf) check("PDF pages recorded in provenance", J(withPdf.floorImports.slice(-2).map((r) => r.page)) === J([2, 4]));

  // ======== the reported case: Level 1 (drawing and rooms) and an empty Level 2, one plain-named picture, defaults ========
  const plainFile = /^[A-Z]:/i.test(files.plain) ? files.plain : abs(files.plain);
  const twoLevels = {
    ...original,
    floors: [{ id: "f0", name: "Level 1", elevation: 0 }, { id: "f1", name: "Level 2", elevation: 3.2 }],
    images: { f0: { url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", widthM: 46, heightM: 30 } },
    rooms: original.rooms.filter((r) => r.floorId === "f0"),
  };
  const caseId = await create("Plain drawing into Level 2 (temporary)", twoLevels);
  await send("Page.navigate", { url: `${APP}/projects/${caseId}/data` });
  await waitFor(`!!document.querySelector('[aria-label="Floor drawings for several floors"]')`, 30000);
  await setFiles('input[aria-label="Floor drawings for several floors"]', [plainFile.replaceAll("\\", "/")]);
  await waitFor(`/Picture, /.test(document.querySelector('dialog[open] [data-file]')?.textContent || "")`, 20000);
  await clickSel("[data-next-stage]");
  await waitFor(`document.querySelectorAll("[data-batch-table] tr[data-row]").length === 1`);
  const plainRow = await evaluate(`(() => { const r = document.querySelector("[data-batch-table] tr[data-row]"); const sel = (p) => r.querySelector('select[aria-label^="' + p + '"]')?.value;
    return { target: sel("Target of"), floor: sel("Existing floor for"), mode: sel("Import mode of"), problems: [...document.querySelectorAll("[data-batch-table] p")].map((p) => p.textContent).join(" | ") }; })()`);
  check("plain name: suggested into the empty Level 2, read by the model, no 0 m clash", plainRow.target === "existing" && plainRow.floor === "f1" && plainRow.mode === "advanced" && !/0 m/.test(plainRow.problems), J(plainRow));
  await shot("14-plain-configure.png");
  await clickSel("[data-next-stage]");
  const working = await waitFor(`!!document.querySelector("[data-working] [data-elapsed]") && !!document.querySelector("[data-working] img") && /reading walls/.test(document.querySelector("[data-working]").textContent)`, 20000);
  if (working) await shot("15a-plain-model-running.png");
  check("while the model runs, the drawing, a spinner and a clock are shown", working);
  const plainRead = await waitFor(`!!document.querySelector("[data-pixel-result]")`, 120000);
  check("the model reads the plain drawing first", plainRead, await evaluate(`document.querySelector("[data-pixel-result]")?.textContent || document.querySelector("dialog[open]")?.textContent.slice(0, 200)`));
  await shot("15-plain-reconstruct.png");
  await clickSel("[data-next-stage]");
  check("calibrate shows what the model found", await waitFor(`!!document.querySelector("[data-detected-before-scale]")`, 15000));
  await setField("Sheet width", 46);
  await setField("Sheet height", 30);
  await evaluate(`(() => { const l = [...document.querySelectorAll("dialog[open] label")].find((x) => /I checked this size/.test(x.textContent)); const c = l.querySelector("input"); if (!c.checked) c.click(); })()`);
  await clickSel("[data-apply-size]");
  await shot("16-plain-calibrate.png");
  check("the model runs again with the scale", await waitFor(`document.querySelector("dialog[open] li [data-status]")?.dataset.status === "review-required"`, 120000),
    await evaluate(`document.querySelector("dialog[open] li [data-status]")?.dataset.status`));
  await clickSel("[data-next-stage]");
  await waitFor(`!!document.querySelector("[data-counts]")`, 15000);
  check("review shows the geometry in metres", /\d+ rooms/.test(await evaluate(`document.querySelector("[data-counts]")?.textContent || ""`)));
  await shot("17-plain-review.png");
  await clickSel("[data-approve-all]");
  await clickSel("[data-next-stage]"); // align
  await clickSel("[data-next-stage]"); // import
  await waitFor(`!!document.querySelector("[data-import]:not([disabled])")`, 15000);
  await clickSel("[data-import]");
  await waitFor(`!document.querySelector("dialog[open]")`);
  const caseSaved = await (async () => {
    const end = Date.now() + 20000;
    while (Date.now() < end) {
      const p = await saved(caseId);
      if (p.rooms.some((r) => r.floorId === "f1")) return p;
      await sleep(400);
    }
    return null;
  })();
  check("Level 2 now has its drawing and rooms; still two floors; Level 1 untouched",
    Boolean(caseSaved) && caseSaved.floors.length === 2 && caseSaved.rooms.filter((r) => r.floorId === "f1").length >= 8 && caseSaved.images.f1?.url?.startsWith("data:image")
      && J(caseSaved.rooms.filter((r) => r.floorId === "f0")) === J(twoLevels.rooms) && caseSaved.images.f0.url === twoLevels.images.f0.url,
    caseSaved && `${caseSaved.floors.map((f) => f.name).join(",")}; L2 rooms ${caseSaved.rooms.filter((r) => r.floorId === "f1").length}`);
  check("the editor opens Level 2 after the import", caseSaved?.selectedFloorId === "f1", caseSaved?.selectedFloorId);
  await shot("18-plain-imported.png");

  check("no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" / "));
} catch (error) {
  check("run", false, error.stack || String(error));
} finally {
  await cleanup();
  const passed = results.filter((r) => r.ok).length;
  writeFileSync(join(OUT, "e2e-results.json"), JSON.stringify({ passed, total: results.length, results, timings }, null, 2));
  console.log(`\n${passed}/${results.length} checks passed`);
  console.log(JSON.stringify(timings, null, 2));
  process.exit(passed === results.length ? 0 : 1);
}
