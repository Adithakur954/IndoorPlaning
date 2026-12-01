import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { renderFloorImage, bandLabel } from "../../utils/reportImages.js";
import { rangesColorFn } from "../../utils/heatmapImage.js";
import { carrierHeading, signalName } from "./reportData.js";

const INK = rgb(0.12, 0.22, 0.24);
const PALE = rgb(0.92, 0.96, 0.95);
const ACCENT = rgb(0.08, 0.42, 0.36);
const WIDTH = 842;
const HEIGHT = 595;
const PAD = 34;
const clean = (value) => String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[–—−]/g, "-").replace(/≥/g, ">=").replace(/≤/g, "<=")
  .replace(/[^\x20-\x7e\u00a0-\u00ff]/g, " ").replace(/\s+/g, " ").trim();
const pct = (stats) => stats ? `${stats.coveredPct.toFixed(1)}%` : "No receiver samples";
const valueStat = (value, unit) => Number.isFinite(value) ? `${value.toFixed(1)} ${unit}` : `Unavailable ${unit}`;
const metricName = (item) => item.metric === "sinr" ? "SINR" : signalName(item.carrier);
const signalThreshold = (item) => `${metricName(item)} >= ${item.threshold} ${item.unit || "dBm"}`;
const provenance = (item) => `Run ${item.run.jobId || "unknown"} | ${item.run.finishedAt || "Date unavailable"} | Model ${item.model || "not recorded"} | Snapshot ${(item.snapshotKey || "not recorded").slice(0, 16)}`;

function truncate(font, value, size, width) {
  const full = clean(value);
  if (font.widthOfTextAtSize(full, size) <= width) return full;
  let shortened = full;
  while (shortened.length && font.widthOfTextAtSize(shortened + "...", size) > width) shortened = shortened.slice(0, -1);
  return shortened + "...";
}

