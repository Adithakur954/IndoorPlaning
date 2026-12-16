// The Wi-Fi report package: the same folder layout, README, manifest and
// checksums as the cellular package (src/infra/cellular/reportExport.js),
// built from one frozen report snapshot. Contents: the engineering DOCX
// (built by the caller with buildReport from the same snapshot), the customer
// 3D model and offline viewer, current cabling and quantities, and saved RSSI / SNR
// maps with area-weighted coverage statistics. RF values come only from the
// saved run's maps.
import JSZip from "jszip";
import { assertReportSnapshot } from "./reportSnapshot.js";
import { sha256Hex } from "./checksum.js";
import { documentMetadata, metadataProblems } from "./reportCentre.js";
import { createExportMapCache } from "./mapCache.js";
import { areaConfig, areaMask, buildAreas } from "../prediction/areas.js";
import { cellWeights, predictionStatistics } from "../prediction/statistics.js";
import { openEndedBands, getMetricRanges } from "../../utils/logOverlay.js";
import { wifiApLabels } from "../../utils/wifiApNames.js";
import { DEFAULT_SNR_TARGET_DB } from "../../utils/reportData.js";
import { bandRangeLabel, bandShares } from "../../utils/thresholdBands.js";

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

/**
 * Pinned saved Wi-Fi maps with area-weighted statistics per floor, band and metric.
 * runs: the Wi-Fi runs to export, [{ run, band, variant: "current" | "optimised" }] (one per chosen band, and the
 * optimised design of that band when asked for); default: the saved run as it is.
 */
export async function wifiPackageData({ snapshot, getMap, ranges = null, snrRanges = null, thresholdDbm = null, snrTargetDb = DEFAULT_SNR_TARGET_DB, runs = null }) {
  const plan = snapshot.project.plan;
  const list = runs || [{ run: snapshot.predictions.wifiRun, band: null, variant: "current" }];
  if (!list.length || list.some(({ run }) => !run?.jobId || !run.result?.floors?.length))
    throw Error("Run a Wi-Fi prediction first: the package is built from its saved result.");
  const areas = new Map(buildAreas(plan, areaConfig(plan), null).map((a) => [a.floorId, a]));
  const layers = [];
  const pinned = [];
  for (const { run, variant = "current" } of list) {
  const cache = createExportMapCache({ getSimulation: async () => ({ status: "done", result: run.result }), getMap });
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
      const selectedRanges = openEndedBands((metric.id === "rssi" ? ranges : snrRanges) ?? getMetricRanges(plan, metric.id));
      // the area in each band (not "at or above"): what the legend's bars, percentages and m² / sq ft show
      const shares = bandShares(s.map((sample, i) => ({ value: sample.value, areaM2: weights[i].weight * sample.step ** 2 })), selectedRanges);
      const legend = [...shares.bands].reverse().map((r) => ({
        color: r.color,
        min: Number.isFinite(r.min) ? r.min : null,
        max: Number.isFinite(r.max) ? r.max : null,
        name: r.name || null,
        label: bandRangeLabel(r, metric.unit),
        areaM2: r.areaM2,
      }));
      // the raw values and each cell's share of the evaluated area (in 16ths), so the offline viewer can apply
      // other thresholds and still give the same areas
      const grid = {
        nx: map.xCentersM.length,
        values: s.map((sample, i) => (weights[i].weight > 0 && Number.isFinite(sample.value) ? Math.round(sample.value * 10) / 10 : null)),
        weights: weights.map((w) => Math.round(w.weight * 16)),
        cellSizeM: map.cellSizeM,
      };
      const mask = [...areaMask({ nx: map.xCentersM.length, nz: map.zCentersM.length, xCentersM: map.xCentersM, zCentersM: map.zCentersM }, area)].map((v) => v === 1);
      layers.push({ legend, grid, mask, floor, frequencyMHz: entry.frequencyMHz, band: band(entry.frequencyMHz).replace(" GHz", ""), variant, jobId: run.jobId, metric, map, area, stats, threshold, ranges: selectedRanges });
    }
  }
  pinned.push(cache.stats());
  }
  const run = list[0].run;
  return { plan, run, runs: list, layers, modelVersion: run.result.model?.modelVersion || snapshot.predictions.wifi?.modelVersion || null, pinned: pinned.length === 1 ? pinned[0] : pinned };
}

export async function wifiCablingExportData(snapshot) {
  assertReportSnapshot(snapshot);
  return prepareWifiCablingExport(snapshot.project.plan);
}

