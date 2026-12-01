// The Wi-Fi report package: the same folder layout, README, manifest and
// checksums as the cellular package (src/infra/cellular/reportExport.js),
// built from one frozen report snapshot. Contents: the engineering DOCX
// (built by the caller with buildReport from the same snapshot), the customer
// 3D model with the saved Wi-Fi RSSI / SNR maps as heatmaps and the offline
// viewer, and area-weighted statistics as data. RF values come only from the
// saved run's maps.
import JSZip from "jszip";
import { assertReportSnapshot } from "./reportSnapshot.js";
import { sha256Hex } from "./checksum.js";
import { documentMetadata, metadataProblems } from "./reportCentre.js";
import { createExportMapCache } from "./mapCache.js";
import { areaConfig, areaMask, buildAreas } from "../prediction/areas.js";
import { cellWeights, predictionStatistics } from "../prediction/statistics.js";
import { DEFAULT_SNR_TARGET_DB } from "../../utils/reportData.js";

const WIFI_METRICS = [
  { id: "rssi", field: "bestDbm", label: "RSSI (predicted, strongest AP)", unit: "dBm" },
  { id: "snr", field: "bestSnrDb", label: "SNR (strongest AP)", unit: "dB" },
];
const shortName = (value) => String(value).normalize("NFKC").replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 80) || "project";
const band = (mhz) => (mhz < 3000 ? "2.4 GHz" : mhz < 5925 ? "5 GHz" : "6 GHz");

function samples(map, field) {
  const grid = map[field];
  if (!grid) return null;
  const out = [];
  map.zCentersM.forEach((z, iz) => map.xCentersM.forEach((x, ix) => out.push({ x, z, step: map.cellSizeM, value: grid[iz]?.[ix] ?? null })));
  return out;
}

/** Pinned saved Wi-Fi maps with area-weighted statistics per floor, band and metric. */
export async function wifiPackageData({ snapshot, getMap, ranges = [], snrRanges = [], thresholdDbm = null, snrTargetDb = DEFAULT_SNR_TARGET_DB }) {
  const plan = snapshot.project.plan;
  const run = snapshot.predictions.wifiRun;
  if (!run?.jobId || !run.result?.floors?.length) throw Error("Run a Wi-Fi prediction first: the package is built from its saved result.");
  const cache = createExportMapCache({ getSimulation: async () => ({ status: "done", result: run.result }), getMap });
  const areas = new Map(buildAreas(plan, areaConfig(plan), null).map((a) => [a.floorId, a]));
  const layers = [];
  for (const entry of run.result.floors) {
    const floor = plan.floors.find((f) => f.id === entry.floorId);
    if (!floor) continue;
    let map;
    try {
      map = await cache.map(run.jobId, entry.file.split("/").pop());
    } catch {
      throw Error(`The saved Wi-Fi map of ${floor.name} (${band(entry.frequencyMHz)}) is unavailable. Run the prediction again.`);
    }
    const area = areas.get(floor.id) || { include: [] };
    for (const metric of WIFI_METRICS) {
      const s = samples(map, metric.field);
      if (!s) continue;
      const weights = cellWeights(s, area);
      const threshold = metric.id === "rssi" ? thresholdDbm : snrTargetDb;
      const stats = predictionStatistics(s, { metric: metric.id, threshold, weights });
      layers.push({ floor, frequencyMHz: entry.frequencyMHz, metric, map, area, stats, threshold, ranges: metric.id === "rssi" ? ranges : snrRanges });
    }
  }
  return { plan, run, layers, modelVersion: run.result.model?.modelVersion || snapshot.predictions.wifi?.modelVersion || null, pinned: cache.stats() };
}

