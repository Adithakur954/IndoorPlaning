import JSZip from "jszip";
import { buildCellularReportData, carrierHeading } from "./reportData.js";
import { carrierLabel } from "./bands.js";
import { receiverLegend } from "./mapCells.js";
import { cellularOf, mapRanges } from "./model.js";
import { cellularMapStatistics } from "./mapStatistics.js";
import { bandRangeLabel } from "../../utils/thresholdBands.js";
import { assertReportSnapshot, createReportSnapshot, isReportSnapshot } from "../export/reportSnapshot.js";
import { sha256Hex } from "../export/checksum.js";
import { documentControlRows, reportDocumentIds } from "../export/reportCentre.js";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const safeName = (value) => String(value).normalize("NFKC").replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[-.]+|[-.]+$/g, "") || "project";
const shortName = (value) => safeName(value).slice(0, 80);

function documentSuffix(value) {
  const suffix = safeName(value);
  if (suffix.length <= 160) return suffix;
  // The end contains the document type, extension and, for coverage, the carrier ID and metric.
  return `${suffix.slice(0, 79)}-${suffix.slice(-80)}`;
}

export const FOLDERS = Object.freeze([
  { id: "01_Design_Plans", label: "Design report and floor drawings" },
  { id: "02_RF_Predictions", label: "Coverage reports per carrier and metric, comparison and compliance" },
  { id: "03_BOQ", label: "Bill of quantities and costing" },
  { id: "04_Link_Budget", label: "Link budgets, port power and EIRP" },
  { id: "05_3D_Model", label: "Building_Model.glb and the offline Interactive_3D_Viewer.html" },
  { id: "06_Presentation", label: "Presentations" },
  { id: "07_Engineering_Data", label: "Statistics and provenance as data files" },
]);
// local date and time of an export for file names: 20261203-1440
export const exportStamp = (date) => {
  const two = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}`;
};

function folderOf(suffix) {
  if (/design-report\.pdf$/i.test(suffix)) return "01_Design_Plans";
  if (/coverage|comparison|compliance/.test(suffix)) return "02_RF_Predictions";
  if (/boq|costing/.test(suffix)) return "03_BOQ";
  if (/link-budget|Cable_Schedule/.test(suffix)) return "04_Link_Budget";
  if (/\.pptx$/.test(suffix)) return "06_Presentation";
  return "07_Engineering_Data";
}

// statistics and provenance as data (no pricing; internal job references only in the internal profile)
function engineeringDataFiles(data, profile) {
  const stat = (s) => s && { evaluatedM2: s.areaM2.evaluated, excludedM2: s.areaM2.excluded, coveragePct: s.coveredPct, noSignalPct: s.noSignalPct,
    percentiles: s.percentiles, linearMeanDbm: s.linearMeanDbm, histogram: s.histogram };
  const statistics = (data.coverage || []).map((item) => ({
    carrierId: item.carrier.id, carrier: carrierHeading(item.carrier), metric: item.metric, label: item.label?.long, unit: item.unit, threshold: item.threshold,
    definition: item.label?.definition, receiverHeightAboveFloorM: item.receiverHeightM,
    ...(profile === "internal" ? { jobId: item.run.jobId, modelVersion: item.model, assumptions: item.assumptions, warnings: item.warnings } : {}),
    building: stat(item.building),
    floors: item.pages.map((p) => ({ floorId: p.floor.id, floor: p.floor.name, ...stat(p.stats),
      rooms: (p.rooms || []).filter((r) => !r.empty).map((r) => ({ roomId: r.roomId, room: r.name, ...stat(r) })) })),
  }));
  const csv = [["carrier", "metric", "floor", "room", "evaluated_m2", "coverage_pct", "p10", "median", "p90", "no_signal_pct"].join(",")];
  const q = (v) => (v === null || v === undefined ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  for (const item of data.coverage || [])
    for (const p of item.pages) {
      const row = (room, s) => csv.push([carrierHeading(item.carrier), item.label?.short || item.metric, p.floor.name, room, s.areaM2.evaluated.toFixed(2), s.coveredPct.toFixed(2),
        s.percentiles?.p10?.toFixed(2), s.median?.toFixed(2), s.percentiles?.p90?.toFixed(2), (s.noSignalPct ?? 0).toFixed(2)].map(q).join(","));
      if (p.stats) row("(floor)", p.stats);
      for (const r of p.rooms || []) if (!r.empty) row(r.name, r);
    }
  const enc = (text) => new TextEncoder().encode(text);
  return [
    { suffix: "statistics.json", fixedName: "Coverage_Statistics.json", folder: "07_Engineering_Data", type: "application/json",
      bytes: enc(JSON.stringify({ snapshotKey: data.snapshotKey, scope: data.scope?.label, policy: data.coverage?.[0]?.building?.policy || null, statistics }, null, 2)) },
    { suffix: "statistics.csv", fixedName: "Coverage_Statistics.csv", folder: "07_Engineering_Data", type: "text/csv", bytes: enc(csv.join("\r\n")) },
  ];
}

export function cellularReportManifest(data, selection, includedFiles, exportedAt = new Date().toISOString(), checksums = null) {
  const coverageByCarrier = new Map((data.coverage || []).map((item) => [item.carrier.id, item]));
  const predictions = (selection.carrierIds || []).map((carrierId) => {
    const coverage = coverageByCarrier.get(carrierId);
    const run = data.plan.savedResults?.cellular?.runs?.[carrierId];
    return { carrierId, jobId: coverage?.run.jobId || run?.jobId || null, modelVersion: coverage?.model || run?.modelVersion || null };
  }).filter((item) => item.jobId);
  return {
    projectName: data.name,
    projectRevision: data.revision || null,
    documentRef: data.meta?.documentRef || null,
    documentRevision: data.meta?.revision || null,
    pageSize: data.meta?.pageSize || null,
    snapshotKey: data.snapshotKey || null,
    snapshotCapturedAt: data.snapshotCapturedAt || null,
    exportedAt,
    reports: [...selection.reports],
    scope: data.scope ? { kind: data.scope.kind, label: data.scope.label } : null,
    floors: (data.reportFloors || data.floors || []).map(({ id, name }) => ({ id, name })),
    carriers: [...(selection.carrierIds || [])],
    metrics: [...new Set((data.coverage || []).map((item) => item.metric || "rsrp"))],
    predictions,
    assumptions: (data.coverage || []).flatMap((item) => (item.assumptions || []).map((assumption) => ({ carrierId: item.carrier.id, assumption }))),
    warnings: [
      ...(data.budgets || []).flatMap((item) => (item.warnings || []).map((warning) => ({ carrierId: item.carrier.id, warning }))),
      ...(data.coverage || []).flatMap((item) => (item.warnings || []).map((warning) => ({ carrierId: item.carrier.id, warning }))),
    ],
    statisticsPolicy: data.coverage?.[0]?.pages?.find((p) => p.stats)?.stats?.policy || null,
    metricDefinitions: (data.coverage || []).map((item) => ({ carrierId: item.carrier.id, metric: item.metric,
      label: item.label?.long || item.metric, unit: item.unit, definition: item.label?.definition || null, receiverHeightM: item.receiverHeightM ?? null })),
    skipped: (data.skipped || []).map(({ document, carrierId = null, metric = null, reason, status }) => ({ document, carrierId, metric, status, reason })),
    includedFiles: [...includedFiles, "README.txt", "Report_Manifest.json"],
    ...(checksums ? { checksums } : {}),
  };
}

async function feasibility(data) {
  const { default: PptxGenJS } = await import("pptxgenjs");
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";
  pptx.title = `${data.name} - Feasibility`;
  const slide = (title) => {
    const page = pptx.addSlide();
    page.background = { color: "F3F8F6" };
    page.addText(title, { x: 0.55, y: 0.4, w: 12.1, h: 0.48, fontSize: 25, bold: true, color: "153E37" });
    page.addText([data.name, data.meta?.documentRef ? `${data.meta.documentRef} Rev ${data.meta.revision}` : data.revision, data.meta?.confidentialityText].filter(Boolean).join(" | "),
      { x: 0.55, y: 7.14, w: 12.1, h: 0.22, fontSize: 9, color: "36504A" });
    return page;
  };
  const cover = slide("Site feasibility");
  cover.addText(data.name, { x: 0.55, y: 1.4, w: 12.1, h: 0.75, fontSize: 30, bold: true });
  cover.addText([data.settings.address, data.settings.company, data.settings.designer].filter(Boolean).join("\n"),
    { x: 0.55, y: 2.4, w: 12.1, h: 2, fontSize: 16, valign: "top" });
  if (data.meta) {
    const control = slide("Document control");
    control.addTable(documentControlRows(data.meta, { title: "Site feasibility", snapshotKey: data.snapshotKey, generatedAt: data.snapshotCapturedAt })
      .map(([label, value]) => [{ text: label, options: { bold: true } }, value]), { x: 0.55, y: 1.1, w: 12.1, colW: [3, 9.1], fontSize: 12, border: { type: "solid", color: "C8D8D2", pt: 0.5 } });
  }
  const overview = slide("Building and equipment");
  const sources = [...data.nodes.values()].filter((node) => node.dasType === "source");
  overview.addText(`${data.floors.length} floors | ${data.area.toFixed(1)} m² recorded area\n${sources.map((node) =>
    `${node.name} on ${data.floors.find((floor) => floor.id === node.floorId)?.name || "unassigned floor"}`).join("\n")}`,
  { x: 0.55, y: 1.2, w: 12.1, h: 2, fontSize: 15, fit: "shrink", valign: "top" });
  for (let offset = 0; offset < data.floors.length; offset += 12) {
    const list = slide("Floor areas");
    data.floors.slice(offset, offset + 12).forEach((floor, i) =>
      list.addText(`${floor.name}  |  ${floor.area.toFixed(1)} m²  |  ${floor.areaBasis}`,
        { x: 0.55, y: 1.1 + i * 0.46, w: 12.1, h: 0.38, fontSize: 15 }));
  }
  const observations = data.settings.observations.trim();
  for (let offset = 0; offset < observations.length; offset += 900) {
    const page = slide("Survey observations");
    page.addText(observations.slice(offset, offset + 900),
      { x: 0.55, y: 1.2, w: 12, h: 5.4, fontSize: 16, fit: "shrink", valign: "top" });
  }
  for (const photo of data.settings.photos) {
    if (!/^data:image\/(jpeg|png);base64,/.test(photo.data)) throw Error("A survey photo is invalid. Reattach the JPEG or PNG file.");
    const page = slide(photo.name || "Site photograph");
    const ratio = photo.width / photo.height;
    if (!(ratio > 0) || !Number.isFinite(ratio)) throw Error("A survey photo has missing dimensions. Reattach it.");
    const w = Math.min(12.2, 5.8 * ratio);
    const h = w / ratio;
    page.addImage({ data: photo.data, x: (13.33 - w) / 2, y: 1.1 + (5.8 - h) / 2, w, h });
  }
  return pptx.write({ outputType: "arraybuffer" });
}

/** Saved maps of the report as model heatmaps (inside the prediction area only). */
export async function reportHeatmaps(data, legendSource = "auto") {
  const { rangesColorFn } = await import("../../utils/heatmapImage.js");
  const { areaMask } = await import("../prediction/areas.js");
  const { cellWeights } = await import("../prediction/statistics.js");
  const { carriers } = cellularOf(data.plan);
  const legendCarrier = legendSource === "auto"
    ? carriers.find((carrier) => Array.isArray(carrier.rsrpLegend?.edges))
    : carriers.find((carrier) => carrier.id === legendSource);
  const rsrpRanges = mapRanges(data.plan, "rsrp", legendCarrier?.id);
  const out = [];
  for (const item of data.coverage || []) {
    const ranges = item.metric === "rsrp" ? rsrpRanges : item.ranges;
    const colorOf = rangesColorFn(ranges.map((range) => ({ ...range, smooth: !item.flat })));
    for (const page of item.pages) {
      const { map, floor, cells } = page;
      const grid = metricGridOf(map, item.metric);
      if (!grid) continue;
      const { bands: counted, sampleCount, sum } = receiverLegend(cells, ranges);
      // the area in each band, from the same statistics as the legend in the app, so both show the same numbers
      const shares = cellularMapStatistics(map, floor.predictionArea, { metric: item.metric, threshold: item.threshold, ranges })?.areaBands;
      const legend = shares
        ? shares.bands.toReversed().map((band, i) => ({
            color: band.color, min: Number.isFinite(band.min) ? band.min : null, max: Number.isFinite(band.max) ? band.max : null,
            name: band.name || null, label: bandRangeLabel(band, item.unit), areaM2: band.areaM2,
            countAtOrAbove: counted[i]?.countAtOrAbove ?? null,
          }))
        : counted;
      const samples = grid.flatMap((row, iz) => row.map((value, ix) => ({ x:map.xCentersM[ix],z:map.zCentersM[iz],step:map.cellSizeM,value })));
      const weights = cellWeights(samples,floor.predictionArea);
      out.push({
        key: `${item.carrier.id}/${item.metric}`,
        label: `${carrierLabel(item.carrier)} - ${item.label?.short || item.metric}`,
        carrierId:item.carrier.id,carrierLabel:carrierHeading(item.carrier),frequencyMHz:map.frequencyMHz||item.carrier.freqMHz,
        band:String(item.carrier.id),metric:item.metric,variant:"current",
        floorId: floor.id, xCentersM: map.xCentersM, zCentersM: map.zCentersM, cellSizeM: map.cellSizeM, values: grid, colorOf, legend,
        legendStats: { ...(shares ? { evaluatedAreaM2: shares.evaluatedM2, noSignalAreaM2: shares.noSignalM2 } : {}),
          sampleCount, sum, unit: item.unit, target: item.threshold, cumulative: !shares, smooth: !item.flat },
        ranges:ranges.map((r)=>({...r,min:Number.isFinite(r.min)?r.min:null,max:Number.isFinite(r.max)?r.max:null,smooth:!item.flat})),
        grid:{nx:map.xCentersM.length,values:samples.map((s,i)=>weights[i].weight>0&&Number.isFinite(s.value)?s.value:null),
          weights:weights.map((w)=>Math.round(w.weight*16)),cellSizeM:map.cellSizeM},
        mask: [...areaMask({ nx: map.xCentersM.length, nz: map.zCentersM.length, xCentersM: map.xCentersM, zCentersM: map.zCentersM }, floor.predictionArea)].map((v) => v === 1),
        jobId: item.run.jobId, modelVersion: item.model,
        note: `${item.label?.long || item.metric}. Saved carrier prediction; viewer smoothing changes presentation only.`,
      });
    }
  }
  return out;
}
const metricGridOf = (map, metric) => (metric === "sinr" ? map.bestSinrDb : map.bestDbm) || null;

/** Building_Model.glb and Interactive_3D_Viewer.html (model embedded unless it is large or a companion file is chosen). */
async function customerModelFiles(data, selection) {
  const { customerModelGlb } = await import("../export/customerModel.js");
  const { viewerHtml } = await import("../export/viewerHtml.js");
  const { default: viewerScript } = await import("virtual:customer-viewer");
  const antennaPowers = new Map();
  if (selection.viewerEngineering !== false) {
    for (const { carrier, rows } of data.budgets) for (const row of rows) {
      if (!antennaPowers.has(row.node.id)) antennaPowers.set(row.node.id, []);
      antennaPowers.get(row.node.id).push({
        carrierId: carrier.id, carrier: carrierHeading(carrier), operator: carrier.operator || null,
        sector: row.sector ?? null, portDbm: row.power ?? null, eirpDbm: row.eirp ?? null,
      });
    }
  }
  const { bytes, summary } = await customerModelGlb(data.plan, { network: "cellular", name: data.name, snapshotKey: data.snapshotKey, heatmaps: await reportHeatmaps(data, selection.viewerLegendSource),
    floorIds: data.scope.floorIds, antennaPowers, engineering: selection.viewerEngineering !== false });
  const embed = !selection.viewerCompanion && bytes.length <= 30 * 1024 * 1024;
  data.model3d = { ...summary, glbBytes: bytes.length, embedded: embed,
    antennaPowerStatus: selection.viewerEngineering === false ? "hidden" : data.viewerBudgetUnavailable ? "partial or unavailable" : antennaPowers.size ? "included" : "no carriers selected" };
  const footer = [data.name, data.meta?.documentRef && `${data.meta.documentRef} Rev ${data.meta.revision}`, data.meta?.confidentialityText].filter(Boolean).join(" | ");
  return [
    { suffix: "Building_Model.glb", fixedName: "Building_Model.glb", bytes, type: "model/gltf-binary", folder: "05_3D_Model" },
    { suffix: "Interactive_3D_Viewer.html", fixedName: "Interactive_3D_Viewer.html", bytes: new TextEncoder().encode(viewerHtml({ title: `${data.name} - 3D model`, viewerScript, glb: embed ? bytes : null, footer, splitView: selection.viewerSplitView })),
      type: "text/html", folder: "05_3D_Model" },
  ];
}

export async function exportCellularReports({ project: projectArg, snapshot = null, settings, selection, progress, maps = null }) {
  selection = { ...selection, reports: reportDocumentIds(selection.reports) };
  if (!selection.reports.length) throw Error("Select at least one report.");
  const project = isReportSnapshot(snapshot) ? snapshot.project : projectArg;
  if (!project?.plan) throw Error("The saved project snapshot is unavailable.");
  if (isReportSnapshot(snapshot)) assertReportSnapshot(snapshot);
  const exportSnapshot = createReportSnapshot({
    project,
    wifiRun: snapshot?.predictions?.wifiRun,
    optimizerRun: snapshot?.predictions?.optimizer,
    reportConfig: { settings, selection },
    capturedAt: snapshot?.capturedAt,
  });
  assertReportSnapshot(exportSnapshot);
  const data = await buildCellularReportData({ project: exportSnapshot.project, settings: exportSnapshot.reportConfig.settings,
    selection: exportSnapshot.reportConfig.selection, progress, maps, snapshotKey: exportSnapshot.snapshotKey, snapshotCapturedAt: exportSnapshot.capturedAt });
  const files = [];
  const selected = selection.reports;
  const coverageDocs = new Set(["coverage", "coverageBook", "comparison", "compliance"]);
  // one document at a time; with allowPartial a document that cannot be built is listed, not fatal
  const attempt = async (document, build) => {
    if (coverageDocs.has(document) && !data.coverage.length) return;
    if (data.skipped.some((s) => s.document === document && !s.carrierId && !s.metric)) return;
    try {
      files.push(...[].concat(await build()));
    } catch (problem) {
      if (!selection.allowPartial) throw problem;
      data.skipped.push({ document, reason: problem.message, status: "unavailable" });
    }
  };
  if (selected.some((id) => ["design", "coverage", "coverageBook", "comparison"].includes(id))) {
    const { designPdf, coveragePdfs } = await import("./reportPdf.js");
    if (selected.includes("design"))
      await attempt("design", async () => ({ suffix: "design-report.pdf", bytes: await designPdf(data, progress), type: "application/pdf" }));
    if (selected.includes("coverage")) await attempt("coverage", () => coveragePdfs(data, ["coverage"], progress));
    if (selected.includes("coverageBook")) await attempt("coverageBook", () => coveragePdfs(data, ["coverageBook"], progress));
    if (selected.includes("comparison") && data.coverage.filter((c) => !c.notComparable).length > 1)
      await attempt("comparison", () => coveragePdfs(data, ["comparison"], progress));
  }
  for (const kind of ["boq", "link", "compliance", "costing", "cableSchedule"].filter((key) => selected.includes(key))) {
    progress(`Building ${kind === "link" ? "link budget" : kind} workbook`);
    const name = kind === "link" ? "link-budget" : kind === "cableSchedule" ? "Cable_Schedule" : kind;
    if (kind === "boq") {
      const { cellularEngineeringWorkbook } = await import("./reportBoqWorkbook.js");
      await attempt(kind, async () => ({ suffix: `${name}.xlsx`, bytes: await cellularEngineeringWorkbook(data, selection), type: XLSX }));
    } else {
      const { cellularWorkbook } = await import("./reportWorkbook.js");
      await attempt(kind, async () => ({ suffix: `${name}.xlsx`, bytes: await cellularWorkbook(data, kind), type: XLSX }));
    }
  }
  if (selected.includes("model3d")) {
    progress("Building the 3D model and the offline viewer");
    await attempt("model3d", () => customerModelFiles(data, selection));
  }
  if (selected.includes("feasibility")) {
    progress("Building the site feasibility presentation");
    await attempt("feasibility", async () => ({ suffix: "feasibility.pptx", bytes: await feasibility(data), type: PPTX }));
  }
  if (!files.length) throw Error(`No document could be produced. ${(data.skipped || []).map((s) => s.reason).join(" ")}`.trim());
  const name = shortName(data.name);
  const profile = selection.profile === "internal" ? "internal" : "customer";
  if (profile === "internal" || selection.engineeringData) files.push(...engineeringDataFiles(data, profile));
  // every export carries its date and time in its file names ("…-20261203-1440-boq.xlsx"),
  // so a new export never shares a name with an older one still open in Excel
  const exportedAt = new Date(data.snapshotCapturedAt || Date.now());
  const stamp = exportStamp(exportedAt);
  const baseName = (file) => file.fixedName || `${name}-${stamp}-${documentSuffix(file.suffix)}`;
  if (files.length === 1 && !selection.bundle && !data.skipped.length)
    return { blob: new Blob([files[0].bytes], { type: files[0].type }), name: baseName(files[0]) };
  const fileName = (file) => `${file.folder || folderOf(file.suffix)}/${baseName(file)}`;
  const zip = new JSZip();
  const includedFiles = files.map(fileName);
  for (const file of files) zip.file(fileName(file), file.bytes);
  zip.file("README.txt", [
    `${data.name} cellular engineering export`,
    `Exported: ${exportedAt.toLocaleString()}`,
    `Saved project revision: ${data.revision || "not recorded"}`,
    ...(data.meta?.documentRef ? [`Document: ${data.meta.documentRef} revision ${data.meta.revision}`] : []),
    `Snapshot key: ${data.snapshotKey || "not recorded"}`,
    `Export profile: ${profile}${profile === "customer" ? " (no pricing unless the costing workbook was selected; no internal engineering data unless chosen)" : " (includes engineering data)"}`,
    ...(data.meta?.confidentialityText ? [data.meta.confidentialityText] : []),
    "",
    "Folders:",
    ...FOLDERS.filter((f) => includedFiles.some((n) => n.startsWith(`${f.id}/`))).map((f) => `  ${f.id}/  ${f.label}`),
    "",
    "Open PDF, XLSX and PPTX files with a compatible document viewer.",
    ...(includedFiles.some((n) => n.endsWith("Interactive_3D_Viewer.html")) ? [
      "05_3D_Model/Interactive_3D_Viewer.html opens in a desktop browser without a server or internet connection.",
      data.model3d?.embedded === false ? "The model is not embedded (large model): open Building_Model.glb from the viewer's file picker." : "The model is embedded in the viewer page; Building_Model.glb is the same model for other glTF tools.",
    ] : []),
    `Scope: ${data.scope?.label || "Whole building"}`,
    "Reported predictions are saved results; this export does not rerun RF simulations.",
    "Coverage statistics are area-weighted over the prediction area (partial cells, holes and exclusions count their inside share).",
    ...(data.skipped.length ? ["", "Not included (export of the available documents only was chosen):",
      ...data.skipped.map((s) => `- ${s.document}${s.carrierId ? ` / ${s.carrierId}` : ""}${s.metric ? ` / ${s.metric}` : ""}: ${s.reason}`)] : []),
    "",
    "Report_Manifest.json lists every file with its SHA-256 checksum.",
  ].join("\n"));
  const checksums = {};
  for (const file of files) checksums[fileName(file)] = await sha256Hex(file.bytes);
  const manifest = cellularReportManifest(data, selection, includedFiles, undefined, checksums);
  manifest.profile = profile;
  if (data.model3d) manifest.model3d = data.model3d;
  zip.file("Report_Manifest.json", JSON.stringify(manifest, null, 2));
  return { blob: await zip.generateAsync({ type: "blob" }), name: `${name}-cellular-reports-${stamp}.zip` };
}