export async function prepareWifiCablingExport(sourcePlan) {
  const cabling = sourcePlan.cabling || {};
  const racks = cabling.racks || [];
  if (!racks.length) throw Error("No Wi-Fi rack is placed. Add a rack or apply a suggested rack in Cabling, then export again.");
  const labels = wifiApLabels(sourcePlan.sources || []);
  const plan = {
    ...sourcePlan,
    sources: (sourcePlan.sources || []).map((s) => labels.has(s.id) ? { ...s, name: labels.get(s.id) } : s),
  };
  const { physicalWifiAps } = await import("../wifi/design.js");
  const { requestDesign } = await import("../wifi/designClient.js");
  const { mergeCatalogue } = await import("../wifi/catalogueEdit.js");
  const { design } = await requestDesign({
    plan, racks, risers: cabling.risers, pathway: cabling.pathway, rules: cabling.rules,
    catalogue: mergeCatalogue(cabling.catalogue),
  }, { supersede: false, channel: "export" });
  if (!design) throw Error("The Wi-Fi cabling export was superseded. Reopen the report and try again.");
  const routed = new Set(design.runs.map((run) => run.apId));
  const missing = physicalWifiAps(plan.sources, cabling.pathway?.routeEdits).filter((ap) => !routed.has(ap.id));
  if (missing.length) {
    const byFloor = Map.groupBy(missing, (ap) => ap.floorId);
    const details = [...byFloor].map(([floorId, aps]) => {
      const floor = plan.floors.find((f) => f.id === floorId);
      const identifiers = aps.slice(0, 5).map((ap) => ap.name).join(", ");
      return (floor?.name || "Unassigned floor") + " (" + identifiers + (aps.length > 5 ? ", +" + (aps.length - 5) + " more" : "") + ")";
    });
    throw Error("Some APs have no cable route to a rack. " + details.join(". ") + ". Check rack access, risers, capacity and cable paths in Cabling.");
  }
  // A copper link over the structured-cabling limits is not installable: it is not exported as if it were.
  const { maxPermanentLinkM, maxChannelM } = design.rules;
  const over = design.runs.filter((run) => run.permanentLinkM > maxPermanentLinkM || run.channelM > maxChannelM);
  if (over.length) {
    const rackName = (id) => racks.find((r) => r.id === id)?.name || id;
    const list = over.slice(0, 5).map((run) => run.permanentLinkM > maxPermanentLinkM
      ? `${rackName(run.rackId)} → ${run.apName} ${run.permanentLinkM.toFixed(1)} m (limit ${maxPermanentLinkM} m)`
      : `${rackName(run.rackId)} → ${run.apName} channel ${run.channelM.toFixed(1)} m (limit ${maxChannelM} m)`);
    throw Error(`Copper link too long, FAIL: ${list.join("; ")}${over.length > 5 ? `; +${over.length - 5} more` : ""}. ` +
      "Open Cabling and apply a fix: move the rack, or add a floor room (IDF) with a fibre uplink.");
  }
  return { plan, racks, design };
}