export async function exportWifiPackage({ snapshot, docx = null, getMap, ranges = [], snrRanges = [], thresholdDbm = null, profile = "customer", include3d = true, viewerCompanion = false, progress = () => {} }) {
  assertReportSnapshot(snapshot);
  const plan = snapshot.project.plan;
  const name = snapshot.project.name || "Indoor plan";
  const meta = documentMetadata(snapshot.reportConfig?.metadata ?? plan.reportCentre?.metadata, {}, name);
  const problems = metadataProblems(meta);
  if (problems.length) throw Error(problems.join(" "));
  progress("Pinning the saved Wi-Fi maps");
  const data = await wifiPackageData({ snapshot, getMap, ranges, snrRanges, thresholdDbm });
  const files = [];
  const prefix = shortName(name);
  if (docx) files.push({ path: `02_RF_Predictions/${prefix}-wifi-report.docx`, bytes: new Uint8Array(await docx.arrayBuffer()) });
  let model3d = null;
  if (include3d) {
    progress("Building the 3D model and the offline viewer");
    const { rangesColorFn } = await import("../../utils/heatmapImage.js");
    const heatmaps = data.layers.filter((l) => l.ranges?.length).map((l) => ({
      key: `wifi-${l.frequencyMHz}/${l.metric.id}`,
      label: `${band(l.frequencyMHz)} (${l.frequencyMHz} MHz) - ${l.metric.label}`,
      floorId: l.floor.id, xCentersM: l.map.xCentersM, zCentersM: l.map.zCentersM, cellSizeM: l.map.cellSizeM, values: l.map[l.metric.field],
      colorOf: rangesColorFn(l.ranges),
      legend: l.ranges.map((r) => ({ color: r.color, label: !Number.isFinite(r.min) ? `below ${r.max} ${l.metric.unit}` : !Number.isFinite(r.max) ? `${r.min} ${l.metric.unit} and above` : `${r.min} to ${r.max} ${l.metric.unit}` })),
      mask: [...areaMask({ nx: l.map.xCentersM.length, nz: l.map.zCentersM.length, xCentersM: l.map.xCentersM, zCentersM: l.map.zCentersM }, l.area)].map((v) => v === 1),
      jobId: data.run.jobId, modelVersion: data.modelVersion,
      note: `${l.metric.label}. Saved Sionna RT prediction; colours per grid cell, not interpolated.`,
    }));
    const { customerModelGlb } = await import("./customerModel.js");
    const { viewerHtml } = await import("./viewerHtml.js");
    progress("Loading the viewer script");
    const { default: viewerScript } = await import("virtual:customer-viewer");
    progress(`Writing the 3D model (${heatmaps.length} heatmaps)`);
    const { bytes, summary } = await customerModelGlb(plan, { name, snapshotKey: snapshot.snapshotKey, heatmaps });
    progress("Writing the viewer page");
    const embed = !viewerCompanion && bytes.length <= 30 * 1024 * 1024;
    model3d = { ...summary, glbBytes: bytes.length, embedded: embed };
    const footer = [name, meta.documentRef && `${meta.documentRef} Rev ${meta.revision}`, meta.confidentialityText].filter(Boolean).join(" | ");
    files.push({ path: "05_3D_Model/Building_Model.glb", bytes });
    files.push({ path: "05_3D_Model/Interactive_3D_Viewer.html", bytes: new TextEncoder().encode(viewerHtml({ title: `${name} - 3D model`, viewerScript, glb: embed ? bytes : null, footer })) });
  }
  const stat = (s) => ({ evaluatedM2: s.areaM2.evaluated, excludedM2: s.areaM2.excluded, coveragePct: s.coveragePct, noSignalPct: s.noSignalPct, percentiles: s.percentiles, linearMeanDbm: s.linearMeanDbm });
  const statistics = data.layers.map((l) => ({ floorId: l.floor.id, floor: l.floor.name, frequencyMHz: l.frequencyMHz, metric: l.metric.id, label: l.metric.label, unit: l.metric.unit, threshold: l.threshold, ...stat(l.stats) }));
  const csv = ["floor,frequency_mhz,metric,threshold,evaluated_m2,coverage_pct,p10,median,p90,no_signal_pct",
    ...statistics.map((r) => [JSON.stringify(r.floor), r.frequencyMHz, r.metric, r.threshold ?? "", r.evaluatedM2.toFixed(2), r.coveragePct?.toFixed(2) ?? "",
      r.percentiles?.p10?.toFixed(2) ?? "", r.percentiles?.p50?.toFixed(2) ?? "", r.percentiles?.p90?.toFixed(2) ?? "", (r.noSignalPct ?? 0).toFixed(2)].join(","))];
  if (profile === "internal" || statistics.length) {
    files.push({ path: "07_Engineering_Data/Coverage_Statistics.json", bytes: new TextEncoder().encode(JSON.stringify({
      snapshotKey: snapshot.snapshotKey, policy: data.layers[0]?.stats.policy || null, statistics,
      ...(profile === "internal" ? { jobId: data.run.jobId, modelVersion: data.modelVersion, assumptions: data.run.result.assumptions || [], warnings: data.run.result.exportWarnings || [] } : {}),
    }, null, 2)) });
    files.push({ path: "07_Engineering_Data/Coverage_Statistics.csv", bytes: new TextEncoder().encode(csv.join("\r\n")) });
  }
  const zip = new JSZip();
  const checksums = {};
  for (const f of files) {
    zip.file(f.path, f.bytes);
    checksums[f.path] = await sha256Hex(f.bytes);
  }
  zip.file("README.txt", [
    `${name} Wi-Fi engineering export`,
    `Saved project revision: ${snapshot.project.updatedAt || "not recorded"}`,
    ...(meta.documentRef ? [`Document: ${meta.documentRef} revision ${meta.revision}`] : []),
    `Snapshot key: ${snapshot.snapshotKey}`,
    `Export profile: ${profile}`,
    ...(meta.confidentialityText ? [meta.confidentialityText] : []),
    "Reported predictions are the saved run's results; this export does not rerun RF simulations.",
    "Coverage statistics are area-weighted over the prediction area (partial cells, holes and exclusions count their inside share).",
    ...(include3d ? ["05_3D_Model/Interactive_3D_Viewer.html opens in a desktop browser without a server or internet connection."] : []),
    "Wi-Fi cabling workbooks and presentations are exported from the Cabling panel and are not part of this package.",
    "Report_Manifest.json lists every file with its SHA-256 checksum.",
  ].join("\n"));
  const manifest = {
    projectName: name,
    projectRevision: snapshot.project.updatedAt || null,
    documentRef: meta.documentRef || null,
    documentRevision: meta.revision,
    pageSize: meta.pageSize,
    snapshotKey: snapshot.snapshotKey,
    snapshotCapturedAt: snapshot.capturedAt,
    exportedAt: new Date().toISOString(),
    network: "wifi",
    profile,
    floors: plan.floors.map(({ id, name: floorName }) => ({ id, name: floorName })),
    frequenciesMHz: [...new Set(data.layers.map((l) => l.frequencyMHz))],
    metrics: [...new Set(data.layers.map((l) => l.metric.id))],
    predictions: [{ network: "wifi", jobId: data.run.jobId, modelVersion: data.modelVersion, finishedAt: data.run.finishedAt || null }],
    statisticsPolicy: data.layers[0]?.stats.policy || null,
    warnings: data.run.result.exportWarnings || [],
    ...(model3d ? { model3d } : {}),
    includedFiles: [...files.map((f) => f.path), "README.txt", "Report_Manifest.json"],
    checksums,
  };
  zip.file("Report_Manifest.json", JSON.stringify(manifest, null, 2));
  return { blob: await zip.generateAsync({ type: "blob" }), name: `${prefix}-wifi-report-package.zip`, manifest };
}
