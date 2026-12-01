import JSZip from "jszip";
import { buildCellularReportData } from "./reportData.js";
import { createReportSnapshot, isReportSnapshot } from "../export/reportSnapshot.js";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const shortName = (value) => String(value).normalize("NFKC").replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 80) || "project";

export function cellularReportManifest(data, selection, includedFiles, exportedAt = new Date().toISOString()) {
  const coverageByCarrier = new Map((data.coverage || []).map((item) => [item.carrier.id, item]));
  const predictions = (selection.carrierIds || []).map((carrierId) => {
    const coverage = coverageByCarrier.get(carrierId);
    const run = data.plan.savedResults?.cellular?.runs?.[carrierId];
    return { carrierId, jobId: coverage?.run.jobId || run?.jobId || null, modelVersion: coverage?.model || run?.modelVersion || null };
  }).filter((item) => item.jobId);
  return {
    projectName: data.name,
    projectRevision: data.revision || null,
    snapshotKey: data.snapshotKey || null,
    snapshotCapturedAt: data.snapshotCapturedAt || null,
    exportedAt,
    reports: [...selection.reports],
    floors: (data.reportFloors || data.floors || []).map(({ id, name }) => ({ id, name })),
    carriers: [...(selection.carrierIds || [])],
    metrics: [...new Set((data.coverage || []).map((item) => item.metric || "rsrp"))],
    predictions,
    assumptions: (data.coverage || []).flatMap((item) => (item.assumptions || []).map((assumption) => ({ carrierId: item.carrier.id, assumption }))),
    warnings: [
      ...(data.budgets || []).flatMap((item) => (item.warnings || []).map((warning) => ({ carrierId: item.carrier.id, warning }))),
      ...(data.coverage || []).flatMap((item) => (item.warnings || []).map((warning) => ({ carrierId: item.carrier.id, warning }))),
    ],
    includedFiles: [...includedFiles, "README.txt", "Report_Manifest.json"],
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
    page.addText(`${data.name} | ${data.revision || ""}`, { x: 0.55, y: 7.14, w: 12.1, h: 0.22, fontSize: 9, color: "36504A" });
    return page;
  };
  const cover = slide("Site feasibility");
  cover.addText(data.name, { x: 0.55, y: 1.4, w: 12.1, h: 0.75, fontSize: 30, bold: true });
  cover.addText([data.settings.address, data.settings.company, data.settings.designer].filter(Boolean).join("\n"),
    { x: 0.55, y: 2.4, w: 12.1, h: 2, fontSize: 16, valign: "top" });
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

export async function exportCellularReports({ project: projectArg, snapshot = null, settings, selection, progress }) {
  if (!selection.reports.length) throw Error("Select at least one report.");
  const project = isReportSnapshot(snapshot) ? snapshot.project : projectArg;
  if (!project?.plan) throw Error("The saved project snapshot is unavailable.");
  const exportSnapshot = createReportSnapshot({
    project,
    wifiRun: snapshot?.predictions?.wifiRun,
    optimizerRun: snapshot?.predictions?.optimizer,
    reportConfig: { settings, selection },
    capturedAt: snapshot?.capturedAt,
  });
  const data = await buildCellularReportData({ project: exportSnapshot.project, settings: exportSnapshot.reportConfig.settings,
    selection: exportSnapshot.reportConfig.selection, progress, snapshotKey: exportSnapshot.snapshotKey, snapshotCapturedAt: exportSnapshot.capturedAt });
  const files = [];
  const selected = selection.reports;
  if (selected.includes("design") || selected.includes("coverage") || selected.includes("comparison")) {
    const { designPdf, coveragePdfs } = await import("./reportPdf.js");
    if (selected.includes("design"))
      files.push({ suffix: "design.pdf", bytes: await designPdf(data, progress), type: "application/pdf" });
    files.push(...await coveragePdfs(data, selected, progress));
  }
  for (const kind of ["boq", "link", "compliance", "costing"].filter((key) => selected.includes(key))) {
    progress(`Building ${kind === "link" ? "link budget" : kind} workbook`);
    const { cellularWorkbook } = await import("./reportWorkbook.js");
    files.push({ suffix: `${kind === "link" ? "link-budget" : kind}.xlsx`, bytes: await cellularWorkbook(data, kind), type: XLSX });
  }
  if (selected.includes("feasibility")) {
    progress("Building the site feasibility presentation");
    files.push({ suffix: "feasibility.pptx", bytes: await feasibility(data), type: PPTX });
  }
  const name = shortName(data.name);
  const fileName = (file) => `${name}-${shortName(file.suffix)}`;
  if (files.length === 1 && !selection.bundle)
    return { blob: new Blob([files[0].bytes], { type: files[0].type }), name: fileName(files[0]) };
  const zip = new JSZip();
  const includedFiles = files.map(fileName);
  for (const file of files) zip.file(fileName(file), file.bytes);
  zip.file("README.txt", [
    `${data.name} cellular engineering export`,
    `Saved project revision: ${data.revision || "not recorded"}`,
    `Snapshot key: ${data.snapshotKey || "not recorded"}`,
    "Open PDF, XLSX and PPTX files with a compatible document viewer.",
    "Reported predictions are saved results; this export does not rerun RF simulations.",
  ].join("\n"));
  zip.file("Report_Manifest.json", JSON.stringify(cellularReportManifest(data, selection, includedFiles), null, 2));
  return { blob: await zip.generateAsync({ type: "blob" }), name: `${name}-cellular-reports.zip` };
}

