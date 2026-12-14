// Browser interaction test of the CAD editor: headless Chrome driven over the
// DevTools protocol (Node's own WebSocket, no extra dependency), against the
// running app (APP, default the dev server http://127.0.0.1:5173) and the local
// API (:3001, licence active). Creates a temporary project "CAD browser test
// (temporary)", works on the real editor, checks the page, takes screenshots,
// and deletes the project again.
//   node scripts/e2e-cad-browser.mjs [outDir]          draw / edit / undo / 3D drag
//   MULTI=1   ... building and exploded 3D modes with DAS parts and cables
//   EXPORTS=1 ... GLB export (parsed back) and the report pictures
//   PERF=30   ... an N x N room grid: drag latency, 3D draw calls, heap
//                 (APP=http://127.0.0.1:3001 measures the production build)
//   PROFILE=2d|3d with PERF: CPU profile of the drag / orbit
//   WIFI=1    ... Wi-Fi cabling drawn in 3D from the design's route3d
//   PREDICTION=1 ... the prediction workspace: profiles, checks, a REAL
//                 Quick ray-traced run through the running simulation
//                 service, statistics and history (needs the service)
//   SOFTWARE_GL=1 runs WebGL on SwiftShader (CPU) instead of the GPU: for
//                 functional checks where the GPU process cannot start. Its
//                 frame rates are not GPU benchmarks. The browser sandbox is
//                 left on either way.
// CHROME (path) and CHROME_PROFILE (a scratch folder) can be set.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const OUT = process.argv[2] || "worker/out/cad-browser-test";
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || "http://127.0.0.1:5173";
const API = "http://127.0.0.1:3001/api";
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9337;
const profile = process.env.CHROME_PROFILE || join(tmpdir(), `cad-browser-test-${process.pid}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

// ---- a temporary project: one empty floor ----------------------------------------
const plan = {
  schemaVersion: 2,
  workspace: "wifi",
  floors: [{ id: "level-1", name: "Level 1", elevation: 0 }],
  selectedFloorId: "level-1",
  rooms: process.env.ONLY3D ? [{ id: "r", floorId: "level-1", name: "Legacy", shape: "rectangle", x: 0, z: 0, width: 6, depth: 4, height: 3, material: "drywall" }] : [],
  interiorWalls: [],
  doors: [],
  windows: [],
  boundaries: [],
  furniture: [],
  sources: [],
  wallTypes: {},
  wallThickness: 0.2,
  preferences: { snap: true, snapGrid: 0.5 },
};
if (process.env.MULTI) {
  const sq = (p, f, x0, z0, x1, z1) => [
    { id: `${p}n`, floorId: f, x1: x0, z1: z0, x2: x1, z2: z0, material: "concrete", height: 3 },
    { id: `${p}e`, floorId: f, x1: x1, z1: z0, x2: x1, z2: z1, material: "brick", height: 3 },
    { id: `${p}s`, floorId: f, x1: x1, z1: z1, x2: x0, z2: z1, material: "drywall", height: 3 },
    { id: `${p}w`, floorId: f, x1: x0, z1: z1, x2: x0, z2: z0, material: "glass", height: 3, thickness: 0.1 },
  ];
  plan.floors = [
    { id: "level-1", name: "Level 1", elevation: 0 },
    { id: "level-2", name: "Level 2", elevation: 3.5 },
    { id: "b1", name: "Basement", elevation: -3.2 },
  ];
  plan.interiorWalls = [...sq("a", "level-1", 0, 0, 8, 6), ...sq("b", "level-2", 0, 0, 8, 6), ...sq("c", "b1", 0, 0, 8, 6)];
  plan.rooms = [{ id: "r2", floorId: "level-2", name: "Upper", shape: "rectangle", x: 0, z: 0, width: 8, depth: 6, height: 3, walls: false }];
  plan.sources = [
    { id: "src", floorId: "b1", kind: "das", dasType: "source", name: "BTS", x: 1, z: 1, heightM: 2.5 },
    { id: "sp", floorId: "level-1", kind: "das", dasType: "splitter", name: "Splitter", x: 4, z: 3, heightM: 2.7 },
    { id: "ant", floorId: "level-2", kind: "cellular", name: "Antenna", x: 6, z: 4, heightM: 2.7 },
  ];
  plan.cellular = { cables: [
    { id: "c1", from: "src", to: "sp", points: [{ floorId: "b1", x: 1, z: 3 }, { floorId: "level-1", x: 1, z: 3 }] },
    { id: "c2", from: "sp", to: "ant", points: [{ floorId: "level-1", x: 6, z: 3 }, { floorId: "level-2", x: 6, z: 3 }] },
  ] };
}
if (process.env.PERF) {
  // an N x N grid of 4 m rooms, built with the real engine before upload
  const N = Number(process.env.PERF) || 30;
  const { addWalls } = await import(process.env.TOPO_URL || new URL("../src/utils/geometryTopology.js", import.meta.url).href);
  const walls = [];
  for (let i = 0; i <= N; i++) {
    walls.push({ id: `h${i}`, floorId: "level-1", x1: 0, z1: i * 4, x2: N * 4, z2: i * 4, material: "drywall", height: 3 });
    walls.push({ id: `v${i}`, floorId: "level-1", x1: i * 4, z1: 0, x2: i * 4, z2: N * 4, material: "concrete", height: 3 });
  }
  let k = 0;
  const built = addWalls(plan, walls, () => `p${++k}`).plan;
  Object.assign(plan, built);
}
if (process.env.WIFI) {
  const rm = (id, x) => ({ id, floorId: "level-1", name: id, shape: "rectangle", x, z: 0, width: 5, depth: 6, height: 3 });
  plan.rooms = [rm("A", 0), rm("B", 5)];
  plan.doors = [{ id: "d", floorId: "level-1", roomId: "A", wallSide: "east", offset: 4, width: 1, height: 2.1 }];
  plan.sources = [{ id: "ap1", floorId: "level-1", kind: "wifi", name: "AP-1", x: 9.25, z: 0.75, heightM: 2.5, txPowerDbm: 20, freqMHz: 5000 }];
  plan.cabling = {
    racks: [{ id: "rack1", name: "Rack 1", floorId: "level-1", x: 0.75, z: 0.75, connectorHeightM: 1.2 }],
    risers: [],
    pathway: { trayHeightsM: { "level-1": 2.9 } },
  };
}
if (process.env.PREDICTION) {
  plan.rooms = [
    { id: "r1", floorId: "level-1", name: "Office", shape: "rectangle", x: 0, z: 0, width: 12, depth: 8, height: 3, material: "drywall" },
    { id: "r2", floorId: "level-1", name: "Store", shape: "rectangle", x: 12, z: 0, width: 4, depth: 8, height: 3, material: "concrete" },
  ];
  plan.sources = [{ id: "ap1", floorId: "level-1", kind: "wifi", name: "AP-1", x: 4, z: 4, heightM: 2.7, txPowerDbm: 18, antennaGainDbi: 3, freqMHz: 5180, bandwidthMHz: 20, band: "5" }];
}
if (process.env.SELECTION) {
  const selectionWorkspace = process.env.SELECTION_WORKSPACE === "cellular" ? "cellular" : "wifi";
  plan.workspace = selectionWorkspace;
  if (selectionWorkspace === "cellular") {
    plan.projectType = "cellular";
    plan.cellular = { carriers: [{ id: "carrier1", operator: "Test", technology: "LTE", band: "B40", freqMHz: 2350, bandwidthMHz: 20 }] };
  }
  if (process.env.SELECTION_STATIC === "true") plan.property = { static: true };
  if (process.env.SELECTION_STATIC === "false") plan.property = { static: false };
  plan.rooms = [
    { id: "left-room", floorId: "level-1", name: "Open office A", shape: "rectangle", x: 0, z: 0, width: 8, depth: 12, height: 3, material: "drywall" },
    { id: "right-room", floorId: "level-1", name: "Open office B", shape: "rectangle", x: 8, z: 0, width: 8, depth: 12, height: 3, material: "drywall" },
  ];
  plan.sources = [
    { id: "ap1", floorId: "level-1", kind: selectionWorkspace === "cellular" ? "cellular" : "wifi", name: "AP-1", x: 3, z: 3, heightM: 2.7 },
    { id: "ap2", floorId: "level-1", kind: selectionWorkspace === "cellular" ? "cellular" : "wifi", name: "AP-2", x: 6, z: 8, heightM: 2.7 },
    { id: "ap3", floorId: "level-1", kind: selectionWorkspace === "cellular" ? "cellular" : "wifi", name: "AP-3", x: 10, z: 4, heightM: 2.7 },
    { id: "ap4", floorId: "level-1", kind: selectionWorkspace === "cellular" ? "cellular" : "wifi", name: "AP-4", x: 14, z: 9, heightM: 2.7 },
  ];
}
const created = await (
  await fetch(`${API}/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "CAD browser test (temporary)", plan }),
  })
).json();
const projectId = created.id;
console.log("project", projectId);

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    "--window-size=1600,1000",
    "--enable-unsafe-swiftshader",
    ...(process.env.SOFTWARE_GL ? ["--disable-gpu", "--use-angle=swiftshader"] : []),
    "--no-first-run",
    "--no-default-browser-check",
    // Node's WebSocket client sends an Origin header. Recent Chrome releases
    // reject it unless the DevTools endpoint explicitly allows that origin.
    "--remote-allow-origins=*",
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);
chrome.stderr?.on("data", (chunk) => process.stderr.write(`Chrome: ${chunk}`));
let ws;
const cleanup = async () => {
  try {
    ws?.close();
  } catch {}
  chrome.kill();
  await fetch(`${API}/projects/${projectId}`, { method: "DELETE" }).catch(() => {});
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
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find((t) => t.type === "page");
    } catch {}
  }
  if (!target) throw new Error("Chrome did not start");
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let seq = 0;
  const pending = new Map();
  const errors = [];
  const failPending = (error) => {
    for (const finish of pending.values()) finish(null, error);
    pending.clear();
  };
  ws.addEventListener("message", (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method === "Runtime.exceptionThrown")
      errors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text);
    else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error")
      errors.push(msg.params.args.map((a) => a.value ?? a.description).join(" "));
  });
  ws.addEventListener("error", (event) => {
    console.error("CDP WebSocket error:", event.message || event.error?.message || "no browser error detail");
    failPending(new Error("Chrome DevTools WebSocket failed."));
  });
  ws.addEventListener("close", (event) => {
    console.error(`CDP WebSocket closed: ${event.code} ${event.reason || "(no close reason)"}`);
    failPending(new Error("Chrome DevTools connection closed."));
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method}: timed out waiting for Chrome DevTools.`));
      }, 10000);
      pending.set(id, (msg, error) => {
        clearTimeout(timer);
        if (error) reject(error);
        else if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
        else resolve(msg.result);
      });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || "evaluate failed");
    return r.result.value;
  };
  const waitFor = async (expression, ms = 15000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await evaluate(expression).catch(() => false)) return true;
      await sleep(150);
    }
    return false;
  };
  // count WebGL draw calls (measurement only)
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `window.__draws = 0; for (const C of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) { if (!C) continue;
      for (const m of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"]) { const f = C.prototype[m]; if (f) C.prototype[m] = function (...a) { window.__draws++; return f.apply(this, a); }; } }`,
  });
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: `${APP}/projects/${projectId}/design` });
  check("editor opens", await waitFor(`!!document.querySelector(".plan2d svg")`, 30000));
  await sleep(800);

  const clickText = async (text, selector = "button") => {
    const ok = await evaluate(`(() => {
      const b = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.textContent.trim() === ${JSON.stringify(text)} && !x.disabled);
      if (!b) return false; b.click(); return true; })()`);
    await sleep(250);
    return ok;
  };
  // plan coordinates -> page pixels through the plan SVG's own transform
  const screen = (x, z) =>
    evaluate(`(() => { const s = document.querySelector(".plan2d svg"); const p = s.createSVGPoint();
      p.x = ${x}; p.y = ${z}; const q = p.matrixTransform(s.getScreenCTM()); return { x: q.x, y: q.y }; })()`);
  const mouse = async (type, x, z, modifiers = 0, button = "left") => {
    const p = await screen(x, z);
    await send("Input.dispatchMouseEvent", {
      type,
      x: p.x,
      y: p.y,
      button,
      buttons: type === "mouseReleased" ? 0 : button === "left" ? 1 : button === "right" ? 2 : 4,
      clickCount: 1,
      modifiers,
    });
  };
  const click = async (x, z, modifiers = 0) => {
    await mouse("mouseMoved", x, z, modifiers);
    await mouse("mousePressed", x, z, modifiers);
    await mouse("mouseReleased", x, z, modifiers);
    await sleep(200);
  };
  const key = async (k, code = k, modifiers = 0, keyCode = 0) => {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, modifiers, windowsVirtualKeyCode: keyCode });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, modifiers, windowsVirtualKeyCode: keyCode });
    await sleep(200);
  };
  const message = () => evaluate(`[...document.querySelectorAll('.notice[role="status"] span')].map((s) => s.textContent).join(" | ")`);
  const roomFills = () => evaluate(`document.querySelectorAll(".plan2d svg path[fill-rule='evenodd'], .plan2d svg path[fillRule='evenodd']").length`);
  const shot = async (name) => {
    const r = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(OUT, name), Buffer.from(r.data, "base64"));
  };

  if (process.env.SELECTION) {
    await clickText("Home", ".ribbon-tabs button");
    check("Cursor selection tool opens", await clickText("Select", ".ribbon-big"));
    await mouse("mouseMoved", 1, 1);
    await mouse("mousePressed", 1, 1);
    await mouse("mouseMoved", 5, 4);
    await mouse("mouseMoved", 7, 11);
    await mouse("mouseReleased", 7, 11);
    await sleep(400);
    const plainMessage = await message();
    check("plain drag inside the room selects its RF sources", /2 RF components selected/.test(plainMessage), plainMessage);
    const selectedPositions = await evaluate(`[...document.querySelectorAll(".plan2d .multi-selection circle")].map((c) => [Number(c.getAttribute("cx")), Number(c.getAttribute("cy"))]).sort((a,b) => a[0]-b[0])`);
    const selectedIds = selectedPositions.map(([x, z]) => plan.sources.find((source) => Number(source.x) === x && Number(source.z) === z)?.id).sort();
    check("the intended source IDs are selected", JSON.stringify(selectedIds) === JSON.stringify(["ap1", "ap2"]), JSON.stringify(selectedIds));
    await shot("marquee-inside-room.png");

    await mouse("mouseMoved", 7, 11);
    await mouse("mousePressed", 7, 11);
    await mouse("mouseMoved", 1, 1);
    await mouse("mouseReleased", 1, 1);
    await sleep(300);
    const reversePositions = await evaluate(`[...document.querySelectorAll(".plan2d .multi-selection circle")].map((c) => [Number(c.getAttribute("cx")), Number(c.getAttribute("cy"))]).sort((a,b) => a[0]-b[0])`);
    check("reverse-direction drag inside the same room selects the same IDs", JSON.stringify(reversePositions) === JSON.stringify([[3,3],[6,8]]));

    await mouse("mouseMoved", 6, 1);
    await mouse("mousePressed", 6, 1);
    await mouse("mouseMoved", 10, 11);
    await mouse("mouseReleased", 10, 11);
    await sleep(300);
    const acrossPositions = await evaluate(`[...document.querySelectorAll(".plan2d .multi-selection circle")].map((c) => [Number(c.getAttribute("cx")), Number(c.getAttribute("cy"))]).sort((a,b) => a[0]-b[0])`);
    check("drag from one room into the other selects the intersected RF IDs", JSON.stringify(acrossPositions) === JSON.stringify([[6,8],[10,4]]));

    await mouse("mouseMoved", 6, 8);
    await mouse("mousePressed", 6, 8);
    await mouse("mouseMoved", 18, 8);
    await mouse("mouseReleased", 18, 8);
    await sleep(300);
    const insideOutside = await evaluate(`[...document.querySelectorAll(".plan2d .multi-selection circle")].map((c) => [Number(c.getAttribute("cx")), Number(c.getAttribute("cy"))]).sort((a,b) => a[0]-b[0])`);
    check("drag from inside a room to outside selects the enclosed IDs", JSON.stringify(insideOutside) === JSON.stringify([[6,8],[14,9]]));

    await mouse("mouseMoved", 18, 8);
    await mouse("mousePressed", 18, 8);
    await mouse("mouseMoved", 6, 8);
    await mouse("mouseReleased", 6, 8);
    await sleep(300);
    const outsideInside = await evaluate(`[...document.querySelectorAll(".plan2d .multi-selection circle")].map((c) => [Number(c.getAttribute("cx")), Number(c.getAttribute("cy"))]).sort((a,b) => a[0]-b[0])`);
    check("drag from outside into a room selects the enclosed IDs", JSON.stringify(outsideInside) === JSON.stringify([[6,8],[14,9]]));

    await mouse("mouseMoved", 1, 1, 8);
    await mouse("mousePressed", 1, 1, 8);
    await mouse("mouseMoved", 2, 2, 8);
    await mouse("mouseMoved", 7, 11, 8);
    await mouse("mouseReleased", 7, 11, 8);
    await sleep(400);
    const shiftMessage = await message();
    check("Shift+drag inside a room selects general plan objects", /item\(s\) selected/.test(shiftMessage), shiftMessage);
    const shiftPositions = await evaluate(`[...document.querySelectorAll(".plan2d .multi-selection circle")].map((c) => [Number(c.getAttribute("cx")), Number(c.getAttribute("cy"))]).sort((a,b) => a[0]-b[0])`);
    check("Shift+drag selects the expected source IDs", JSON.stringify(shiftPositions) === JSON.stringify([[3,3],[6,8]]), JSON.stringify(shiftPositions));
    await shot("shift-marquee-inside-room.png");

    await click(6, 10);
    check("room click still selects the room", await evaluate(`document.querySelector(".plan2d svg g.draggable path[fill='#7dd3c7']") !== null`));
    const roomPathBeforeAlt = await evaluate(`document.querySelector(".plan2d svg g.draggable path[fill='#7dd3c7']")?.getAttribute("d")`);
    await mouse("mouseMoved", 6, 10, 1);
    await mouse("mousePressed", 6, 10, 1);
    await mouse("mouseMoved", 7, 10, 1);
    await mouse("mouseReleased", 7, 10, 1);
    await sleep(350);
    const roomPathAfterAlt = await evaluate(`document.querySelector(".plan2d svg g.draggable path[fill='#7dd3c7']")?.getAttribute("d")`);
    if (process.env.SELECTION_STATIC === "false")
      check("Alt+drag moves a selected room when geometry is unlocked", roomPathBeforeAlt !== roomPathAfterAlt);
    else
      check("Alt+drag never moves a locked room", roomPathBeforeAlt === roomPathAfterAlt);
    const beforeCancel = await evaluate(`document.querySelectorAll(".plan2d .multi-selection > *").length`);
    await mouse("mouseMoved", 2, 2);
    await mouse("mousePressed", 2, 2);
    await mouse("mouseMoved", 8, 8);
    await key("Escape", "Escape", 0, 27);
    await mouse("mouseReleased", 8, 8);
    check("Escape cancels marquee without replacing selection", await evaluate(`document.querySelectorAll(".plan2d .multi-selection > *").length`) === beforeCancel);
    check("selection interactions produce no page errors", errors.every((e) => /favicon|DevTools|Download the React DevTools/i.test(String(e))));
    const viewBeforePan = await evaluate(`document.querySelector(".plan2d svg")?.getAttribute("viewBox")`);
    await mouse("mouseMoved", 14, 10, 0, "middle");
    await mouse("mousePressed", 14, 10, 0, "middle");
    await mouse("mouseMoved", 13, 9, 0, "middle");
    await mouse("mouseReleased", 13, 9, 0, "middle");
    const viewAfterPan = await evaluate(`document.querySelector(".plan2d svg")?.getAttribute("viewBox")`);
    check("middle-mouse drag pans the viewport", viewBeforePan !== viewAfterPan, `${viewBeforePan} -> ${viewAfterPan}`);
    await shot("marquee-cancelled.png");
  } else {

  if (process.env.PREDICTION) {
    await clickText("Prediction", ".ribbon-tabs button");
    check("prediction panel opens", await clickText("Prediction", ".ribbon-big"));
    check("workspace shown", await waitFor(`document.body.innerText.includes("Prediction area") && document.body.innerText.includes("Checks:")`, 15000));
    // Quick profile through the workspace's select
    const picked = await evaluate(`(() => { const sel = [...document.querySelectorAll("label.field")].find((l) => l.textContent.startsWith("Profile"))?.querySelector("select");
      if (!sel) return false; const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set; set.call(sel, "quick"); sel.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
    await sleep(300);
    const resolution = await evaluate(`[...document.querySelectorAll("label.field")].find((l) => /^Resolution/.test(l.textContent))?.querySelector("input")?.value`);
    check("Quick profile sets the solver settings", picked && Number(resolution) === 2, `resolution ${resolution}`);
    const checksText = await evaluate(`document.querySelector(".preflight summary")?.textContent || ""`);
    check("preflight: no errors for a valid plan", /0 error/.test(checksText), checksText);
    const runEnabled = await evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Run prediction")?.disabled === false`);
    check("run enabled", runEnabled);
    await clickText("Run prediction");
    const t0 = Date.now();
    const finished = await waitFor(`document.body.innerText.includes("Statistics of this floor")`, 240000);
    check("a real ray-traced run finishes and gives floor statistics", finished, `${((Date.now() - t0) / 1000).toFixed(1)} s`);
    await evaluate(`(() => { const d = document.querySelector(".prediction-stats"); if (d) d.open = true; })()`);
    await sleep(200);
    const statsText = await evaluate(`document.querySelector(".prediction-stats")?.innerText || ""`);
    console.log(`STATS ${statsText.split(String.fromCharCode(10)).join(" | ").slice(0, 400)}`);
    check("statistics report coverage and the policy", /evaluated area/.test(statsText) && /Area-weighted/.test(statsText));
    check("history entry recorded", await waitFor(`document.body.innerText.includes("Prediction history (1)")`, 5000));
    await shot("prediction-workspace.png");
    const known = /synchronously unmount a root while React was already rendering/;
    const fatal = errors.filter((e) => !known.test(String(e)));
    check("prediction: no page errors", fatal.length === 0, fatal.map((e) => String(e).slice(0, 200)).join(" || "));
    throw new Error("done");
  }
  if (process.env.WIFI) {
    const renderer = async () =>
      evaluate(`(() => { const c = document.querySelector(".plan3d canvas"); const gl = c && (c.getContext("webgl2") || c.getContext("webgl")); const d = gl && gl.getExtension("WEBGL_debug_renderer_info"); return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : "unknown"; })()`);
    // the design the 3D view draws, computed by the app's own module in the page
    const design = await evaluate(`(async () => {
      const { designWifiCabling } = await import("/src/infra/wifi/design.js");
      const r = await fetch("/api/projects/${projectId}").then((x) => x.json());
      const p = r.plan;
      const d = designWifiCabling({ plan: p, racks: p.cabling.racks, risers: p.cabling.risers, pathway: p.cabling.pathway });
      const run = d.runs[0];
      return { basis: run.lengthBasis, link: run.permanentLinkM, first: run.route3d.points[0], last: run.route3d.points.at(-1), n: run.route3d.points.length };
    })()`);
    check("Wi-Fi run uses stated heights", design.basis === "route", JSON.stringify(design));
    check("route starts at the patch panel and ends at the AP", Math.abs(design.first.y - 1.2) < 1e-6 && Math.abs(design.last.y - 2.5) < 1e-6);
    await clickText("View", ".ribbon-tabs button");
    const cablesOn = await evaluate(`(() => { const l = [...document.querySelectorAll("label")].find((x) => x.textContent.includes("Cables (Wi-Fi")); const i = l && l.querySelector("input"); if (!i) return false; if (!i.checked) i.click(); return true; })()`);
    check("Wi-Fi cables layer on", cablesOn);
    await clickText("3D", ".ribbon-big");
    await waitFor(`!!document.querySelector(".plan3d canvas")`, 15000);
    await sleep(3500);
    console.log(`NOTE WebGL renderer: ${await renderer()}`);
    await shot("wifi-cables-3d.png");
    const knownWarning = /synchronously unmount a root while React was already rendering/;
    const fatal = errors.filter((e) => !knownWarning.test(String(e)));
    check("Wi-Fi 3D: no page errors", fatal.length === 0, fatal.map((e) => String(e).slice(0, 200)).join(" || "));
    // the Cabling page: the route data inputs and each run's length basis
    await send("Page.navigate", { url: `${APP}/projects/${projectId}/cabling` });
    check("Cabling page opens", await waitFor(`document.body.innerText.includes("Patch panel height")`, 30000));
    const text = await evaluate("document.body.innerText");
    check("tray height input shown", /Tray height on Level 1/.test(text));
    check("patch panel height shows the stated 1.2 m", await evaluate(`[...document.querySelectorAll("label.field")].some((l) => /Patch panel height/.test(l.textContent) && l.querySelector("input")?.value === "1.2")`));
    await shot("cabling-panel.png");
    const fatal2 = errors.filter((e) => !knownWarning.test(String(e)));
    check("Cabling page: no page errors", fatal2.length === 0, fatal2.map((e) => String(e).slice(0, 200)).join(" || "));
    throw new Error("done");
  }
  if (process.env.EXPORTS) {
    // the plan of this run, built with the real engine in the page itself
    const out = await evaluate(`(async () => {
      const T = await import("/src/utils/geometryTopology.js");
      const C = await import("/src/utils/cadTools.js");
      const X = await import("/src/utils/sceneExport.js");
      const R3 = await import("/src/utils/report3d.js");
      const RI = await import("/src/utils/reportImages.js");
      const { GLTFLoader } = await import("/node_modules/three/examples/jsm/loaders/GLTFLoader.js");
      let n = 0; const id = () => "e" + (++n);
      const w = (i, x1, z1, x2, z2, extra = {}) => ({ id: i, floorId: "level-1", x1, z1, x2, z2, material: "brick", height: 3, ...extra });
      let plan = { floors: [{ id: "level-1", name: "L1", elevation: 0 }], interiorWalls: [], rooms: [], doors: [], windows: [], boundaries: [], furniture: [], sources: [{ id: "ap", floorId: "level-1", kind: "wifi", name: "AP", x: 3, z: 2, heightM: 2.7 }], wallTypes: {} };
      plan = T.addWalls(plan, [w("n", 0, 0, 8, 0, { material: "concrete", thickness: 0.35 }), w("e", 8, 0, 8, 6), w("s", 8, 6, 0, 6, { material: "glass" }), w("ww", 0, 6, 0, 0), w("p", 4, 0, 4, 6, { material: "drywall", thickness: 0.1 })], id).plan;
      plan = { ...plan, doors: [{ id: "d", floorId: "level-1", wallId: "e", offset: 1, width: 0.9, height: 2.1 }] };
      plan = C.addArcWall(plan, { floorId: "level-1", material: "glass", height: 3 }, { x: 8, z: 1 }, { x: 8, z: 5 }, { x: 10, z: 3 }, id).plan;
      const glb = await X.buildSceneGlb(plan, { sources: "wifi" });
      const buf = await glb.blob.arrayBuffer();
      const gltf = await new Promise((res, rej) => new GLTFLoader().parse(buf, "", res, rej));
      const names = []; gltf.scene.traverse((o) => o.isMesh && names.push(o.name));
      const img3d = await R3.render3dImage({ plan, floorId: "level-1", aps: [{ x: 3, z: 2, heightM: 2.7, name: "AP" }], title: "Test" });
      const img2d = await RI.renderFloorImage({ plan, floorId: "level-1", aps: [{ x: 3, z: 2, name: "AP" }], title: "Test", dimensions: true });
      const toUrl = (b) => b ? "data:image/png;base64," + btoa(Array.from(b.bytes, (c) => String.fromCharCode(c)).join("")) : null;
      return { rooms: plan.rooms.length, glbBytes: buf.byteLength, meshes: names, img3d: img3d && { w: img3d.width, h: img3d.height, url: toUrl(img3d) }, img2d: img2d && { w: img2d.width, h: img2d.height, url: toUrl(img2d) } };
    })()`);
    check("export plan has rooms from walls", out.rooms >= 3, `${out.rooms} rooms`);
    check("GLB export parses back", out.glbBytes > 1000 && out.meshes.length > 0, `${out.glbBytes} bytes, meshes: ${out.meshes.join(", ")}`);
    check("GLB carries the 0.35 m and 0.1 m walls as their own meshes", out.meshes.some((m) => /t350mm/.test(m)) && out.meshes.some((m) => /t100mm/.test(m)));
    check("GLB carries the door", out.meshes.some((m) => /door/.test(m)));
    check("3D report picture renders", Boolean(out.img3d?.url), out.img3d ? `${out.img3d.w}x${out.img3d.h}` : "null");
    check("2D report picture renders", Boolean(out.img2d?.url), out.img2d ? `${out.img2d.w}x${out.img2d.h}` : "null");
    for (const [k, v] of [["report-3d.png", out.img3d?.url], ["report-2d.png", out.img2d?.url]])
      if (v) writeFileSync(join(OUT, k), Buffer.from(v.split(",")[1], "base64"));
    throw new Error("done");
  }
  if (process.env.PERF) {
    await send("Performance.enable");
    const metric = async (name) => (await send("Performance.getMetrics")).metrics.find((m) => m.name === name)?.value;
    const frame = () => evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now()))))`);
    await sleep(1500);
    const walls = await evaluate(`document.querySelectorAll(".plan2d svg g.draggable").length`);
    console.log(`PERF walls drawn: ${walls}`);
    // 2D: drag a wall in the middle; latency = dispatch to the second frame after
    const wallScreen = await evaluate(`(() => { const g = [...document.querySelectorAll(".plan2d svg g.draggable")][Math.floor(${walls} / 2)]; const b = g.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
    await clickText("Home", ".ribbon-tabs button");
    await clickText("Select", ".ribbon-big");
    const lat = [];
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: wallScreen.x, y: wallScreen.y });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: wallScreen.x, y: wallScreen.y, button: "left", buttons: 1, clickCount: 1 });
    if (process.env.PROFILE === "2d") {
      await send("Profiler.enable");
      await send("Profiler.setSamplingInterval", { interval: 200 });
      await send("Profiler.start");
    }
    for (let i = 1; i <= 20; i++) {
      if (process.env.PROFILE === "2d" && i === 4) {
        const { profile } = await send("Profiler.stop");
        const self = new Map();
        const byId = new Map(profile.nodes.map((n) => [n.id, n]));
        const dt = profile.timeDeltas;
        profile.samples.forEach((id, i) => {
          const n = byId.get(id);
          const key = `${n.callFrame.functionName || "(anon)"} ${String(n.callFrame.url).split("/").pop().split("?")[0]}:${n.callFrame.lineNumber + 1}`;
          self.set(key, (self.get(key) || 0) + (dt[i] || 0) / 1000);
        });
        console.log("PROFILE top self time (ms):");
        for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  ${v.toFixed(0).padStart(6)} ${k}`);
        throw new Error("done");
      }
      const t0 = await evaluate("performance.now()");
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: wallScreen.x + i * 6, y: wallScreen.y, button: "left", buttons: 1 });
      lat.push((await frame()) - t0);
    }
    const t0 = await evaluate("performance.now()");
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: wallScreen.x + 120, y: wallScreen.y, button: "left", buttons: 0, clickCount: 1 });
    const commit = (await frame()) - t0;
    lat.sort((a, b) => a - b);
    console.log(`PERF 2D drag frame latency median ${lat[10].toFixed(1)} ms, p95 ${lat[18].toFixed(1)} ms; drag-end commit ${commit.toFixed(1)} ms`);
    console.log(`PERF JS heap after 2D: ${((await metric("JSHeapUsedSize")) / 1048576).toFixed(1)} MB, DOM nodes ${await metric("Nodes")}`);
    // 3D: draw calls per frame and frame rate while orbiting
    await clickText("View", ".ribbon-tabs button");
    await clickText("3D", ".ribbon-big");
    await waitFor(`!!document.querySelector(".plan3d canvas")`, 20000);
    await sleep(3000);
    const c = await evaluate(`(() => { const b = document.querySelector(".plan3d canvas").getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
    await evaluate("window.__draws = 0; window.__frames = 0; (function f() { window.__frames++; requestAnimationFrame(f); })(); 0");
    const start = await evaluate("performance.now()");
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: c.x, y: c.y, button: "left", buttons: 1, clickCount: 1 });
    if (process.env.PROFILE === "3d") {
      await send("Profiler.enable");
      await send("Profiler.setSamplingInterval", { interval: 200 });
      await send("Profiler.start");
      for (let i = 0; i < 5; i++) {
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: c.x + i * 4, y: c.y, button: "left", buttons: 1 });
        await sleep(25);
      }
      const { profile } = await send("Profiler.stop");
      const self = new Map();
      const byId = new Map(profile.nodes.map((n) => [n.id, n]));
      profile.samples.forEach((id, i) => {
        const n = byId.get(id);
        const key = `${n.callFrame.functionName || "(anon)"} ${String(n.callFrame.url).split("/").pop().split("?")[0]}:${n.callFrame.lineNumber + 1}`;
        self.set(key, (self.get(key) || 0) + (profile.timeDeltas[i] || 0) / 1000);
      });
      console.log("PROFILE 3D top self time (ms):");
      for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 20)) console.log(`  ${v.toFixed(0).padStart(6)} ${k}`);
      throw new Error("done");
    }
    for (let i = 0; i < 40; i++) {
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: c.x + i * 4, y: c.y, button: "left", buttons: 1 });
      await sleep(25);
    }
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: c.x + 160, y: c.y, button: "left", buttons: 0, clickCount: 1 });
    const end = await evaluate("performance.now()");
    const draws = await evaluate("window.__draws");
    const info = await evaluate(`(() => { const gl = document.querySelector(".plan3d canvas").getContext("webgl2") || document.querySelector(".plan3d canvas").getContext("webgl"); const d = gl && gl.getExtension("WEBGL_debug_renderer_info"); return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : "unknown"; })()`);
    const rendered = 40; // one render per orbit step (frameloop "demand")
    console.log(`PERF 3D renderer: ${info}`);
    console.log(`PERF 3D orbit: ${((rendered * 1000) / (end - start)).toFixed(1)} rendered frames/s requested over ${(end - start).toFixed(0)} ms; ${(draws / rendered).toFixed(0)} WebGL draw calls per frame`);
    console.log(`PERF JS heap after 3D: ${((await metric("JSHeapUsedSize")) / 1048576).toFixed(1)} MB`);
    await shot("perf-3d.png");
    throw new Error("done");
  }
  if (process.env.MULTI) {
    await clickText("View", ".ribbon-tabs button");
    await clickText("3D", ".ribbon-big");
    await waitFor(`!!document.querySelector(".plan3d canvas")`, 15000);
    await sleep(2500);
    check("floor stack buttons shown", await waitFor(`!!document.querySelector(".plan3d-stack")`, 5000));
    await shot("multi-floor.png");
    check("Building mode", await clickText("Building", ".plan3d-stack button"));
    await sleep(2000);
    await shot("multi-building.png");
    check("Exploded mode", await clickText("Exploded", ".plan3d-stack button"));
    await sleep(2000);
    await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 750, y: 550, deltaX: 0, deltaY: 1200 });
    await sleep(1500);
    await shot("multi-exploded.png");
    const knownWarning = /synchronously unmount a root while React was already rendering/;
    const fatal = errors.filter((e) => !knownWarning.test(String(e)));
    check("multi-floor: no page errors", fatal.length === 0, fatal.map((e) => String(e).slice(0, 200)).join(" || "));
    throw new Error("done");
  }
  if (process.env.ONLY3D) {
    await clickText("View", ".ribbon-tabs button");
    await clickText("3D", ".ribbon-big");
    await waitFor(`!!document.querySelector(".plan3d canvas")`, 15000);
    await sleep(3000);
    await clickText("2D", ".ribbon-big");
    await sleep(1000);
    check("only3d errors", errors.length === 0, errors.map((e) => String(e).slice(0, 160)).join(" || "));
    throw new Error("done");
  }
  // fit the view on a known area first: zoom so a 6 x 4 room is large enough
  check("Draw tab", await clickText("Draw", ".ribbon-tabs button"));
  check("Wall tool", await clickText("Wall", ".ribbon-big"));
  // draw a closed 6 x 4 loop: the last click on the start closes the chain
  for (const [x, z] of [[0, 0], [6, 0], [6, 4], [0, 4], [0, 0]]) await click(x, z);
  await sleep(600);
  const m1 = await message();
  check("closed walls create a room", /created from connected walls/.test(m1), m1);
  const walls1 = await evaluate(`document.querySelectorAll(".plan2d svg g.draggable polygon").length`);
  check("4 walls drawn as real-thickness footprints", walls1 >= 4, `${walls1} wall polygons`);
  // typed dimension: start a partition at (3, 0), type 4<-90 (straight down on screen = +z) and Enter
  await click(3, 0);
  for (const ch of "4<-90") await key(ch, ch);
  await key("Enter", "Enter", 0, 13);
  await key("Escape", "Escape", 0, 27);
  await sleep(600);
  const m2 = await message();
  check("typed partition splits the room", /split/i.test(m2), m2);
  await shot("cad-2d-rooms.png");

  // measure
  check("Measure tool", await clickText("Measure", ".ribbon-big"));
  await click(0, 0);
  await click(6, 4);
  await sleep(300);
  const m3 = await message();
  check("measure shows the distance", /Distance 7\.211/.test(m3), m3);
  check("dimension drawn", (await evaluate(`document.querySelectorAll(".plan2d g.dimension").length`)) === 1);
  // drag the dimension's far end (selected after measuring): it snaps and re-measures
  await clickText("Home", ".ribbon-tabs button");
  await clickText("Select", ".ribbon-big");
  await click(3, 2); // on the dimension line: selects it and shows its handles
  await sleep(200);
  await mouse("mouseMoved", 6, 4);
  await mouse("mousePressed", 6, 4);
  for (const x of [5.5, 5, 4.5, 4]) await mouse("mouseMoved", x, 4);
  await mouse("mouseReleased", 4, 4);
  await sleep(300);
  const dimText = await evaluate(`[...document.querySelectorAll(".plan2d g.dimension text")].map((t) => t.textContent).join("|")`);
  check("dragging a dimension end re-measures it", /5\.66|5\.657/.test(dimText), dimText);
  await clickText("Draw", ".ribbon-tabs button");
  check("Angle tool", await clickText("Angle", ".ribbon-big"));
  // away from the walls the later checks click on
  await click(-1, 1);
  await click(-2.5, 1);
  await click(-2.5, 3);
  await sleep(300);
  check("angle measured", /Angle 90\.00/.test(await message()), await message());
  check("Area tool", await clickText("Area", ".ribbon-big"));
  for (const [x, z] of [[-2.8, 5], [-1.6, 5], [-1.6, 6.5], [-2.8, 6.5], [-2.8, 5]]) await click(x, z);
  await sleep(300);
  check("area measured", /Area 2\.25 m/.test(await message()), await message());
  check("three dimensions on the plan", (await evaluate(`document.querySelectorAll(".plan2d g.dimension").length`)) === 3);

  // trim: cut the partition back (it runs 0..4 between the outer walls: whole piece)
  check("Trim tool", await clickText("Trim", ".ribbon-big"));
  await click(3, 2);
  await sleep(600);
  const m4 = await message();
  check("trim removes the partition and merges rooms", /trimmed/i.test(m4), m4);

  // curved wall: a bay outside the bottom wall
  check("Curved wall tool", await clickText("Curved wall", ".ribbon-big"));
  await click(1, 4);
  await click(5, 4);
  await click(3, 6);
  await sleep(800);
  const m5 = await message();
  check("curved wall closes a bay room", /Curved wall added/.test(m5), m5);
  await shot("cad-2d-tools.png");

  // box selection and undo
  await clickText("Home", ".ribbon-tabs button");
  await clickText("Select", ".ribbon-big");
  await mouse("mouseMoved", -1, -1, 8);
  await mouse("mousePressed", -1, -1, 8);
  await mouse("mouseMoved", 3, 3, 8);
  await mouse("mouseMoved", 7, 7, 8);
  await mouse("mouseReleased", 7, 7, 8);
  await sleep(400);
  const m6 = await message();
  check("Shift+drag box selects items", /item\(s\) selected/.test(m6), m6);
  const highlighted = await evaluate(`document.querySelectorAll(".plan2d .multi-selection > *").length`);
  check("selection highlighted", highlighted > 4, `${highlighted} highlighted`);
  await key("Escape", "Escape", 0, 27);
  // undo the curved wall: the bay disappears
  const before = await evaluate(`document.querySelectorAll(".plan2d svg g.draggable").length`);
  await key("z", "KeyZ", 2, 90);
  await sleep(500);
  const after = await evaluate(`document.querySelectorAll(".plan2d svg g.draggable").length`);
  check("Ctrl+Z undoes the last tool in one step", after < before, `${before} -> ${after} draggable items`);

  // copy / paste / group on the real editor
  const draggables = () => evaluate(`document.querySelectorAll(".plan2d svg g.draggable").length`);
  const highlightedNow = () => evaluate(`document.querySelectorAll(".plan2d .multi-selection > *").length`);
  await mouse("mouseMoved", -1, -1, 8);
  await mouse("mousePressed", -1, -1, 8);
  await mouse("mouseMoved", 7, 5, 8);
  await mouse("mouseReleased", 7, 5, 8);
  await sleep(400);
  const boxed = await highlightedNow();
  await key("g", "KeyG", 2, 71);
  await sleep(400);
  check("Ctrl+G groups the box selection", /grouped/.test(await message()), await message());
  await key("Escape", "Escape", 0, 27);
  await clickText("Select", ".ribbon-big");
  await click(3, 0);
  await sleep(400);
  check("clicking one member selects the whole group", (await highlightedNow()) === boxed, `${await highlightedNow()} of ${boxed}`);
  const beforePaste = await draggables();
  await key("c", "KeyC", 2, 67);
  check("Ctrl+C copies", /copied/.test(await message()), await message());
  await key("v", "KeyV", 2, 86);
  await sleep(700);
  check("Ctrl+V pastes (walls through the topology)", /pasted/.test(await message()) && (await draggables()) > beforePaste, `${await message()} · ${beforePaste} -> ${await draggables()}`);
  await key("z", "KeyZ", 2, 90);
  await sleep(500);
  check("Ctrl+Z removes the whole paste in one step", (await draggables()) === beforePaste, `${await draggables()} vs ${beforePaste}`);
  // drag the group by one member: every member moves, one undo step
  await click(3, 0);
  await sleep(300);
  const pointsBefore = await evaluate(`[...document.querySelectorAll(".plan2d .multi-selection polygon")].map((p) => p.getAttribute("points")).join("|")`);
  await mouse("mouseMoved", 3, 0);
  await mouse("mousePressed", 3, 0);
  for (const z of [0.3, 0.6, 1, 1.5, 2]) await mouse("mouseMoved", 3, z);
  await mouse("mouseReleased", 3, 2);
  await sleep(600);
  const pointsAfter = await evaluate(`[...document.querySelectorAll(".plan2d .multi-selection polygon")].map((p) => p.getAttribute("points")).join("|")`);
  check("dragging a member moves the group", pointsBefore && pointsAfter && pointsBefore !== pointsAfter);
  await key("z", "KeyZ", 2, 90);
  await sleep(500);
  const pointsUndone = await evaluate(`[...document.querySelectorAll(".plan2d .multi-selection polygon")].map((p) => p.getAttribute("points")).join("|")`);
  check("the group drag is one undo step", pointsUndone === pointsBefore || (await highlightedNow()) === 0);
  await key("Escape", "Escape", 0, 27);

  // 3D view renders the same walls
  await clickText("View", ".ribbon-tabs button");
  check("3D view button", await clickText("3D", ".ribbon-big"));
  check("3D canvas present", await waitFor(`!!document.querySelector(".plan3d canvas")`, 15000));
  await sleep(2500);
  await shot("cad-3d.png");
  // drag the selected (north) wall in 3D: its z moves, through the same transaction as 2D
  const z1Before = await evaluate(`(() => { const l = [...document.querySelectorAll("label, .field")].find((x) => /^z1/.test(x.textContent.trim())); const i = l && (l.querySelector("input") || l.parentElement.querySelector("input")); return i ? Number(i.value) : null; })()`);
  const px = async (type, x, y) =>
    send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  await px("mouseMoved", 900, 300);
  await px("mousePressed", 900, 300);
  for (let y = 305; y <= 420; y += 15) await px("mouseMoved", 900, y);
  await px("mouseReleased", 900, 420);
  await sleep(800);
  const z1After = await evaluate(`(() => { const l = [...document.querySelectorAll("label, .field")].find((x) => /^z1/.test(x.textContent.trim())); const i = l && (l.querySelector("input") || l.parentElement.querySelector("input")); return i ? Number(i.value) : null; })()`);
  check("dragging a wall in 3D moves it", z1Before !== null && z1After !== null && z1After !== z1Before, `z1 ${z1Before} -> ${z1After}`);
  await shot("cad-3d-dragged.png");
  // known and present before this work (same on commit cc63377): React's warning
  // when drei <Html> labels unmount as the 3D view closes
  const known = /synchronously unmount a root while React was already rendering/;
  if (errors.some((e) => known.test(String(e)))) console.log("NOTE pre-existing React warning on 3D unmount (also on cc63377)");
  const fatal = errors.filter((e) => !/favicon|DevTools|Download the React DevTools/i.test(String(e)) && !known.test(String(e)));
  check("no page errors", fatal.length === 0, fatal.slice(0, 5).join(" || "));
  }
} catch (e) {
  check("driver", false, e.stack || String(e));
} finally {
  await cleanup();
  writeFileSync(join(OUT, "browser-cad-results.json"), JSON.stringify(results, null, 2));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`${results.length - failed}/${results.length} checks passed`);
  process.exitCode = failed ? 1 : 0;
}
