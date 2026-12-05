// Browser test of the Design Plan on a copy of a real project (BTS1 and a combiner on
// the terrace): a click on the terrace band makes it the floor the next part is added
// to and where it is drawn; selecting a part makes its floor the add floor; a cable's
// installed length is typed in the Design Plan cable panel. The copy is deleted.
//   SOURCE="testagain2" node scripts/e2e-design-plan-add.mjs [outDir]
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const OUT = process.argv[2] || "worker/out/design-plan-add";
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || "http://127.0.0.1:5173";
const API = process.env.API || "http://127.0.0.1:3001/api";
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9345;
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
const r = await (await fetch(`${API}/projects`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Design plan test (temporary)", plan: { ...original, selectedFloorId: low.id } }) })).json();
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
  check("add floor starts on the floor last opened", (await evaluate(`document.querySelector('[aria-label="Add to floor"]').value`)) === low.id);
  // click an empty spot in the terrace band
  const spot = await evaluate(`(() => { const r = document.querySelector('[data-band=${J(terrace.id)}]'); r.scrollIntoView({ block: "center" }); const b = r.getBoundingClientRect(); return { x: b.left + 1000, y: b.top + b.height / 2 }; })()`);
  await sleep(300);
  const spot2 = await evaluate(`(() => { const b = document.querySelector('[data-band=${J(terrace.id)}]').getBoundingClientRect(); return { x: b.left + 1000, y: b.top + b.height / 2 }; })()`);
  await mouseClick(spot2.x, spot2.y);
  check("click on the terrace band chooses the terrace", (await evaluate(`document.querySelector('[aria-label="Add to floor"]').value`)) === terrace.id);
  check("marks where the next part goes", await evaluate(`!!document.querySelector('[data-add-place=${J(terrace.id)}]')`));
  await shot("01-terrace-chosen.png");
  const before = (await saved()).sources.length;
  await clickButton("Combiner$", ".das-schematic-toolbar button");
  const added = await savedWhen((p) => p.sources.length === before + 1);
  const part = added?.sources.at(-1);
  check("the combiner is on the terrace", part?.floorId === terrace.id, part && `${part.name} on ${original.floors.find((f) => f.id === part.floorId)?.name}`);
  const place = added?.designPlan?.pos?.[part?.id];
  check("drawn where the band was clicked", place?.floorId === terrace.id && Math.abs(place.x - (1000 - 80)) < 140, J(place));
  await sleep(500);
  await shot("02-added.png");
  // the "Next part goes here" marker can be removed: right-click, its × or Escape
  const marker = `document.querySelector('[data-add-place=${J(terrace.id)}]')`;
  const markerAt = async () => evaluate(`(() => { const m = ${marker}; if (!m) return null; const b = m.querySelector('rect').getBoundingClientRect(); return { x: b.left + 30, y: b.top + b.height / 2 }; })()`);
  const rePlace = async () => {
    const s = await evaluate(`(() => { const b = document.querySelector('[data-band=${J(terrace.id)}]').getBoundingClientRect(); return { x: b.left + 700, y: b.top + b.height * 0.75 }; })()`);
    await mouseClick(s.x, s.y);
    return waitFor(`!!${marker}`, 3000);
  };
  check("a band click places the marker", await rePlace());
  const m1 = await markerAt();
  if (m1) {
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
      await send("Input.dispatchMouseEvent", { type, x: m1.x, y: m1.y, button: "right", buttons: type === "mouseReleased" ? 0 : 2, clickCount: 1 });
    check("right-click removes the marker", await waitFor(`!${marker}`, 3000));
  }
  check("a band click places it again", await rePlace());
  await shot("03-marker.png");
  const x = await evaluate(`(() => { const b = document.querySelector('[data-add-place-remove] circle').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  await mouseClick(x.x, x.y);
  check("× removes the marker", await waitFor(`!${marker}`, 3000));
  await rePlace();
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  check("Escape removes the marker", await waitFor(`!${marker}`, 3000));
  check("removing the marker adds or deletes nothing", (await saved()).sources.length === before + 1);
  // a selected part's floor becomes the add floor
  if (bts) {
    await setField("Add to floor", low.id);
    await evaluate(`(() => { const g = [...document.querySelectorAll(".das-node")].find((n) => n.querySelector("title")?.textContent.startsWith(${J(bts.name)})); g.dispatchEvent(new MouseEvent("click", { bubbles: true })); })()`);
    await sleep(400);
    check("selecting BTS1 makes the terrace the add floor", (await evaluate(`document.querySelector('[aria-label="Add to floor"]').value`)) === terrace.id);
  }
  // the cable's installed length typed in the Design Plan
  if (btsCable) {
    const clicked = await evaluate(`(() => { const g = [...document.querySelectorAll('[aria-label="DAS schematic"] g')].find((x) => x.querySelector("path") && x.textContent.includes("RU1") ); if (!g) return false; g.dispatchEvent(new MouseEvent("click", { bubbles: true })); return true; })()`);
    check("cable selected", clicked && (await waitFor(`!!document.querySelector("[data-specified-length]")`)));
    const before = await evaluate(`document.querySelector("[data-cable-length]").textContent`);
    await evaluate(`(() => { const el = document.querySelector("[data-specified-length]"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "25"); el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    const withLength = await savedWhen((p) => p.cellular.cables.find((c) => c.id === btsCable.id)?.specifiedLengthM === 25);
    check("specified length saved", Boolean(withLength));
    const after = await evaluate(`document.querySelector("[data-cable-length]").textContent`);
    check("panel shows the typed length", /Length 25\.0 m · specified length/.test(after), `${before} → ${after}`);
    check("the drawing's cable label shows 25.0 m", await evaluate(`[...document.querySelectorAll('[aria-label="DAS schematic"] text')].some((t) => t.textContent.trim() === "25.0 m")`));
    await shot("03-length.png");
  }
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
