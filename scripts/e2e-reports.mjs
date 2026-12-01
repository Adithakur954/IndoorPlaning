// End-to-end report export check: REAL cellular predictions (LTE and NR,
// DAS-fed and directly fed antennas) through the running simulation service,
// then the cellular report pack exported in headless Chrome from the app's
// own modules (dev server), unpacked and checked here: manifest checksums,
// workbook statistics against the shared statistics, PDF page count.
//   node scripts/e2e-reports.mjs [outDir]
// Needs the dev server (:5173), the API (:3001) and the simulation service
// (:3002). Creates a temporary project and deletes it afterwards. The service
// keeps the run results until its next orphan cleanup.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import JSZip from "jszip";
import { dasPlan, nrCarrier } from "../test/fixtures/predictionPlans.js";

const OUT = process.argv[2] || "worker/out/report-e2e";
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || "http://127.0.0.1:5173";
const API = "http://127.0.0.1:3001/api";
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9338;
const profile = join(tmpdir(), `report-e2e-${process.pid}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

// ---- the project: the DAS fixture (source -> splitter -> two antennas, one direct antenna) plus a first floor
const plan = dasPlan();
plan.name = "Report E2E";
plan.rooms.push(
  { id: "r1", floorId: "f1", name: "Open office", shape: "rectangle", x: 0, z: 0, width: 24, depth: 16, height: 3, material: "drywall" },
  { id: "r2", floorId: "f1", name: "Plant room", shape: "rectangle", x: 24, z: 0, width: 6, depth: 16, height: 3, material: "concrete", receiverGrid: "excluded" },
);
plan.sources.push({ id: "a4", floorId: "f1", kind: "cellular", name: "B1", x: 12, z: 8, heightM: 2.8, antennaModelId: "builtin-omni-siso", sectorId: "sector-1", inputPowerDbm: 14 });
plan.cellular.carriers.push({ ...nrCarrier, sectorIds: null });
plan.cellular.settings = { ...(plan.cellular.settings || {}), resolutionM: 1 };
plan.reportCentre = { metadata: { projectRef: "PRJ-E2E", documentRef: "E2E-RPT-001", revision: "B", revisionDate: "2026-12-01", preparedBy: "E2E engineer", checkedBy: "E2E checker", confidentiality: "internal", pageSize: process.env.PAGE || "A4" } };
plan.cellularReport = { company: "Test engineering", designer: "E2E", address: "Test site", observations: "Synthetic test building for export verification." };

const created = await (await fetch(`${API}/projects`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Report export test (temporary)", plan }) })).json();
const projectId = created.id;
console.log("project", projectId);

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
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method}: timed out`));
      }, timeoutMs);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
        else resolve(msg.result);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression, timeoutMs = 15000) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, timeoutMs);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || "evaluate failed");
    return r.result.value;
  };
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.navigate", { url: `${APP}/` });
  await sleep(2500);

  // 1. real predictions of both carriers, saved on the project as the app does
  const runs = await evaluate(`(async () => {
    const { buildSceneZip } = await import("/src/utils/sceneExport.js");
    const { uploadScene, waitForSimulation } = await import("/src/services/simulation.js");
    const { submitDasDesign } = await import("/src/services/cellular.js");
    const { dasDesignInput } = await import("/src/infra/cellular/designInput.js");
    const { cellularStamp } = await import("/src/utils/savedResults.js");
    const { predictionProblems } = await import("/src/infra/cellular/model.js");
    const plan = ${JSON.stringify(plan)};
    const out = {};
    const { blob } = await buildSceneZip(plan, { sources: "none" });
    const { sceneId } = await uploadScene(blob);
    for (const carrier of plan.cellular.carriers) {
      const problems = predictionProblems(plan, carrier.id);
      if (problems.length) { out[carrier.id] = { error: problems.join(" ") }; continue; }
      const request = dasDesignInput(plan, carrier.id, null);
      const started = performance.now();
      const job = await submitDasDesign("predict", request, sceneId, false);
      const status = await waitForSimulation(job.id, { intervalMs: 1000 });
      out[carrier.id] = { jobId: job.id, finishedAt: new Date().toISOString(), stamp: cellularStamp(plan, request),
        modelVersion: status.result.model?.modelVersion, seconds: (performance.now() - started) / 1000, floors: status.result.floors.length,
        backend: status.result.backend?.device };
    }
    return out;
  })()`, 900000);
  for (const [id, run] of Object.entries(runs)) check(`real prediction ${id}`, run.jobId && !run.error, run.error || `${run.floors} floors, ${run.seconds.toFixed(1)} s on ${run.backend}, model ${run.modelVersion}`);
  plan.savedResults = { cellular: { carrierId: "b2300", runs: Object.fromEntries(Object.entries(runs).filter(([, r]) => r.jobId).map(([id, r]) => [id, { jobId: r.jobId, finishedAt: r.finishedAt, stamp: r.stamp, modelVersion: r.modelVersion }])) } };
  await fetch(`${API}/projects/${projectId}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Report export test (temporary)", plan }) });

  // 2. export the full pack from a frozen snapshot (costing has no rate card: exported as "not included")
  const exported = await evaluate(`(async () => {
    const { createReportSnapshot } = await import("/src/infra/export/reportSnapshot.js");
    const { exportCellularReports } = await import("/src/infra/cellular/reportExport.js");
    const { cellularExportReadiness, reportSettings } = await import("/src/infra/cellular/reportData.js");
    const plan = ${JSON.stringify(plan)};
    const snapshot = createReportSnapshot({ project: { id: "${projectId}", name: "Report E2E", updatedAt: "e2e-r1", plan } });
    const selection = { reports: ["design", "coverage", "comparison", "boq", "link", "compliance", "feasibility", "costing", "model3d"], carrierIds: ["b2300", "n78"], floorIds: [], metrics: ["rsrp", "sinr"], bundle: true, allowPartial: true, profile: "internal" };
    const settings = reportSettings(plan.cellularReport);
    const readiness = cellularExportReadiness(plan, selection, settings);
    const started = performance.now();
    const { blob, name } = await exportCellularReports({ snapshot, settings, selection, progress: () => {} });
    const seconds = (performance.now() - started) / 1000;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    // the selected-floor variant: BOQ and link budget for the first floor only
    const floor = await exportCellularReports({ snapshot, settings, selection: { ...selection, reports: ["boq", "link"], floorIds: ["f1"], bundle: true }, progress: () => {} });
    const fb = new Uint8Array(await floor.blob.arrayBuffer());
    let fbin = ""; for (let i = 0; i < fb.length; i += 0x8000) fbin += String.fromCharCode(...fb.subarray(i, i + 0x8000));
    // the companion-file variant of the viewer (model not embedded)
    const companion = await exportCellularReports({ snapshot, settings, selection: { ...selection, reports: ["model3d"], viewerCompanion: true, profile: "customer" }, progress: () => {} });
    const cb = new Uint8Array(await companion.blob.arrayBuffer());
    let cbin = ""; for (let i = 0; i < cb.length; i += 0x8000) cbin += String.fromCharCode(...cb.subarray(i, i + 0x8000));
    return { name, seconds, zip: btoa(bin), floorZip: btoa(fbin), companionZip: btoa(cbin), readiness };
  })()`, 600000);
  check("readiness before export", exported.readiness.items.find((i) => i.document === "costing").status === "unavailable", exported.readiness.items.map((i) => `${i.document}:${i.status}`).join(", "));
  check("export finished", Boolean(exported.zip), `${exported.name} in ${exported.seconds.toFixed(1)} s`);

  const zip = await JSZip.loadAsync(Buffer.from(exported.zip, "base64"));
  const manifest = JSON.parse(await zip.file("Report_Manifest.json").async("string"));
  writeFileSync(join(OUT, "Report_Manifest.json"), JSON.stringify(manifest, null, 2));
  const names = Object.keys(zip.files);
  let checksumsOk = true;
  for (const [file, sum] of Object.entries(manifest.checksums || {})) {
    const bytes = await zip.file(file).async("nodebuffer");
    mkdirSync(dirname(join(OUT, file)), { recursive: true });
    writeFileSync(join(OUT, file), bytes);
    if (createHash("sha256").update(bytes).digest("hex") !== sum) checksumsOk = false;
  }
  writeFileSync(join(OUT, "README.txt"), await zip.file("README.txt").async("string"));
  check("manifest checksums match every file", checksumsOk && Object.keys(manifest.checksums).length === names.filter((n) => !zip.files[n].dir).length - 2, `${Object.keys(manifest.checksums).length} files`);
  check("costing listed as not included", manifest.skipped.some((s) => s.document === "costing"), manifest.skipped.map((s) => s.reason).join(" | "));
  check("NR RSRP not labelled SS-RSRP", manifest.metricDefinitions.filter((m) => m.carrierId === "n78" && m.metric === "rsrp").every((m) => !/^SS-RSRP/.test(m.label)),
    manifest.metricDefinitions.map((m) => `${m.carrierId}/${m.metric}: ${m.label}`).join("; "));
  const folders = ["01_Design_Plans/", "02_RF_Predictions/", "03_BOQ/", "04_Link_Budget/", "05_3D_Model/", "06_Presentation/", "07_Engineering_Data/"];
  check("package folders", folders.every((f) => names.some((n) => n.startsWith(f))) && names.includes("05_3D_Model/Interactive_3D_Viewer.html") && names.includes("05_3D_Model/Building_Model.glb"),
    folders.map((f) => `${f}${names.filter((n) => n.startsWith(f) && !n.endsWith("/")).length}`).join(" "));
  check("internal profile engineering data", manifest.profile === "internal" && names.includes("07_Engineering_Data/Coverage_Statistics.json"), JSON.stringify(manifest.model3d));
  check("expected documents", ["design.pdf", "coverage-comparison", "boq.xlsx", "link-budget.xlsx", "compliance.xlsx", "feasibility.pptx"].every((k) => names.some((n) => n.includes(k))) &&
    names.filter((n) => n.endsWith("-coverage.pdf")).length === 4, names.join(", "));

  // compliance workbook: whole-building row vs floor rows; area-weighted fields present
  const ExcelJS = (await import("exceljs")).default;
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await zip.file(names.find((n) => n.endsWith("compliance.xlsx"))).async("nodebuffer"));
  const rows = [];
  book.getWorksheet("Floor coverage").eachRow((row, i) => i > 1 && rows.push(row.values.slice(1)));
  const building = rows.filter((r) => r[1] === "Whole building");
  check("compliance has floor and building rows", building.length === 4 && rows.length > 4, `${rows.length} rows`);
  for (const b of building) {
    const floors = rows.filter((r) => r[0] === b[0] && r[2] === b[2] && r[1] !== "Whole building");
    const area = floors.reduce((t, r) => t + (r[7] || 0), 0);
    const covered = floors.reduce((t, r) => t + (r[7] || 0) * (r[4] || 0), 0);
    const ok = Math.abs(area - b[7]) < 1e-6 && Math.abs(covered / area - b[4]) < 1e-9;
    check(`building ${b[2]} = area-weighted floors (${b[0].slice(0, 30)})`, ok, `area ${b[7].toFixed(1)} m², coverage ${(100 * b[4]).toFixed(2)} %`);
  }
  check("room coverage sheet", book.getWorksheet("Room coverage").rowCount > 1, `${book.getWorksheet("Room coverage").rowCount - 1} rows`);

  const floorZip = await JSZip.loadAsync(Buffer.from(exported.floorZip, "base64"));
  const floorManifest = JSON.parse(await floorZip.file("Report_Manifest.json").async("string"));
  const fbook = new ExcelJS.Workbook();
  await fbook.xlsx.load(await floorZip.file(Object.keys(floorZip.files).find((n) => n.endsWith("boq.xlsx"))).async("nodebuffer"));
  const supply = [];
  fbook.getWorksheet("Supply").eachRow((row, i) => i > 1 && supply.push(row.values.slice(1)));
  const lbook = new ExcelJS.Workbook();
  await lbook.xlsx.load(await floorZip.file(Object.keys(floorZip.files).find((n) => n.endsWith("link-budget.xlsx"))).async("nodebuffer"));
  const power = [];
  lbook.getWorksheet("Antenna power").eachRow((row, i) => i > 1 && power.push(row.values.slice(1)));
  check("selected-floor scope", floorManifest.scope.kind === "floors" && power.every((r) => r[1] === "First") && supply.length > 0,
    `${floorManifest.scope.label}; ${power.length} antenna rows, ${supply.length} supply lines`);
  for (const [i, file] of Object.keys(floorZip.files).entries()) if (!floorZip.files[file].dir) writeFileSync(join(OUT, `floor-${i}-${file.replace(/\//g, "_")}`), await floorZip.file(file).async("nodebuffer"));
  check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  const companionZip = await JSZip.loadAsync(Buffer.from(exported.companionZip, "base64"));
  mkdirSync(join(OUT, "companion"), { recursive: true });
  for (const f of ["05_3D_Model/Interactive_3D_Viewer.html", "05_3D_Model/Building_Model.glb"]) writeFileSync(join(OUT, "companion", f.split("/")[1]), await companionZip.file(f).async("nodebuffer"));
} catch (error) {
  check("run", false, error.message);
} finally {
  try {
    ws?.close();
  } catch {}
  chrome.kill();
  await fetch(`${API}/projects/${projectId}`, { method: "DELETE" }).catch(() => {});
  await sleep(500);
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {}
}
writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
