// Browser test of connecting a riser in the Design Plan, on a copy of a real project
// (CB1, a 4x4 combiner on the terrace, CP1 a coupler on Level 8): Connect, click CB1,
// choose Out 1, click CP1 (its only input is taken), then on the new cable choose 7/8"
// and type 28 m. The copy is deleted afterwards.
//   SOURCE="testagain2" node scripts/e2e-design-plan-connect.mjs [outDir]
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const OUT = process.argv[2] || "worker/out/design-plan-connect";
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || "http://127.0.0.1:5173";
const API = process.env.API || "http://127.0.0.1:3001/api";
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9349;
const profile = join(tmpdir(), `design-connect-test-${process.pid}`);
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
const cb = original.sources.find((s) => s.name === "CB1");
const cp = original.sources.find((s) => s.name === "CP1");
if (!cb || !cp) throw new Error("CB1 / CP1 not in the project");
const createdIds = [];
// the copy starts without a CB1 → CP1 cable (the test makes it), with CP1 dragged somewhere
const start = {
  ...original,
  cellular: { ...original.cellular, cables: original.cellular.cables.filter((c) => !(c.from === cb.id && c.to === cp.id)) },
  designPlan: { ...(original.designPlan || {}), version: 2, pos: { ...(original.designPlan?.pos || {}), [cp.id]: { floorId: cp.floorId, x: 1100, dy: 40 } } },
};
const r = await (await fetch(`${API}/projects`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Design plan connect test (temporary)", plan: start }) })).json();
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
  const clickNode = (name) => evaluate(`(() => { const g = [...document.querySelectorAll(".das-node")].find((n) => n.querySelector("title")?.textContent.startsWith(${J(name)})); if (!g) return false; g.dispatchEvent(new MouseEvent("click", { bubbles: true })); return true; })()`);
  await send("Page.navigate", { url: `${APP}/projects/${projectId}/design` });
  await waitFor(`document.querySelectorAll('.floor-tab[role="tab"]').length >= 3`, 30000);
  await clickButton("Design plan", ".floor-tab");
  await waitFor(`!!document.querySelector('[aria-label="DAS schematic"]')`);
  await clickNode("CB1");
  await sleep(400);
  const ports = await evaluate(`document.querySelector(".das-schematic-inspector")?.innerText || ""`);
  check("CB1 lists four outputs", ["Out 1", "Out 2", "Out 3", "Out 4"].every((p) => ports.includes(p)), (ports.match(/Out \d/g) || []).join(","));
  await clickButton("Connect$", ".das-schematic-toolbar button");
  await clickNode("CB1");
  check("the port picker asks which port of CB1", await waitFor(`!!document.querySelector('[aria-label="Choose a port"]')`));
  await shot("01-pick-port.png");
  await clickButton("Out 1$", '[aria-label="Choose a port"] button');
  check("toolbar says to click the other end", await waitFor(`/click the other end/.test(document.querySelector(".das-schematic-toolbar").innerText)`));
  await clickNode("CP1");
  const made = await savedWhen((p) => p.cellular.cables.some((c) => c.from === cb.id && c.to === cp.id));
  const cable = made?.cellular.cables.find((c) => c.from === cb.id && c.to === cp.id);
  check("cable CB1 Out 1 → CP1 saved", Boolean(cable), cable && `port ${cable.port}`);
  const boxAt = (name) => evaluate(`(() => { const g = [...document.querySelectorAll(".das-node")].find((n) => n.querySelector("title")?.textContent.startsWith(${J(name)})); const t = g?.getAttribute("transform") || ""; return t.startsWith("translate(") ? t.slice(10, -1).split(/[ ,]+/).map(Number) : null; })()`);
  await sleep(500);
  const [cbBox, cpBox] = [await boxAt("CB1"), await boxAt("CP1")];
  check("CP1 snaps straight under CB1 once connected", cbBox && cpBox && cbBox[0] === cpBox[0] && cpBox[1] > cbBox[1], `${J(cbBox)} / ${J(cpBox)}`);
  check("its dragged place is cleared", !(await saved()).designPlan?.pos?.[cp.id]);
  check("the new cable is selected, with its panel", await waitFor(`!!document.querySelector("[data-specified-length]")`));
  const options = await evaluate(`[...document.querySelectorAll(".das-schematic-inspector select")].map((s) => [...s.options].map((o) => o.textContent)).find((o) => o.some((t) => t.includes("7/8"))) || []`);
  check("cable types offered", options.length > 1, options.join(" | "));
  await evaluate(`(() => { const s = [...document.querySelectorAll(".das-schematic-inspector select")].find((x) => [...x.options].some((o) => o.textContent.includes("7/8"))); const o = [...s.options].find((x) => x.textContent.includes("7/8")); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, o.value); s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await sleep(300);
  await evaluate(`(() => { const el = document.querySelector("[data-specified-length]"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "28"); el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const set = await savedWhen((p) => p.cellular.cables.find((c) => c.id === cable?.id)?.specifiedLengthM === 28);
  const c2 = set?.cellular.cables.find((c) => c.id === cable.id);
  check("7/8 and 28 m saved", c2 && c2.cableId === "hfc22d" && c2.specifiedLengthM === 28, c2 && `${c2.cableId} ${c2.specifiedLengthM} m`);
  check("the line shows 28.0 m", await evaluate(`[...document.querySelectorAll('[aria-label="DAS schematic"] text')].some((t) => t.textContent.trim() === "28.0 m")`));
  await sleep(500);
  await shot("02-connected.png");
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
