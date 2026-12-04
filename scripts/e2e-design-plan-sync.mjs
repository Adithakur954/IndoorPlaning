// Browser test of the Design Plan ↔ Floor Plan synchronization: headless Chrome
// over the DevTools protocol (no extra dependency) against the running app
// (APP, default the dev server http://127.0.0.1:5173) and the local API (:3001,
// cellular licence active). Creates a temporary multi-floor cellular project
// "Design plan sync test (temporary)", drags parts inside and between floor
// bands, changes a floor in the properties, hides / shows, undoes, checks the
// saved project through the API, takes screenshots and deletes the project.
//   node scripts/e2e-design-plan-sync.mjs [outDir]
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { multiOperator } from "../test/helpers/rfPlans.js";

const OUT = process.argv[2] || "worker/out/design-floor-sync";
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || "http://127.0.0.1:5173";
const API = "http://127.0.0.1:3001/api";
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9338;
const profile = process.env.CHROME_PROFILE || join(tmpdir(), `design-sync-test-${process.pid}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

// ---- a temporary project: 3 floors, 2 BTS with radio units, combiner, risers, splitter, antennas
const base = multiOperator();
const plan = {
  ...base,
  workspace: "cellular",
  selectedFloorId: "f1",
  floors: [...base.floors, { id: "f2", name: "Second", elevation: 8 }],
  rooms: [...base.rooms, { id: "r2", floorId: "f2", name: "Open office", shape: "rectangle", x: 0, z: 0, width: 40, depth: 20, height: 3.5, material: "concrete" }],
};
delete plan.designPlan; // a project as saved before: every item must show without import
const created = await (
  await fetch(`${API}/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Design plan sync test (temporary)", plan }),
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
const sourceOf = (p, id) => p?.sources?.find((s) => s.id === id);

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
  const nodeRect = (name) => evaluate(`(() => { const g = [...document.querySelectorAll(".das-schematic g.das-node")].find((n) => n.querySelector("title")?.textContent.startsWith(${JSON.stringify(name)}));
    if (!g) return null; const b = g.querySelector("rect.das-node-box").getBoundingClientRect(); return { x: b.x + 30, y: b.y + 14, top: b.y, h: b.height }; })()`);
  const bandRect = (name) => evaluate(`(() => { const t = [...document.querySelectorAll(".das-schematic text.das-band-name")].find((x) => x.textContent === ${JSON.stringify(name)});
    if (!t) return null; const b = t.parentNode.querySelector("rect").getBoundingClientRect(); return { top: b.y, bottom: b.y + b.height }; })()`);
  const input = (type, x, y) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  const drag = async (from, to, during) => {
    await input("mouseMoved", from.x, from.y);
    await input("mousePressed", from.x, from.y);
    const steps = 12;
    for (let i = 1; i <= steps; i++) {
      await input("mouseMoved", from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
      await sleep(25);
    }
    if (during) await during();
    await input("mouseReleased", to.x, to.y);
    await sleep(500);
  };
  const inBand = async (node, band) => {
    const n = await nodeRect(node);
    const b = await bandRect(band);
    return Boolean(n && b && n.top + n.h / 2 >= b.top && n.top + n.h / 2 < b.bottom);
  };

  // 1. the Design plan shows everything without import
  check("Design plan tab opens", await clickText("✎ Design plan") || (await evaluate(`(() => { const b = [...document.querySelectorAll("button.floor-tab-plan")][0]; if (!b) return false; b.click(); return true; })()`)));
  check("schematic renders", await waitFor(`document.querySelectorAll(".das-schematic g.das-node").length > 0`));
  await sleep(500);
  const nodes = await evaluate(`document.querySelectorAll(".das-schematic g.das-node").length`);
  const edges = await evaluate(`document.querySelectorAll(".das-schematic g.das-edge").length`);
  check("every DAS item shown automatically", nodes === 10, `${nodes} nodes`);
  check("every cable shown automatically", edges === plan.cellular.cables.length, `${edges} cables`);
  check("no Import button any more", !(await evaluate(`document.body.innerText.includes("⇩ Import")`)));
  await shot("1-all-equipment.png");

  // 2. same-floor drag: schematic place only
  const sp0 = await nodeRect("SP-01");
  await drag(sp0, { x: sp0.x + 260, y: sp0.y + 4 });
  check("same-floor drag keeps the node in its band", await inBand("SP-01", "First"));
  const afterSame = await savedWhen((p) => p.designPlan?.pos?.sp);
  check("same-floor drag saved as a floor-relative place", afterSame?.designPlan?.pos?.sp?.floorId === "f1", JSON.stringify(afterSame?.designPlan?.pos?.sp));
  check("same-floor drag changed no equipment", JSON.stringify(sourceOf(afterSame, "sp")) === JSON.stringify(sourceOf(plan, "sp")));

  // 3. cross-floor drag: First -> Second, with the destination shown while dragging
  const sp1 = await nodeRect("SP-01");
  const second = await bandRect("Second");
  let during = "";
  await drag(sp1, { x: sp1.x, y: second.top + 40 }, async () => {
    during = await evaluate(`[...document.querySelectorAll(".das-schematic [role=status]")].map((x) => x.textContent).join(" | ")`);
    await shot("2-dragging-to-second-floor.png");
  });
  check("destination floor named while dragging", /Drop to move SP-01 from First to Second/.test(during), during);
  const moved = await savedWhen((p) => sourceOf(p, "sp")?.floorId === "f2");
  check("drop on another band changes the saved floorId", Boolean(moved));
  check("same id, model and position kept", moved && sourceOf(moved, "sp").partId === sourceOf(plan, "sp").partId && sourceOf(moved, "sp").x === sourceOf(plan, "sp").x);
  check("cables kept with their ports", moved && JSON.stringify(moved.cellular.cables) === JSON.stringify(plan.cellular.cables));
  check("node now drawn in the Second band", await inBand("SP-01", "Second"));
  await shot("3-moved-to-second-floor.png");

  // 4. undo puts it back (one step)
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", modifiers: 2, windowsVirtualKeyCode: 90 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", modifiers: 2, windowsVirtualKeyCode: 90 });
  const undone = await savedWhen((p) => sourceOf(p, "sp")?.floorId === "f1");
  check("undo restores the floor in one step", Boolean(undone));
  check("undo redraws it on First", await waitFor(`(() => true)()`) && (await inBand("SP-01", "First")));

  // 5. the floor field in the properties uses the same move
  const sp2 = await nodeRect("SP-01");
  await input("mouseMoved", sp2.x, sp2.y);
  await input("mousePressed", sp2.x, sp2.y);
  await input("mouseReleased", sp2.x, sp2.y);
  await sleep(400);
  const set = await evaluate(`(() => { const l = [...document.querySelectorAll(".das-schematic-inspector label")].find((x) => /^Floor/.test(x.textContent.trim()));
    const s = l?.querySelector("select"); if (!s) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set; setter.call(s, "f0"); s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
  check("floor field found in the properties", set);
  check("property change saved", Boolean(await savedWhen((p) => sourceOf(p, "sp")?.floorId === "f0")));
  check("node follows to the Ground band", await waitFor(`true`) && (await inBand("SP-01", "Ground")));
  await shot("4-floor-from-properties.png");

  // 6. hide vs show all (presentation only)
  check("hide button", await clickText("Hide from Design Plan"));
  const hiddenNodes = await evaluate(`document.querySelectorAll(".das-schematic g.das-node").length`);
  check("hidden node not drawn", hiddenNodes === 9, `${hiddenNodes}`);
  const hiddenSaved = await savedWhen((p) => (p.designPlan?.hidden || []).includes("sp"));
  check("hidden part stays in the project", Boolean(sourceOf(hiddenSaved, "sp")));
  check("Show all", await clickText("Show all"));
  check("shown again", (await evaluate(`document.querySelectorAll(".das-schematic g.das-node").length`)) === 10);
  await shot("5-show-all.png");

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
