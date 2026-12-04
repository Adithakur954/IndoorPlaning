// Browser test of smart DAS cable drawing and the footer Cursor: headless
// Chrome over the DevTools protocol (no extra dependency) against the running
// app (APP, default the dev server http://127.0.0.1:5173) and the local API
// (:3001, cellular licence active). Creates a temporary cellular project
// "Smart cable drawing test (temporary)" with a BTS with radio units, combiners,
// splitters, a coupler, a shaft and antennas on two floors; draws cables
// (automatic port, port picker, port snapping, orthogonal and manual routes,
// bends, Backspace, continuous drawing, the next-output suggestion, across
// floors), cancels with right-click, Escape and the footer Cursor, edits a
// route, undoes, checks the saved project and the Design Plan through the API
// and the page, takes screenshots and deletes the project.
//   node scripts/e2e-smart-cable-drawing.mjs [outDir]
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { newDasPart } from "../src/infra/cellular/das.js";
import { addCarrierAssignment } from "../src/infra/cellular/carrierMapping.js";
import { antenna, multiOperator } from "../test/helpers/rfPlans.js";

const OUT = process.argv[2] || "worker/out/smart-cable-drawing";
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || "http://127.0.0.1:5173";
const API = "http://127.0.0.1:3001/api";
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9339;
const profile = process.env.CHROME_PROFILE || join(tmpdir(), `cable-drawing-test-${process.pid}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

// ---- a temporary project. First floor: BTS-C (one radio unit, 2 ports), a
// combiner, the riser R-1 → SP-01 → A1 / A2 (connected), a free 4-way splitter
// SP-04, a free coupler CP-01, free antennas F1..F4. Ground: BTS-A / BTS-B, a
// combiner, R-0 and a free antenna B1.
let plan = multiOperator();
const add = (s) => (plan = { ...plan, sources: [...plan.sources, s] });
const ruC = addCarrierAssignment({ id: "ruC", name: "RU-C", operator: "Airtel", technology: "LTE", band: "B3", freqMHz: 1842.5,
  power: { value: 40, unit: "dBm", basis: "total" }, ports: [{ id: "ruC-p1", name: "P1" }, { id: "ruC-p2", name: "P2" }], portSeq: 2 }, "c18", ["ruC-p1", "ruC-p2"]);
add({ ...newDasPart(plan, "source", "f1", { x: 2, z: 10 }, "btsC"), name: "BTS-C", radioUnits: [ruC] });
add({ ...newDasPart(plan, "combiner", "f1", { x: 24, z: 16 }, "com2", { partId: "cm21" }), name: "COM-02" });
add({ ...newDasPart(plan, "splitter", "f1", { x: 10, z: 10 }, "sp4", { partId: "s4" }), name: "SP-04" });
add({ ...newDasPart(plan, "coupler", "f1", { x: 26, z: 4 }, "cp", { partId: "c10" }), name: "CP-01" });
add(antenna("f1a", "f1", 4, 3));
add(antenna("f2a", "f1", 4, 17));
add(antenna("f3a", "f1", 16, 18));
add(antenna("f4a", "f1", 36, 3));
add(antenna("b1", "f0", 12, 12));
plan = { ...plan, workspace: "cellular", selectedFloorId: "f1",
  interiorWalls: [{ id: "w1", floorId: "f1", x1: 7, z1: 0, x2: 7, z2: 7, material: "drywall", height: 3 }] };
const startCables = plan.cellular.cables.length;
const created = await (
  await fetch(`${API}/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Smart cable drawing test (temporary)", plan }),
  })
).json();
const projectId = created.id;
console.log("project", projectId);
const saved = async () => (await (await fetch(`${API}/projects/${projectId}`)).json()).plan;
const savedWhen = async (test, ms = 12000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const p = await saved();
    if (test(p)) return p;
    await sleep(400);
  }
  return null;
};
const cablesOf = (p) => p?.cellular?.cables || [];
const cableTo = (p, to) => cablesOf(p).find((c) => c.to === to);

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
  { stdio: "ignore" },
);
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
  ws.addEventListener("error", () => failPending(new Error("Chrome DevTools WebSocket failed.")));
  ws.addEventListener("close", () => failPending(new Error("Chrome DevTools connection closed.")));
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
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });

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
      buttons: type === "mouseReleased" ? 0 : button === "left" ? 1 : 2,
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

  await send("Page.navigate", { url: `${APP}/projects/${projectId}/design` });
  check("editor opens", await waitFor(`!!document.querySelector(".plan2d svg")`, 30000));
  await sleep(800);
  const shot = async (name) => {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(OUT, name), Buffer.from(data, "base64"));
  };
  const input = (type, x, y) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  const drag = async (from, to) => {
    await input("mouseMoved", from.x, from.y);
    await input("mousePressed", from.x, from.y);
    for (let i = 1; i <= 10; i++) {
      await input("mouseMoved", from.x + ((to.x - from.x) * i) / 10, from.y + ((to.y - from.y) * i) / 10);
      await sleep(25);
    }
    await input("mouseReleased", to.x, to.y);
    await sleep(500);
  };
  const toolbar = () => evaluate(`document.querySelector(".das-toolbar")?.innerText || ""`);
  const footerCursor = () => evaluate(`document.querySelector('footer.statusbar button[aria-label="Select / Cursor"]')?.getAttribute("aria-pressed")`);
  const ports = () => evaluate(`(() => { const n = {}; for (const g of document.querySelectorAll(".plan2d svg [data-port-status]")) n[g.dataset.portStatus] = (n[g.dataset.portStatus] || 0) + 1; return n; })()`);
  const pickerButtons = () => evaluate(`[...document.querySelectorAll('.plan2d [role=dialog] button[data-port-status]')].map((b) => ({ text: b.innerText.split("\\n")[0].trim(), status: b.dataset.portStatus, disabled: b.disabled }))`);
  const pickPort = (label) => evaluate(`(() => { const b = [...document.querySelectorAll('.plan2d [role=dialog] button[data-port-status]')].find((x) => x.innerText.split("\\n")[0].trim().startsWith(${JSON.stringify(label)}) && !x.disabled); if (!b) return false; b.click(); return true; })()`);
  const clickButton = (pattern, scope = "button") => evaluate(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(scope)})].find((x) => new RegExp(${JSON.stringify(pattern)}).test(x.textContent.trim()) && !x.disabled); if (!b) return false; b.click(); return true; })()`);
  const press = (k, code, keyCode, modifiers = 0) => key(k, code, modifiers, keyCode);
  const sourceAt = (id) => plan.sources.find((s) => s.id === id);
  const hover = (x, z, modifiers = 0) => mouse("mouseMoved", x, z, modifiers);

  // 0. before: the Select tool, the footer Cursor pressed
  check("footer Cursor shown and pressed with Select", (await footerCursor()) === "true");
  await shot("1-select-tool.png");

  // 1. C: the Cable tool, no dialog in the way; ports coloured by state
  await press("c", "KeyC", 67);
  check("C turns the Cable tool on", /Route/.test(await toolbar()), await toolbar());
  check("no part window opens for the Cable tool", !(await evaluate(`!!document.querySelector('[role=dialog][aria-label*="part" i]')`)));
  check("footer Cursor not pressed while drawing", (await footerCursor()) === "false");
  const before = await ports();
  check("free ports green, used ports grey", before.compatible > 5 && before.occupied >= 4, JSON.stringify(before));

  // 2. one click on an antenna: its only port starts the cable
  const f1 = sourceAt("f1a");
  await click(f1.x, f1.z);
  check("antenna with one port starts at once", /From F1A/.test(await toolbar()), await toolbar());
  // live preview to the splitter, with the chip
  const sp4 = sourceAt("sp4");
  for (let i = 1; i <= 5; i++) await hover(f1.x + ((sp4.x - f1.x) * i) / 6, f1.z + ((sp4.z - 1 - f1.z) * i) / 6);
  check("live preview drawn", await evaluate(`(document.querySelector('[data-cable-preview] polyline')?.getAttribute("points") || "").split(" ").length >= 2`));
  const chip = await evaluate(`document.querySelector("[data-cable-chip]")?.innerText || ""`);
  check("chip: start, length, cable type, routing mode", /From F1A/.test(chip) && /m/.test(chip) && /Auto/.test(chip) && /Manual/.test(chip), chip.replace(/\n/g, " / "));
  await hover(sp4.x, sp4.z);
  await sleep(200);
  const startPorts = await ports();
  check("the cable's start port shown, outputs only compatible from an input", startPorts.start === 1 && startPorts.incompatible >= 1, JSON.stringify(startPorts));
  await shot("2-live-preview.png");
  // 3. several possible ports: the picker beside it
  await click(sp4.x, sp4.z);
  const picker = await pickerButtons();
  check("splitter opens the port picker (4 free outputs)", picker.filter((b) => b.status === "compatible").length === 4, JSON.stringify(picker));
  check("its input is shown but not offered", picker.some((b) => /^In/.test(b.text) && b.disabled));
  await shot("3-port-picker.png");
  check("Out 1 chosen", await pickPort("Out 1"));
  const first = await savedWhen((p) => cableTo(p, "f1a"));
  check("cable saved SP-04 Out 1 → F1A Ant (output → input)", first && cableTo(first, "f1a").from === "sp4" && cableTo(first, "f1a").port === "out1" && cableTo(first, "f1a").toPort === "ant");
  check("tool stays on, draft cleared", /Click a part, antenna or port/.test(await toolbar()) && (await footerCursor()) === "false");

  // 4. continuous: the next output suggested; orthogonal route
  check("next splitter output suggested", /Next: SP-04 Out 2/.test(await toolbar()), await toolbar());
  check("Orthogonal chosen", await clickButton("^Orthogonal$", '.das-toolbar [role=radio]'));
  check("Next: SP-04 Out 2 starts the next cable", await clickButton("^Next: SP-04 Out 2$"));
  const f2 = sourceAt("f2a");
  await hover(f2.x + 2, f2.z - 2);
  await sleep(150);
  const ortho = await evaluate(`document.querySelector('[data-cable-preview] polyline')?.getAttribute("points") || ""`);
  check("orthogonal preview turns at 90°", ortho.split(" ").length >= 3, ortho);
  await click(f2.x, f2.z);
  const second = await savedWhen((p) => cableTo(p, "f2a"));
  const c2 = second && cableTo(second, "f2a");
  const route2 = c2 && [sp4, ...(c2.points || []), f2];
  check("orthogonal cable saved with its corner", c2?.routeMode === "orthogonal" && c2.port === "out2" && (c2.points || []).length >= 1, JSON.stringify(c2?.points));
  check("every run horizontal or vertical", route2 && route2.slice(1).every((p, i) => Math.abs(p.x - route2[i].x) < 1e-6 || Math.abs(p.z - route2[i].z) < 1e-6));
  await shot("4-orthogonal-cable.png");

  // 5. manual bends, Backspace removes the last one (not the selection)
  check("Manual chosen", await clickButton("^Manual$", '.das-toolbar [role=radio]'));
  check("Next: SP-04 Out 3", await clickButton("^Next: SP-04 Out 3$"));
  await click(13, 13);
  await click(14, 15);
  check("two bends", /2 so far/.test(await toolbar()), await toolbar());
  await press("Backspace", "Backspace", 8);
  check("Backspace removed the last bend", /1 so far/.test(await toolbar()), await toolbar());
  const f3 = sourceAt("f3a");
  await click(f3.x, f3.z);
  const third = await savedWhen((p) => cableTo(p, "f3a"));
  check("manual cable saved with its one bend", cableTo(third, "f3a")?.points?.length === 1 && cableTo(third, "f3a").routeMode === "manual", JSON.stringify(cableTo(third, "f3a")?.points));
  check("Backspace deleted no equipment", third.sources.length === plan.sources.length);

  // 6. an occupied part is refused with the reason
  const spFull = sourceAt("sp");
  await click(spFull.x, spFull.z);
  check("used splitter refused with a reason", /no free compatible port|already used/i.test(await message()), await message());

  // 7. port snapping: from the coupler's tap to F4 by clicking near (not on) its port
  const cp = sourceAt("cp");
  await click(cp.x, cp.z);
  check("coupler opens the picker", (await pickerButtons()).length === 3);
  check("Tap chosen", await pickPort("Tap"));
  const f4 = sourceAt("f4a");
  // F4's input connector sits left of the symbol; hover a few pixels beside it
  const near = await evaluate(`(() => { const g = document.querySelector('[data-source-id="f4a"] [data-port-status="compatible"] rect:last-of-type') || document.querySelector('[data-source-id="f4a"] [data-port-status="compatible"] rect'); const b = g.getBoundingClientRect(); return { x: b.x + b.width / 2 - 14, y: b.y + b.height / 2 + 6 }; })()`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: near.x, y: near.y, button: "none" });
  await sleep(200);
  const ringed = await evaluate(`!!document.querySelector('[data-source-id="f4a"] [data-port-status="compatible"] rect[fill="none"]')`);
  check("pointer beside the port: the port is ringed (snapped)", ringed);
  const chipNear = await evaluate(`document.querySelector("[data-cable-chip]")?.innerText || ""`);
  check("chip names the target port", /F4A Ant: click to connect/.test(chipNear), chipNear.replace(/\n/g, " / "));
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: near.x, y: near.y, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: near.x, y: near.y, button: "left", buttons: 0, clickCount: 1 });
  const fourth = await savedWhen((p) => cableTo(p, "f4a"));
  check("click beside the port connected it (CP-01 Tap → F4A)", cableTo(fourth, "f4a")?.from === "cp" && cableTo(fourth, "f4a").port === "tap");

  // 8. cancelling: right-click, Escape, the footer Cursor
  const count = cablesOf(fourth).length;
  const bts = sourceAt("btsC");
  await click(bts.x, bts.z);
  check("BTS with a radio unit opens the picker with its ports", (await pickerButtons()).filter((b) => b.status === "compatible").length === 2, JSON.stringify(await pickerButtons()));
  check("RU-C P1 chosen", await pickPort("RU-C P1"));
  await click(6, 12);
  await mouse("mousePressed", 8, 12, 0, "right");
  await mouse("mouseReleased", 8, 12, 0, "right");
  await sleep(250);
  check("right-click cancelled the route", /Click a part, antenna or port/.test(await toolbar()), await toolbar());
  await click(bts.x, bts.z);
  await pickPort("RU-C P1");
  await press("Escape", "Escape", 27);
  check("Escape cancelled the route", /Click a part, antenna or port/.test(await toolbar()));
  await click(bts.x, bts.z);
  await pickPort("RU-C P1");
  await click(6, 12);
  await shot("5-drawing-then-cursor.png");
  check("footer Cursor clicked", await evaluate(`(() => { const b = document.querySelector('footer.statusbar button[aria-label="Select / Cursor"]'); b.click(); return true; })()`));
  await sleep(300);
  check("Cursor: Select tool, draft gone, no preview", (await footerCursor()) === "true" && !(await evaluate(`!!document.querySelector("[data-cable-preview]")`)) && !(await evaluate(`!!document.querySelector(".das-toolbar")`)));
  check("ribbon Select shows the same tool", await evaluate(`document.querySelector('.ribbon-panel button[title^="Select / Cursor"]')?.getAttribute("aria-pressed") === "true"`));
  await sleep(1500);
  check("completed cables kept, nothing half-drawn saved", cablesOf(await saved()).length === count);
  await shot("6-after-cursor.png");

  // 9. Cursor during wall drawing
  check("Draw tab", await clickText("Draw"));
  check("Wall tool", await clickButton("^Wall$", ".ribbon-big"));
  await click(20, 1);
  await hover(24, 1);
  check("a wall is being drawn", await evaluate(`/Click the next corner/.test(document.querySelector(".plan-canvas-actions")?.innerText || "")`));
  await press("v", "KeyV", 86);
  check("V: back to Select, the wall chain ended", (await footerCursor()) === "true" && !(await evaluate(`!!document.querySelector(".plan-canvas-actions")`)));
  const walls = (await saved()).interiorWalls.length;
  check("no half wall saved", walls === 1, `${walls}`);

  // 10. across floors: BTS-C P2 on First to B1 on Ground, with a shaft point
  await press("c", "KeyC", 67);
  await click(bts.x, bts.z);
  await pickPort("RU-C P2");
  // the shaft position (beside the risers): a bend on First, then on Ground
  await click(32, 14);
  check("Ground floor tab", await clickButton(" Ground$", "button.floor-tab"));
  await sleep(500);
  check("the start floor is shown on another floor", /\(First\)/.test(await toolbar()), await toolbar());
  await click(32, 14);
  const b1 = sourceAt("b1");
  await click(b1.x, b1.z);
  const cross = await savedWhen((p) => cableTo(p, "b1"));
  const cc = cableTo(cross, "b1");
  check("cross-floor cable saved with the route between floors", cc?.from === "btsC" && cc.fromUnitId === "ruC" && cc.points?.some((p) => p.floorId === "f1") && cc.points?.some((p) => p.floorId === "f0"), JSON.stringify(cc?.points));
  check("auto cable type between floors is the riser feeder", cc?.cableId === "7/8");
  await shot("7-cross-floor.png");

  // 11. editing a drawn route: move the orthogonal run, undo
  await press("v", "KeyV", 86);
  check("First floor tab", await clickButton(" First$", "button.floor-tab"));
  await sleep(500);
  const p2 = await saved();
  const c2now = cableTo(p2, "f2a");
  const mid = { x: (sp4.x + c2now.points[0].x) / 2, z: (sp4.z + c2now.points[0].z) / 2 };
  await click(mid.x, mid.z);
  check("clicking a cable selects it (inspector: route)", await waitFor(`/Reset route/.test(document.body.innerText)`, 4000));
  const handle = await evaluate(`(() => { const h = document.querySelector("g.cable-segment rect"); if (!h) return null; const b = h.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  check("orthogonal run has a move handle", Boolean(handle));
  if (handle) await drag(handle, { x: handle.x, y: handle.y + 40 });
  const edited = await savedWhen((p) => JSON.stringify(cableTo(p, "f2a")?.points) !== JSON.stringify(c2now.points));
  const ce = cableTo(edited, "f2a");
  check("route edited: same cable, ports and type", ce && ce.id === c2now.id && ce.port === c2now.port && ce.toPort === c2now.toPort && ce.cableId === c2now.cableId);
  await shot("8-route-edited.png");
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", modifiers: 2, windowsVirtualKeyCode: 90 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", modifiers: 2, windowsVirtualKeyCode: 90 });
  check("Ctrl+Z restores the route", Boolean(await savedWhen((p) => JSON.stringify(cableTo(p, "f2a")?.points) === JSON.stringify(c2now.points))));

  // 12. the Design Plan shows every cable once; its own Cursor leaves Connect
  const finalPlan = await saved();
  check("Design plan tab", await evaluate(`(() => { const b = document.querySelector("button.floor-tab-plan"); if (!b) return false; b.click(); return true; })()`));
  check("schematic renders", await waitFor(`document.querySelectorAll(".das-schematic g.das-edge").length > 0`));
  const edges = await evaluate(`document.querySelectorAll(".das-schematic g.das-edge").length`);
  check("every physical cable drawn once on the Design Plan", edges === cablesOf(finalPlan).length, `${edges} edges, ${cablesOf(finalPlan).length} cables (${startCables} at start)`);
  check("Connect on", await clickButton("Connect"));
  check("Design Plan Cursor not pressed while connecting", await evaluate(`document.querySelector('.das-schematic button[aria-label="Select / Cursor"]')?.getAttribute("aria-pressed") === "false"`));
  await press("v", "KeyV", 86);
  check("V leaves Connect on the Design Plan", await evaluate(`document.querySelector('.das-schematic button[aria-label="Select / Cursor"]')?.getAttribute("aria-pressed") === "true"`));
  await shot("9-design-plan.png");

  const pageErrors = errors.filter((e) => !/favicon|DevTools/.test(e));
  check("no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" / "));
} catch (error) {
  check("run", false, error.stack || String(error));
} finally {
  writeFileSync(join(OUT, "browser-results.json"), JSON.stringify(results, null, 2));
  await cleanup();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
