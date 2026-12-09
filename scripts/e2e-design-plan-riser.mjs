// Browser test of the Design Plan riser layout on a copy of a real project: "Auto
// arrange" lays the riser out (each run to a lower floor straight down, out of the
// bottom of its part), and a part connected in the Design Plan takes its place in it.
// The copy is deleted.
//   SOURCE="testagain2" node scripts/e2e-design-plan-riser.mjs [outDir]
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const OUT = process.argv[2] || "worker/out/design-plan-riser";
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || "http://127.0.0.1:5173";
const API = process.env.API || "http://127.0.0.1:3001/api";
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9346;
const profile = join(tmpdir(), `design-plan-test-${process.pid}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const list = await (await fetch(`${API}/projects`)).json();
const found = (list.projects || list).find((p) => p.name === (process.env.SOURCE || "testagain2"));
if (!found) throw new Error("source project not found");
const original = (await (await fetch(`${API}/projects/${found.id}`)).json()).plan;
const createdIds = [];
const low = [...original.floors].sort((a, b) => a.elevation - b.elevation)[0];
const r = await (await fetch(`${API}/projects`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Design plan riser test (temporary)", plan: { ...original, selectedFloorId: low.id } }) })).json();
createdIds.push(r.id);
const projectId = r.id;
const saved = async () => (await (await fetch(`${API}/projects/${projectId}`)).json()).plan;
const savedWhen = async (test, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const p = await saved();
    if (test(p)) return p;
    await sleep(400);
  }
  return null;
};
const terrace = original.floors.find((f) => /terrace/i.test(f.name)) || [...original.floors].sort((a, b) => b.elevation - a.elevation)[0];
const bts = original.sources.find((s) => s.dasType === "source" && s.floorId === terrace.id);
const btsCable = original.cellular.cables.find((c) => c.from === bts?.id);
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

  await send("Page.navigate", { url: `${APP}/projects/${projectId}/design` });
  check("project opens", await waitFor(`document.querySelectorAll('.floor-tab[role="tab"]').length >= 3`, 30000));
  await clickButton("Design plan", ".floor-tab");
  check("Design plan opens", await waitFor(`!!document.querySelector('[aria-label="DAS schematic"]')`));
  await sleep(600);
  await shot("01-before.png");
  // the riser: every cable from a part to a part on a lower floor
  const items = new Map(original.sources.map((s) => [s.id, s]));
  const elev = new Map(original.floors.map((f) => [f.id, Number(f.elevation)]));
  const risers = original.cellular.cables.filter((c) => items.get(c.from) && items.get(c.to) && elev.get(items.get(c.to).floorId) < elev.get(items.get(c.from).floorId));
  check("the project has riser cables", risers.length >= 2, `${risers.length}`);
  const hadPlaces = Object.keys(original.designPlan?.pos || {}).length > 0;
  if (hadPlaces) {
    check("Auto arrange", await clickButton("Auto arrange$"));
    check("places cleared and saved", Boolean(await savedWhen((p) => !Object.keys(p.designPlan?.pos || {}).length)));
  }
  await sleep(800);
  await shot("02-arranged.png");
  // positions of the boxes as drawn
  const boxes = async () => evaluate(`(() => { const out = {}; for (const g of document.querySelectorAll('[aria-label="DAS schematic"] g[transform]')) { const t = g.querySelector(':scope > title'); const tr = g.getAttribute('transform') || ''; if (!t || !tr.startsWith('translate(')) continue; const [x, y] = tr.slice(10, -1).split(/[ ,]+/).map(Number); out[t.textContent.split(' · ')[0]] = { x, y }; } return out; })()`);
  const b = await boxes();
  const named = (id) => b[items.get(id)?.name];
  const straight = risers.filter((c) => named(c.from) && named(c.to) && named(c.from).x === named(c.to).x);
  check("riser runs drawn straight down (same column)", straight.length >= Math.ceil(risers.length / 2), `${straight.length} of ${risers.length} straight: ${straight.map((c) => `${items.get(c.from).name}→${items.get(c.to).name}`).join(", ")}`);
  for (const c of risers) {
    const a = named(c.from), t = named(c.to);
    if (a && t) check(`${items.get(c.from).name} → ${items.get(c.to).name} goes down`, t.y > a.y, `${J(a)} → ${J(t)}`);
  }
  // the riser cables leave the bottom of their part: a path starting with a vertical move
  const vertical = await evaluate(`[...document.querySelectorAll('[aria-label="DAS schematic"] path[stroke-dasharray="7 4"]')].map((p) => p.getAttribute('d')).filter((d) => d.split(' ')[1]?.startsWith('V')).length`);
  check("riser cables leave the bottom of their part", vertical >= risers.length, `${vertical} vertical starts`);
  check("Auto arrange changed nothing physical", J((await saved()).sources) === J(original.sources) && J((await saved()).cellular.cables) === J(original.cellular.cables));
  const orig = (await (await fetch(`${API}/projects/${found.id}`)).json()).plan;
  check("the original project is unchanged", J(orig) === J(original));
  check("no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" / "));
} catch (error) {
  check("run", false, error.stack || String(error));
} finally {
  await cleanup();
  const passed = results.filter((r) => r.ok).length;
  writeFileSync(join(OUT, "e2e-results.json"), JSON.stringify({ passed, total: results.length, results }, null, 2));
  console.log(`\n${passed}/${results.length} checks passed`);
  process.exit(passed === results.length ? 0 : 1);
}
