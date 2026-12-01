// End-to-end Wi-Fi report package: a REAL Sionna RT Wi-Fi run (two floors,
// 5 GHz and 2.4 GHz APs) through the running simulation service, then the
// Word report and the package (3D model with RSSI / SNR heatmaps, offline
// viewer, statistics, manifest) built in headless Chrome from the app's own
// modules. Unpacked and checked here; the viewer is then opened offline with
// scripts/e2e-viewer-offline.mjs.
//   node scripts/e2e-wifi-package.mjs [outDir]
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import JSZip from "jszip";

const OUT = process.argv[2] || "worker/out/wifi-package-e2e";
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || "http://127.0.0.1:5173";
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9340;
const profile = join(tmpdir(), `wifi-package-e2e-${process.pid}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const plan = {
  schemaVersion: 2,
  workspace: "wifi",
  floors: [{ id: "g", name: "Ground", elevation: 0 }, { id: "u", name: "Upper", elevation: 3.5 }],
  selectedFloorId: "g",
  rooms: [
    { id: "r1", floorId: "g", name: "Office", shape: "rectangle", x: 0, z: 0, width: 14, depth: 9, height: 3, material: "drywall" },
    { id: "r2", floorId: "g", name: "Store", shape: "rectangle", x: 14, z: 0, width: 5, depth: 9, height: 3, material: "concrete" },
    { id: "r3", floorId: "u", name: "Meeting", shape: "rectangle", x: 0, z: 0, width: 19, depth: 9, height: 3, material: "drywall" },
  ],
  interiorWalls: [], doors: [], windows: [], boundaries: [], furniture: [], logs: [], wallTypes: {}, wallThickness: 0.2, thresholds: {}, apProfiles: [],
  sources: [
    { id: "ap1", floorId: "g", kind: "wifi", name: "AP-1", x: 4, z: 4.5, heightM: 2.7, txPowerDbm: 18, antennaGainDbi: 3, freqMHz: 5180, bandwidthMHz: 20, band: "5", channel: 36 },
    { id: "ap2", floorId: "g", kind: "wifi", name: "AP-2", x: 16, z: 4.5, heightM: 2.7, txPowerDbm: 15, antennaGainDbi: 3, freqMHz: 2437, bandwidthMHz: 20, band: "2.4", channel: 6 },
    { id: "ap3", floorId: "u", kind: "wifi", name: "AP-3", x: 9, z: 4.5, heightM: 2.7, txPowerDbm: 18, antennaGainDbi: 3, freqMHz: 5180, bandwidthMHz: 20, band: "5", channel: 44 },
  ],
  reportCentre: { metadata: { documentRef: "WIFI-E2E-01", revision: "A", preparedBy: "E2E", confidentiality: "customer" } },
  preferences: {},
};

const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--remote-allow-origins=*", "about:blank"], { stdio: "ignore" });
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
  ws.addEventListener("message", (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text);
  });
  const send = (method, params = {}, timeoutMs = 15000) =>
    new Promise((res, rej) => {
      const id = ++seq;
      const t = setTimeout(() => rej(new Error(`${method} timed out`)), timeoutMs);
      pending.set(id, (msg) => (clearTimeout(t), msg.error ? rej(new Error(msg.error.message)) : res(msg.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression, timeoutMs = 15000) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, timeoutMs);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || "evaluate failed");
    return r.result.value;
  };
  await send("Runtime.enable");
  await send("Page.navigate", { url: `${APP}/` });
  await sleep(2500);
  await evaluate(`window.__stage = "start"; window.__job = (async () => {
    const { buildSceneZip } = await import("/src/utils/sceneExport.js");
    const { uploadScene, submitSimulation, waitForSimulation, getMap } = await import("/src/services/simulation.js");
    const { createReportSnapshot } = await import("/src/infra/export/reportSnapshot.js");
    const { buildReport } = await import("/src/utils/reportBuilder.js");
    const { exportWifiPackage } = await import("/src/infra/export/wifiPackage.js");
    const plan = ${JSON.stringify(plan)};
    const started = performance.now();
    window.__stage = "scene"; const { blob } = await buildSceneZip(plan, {});
    const { sceneId } = await uploadScene(blob);
    const job = await submitSimulation(sceneId, { device: "auto", resolutionM: 1, maxDepth: 3, samplesPerTx: 1000000, noiseFloor24Dbm: -95, noiseFloor5Dbm: -95, receiverGainDbi: 0 }, false);
    window.__stage = "running " + job.id;
    const status = await waitForSimulation(job.id, { intervalMs: 1000, onStatus: (p, pr) => (window.__stage = "running " + job.id + " " + p + " " + JSON.stringify(pr || {})) });
    window.__stage = "report";
    const rt = { jobId: job.id, finishedAt: new Date().toISOString(), result: status.result };
    const seconds = (performance.now() - started) / 1000;
    const ranges = [{ min: -Infinity, max: -75, color: "#d7301f" }, { min: -75, max: -67, color: "#fdae61" }, { min: -67, max: Infinity, color: "#1a9850" }];
    const snrRanges = [{ min: -Infinity, max: 10, color: "#d7301f" }, { min: 10, max: 25, color: "#fdae61" }, { min: 25, max: Infinity, color: "#1a9850" }];
    const snapshot = createReportSnapshot({ project: { id: "e2e", name: "WiFi E2E", updatedAt: "r1", plan }, wifiRun: rt,
      reportConfig: { type: "wifi-package", metadata: plan.reportCentre.metadata } });
    const docx = await buildReport({ snapshot, snrRanges, projectName: "WiFi E2E", rt, opt: null, ranges, thresholdDbm: -67, getMap });
    window.__stage = "package";
    const pack = await exportWifiPackage({ snapshot, docx, getMap, ranges, snrRanges, thresholdDbm: -67, progress: (t) => (window.__stage = "package: " + t) });
    const companion = await exportWifiPackage({ snapshot, docx: null, getMap, ranges, snrRanges, thresholdDbm: -67, viewerCompanion: true });
    const b64 = async (b) => { const u = new Uint8Array(await b.arrayBuffer()); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
    return { seconds, model: status.result.model?.modelVersion, backend: status.result.backend?.device, floors: status.result.floors.length, zip: await b64(pack.blob), companion: await b64(companion.blob) };
  })().then((v) => (window.__out = v), (e) => (window.__err = String(e && e.stack || e))); true`);
  let out = null;
  for (let i = 0; i < 900 && !out; i++) {
    await sleep(2000);
    const st = await evaluate(`({ stage: window.__stage, err: window.__err || null, done: !!window.__out })`).catch(() => ({ stage: "page busy" }));
    if (i % 15 === 0) console.log("stage:", st.stage);
    if (st.err) throw new Error(st.err);
    if (st.done) {
      // large strings are read in chunks: one DevTools message per 4 MB
      const read = async (key) => {
        const n = await evaluate(`window.__out.${key}.length`);
        let text = "";
        for (let at = 0; at < n; at += 4e6) text += await evaluate(`window.__out.${key}.slice(${at}, ${at + 4e6})`, 60000);
        return text;
      };
      out = { ...(await evaluate(`(({ zip, companion, ...rest }) => rest)(window.__out)`)), zip: await read("zip"), companion: await read("companion") };
      console.log("zip", out.zip.length, "companion", out.companion.length);
    }
  }
  if (!out) throw new Error("timed out at " + (await evaluate("window.__stage")));
  check("real Wi-Fi prediction", out.floors >= 2, `${out.floors} floor/band maps, ${out.seconds.toFixed(1)} s on ${out.backend}, model ${out.model}`);
  const zip = await JSZip.loadAsync(Buffer.from(out.zip, "base64"));
  const files = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
  const manifest = JSON.parse(await zip.file("Report_Manifest.json").async("string"));
  let ok = true;
  for (const f of files) {
    const bytes = await zip.file(f).async("nodebuffer");
    mkdirSync(dirname(join(OUT, f)), { recursive: true });
    writeFileSync(join(OUT, f), bytes);
    if (manifest.checksums[f] && createHash("sha256").update(bytes).digest("hex") !== manifest.checksums[f]) ok = false;
  }
  check("package files and checksums", ok && Object.keys(manifest.checksums).length === files.length - 2 &&
    ["02_RF_Predictions/WiFi-E2E-wifi-report.docx", "05_3D_Model/Building_Model.glb", "05_3D_Model/Interactive_3D_Viewer.html", "07_Engineering_Data/Coverage_Statistics.json"].every((f) => files.includes(f)), files.join(", "));
  check("manifest provenance", manifest.predictions[0].jobId && manifest.predictions[0].modelVersion && manifest.documentRef === "WIFI-E2E-01" && manifest.frequenciesMHz.length === 2,
    JSON.stringify({ predictions: manifest.predictions, freqs: manifest.frequenciesMHz, model3d: manifest.model3d }));
  const docx = await JSZip.loadAsync(await zip.file("02_RF_Predictions/WiFi-E2E-wifi-report.docx").async("nodebuffer"));
  const xml = await docx.file("word/document.xml").async("string");
  check("Word report carries document control", xml.includes("Document control") && xml.includes("WIFI-E2E-01"));
  const stats = JSON.parse(await zip.file("07_Engineering_Data/Coverage_Statistics.json").async("string"));
  const ground = stats.statistics.filter((s) => s.floorId === "g" && s.metric === "rssi");
  check("area-weighted statistics per floor and band", ground.length === 2 && ground.every((s) => Math.abs(s.evaluatedM2 - 171) < 1e-6), ground.map((s) => `${s.frequencyMHz} MHz ${s.evaluatedM2} m² ${s.coveragePct?.toFixed(1)} %`).join("; "));
  const companion = await JSZip.loadAsync(Buffer.from(out.companion, "base64"));
  mkdirSync(join(OUT, "companion"), { recursive: true });
  for (const f of ["Interactive_3D_Viewer.html", "Building_Model.glb"]) writeFileSync(join(OUT, "companion", f), await companion.file(`05_3D_Model/${f}`).async("nodebuffer"));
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
writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
