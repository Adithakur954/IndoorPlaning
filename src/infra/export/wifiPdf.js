import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { buildFloorSvg } from "../wifi/floorSvg.js";
import { svgToPngBlob } from "../core/raster.js";
import { floorRoutingInput } from "../core/planGeometry.js";
import { rangesColorFn } from "../../utils/heatmapImage.js";
import { wifiApLabels } from "../../utils/wifiApNames.js";
import { PAGE_SIZES } from "./reportCentre.js";
import { formatBandArea } from "../../utils/thresholdBands.js";

const ink = rgb(0.11, 0.21, 0.25);
const muted = rgb(0.27, 0.35, 0.38);
const safe = (value) => String(value ?? "").normalize("NFKD").replace(/[^\x20-\x7e]/g, "");

async function drawing(meta) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const { widthPt: width, heightPt: height } = PAGE_SIZES[meta.pageSize];
  const text = (page, value, x, y, size, strong = false) => {
    const face = strong ? bold : font;
    let line = safe(value);
    while (line && face.widthOfTextAtSize(line, size) > width - x - 25) line = line.slice(0, -1);
    page.drawText(line, { x, y, size, font: face, color: ink });
  };
  const page = (title, detail) => {
    const p = doc.addPage([width, height]);
    text(p, title, 28, height - 36, 19, true);
    text(p, detail, 28, height - 54, 10);
    text(p, [meta.projectName, meta.documentRef, meta.confidentialityText].filter(Boolean).join(" | "), 28, 16, 9);
    text(p, doc.getPageCount(), width - 40, 16, 9);
    return p;
  };
  return { doc, text, page, width, height };
}

export async function wifiCablingPdf(plan, design, racks, meta) {
  const out = await drawing(meta);
  for (const floor of plan.floors) {
    const drawing = buildFloorSvg({ plan, design, racks, floorId: floor.id, risers: plan.cabling?.risers, pathway: plan.cabling?.pathway });
    if (!drawing) continue;
    const { svg, width, height } = drawing;
    const rasterScale = Math.min(1.5, 2400 / Math.max(width, height));
    const image = await out.doc.embedPng(await (await svgToPngBlob(svg, width, height, rasterScale)).arrayBuffer());
    const page = out.page(floor.name, "Wi-Fi cabling plan | Permanent link lengths in metres");
    const size = image.scaleToFit(out.width - 56, out.height - 110);
    page.drawImage(image, { x: (out.width - size.width) / 2, y: 36 + (out.height - 110 - size.height) / 2, ...size });
    out.text(page, "Solid: stated pathway   Dashed: estimated pathway   Racks and risers are labelled", 28, 34, 9);
  }
  if (!out.doc.getPageCount()) out.page("Wi-Fi cabling plan", "No floor drawings are available.");
  return out.doc.save();
}

function mapImage(layer) {
  const { map, metric, mask, ranges } = layer;
  const canvas = document.createElement("canvas");
  canvas.width = map.xCentersM.length;
  canvas.height = map.zCentersM.length;
  const context = canvas.getContext("2d");
  const picture = context.createImageData(canvas.width, canvas.height);
  const paint = rangesColorFn(ranges);
  const grid = map[metric.field];
  grid.forEach((row, z) => row.forEach((value, x) => {
    const i = z * canvas.width + x;
    if (mask[i] && Number.isFinite(value)) picture.data.set([...paint(value), 255], i * 4);
  }));
  context.putImageData(picture, 0, 0);
  return canvas.toDataURL("image/png");
}

export async function wifiPredictionPdf(layers, plan, meta) {
  const out = await drawing(meta);
  const aps = wifiApLabels(plan.sources);
  for (const layer of layers) {
    const { floor, map, metric, stats, legend, frequencyMHz, threshold } = layer;
    const coverage = stats.coveragePct == null ? "" : " | " + stats.coveragePct.toFixed(1) + "% at or above " + threshold + " " + metric.unit;
    const p = out.page(floor.name, [frequencyMHz + " MHz", metric.label].join(" | ") + coverage);
    const x0 = map.xCentersM[0] - map.cellSizeM / 2;
    const z0 = map.zCentersM[0] - map.cellSizeM / 2;
    const w = map.xCentersM.length * map.cellSizeM;
    const h = map.zCentersM.length * map.cellSizeM;
    const scale = Math.min((out.width - 225) / w, (out.height - 116) / h);
    const x = (v) => 28 + (v - x0) * scale;
    const y = (v) => out.height - 72 - (v - z0) * scale;
    const image = await out.doc.embedPng(mapImage(layer));
    p.drawImage(image, { x: x(x0), y: y(z0 + h), width: w * scale, height: h * scale });
    for (const wall of floorRoutingInput(plan, floor.id)?.walls || []) {
      p.drawLine({ start: { x: x(wall.a.x), y: y(wall.a.z) }, end: { x: x(wall.b.x), y: y(wall.b.z) }, color: muted, thickness: 0.55 });
    }
    const activeApIds = new Set((map.accessPoints || []).map((ap) => ap.id));
    for (const ap of plan.sources.filter((s) =>
      s.kind === "wifi" && s.floorId === floor.id && (!activeApIds.size || activeApIds.has(s.id)))) {
      if (ap.x < x0 || ap.x > x0 + w || ap.z < z0 || ap.z > z0 + h) continue;
      const px = x(ap.x), py = y(ap.z);
      p.drawCircle({ x: px, y: py, size: 3.5, color: ink, borderColor: rgb(1, 1, 1), borderWidth: 1.1 });
      const label = aps.get(ap.id) || "AP";
      p.drawRectangle({ x: px + 5, y: py - 4, width: safe(label).length * 5 + 4, height: 11, color: rgb(1, 1, 1) });
      out.text(p, label, px + 7, py - 1, 8, true);
    }
    const lx = out.width - 176;
    let ly = out.height - 81;
    out.text(p, "Legend | area in each band", lx, ly, 10, true);
    // the PDF font has no ">=" sign, en dash or superscript: plain ASCII, so nothing is dropped from a label
    const ascii = (v) => String(v).replace(/≥/g, ">=").replace(/–/g, " to ").replace(/m²/g, "m2");
    const areaUnit = plan.property?.unit === "ft" ? "ft" : "m";
    for (const item of legend) {
      ly -= 17;
      const hex = /^#([0-9a-f]{6})$/i.exec(item.color)?.[1] || "808080";
      const color = hex.match(/../g).map((v) => parseInt(v, 16) / 255);
      p.drawRectangle({ x: lx, y: ly - 2, width: 9, height: 9, color: rgb(...color) });
      const share = stats.areaM2.evaluated && Number.isFinite(item.areaM2)
        ? " " + (100 * item.areaM2 / stats.areaM2.evaluated).toFixed(1) + "% | " + formatBandArea(item.areaM2, areaUnit) : "";
      out.text(p, ascii(item.label + (item.name ? " " + item.name : "") + share), lx + 14, ly, 8);
    }
    if (stats.noSignalPct > 0) out.text(p, "No signal (" + stats.noSignalPct.toFixed(1) + "%)", lx, ly - 17, 9);
  }
  return out.doc.save();
}
