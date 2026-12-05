// Browser test of "Move floor contents": a copy of a real cellular project (a drawing,
// rooms, walls, antennas, splitters and a radio unit on Level 1; Level 2 empty) is
// opened, Level 1's tab is right-clicked, everything is moved to Level 2, the saved
// plan is checked, Undo puts it back, and the drawing alone is moved on its own. The
// project is a temporary copy (the original is only read) and is deleted afterwards.
//   SOURCE="testagain2" node scripts/e2e-move-floor.mjs [outDir]
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { floorContents } from "../src/utils/moveFloorContents.js";

const OUT = process.argv[2] || "worker/out/move-floor";
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || "http://127.0.0.1:5173";
const API = process.env.API || "http://127.0.0.1:3001/api";
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9343;
const profile = join(tmpdir(), `move-floor-test-${process.pid}`);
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
const r = await (await fetch(`${API}/projects`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Move floor test (temporary)", plan: { ...original, selectedFloorId: original.floors[0].id } }) })).json();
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
const [L1, L2] = [original.floors[0], original.floors[1]];
const before1 = floorContents(original, L1.id);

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

  await send("Page.navigate", { url: `${APP}/projects/${projectId}/design` });
  check("project opens with floor tabs", await waitFor(`document.querySelectorAll('.floor-tab[role="tab"]').length >= 3`, 30000));
  const tabs = await evaluate(`[...document.querySelectorAll('.floor-tab[role="tab"]')].map((b) => b.textContent.trim()).filter((t) => !/Design plan/.test(t))`);
  check("floor tabs in building order", J(tabs.map((t) => t.replace(/^\W+/, ""))) === J([...original.floors].sort((a, b) => a.elevation - b.elevation).map((f) => f.name)), tabs.join(","));
  // right-click Level 1
  await evaluate(`(() => { const b = [...document.querySelectorAll('.floor-tab[role="tab"]')].find((x) => x.textContent.trim().endsWith(${J(L1.name)})); b.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); })()`);
  check("right-click opens Move floor contents", await waitFor(`!!document.querySelector('[aria-label="Move floor contents"]')`));
  check("empty Level 2 suggested", (await evaluate(`document.querySelector('[aria-label="Move to floor"]').value`)) === L2.id);
  const summary = await evaluate(`document.querySelector("[data-move-summary]")?.textContent || ""`);
  check("says what moves", new RegExp(`Moves ${before1.building} building objects, the floor picture, ${before1.equipment} equipment items from ${L1.name} to ${L2.name}`).test(summary), summary);
  await shot("01-dialog.png");
  await clickSel("[data-move-submit]");
  const moved = await savedWhen((p) => floorContents(p, L2.id).building === before1.building);
  check("saved: everything is on Level 2, Level 1 empty", moved && J(floorContents(moved, L2.id)) === J(before1) && J(floorContents(moved, L1.id)) === J({ building: 0, picture: 0, equipment: 0 }), moved && J(floorContents(moved, L2.id)));
  check("floor names and elevations unchanged", moved && J(moved.floors) === J(original.floors));
  check("cables kept", moved && moved.cellular.cables.length === original.cellular.cables.length);
  check("editor shows Level 2", moved?.selectedFloorId === L2.id && (await waitFor(`document.querySelector('.floor-tab.active')?.textContent.trim().endsWith(${J(L2.name)})`)));
  await sleep(800);
  await shot("02-moved.png");
  await clickButton("^Undo$");
  const undone = await savedWhen((p) => floorContents(p, L1.id).building === before1.building);
  check("one Undo puts it back", undone && J(floorContents(undone, L1.id)) === J(before1) && J(floorContents(undone, L2.id)) === J({ building: 0, picture: 0, equipment: 0 }));
  // the drawing alone, from the floor panel button
  check("floor panel offers the move", await waitFor(`!!document.querySelector("[data-move-floor-open]")`));
  await clickSel("[data-move-floor-open]");
  await waitFor(`!!document.querySelector('[aria-label="Move floor contents"]')`);
  await evaluate(`(() => { const c = [...document.querySelectorAll('[aria-label="Move floor contents"] .add-floor-check')].find((l) => /Antennas/.test(l.textContent)).querySelector("input"); c.click(); })()`);
  await sleep(300);
  await clickSel("[data-move-submit]");
  const drawingOnly = await savedWhen((p) => floorContents(p, L2.id).building === before1.building);
  check("drawing moved, equipment stayed", drawingOnly && floorContents(drawingOnly, L2.id).picture === 1 && floorContents(drawingOnly, L2.id).equipment === 0 && floorContents(drawingOnly, L1.id).equipment === before1.equipment,
    drawingOnly && `${J(floorContents(drawingOnly, L1.id))} / ${J(floorContents(drawingOnly, L2.id))}`);
  await sleep(800);
  await shot("03-drawing-only.png");
  const orig = (await (await fetch(`${API}/projects/${found.id}`)).json()).plan;
  check("the original project is unchanged", J(orig) === J(original));
  check("no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" / "));
} catch (error) {
  check("run", false, error.stack || String(error));
} finally {
  await cleanup();
  const passed = results.filter((r) => r.ok).length;
  writeFileSync(join(OUT, "e2e-results.json"), JSON.stringify({ passed, total: results.length, results }, null, 2));
  console.log(`
${passed}/${results.length} checks passed`);
  process.exit(passed === results.length ? 0 : 1);
}
