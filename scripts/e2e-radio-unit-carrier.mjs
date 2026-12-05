// Browser test: a radio unit links itself to its carrier. A copy of a real project is
// put back to how it was before any carrier existed (no Network & RF carrier, RU1
// "Documented only", explicit power with nothing typed). Opening it must show the
// Airtel n77 carrier in Network & RF, RU1 linked to it at its 43 dBm, and
// "Documented only" chosen by hand must stay. The copy is deleted afterwards.
//   SOURCE="testagain2" node scripts/e2e-radio-unit-carrier.mjs [outDir]
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const OUT = process.argv[2] || "worker/out/radio-unit-carrier";
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || "http://127.0.0.1:5173";
const API = process.env.API || "http://127.0.0.1:3001/api";
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9347;
const profile = join(tmpdir(), `ru-carrier-test-${process.pid}`);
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
// back to the state before any carrier: nothing in Network & RF, RU1 documented only
const bts = original.sources.find((s) => (s.radioUnits || []).length);
const unit = bts.radioUnits[0];
const before = {
  ...original,
  cellular: { ...original.cellular, carriers: [] },
  sources: original.sources.map((s) => (s.id !== bts.id ? s : { ...s, radioUnits: s.radioUnits.map((u, i) => (i ? u : {
    ...u, carrierAssignments: (u.carrierAssignments || []).map((a) => ({ ...a, carrierId: null })), powerAllocation: { policy: "explicit", shares: {} } })) })),
};
const createdIds = [];
const r = await (await fetch(`${API}/projects`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Radio unit carrier test (temporary)", plan: before }) })).json();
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
const ruOf = (p) => p.sources.find((s) => s.id === bts.id).radioUnits[0];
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

  // Network & RF: the carrier is there without adding it
  await send("Page.navigate", { url: `${APP}/projects/${projectId}/network` });
  check("Network & RF lists the carrier made from RU1", await waitFor(`document.body.innerText.includes(${J(`${unit.operator} ${unit.band}`)})`, 30000));
  await shot("01-network.png");
  // the BTS settings: RU1 linked, power from its rating
  await send("Page.navigate", { url: `${APP}/projects/${projectId}/design` });
  await waitFor(`document.querySelectorAll('.floor-tab[role="tab"]').length >= 3`, 30000);
  await clickButton("Design plan", ".floor-tab");
  await waitFor(`!!document.querySelector('[aria-label="DAS schematic"]')`);
  await evaluate(`(() => { const g = [...document.querySelectorAll(".das-node")].find((n) => n.querySelector("title")?.textContent.startsWith(${J(bts.name)})); g.dispatchEvent(new MouseEvent("click", { bubbles: true })); })()`);
  await sleep(400);
  await clickButton("^Settings$", ".das-schematic-inspector button");
  await waitFor(`[...document.querySelectorAll("button[aria-expanded]")].some((b) => b.title.includes(${J(unit.name)}))`);
  await evaluate(`(() => { const b = [...document.querySelectorAll("button[aria-expanded]")].find((x) => x.title.includes(${J(unit.name)})); if (b.getAttribute("aria-expanded") !== "true") b.click(); })()`);
  check("RU1 shows the carrier made from it", await waitFor(`!!document.querySelector("[data-carrier-from-unit]")`));
  const panel = await evaluate(`document.querySelector('[aria-label=${J(`Carriers of ${unit.name}`)}]')?.closest("div")?.parentElement?.innerText || ""`);
  check("no 'documented only' warning", !/not linked to a Network & RF carrier/.test(panel), panel.slice(0, 200));
  check("power: 43 dBm allocated, nothing left unevaluated", /43\.0/.test(panel) && !/Not evaluated/.test(panel), (panel.match(/[0-9.]+ W of [0-9.]+ W allocated[^\n]*/) || [""])[0]);
  check("no second BTS-wide output power field", !(await evaluate(`[...document.querySelectorAll("label")].some((l) => l.textContent.trim().startsWith("Output power (") && l.textContent.includes("), dBm"))`)));
  await shot("02-bts-linked.png");
  const linked = await savedWhen((p) => ruOf(p).carrierAssignments[0].carrierId && p.cellular.carriers.length === 1);
  check("saved: one carrier, RU1 linked, equal split", linked && linked.cellular.carriers[0].source === "radio-unit" && ruOf(linked).powerAllocation.policy === "equal",
    linked && JSON.stringify({ carrier: linked.cellular.carriers[0].name, policy: ruOf(linked).powerAllocation.policy }));
  // choosing "Documented only" by hand stays, also after another edit
  await setField("Carrier", "");
  const documented = await savedWhen((p) => ruOf(p).carrierAssignments[0].documentedOnly === true);
  check("Documented only chosen by hand is saved", documented && ruOf(documented).carrierAssignments[0].carrierId === null);
  check("the unused carrier made from RU1 is removed", documented && documented.cellular.carriers.length === 0);
  await evaluate(`(() => { const l = [...document.querySelectorAll("label")].find((x) => x.textContent.trim().startsWith("Radio unit name")); const el = l.querySelector("input"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ${J(unit.name + "x")}); el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const renamed = await savedWhen((p) => ruOf(p).name === unit.name + "x");
  check("after another edit it is still documented only", renamed && ruOf(renamed).carrierAssignments[0].carrierId === null && renamed.cellular.carriers.length === 0);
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
