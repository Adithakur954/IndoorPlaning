// Offline test of the exported customer viewer: opens
// Interactive_3D_Viewer.html from file:// in headless Chrome with every
// network route blocked (dead proxy for all hosts including loopback, and no
// DNS), then drives it: model load, floors, layers, exploded view, heatmap
// choice, equipment selection by clicking in the WebGL canvas, screenshot,
// and the companion-file variant opened through its file picker.
//   node scripts/e2e-viewer-offline.mjs [exportDir]   (default worker/out/report-e2e, from e2e-reports.mjs)
import { spawn } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const DIR = resolve(process.argv[2] || "worker/out/report-e2e");
const EMBEDDED = join(DIR, "05_3D_Model", "Interactive_3D_Viewer.html");
const COMPANION = join(DIR, "companion", "Interactive_3D_Viewer.html");
const COMPANION_GLB = join(DIR, "companion", "Building_Model.glb");
for (const f of [EMBEDDED, COMPANION, COMPANION_GLB]) if (!existsSync(f)) throw new Error(`Missing ${f}: run scripts/e2e-reports.mjs first.`);
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9339;
const profile = join(tmpdir(), `viewer-offline-${process.pid}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--remote-allow-origins=*",
  "--disable-gpu", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
  // no network at all: every request (loopback too) goes to a closed proxy, and names do not resolve
  "--proxy-server=http://127.0.0.1:9", "--proxy-bypass-list=<-loopback>", "--host-resolver-rules=MAP * ~NOTFOUND",
  "--allow-file-access-from-files=false", "about:blank",
], { stdio: "ignore" });
let ws;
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
  const errors = [];
  const requests = [];
  ws.addEventListener("message", (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text);
    else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") errors.push(msg.params.args.map((a) => a.value ?? a.description).join(" "));
    else if (msg.method === "Network.requestWillBeSent") requests.push(msg.params.request.url.slice(0, 60));
    else if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") errors.push(msg.params.entry.text);
  });
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const id = ++seq;
      const t = setTimeout(() => rej(new Error(`${method} timed out`)), 20000);
      pending.set(id, (msg) => (clearTimeout(t), msg.error ? rej(new Error(msg.error.message)) : res(msg.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || "evaluate failed");
    return r.result.value;
  };
  const waitFor = async (expression, ms = 30000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await evaluate(expression).catch(() => false)) return true;
      await sleep(200);
    }
    return false;
  };
  const shot = async (name) => writeFileSync(join(DIR, name), Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Network.enable");
  await send("Log.enable");
  await send("DOM.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 860, deviceScaleFactor: 1, mobile: false });
  check("network is unavailable to the browser", await evaluate(`fetch("http://127.0.0.1:5173/").then(() => false, () => true)`), "a request to the dev server fails");
  requests.length = 0;
  await sleep(300);
  errors.length = 0; // the blocked probe above logs its own failure

  await send("Page.navigate", { url: pathToFileURL(EMBEDDED).href });
  check("embedded model loads from file:// offline", await waitFor("window.__viewerReady === true"), pathToFileURL(EMBEDDED).href.slice(0, 60));
  const info = await evaluate(`(() => { const s = window.__viewer.state; return { floors: s.floors.map((f) => f.name), heatmaps: s.heatmaps.map((h) => h.label), heatmap: s.heatmap,
    equipment: (() => { let n = 0; s.root.traverse((o) => o.userData.kind === "equipment" && n++); return n; })() }; })()`);
  const expect = { floors: Number(process.env.EXPECT_FLOORS || 2), equipment: Number(process.env.EXPECT_EQUIPMENT || 6), heatmaps: Number(process.env.EXPECT_HEATMAPS || 4) };
  check("floors, equipment and heatmaps in the model", info.floors.length === expect.floors && info.equipment === expect.equipment && info.heatmaps.length === expect.heatmaps, JSON.stringify(info));
  await sleep(800);
  const colours = await evaluate(`(() => { const c = document.querySelector("#viewer canvas"); const g = document.createElement("canvas"); g.width = 160; g.height = 100;
    const x = g.getContext("2d"); x.drawImage(c, 0, 0, 160, 100); const d = x.getImageData(0, 0, 160, 100).data; const set = new Set();
    for (let i = 0; i < d.length; i += 4) set.add((d[i] >> 3) + "," + (d[i + 1] >> 3) + "," + (d[i + 2] >> 3)); return set.size; })()`);
  check("WebGL draws the model", colours > 20, `${colours} distinct colours`);
  await shot("viewer-offline-1-loaded.png");

  const toggled = await evaluate(`(() => { const box = document.querySelector('input[data-layer="walls"]'); box.click();
    let shown = 0; window.__viewer.state.root.traverse((o) => o.userData.layer === "walls" && o.visible && shown++); box.click(); return shown; })()`);
  check("layer switch hides walls", toggled === 0);
  const floorOnly = await evaluate(`(() => { const s = document.getElementById("floor"); s.value = window.__viewer.state.floors[1].id; s.dispatchEvent(new Event("change"));
    const v = window.__viewer.state.floors.map((f) => f.object.visible); s.value = "all"; s.dispatchEvent(new Event("change")); return v; })()`);
  check("floor selection shows one floor", floorOnly[0] === false && floorOnly[1] === true, JSON.stringify(floorOnly));
  const exploded = await evaluate(`(() => { const e = document.getElementById("exploded"); e.click(); return window.__viewer.state.floors.map((f) => f.object.position.y); })()`);
  check("exploded view separates floors", exploded[1] > exploded[0], JSON.stringify(exploded));
  await sleep(500);
  await shot("viewer-offline-2-exploded.png");
  await evaluate(`document.getElementById("exploded").click()`);
  const heat = await evaluate(`(() => { const s = document.getElementById("heatmap"); s.value = s.options[2].value; s.dispatchEvent(new Event("change"));
    let shown = new Set(); window.__viewer.state.root.traverse((o) => o.userData.layer === "heatmap" && o.visible && shown.add(o.userData.heatmapKey));
    return { chosen: s.value, shown: [...shown], legend: document.getElementById("legend").textContent.slice(0, 80) }; })()`);
  check("heatmap carrier/metric choice", heat.shown.length === 1 && heat.shown[0] === heat.chosen && heat.legend.length > 10, JSON.stringify(heat));

  // click an antenna in the canvas: project its position to the screen
  const target3d = await evaluate(`(() => { const { state, camera, THREE } = window.__viewer; let item; state.root.traverse((o) => { if (!item && o.userData.kind === "equipment") item = o; });
    document.getElementById("fit").click(); window.__viewer.controls.update(); const p = new THREE.Vector3(); item.getWorldPosition(p); p.project(camera);
    const r = document.querySelector("#viewer canvas").getBoundingClientRect(); return { name: item.userData.name, x: r.left + (p.x + 1) / 2 * r.width, y: r.top + (1 - p.y) / 2 * r.height }; })()`);
  await sleep(600);
  for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: target3d.x, y: target3d.y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
  await sleep(300);
  const panelText = await evaluate(`document.getElementById("info").textContent`);
  check("clicking equipment shows its metadata", panelText.includes(target3d.name) && /Cellular antenna|Wi-Fi access point|DAS/.test(panelText), panelText.slice(0, 100));
  await shot("viewer-offline-3-selected.png");
  const png = await evaluate(`(() => { let href = ""; const orig = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { href = this.href; };
    document.getElementById("screenshot").click(); HTMLAnchorElement.prototype.click = orig; return href.length; })()`);
  check("screenshot produces a PNG", png > 5000, `${png} characters`);

  // companion file: the page asks for the model and reads it from the file picker
  await send("Page.navigate", { url: pathToFileURL(COMPANION).href });
  check("companion page asks for the model", await waitFor(`!!document.getElementById("model-file")`, 15000));
  const { root } = await send("DOM.getDocument");
  const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector: "#model-file" });
  await send("DOM.setFileInputFiles", { nodeId, files: [COMPANION_GLB] });
  check("companion model opens from the file picker", await waitFor("window.__viewerReady === true"));
  const external = requests.filter((u) => !/^(file|data|blob):/.test(u));
  check("no network request from the viewer", external.length === 0, external.slice(0, 3).join(" "));
  check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
} catch (error) {
  check("run", false, error.message);
} finally {
  try {
    ws?.close();
  } catch {}
  chrome.kill();
  await sleep(500);
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {}
}
writeFileSync(join(DIR, "viewer-offline-results.json"), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