async function documentFor(data, title) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${data.name} - ${title}`);
  pdf.setSubject("Cellular report from a saved planner design");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  function text(page, value, x, y, size = 11, width = WIDTH - x - PAD, strong = false) {
    const face = strong ? bold : font;
    page.drawText(truncate(face, value, size, width), { x, y, size, font: face, color: INK });
  }
  function page(heading, subheading) {
    const p = pdf.addPage([WIDTH, HEIGHT]);
    p.drawRectangle({ x: 0, y: 510, width: WIDTH, height: 85, color: PALE });
    p.drawRectangle({ x: PAD, y: 544, width: 3, height: 30, color: ACCENT });
    text(p, heading, PAD + 12, 552, 21, 750, true);
    if (subheading) text(p, subheading, PAD + 12, 524, 11);
    return p;
  }
  async function picture(page, map, box) {
    if (!map) {
      text(page, "No drawing geometry on this floor.", box.x + 6, box.y + box.h / 2, 10, box.w - 12);
      return;
    }
    const image = await pdf.embedPng(map.bytes);
    const scale = Math.min(box.w / image.width, box.h / image.height);
    const w = image.width * scale, h = image.height * scale;
    page.drawImage(image, { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, width: w, height: h });
  }
  async function save() {
    const pages = pdf.getPages();
    for (const [index, p] of pages.entries()) {
      p.drawLine({ start: { x: PAD, y: 45 }, end: { x: WIDTH - PAD, y: 45 }, thickness: 0.6, color: ACCENT });
      text(p, [data.name, data.settings.company, data.settings.designer].filter(Boolean).join(" | "), PAD, 29, 9, 646, true);
      text(p, [data.settings.address, `Revision ${data.revision || "unavailable"}`, `Snapshot ${(data.snapshotKey || "not recorded").slice(0, 16)}`].filter(Boolean).join(" | "), PAD, 16, 8, 646);
      text(p, `Page ${index + 1} / ${pages.length}`, WIDTH - 105, 23, 9, 70);
    }
    return pdf.save();
  }
  return { page, text, picture, save };
}

function designRoutes(data, floorId) {
  return data.cables.flatMap((cable) => {
    const runs = [];
    let current = [];
    for (const point of cable.route) {
      if (point.floorId === floorId) current.push(point);
      else if (current.length) { runs.push(current); current = []; }
    }
    if (current.length) runs.push(current);
    return runs.map((points) => ({ points, interfloor: cable.fromNode?.floorId !== cable.toNode?.floorId }));
  });
}

function floorPicture(data, floor, coverage, design = false) {
  const eligible = (node) => !Array.isArray(coverage?.carrier.sectorIds) ||
    coverage.carrier.sectorIds.includes(node.sectorId || data.plan.cellular?.sectors?.[0]?.id || "sector-1");
  const aps = [...data.nodes.values()].filter((node) => node.floorId === floor.id &&
    (design || (node.kind === "cellular" && eligible(node))));
  const row = coverage?.pages.find((item) => item.floor.id === floor.id);
  const color = coverage?.flat ? rangesColorFn(coverage.ranges) : null;
  return renderFloorImage({
    plan: data.plan, floorId: floor.id, aps, routes: design ? designRoutes(data, floor.id) : [],
    cells: color ? row?.cells.map((cell) => ({ ...cell, fill: `rgb(${color(cell.dbm).join(",")})` })) : row?.cells,
    ranges: coverage?.ranges, flat: coverage?.flat, legend: [], dimensions: false,
  });
}

function rowsPage(doc, heading, subheading, columns, rows) {
  const limit = 25;
  for (let offset = 0; offset < Math.max(rows.length, 1); offset += limit) {
    const p = doc.page(heading, subheading);
    for (let i = -1; i < Math.min(limit, rows.length - offset); i++) {
      const y = 481 - (i + 1) * 16;
      if (i % 2 !== 0) p.drawRectangle({ x: PAD, y: y - 4, width: WIDTH - PAD * 2, height: 16, color: PALE });
      let x = PAD + 4;
      columns.forEach(([label, width], col) => {
        doc.text(p, i < 0 ? label : rows[offset + i][col], x, y, 9, width - 10, i < 0);
        x += width;
      });
    }
    if (!rows.length) doc.text(p, "No rows for this section.", PAD + 4, 454);
  }
}

const floorOf = (data, id) => data.floors.find((floor) => floor.id === id)?.name || "Unassigned";
function wiringPages(doc, data, cables, heading, caption) {
  for (let offset = 0; offset < Math.max(cables.length, 1); offset += 10) {
    const p = doc.page(heading, caption);
    doc.text(p, "FROM / OUTPUT", 48, 484, 9, 300, true);
    doc.text(p, "TO / INPUT", 538, 484, 9, 250, true);
    for (const [index, cable] of cables.slice(offset, offset + 10).entries()) {
      const y = 450 - index * 42;
      for (const x of [38, 522]) p.drawRectangle({ x, y: y - 13, width: 279, height: 32, color: PALE });
      p.drawLine({ start: { x: 317, y }, end: { x: 522, y }, thickness: 0.9, color: ACCENT });
      p.drawLine({ start: { x: 516, y: y + 3 }, end: { x: 522, y }, thickness: 0.9, color: ACCENT });
      p.drawLine({ start: { x: 516, y: y - 3 }, end: { x: 522, y }, thickness: 0.9, color: ACCENT });
      doc.text(p, cable.fromNode?.name || cable.from, 48, y + 5, 10, 250, true);
      doc.text(p, `${floorOf(data, cable.fromNode?.floorId)}${cable.port ? " / " + cable.port : ""}`, 48, y - 8, 8, 250);
      doc.text(p, cable.toNode?.name || cable.to, 532, y + 5, 10, 250, true);
      doc.text(p, floorOf(data, cable.toNode?.floorId), 532, y - 8, 8, 250);
      doc.text(p, `${cable.length.toFixed(2)} m${cable.estimated ? " estimated" : ""} | ${cable.label || "Cable"}`, 327, y + 7, 8, 184);
    }
    if (!cables.length) doc.text(p, "No cable connections on this section.", PAD, 455);
  }
}

export async function designPdf(data, progress) {
  const doc = await documentFor(data, "Cellular design");
  const p = doc.page("Cellular design", data.name);
  doc.text(p, "Project summary", PAD, 468, 16, 760, true);
  const summary = [
    `${data.floors.length} floors / ${data.area.toFixed(1)} m² of recorded floor area`,
    `${[...data.nodes.values()].filter((node) => node.kind === "cellular").length} antennas / ${data.cables.length} cable runs`,
    `Sources: ${[...data.nodes.values()].filter((node) => node.dasType === "source").map((node) => `${node.name} (${floorOf(data, node.floorId)})`).join(", ") || "None placed"}`,
    ...data.designCarriers.map(carrierHeading),
  ];
  summary.slice(0, 23).forEach((line, i) => doc.text(p, line, PAD, 441 - i * 15));
  const reportFloors = data.reportFloors || data.floors;
  const reportFloorIds = new Set(reportFloors.map((floor) => floor.id));
  rowsPage(doc, "Floor summary", data.name, [["Floor", 310], ["Elevation (m)", 115], ["Area (m²)", 115], ["Area basis", 235]],
    reportFloors.map((floor) => [floor.name, floor.elevation, floor.area.toFixed(1), floor.areaBasis]));
  wiringPages(doc, data, data.cables.filter((cable) => cable.fromNode && cable.toNode && cable.fromNode.floorId !== cable.toNode.floorId &&
    (reportFloorIds.has(cable.fromNode.floorId) || reportFloorIds.has(cable.toNode.floorId))),
    "Trunking diagram", "Inter-floor feeders and their destination equipment");
  for (const floor of data.reportFloors || data.floors) {
    progress(`Rendering design for ${floor.name}`);
    const page = doc.page(floor.name, "Antenna, equipment and cable layout");
    await doc.picture(page, await floorPicture(data, floor, null, true), { x: PAD, y: 60, w: WIDTH - PAD * 2, h: 435 });
    const cables = data.cables.filter((cable) => cable.toNode?.floorId === floor.id);
    if (cables.length) wiringPages(doc, data, cables, `${floor.name} wiring schematic`, "Cable connections and installed or estimated lengths");
  }
  return doc.save();
}

function legend(doc, page, item, x, width) {
  for (const [i, range] of item.ranges.entries()) {
    const hex = /^#([a-f0-9]{6})$/i.exec(range.color)?.[1] || "808080";
    const swatch = rgb(...[0, 2, 4].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255));
    const y = 438 - i * 15;
    page.drawRectangle({ x, y: y - 2, width: 10, height: 10, color: swatch });
    doc.text(page, bandLabel(range), x + 14, y, 8, width - 14);
  }
}

export async function coveragePdfs(data, selection, progress) {
  const files = [];
  const pictures = new Map();
  const picture = (item, floor) => {
    const key = `${item.carrier.id}/${floor.id}`;
    if (!pictures.has(key)) pictures.set(key, floorPicture(data, floor, item));
    return pictures.get(key);
  };
  if (selection.includes("coverage")) {
    for (const item of data.coverage) {
      const doc = await documentFor(data, "Cellular coverage");
      for (const { floor, stats } of item.pages) {
        progress(`Rendering ${floor.name} at ${item.carrier.freqMHz} MHz`);
        const p = doc.page(floor.name, `${carrierHeading(item.carrier)} | ${metricName(item)}`);
        doc.text(p, `${signalThreshold(item)} | Coverage ${pct(stats)} | Median ${valueStat(stats.median, item.unit)} | Min ${valueStat(stats.min, item.unit)} / Max ${valueStat(stats.max, item.unit)}`, PAD, 489, 10, 710, true);
        doc.text(p, provenance(item), PAD, 473, 8);
        legend(doc, p, item, 697, 102);
        await doc.picture(p, await picture(item, floor), { x: PAD, y: 60, w: 645, h: 397 });
      }
      files.push({ suffix: `${carrierHeading(item.carrier)}-${item.carrier.id}-${item.metric}-coverage.pdf`, bytes: await doc.save(), type: "application/pdf" });
    }
  }
  if (selection.includes("comparison")) {
    const doc = await documentFor(data, "Cellular coverage comparison");
    const metrics = [...new Set(data.coverage.map((item) => item.metric))];
    for (const metric of metrics) for (let offset = 0; offset < data.coverage.filter((item) => item.metric === metric).length; offset += 2) {
      const sameMetric = data.coverage.filter((item) => item.metric === metric);
      const pair = sameMetric.slice(offset, offset + 2);
      const floorPages = pair[0].pages;
      rowsPage(doc, "Coverage comparison", "Each carrier is evaluated against its displayed threshold on the same receiver grid",
        [["Floor", 218], ...pair.map((item) => [`${item.carrier.freqMHz} MHz ${signalThreshold(item)}`, 250]), ...(pair.length === 2 ? [["Change (pp)", 104]] : [])],
        floorPages.map(({ floor }, index) => {
          const stats = pair.map((item) => item.pages[index].stats);
          return [floor.name, ...stats.map(pct), ...(stats.length === 2 ? [stats.every(Boolean) ? (stats[1].coveredPct - stats[0].coveredPct).toFixed(1) : ""] : [])];
        }));
      for (const { floor } of floorPages) {
        progress(`Rendering coverage comparison for ${floor.name}`);
        const p = doc.page(`${floor.name} coverage comparison`, "Same floor geometry and receiver grid");
        for (const [i, item] of pair.entries()) {
          const x = PAD + i * 393;
          doc.text(p, carrierHeading(item.carrier), x, 488, 11, 378, true);
          const stats = item.pages.find((row) => row.floor.id === floor.id)?.stats;
          doc.text(p, `${signalThreshold(item)} | Coverage ${pct(stats)}${stats ? ` | Median ${valueStat(stats.median, item.unit)}` : ""}`, x, 471, 9, 378);
          doc.text(p, provenance(item), x, 456, 7, 378);
          legend(doc, p, item, x + 306, 70);
          await doc.picture(p, await picture(item, floor), { x, y: 59, w: 300, h: 387 });
        }
      }
    }
    files.push({ suffix: `coverage-comparison-${metrics.join("-")}.pdf`, bytes: await doc.save(), type: "application/pdf" });
  }
  return files;
}