export async function wifiCablingWorkbook(snapshot, data) {
  const { wifiWorkbook } = await import("../wifi/exports.js");
  const wb = await wifiWorkbook(data.design, {
    projectName: snapshot.project.name,
    date: snapshot.capturedAt?.slice(0, 10),
  });
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

// wifiRuns: see wifiPackageData `runs`; wifiDesigns: the optimised designs' APs for the 3D model, [{ band, sources }].
export async function exportWifiPackage({ snapshot, wifiRuns = null, wifiDesigns = [], docx = null, comparisonDocx = null, wordPrediction = null, getMap, ranges = null, snrRanges = null, thresholdDbm = null, profile = "customer", include3d = true, includeCabling = false, includeBoq = includeCabling, includeWifiRoutes = false, includePredictions = false, includeStatistics = true, bundle = true, viewerCompanion = false, progress = () => {} }) {
  assertReportSnapshot(snapshot);
  const plan = snapshot.project.plan;
  const name = snapshot.project.name || "Indoor plan";
  const meta = documentMetadata(snapshot.reportConfig?.metadata ?? plan.reportCentre?.metadata, {}, name);
  const problems = metadataProblems(meta);
  if (problems.length) throw Error(problems.join(" "));
  const needsCabling = includeCabling || includeBoq || (include3d && includeWifiRoutes);
  const cabling = needsCabling ? await wifiCablingExportData(snapshot) : null;
  const savedRun = snapshot.predictions.wifiRun;
  const needsMaps = includePredictions || includeStatistics || (include3d && (wifiRuns?.length || (savedRun?.jobId && savedRun.result?.floors?.length)));
  if (needsMaps) progress("Pinning the saved Wi-Fi maps");
  const data = needsMaps ? await wifiPackageData({ snapshot, getMap, ranges, snrRanges, thresholdDbm, runs: wifiRuns }) :
    { layers: [], run: null, modelVersion: null };
  const files = [];
  const prefix = shortName(name);
  if (docx) files.push({ path: "02_RF_Predictions/" + prefix + "-wifi-report.docx", bytes: new Uint8Array(await docx.arrayBuffer()) });
  if (comparisonDocx) files.push({ path: "02_RF_Predictions/" + prefix + "-2.4-vs-5GHz-report.docx", bytes: new Uint8Array(await comparisonDocx.arrayBuffer()) });
  if (includeCabling) {
    progress("Building the Wi-Fi cabling plan");
    const { wifiCablingPdf } = await import("./wifiPdf.js");
    files.push({ path: "01_Design/Wi-Fi_Cabling_Plan.pdf", bytes: await wifiCablingPdf(cabling.plan, cabling.design, cabling.racks, meta) });
  }
  if (includeBoq) {
    progress("Building the Wi-Fi BOQ");
    files.push({ path: "03_BOQ/Wi-Fi_BOQ.xlsx", bytes: await wifiCablingWorkbook(snapshot, cabling) });
  }
  if (includePredictions) {
    progress("Building Wi-Fi prediction PDFs");
    const { wifiPredictionPdf } = await import("./wifiPdf.js");
    const groups = Map.groupBy(data.layers, (l) => (l.variant === "optimised" ? "optimised-" : "") + l.frequencyMHz + "MHz-" + l.metric.id.toUpperCase());
    for (const [key, layers] of groups) {
      files.push({ path: "02_RF_Predictions/" + prefix + "-" + key + ".pdf", bytes: await wifiPredictionPdf(layers, plan, meta) });
    }
  }
  let model3d = null;
  if (include3d) {
    progress("Building the 3D model and the offline viewer");
    const { rangesColorFn } = await import("../../utils/heatmapImage.js");
    const heatmaps = data.layers.filter((l) => l.ranges?.length).map((l) => ({
      key: `wifi-${l.variant === "optimised" ? "optimised-" : ""}${l.frequencyMHz}/${l.metric.id}`,
      label: `${l.variant === "optimised" ? "Optimised · " : ""}${band(l.frequencyMHz)} (${l.frequencyMHz} MHz) - ${l.metric.label}`,
      band: l.band, variant: l.variant, metric: l.metric.id,
      floorId: l.floor.id, xCentersM: l.map.xCentersM, zCentersM: l.map.zCentersM, cellSizeM: l.map.cellSizeM, values: l.map[l.metric.field],
      colorOf: rangesColorFn(l.ranges),
      legend: l.legend,
      grid: l.grid,
      ranges: l.ranges.map(({ min, max, color, name }) => ({ min: Number.isFinite(min) ? min : null, max: Number.isFinite(max) ? max : null, color, name: name || null })),
      legendStats: {
        evaluatedAreaM2: l.stats.areaM2.evaluated, noSignalAreaM2: l.stats.areaM2.noSignal,
        sampleCount: 0, unit: l.metric.unit, target: l.threshold, cumulative: false,
        smooth: l.ranges.some((r) => r.smooth),
      },
      mask: l.mask,
      jobId: l.jobId, modelVersion: data.modelVersion,
      note: `${l.metric.label}. ${l.variant === "optimised" ? "Sionna RT prediction of the optimiser's design for this band" : "Saved Sionna RT prediction"}; colours per grid cell, not interpolated.`,
    }));
    const { customerModelGlb } = await import("./customerModel.js");
    const { viewerHtml } = await import("./viewerHtml.js");
    progress("Loading the viewer script");
    const { default: viewerScript } = await import("virtual:customer-viewer");
    progress(`Writing the 3D model (${heatmaps.length} heatmaps)`);
    const modelPlan = cabling ? { ...cabling.plan, cabling: { ...cabling.plan.cabling, racks: cabling.racks } } : plan;
    const { bytes, summary } = await customerModelGlb(modelPlan, {
      name, snapshotKey: snapshot.snapshotKey, heatmaps, wifiDesigns, network: "wifi", wifiRoutes: includeWifiRoutes ? cabling?.design.runs : undefined,
    });
    progress("Writing the viewer page");
    const embed = !viewerCompanion && bytes.length <= 30 * 1024 * 1024;
    model3d = { ...summary, glbBytes: bytes.length, embedded: embed };
    const footer = [name, meta.documentRef && `${meta.documentRef} Rev ${meta.revision}`, meta.confidentialityText].filter(Boolean).join(" | ");
    files.push({ path: "05_3D_Model/Building_Model.glb", bytes });
    files.push({ path: "05_3D_Model/Interactive_3D_Viewer.html", bytes: new TextEncoder().encode(viewerHtml({ title: `${name} - 3D model`, viewerScript, glb: embed ? bytes : null, footer, splitView: wifiDesigns.length > 0 && heatmaps.length > 1 })) });
  }
  const stat = (s) => ({ evaluatedM2: s.areaM2.evaluated, excludedM2: s.areaM2.excluded, coveragePct: s.coveragePct, noSignalPct: s.noSignalPct, percentiles: s.percentiles, linearMeanDbm: s.linearMeanDbm });
  const statistics = data.layers.map((l) => ({ floorId: l.floor.id, floor: l.floor.name, design: l.variant || "current", frequencyMHz: l.frequencyMHz, metric: l.metric.id, label: l.metric.label, unit: l.metric.unit, threshold: l.threshold, ...stat(l.stats) }));
  const csv = ["floor,design,frequency_mhz,metric,threshold,evaluated_m2,coverage_pct,p10,median,p90,no_signal_pct",
    ...statistics.map((r) => [JSON.stringify(r.floor), r.design, r.frequencyMHz, r.metric, r.threshold ?? "", r.evaluatedM2.toFixed(2), r.coveragePct?.toFixed(2) ?? "",
      r.percentiles?.p10?.toFixed(2) ?? "", r.percentiles?.p50?.toFixed(2) ?? "", r.percentiles?.p90?.toFixed(2) ?? "", (r.noSignalPct ?? 0).toFixed(2)].join(","))];
  if (includeStatistics && (profile === "internal" || statistics.length)) {
    files.push({ path: "07_Engineering_Data/Coverage_Statistics.json", bytes: new TextEncoder().encode(JSON.stringify({
      snapshotKey: snapshot.snapshotKey, policy: data.layers[0]?.stats.policy || null, statistics,
      ...(profile === "internal" ? { jobId: data.run.jobId, modelVersion: data.modelVersion, assumptions: data.run.result.assumptions || [], warnings: data.run.result.exportWarnings || [] } : {}),
    }, null, 2)) });
    files.push({ path: "07_Engineering_Data/Coverage_Statistics.csv", bytes: new TextEncoder().encode(csv.join("\r\n")) });
  }
  if (!files.length) throw Error("The selected export has no files to generate.");
  if (!bundle && files.length === 1) {
    const file = files[0];
    return { blob: new Blob([file.bytes]), name: file.path.split("/").pop() };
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
    ...(data.run ? ["Prediction maps use the saved Wi-Fi run."] : include3d ? ["The 3D model has no prediction heatmaps."] : []),
    ...(data.run ? ["Coverage statistics are area-weighted over the prediction area (partial cells, holes and exclusions count their inside share)."] : []),
    ...(include3d ? ["05_3D_Model/Interactive_3D_Viewer.html opens in a desktop browser without a server or internet connection."] : []),
    ...(includeCabling ? ["01_Design contains the Wi-Fi cabling plan."] : []),
    ...(includeBoq ? ["03_BOQ contains the current routing and equipment quantities."] : []),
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
    predictions: data.run ? (data.runs || [{ run: data.run }]).map(({ run, variant = "current" }) => ({ network: "wifi", design: variant, jobId: run.jobId, modelVersion: run.result?.model?.modelVersion || data.modelVersion, finishedAt: run.finishedAt || null })) : [],
    statisticsPolicy: data.layers[0]?.stats.policy || null,
    warnings: data.run?.result.exportWarnings || [],
    ...(docx && wordPrediction?.jobId ? { wordPrediction } : {}),
    ...(model3d ? { model3d } : {}),
    includedFiles: [...files.map((f) => f.path), "README.txt", "Report_Manifest.json"],
    checksums,
  };
  zip.file("Report_Manifest.json", JSON.stringify(manifest, null, 2));
  return { blob: await zip.generateAsync({ type: "blob" }), name: `${prefix}-wifi-report-package.zip`, manifest };
}
