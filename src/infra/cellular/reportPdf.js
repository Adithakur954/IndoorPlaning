import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { renderFloorImage, bandLabel } from "../../utils/reportImages.js";
import { rangesColorFn } from "../../utils/heatmapImage.js";
import { carrierHeading, signalName } from "./reportData.js";
import { PAGE_SIZES, documentControlRows, sectionOn } from "../export/reportCentre.js";
import { equipmentSymbol, equipmentSymbols } from "./equipmentSymbols.js";
import { reportSectorStyles, trunkBranches } from "./reportTopology.js";
import { schematicFeeds } from "./schematicWires.js";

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
const metricName = (item) => item.label?.short || (item.metric === "sinr" ? "SINR" : signalName(item.carrier));
const signalThreshold = (item) => `${metricName(item)} >= ${item.threshold} ${item.unit || "dBm"}`;
const provenance = (item) => `Run ${item.run.jobId || "unknown"} | ${item.run.finishedAt || "Date unavailable"} | Model ${item.model || "not recorded"} | Snapshot ${(item.snapshotKey || "not recorded").slice(0, 16)}`;

function truncate(font, value, size, width) {
  const full = clean(value);
  if (font.widthOfTextAtSize(full, size) <= width) return full;
  let shortened = full;
  while (shortened.length && font.widthOfTextAtSize(shortened + "...", size) > width) shortened = shortened.slice(0, -1);
  return shortened + "...";
}

async function documentFor(data, title, { drawing = false } = {}) {
  const pdf = await PDFDocument.create();
  const meta = data.meta || null;
  pdf.setTitle(`${data.name} - ${title}`);
  pdf.setSubject("Cellular report from a saved planner design");
  if (meta?.preparedBy || meta?.company) pdf.setAuthor([meta.preparedBy, meta.company].filter(Boolean).join(", "));
  if (meta?.documentRef) pdf.setKeywords([meta.documentRef, `Rev ${meta.revision}`]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  function text(page, value, x, y, size = 11, width = WIDTH - x - PAD, strong = false) {
    const face = strong ? bold : font;
    page.drawText(truncate(face, value, size, width), { x, y, size, font: face, color: INK });
  }
  function page(heading, subheading) {
    const p = pdf.addPage([WIDTH, HEIGHT]);
    if (drawing) {
      p.drawLine({ start: { x: PAD, y: HEIGHT - 77 }, end: { x: WIDTH - PAD, y: HEIGHT - 77 }, thickness: 0.6, color: ACCENT });
    } else {
      p.drawRectangle({ x: 0, y: HEIGHT - 85, width: WIDTH, height: 85, color: PALE });
      p.drawRectangle({ x: PAD, y: HEIGHT - 51, width: 3, height: 30, color: ACCENT });
    }
    const x = drawing ? PAD : PAD + 12;
    text(p, heading, x, HEIGHT - 43, 21, WIDTH - x - PAD, true);
    if (subheading) text(p, subheading, x, HEIGHT - (drawing ? 67 : 71), drawing ? 10 : 11, WIDTH - x - PAD);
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
  // the document control page (first page), with the user's logo when given
  async function control() {
    if (!meta || !sectionOn(meta, "documentControl")) return;
    const p = page(title, data.name);
    if (meta.logo) {
      const bytes = Uint8Array.from(atob(meta.logo.split(",")[1]), (c) => c.charCodeAt(0));
      const image = meta.logo.startsWith("data:image/png") ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
      const scale = Math.min(150 / image.width, 60 / image.height);
      p.drawImage(image, { x: WIDTH - PAD - image.width * scale, y: 525, width: image.width * scale, height: image.height * scale });
    }
    text(p, "Document control", PAD, 468, 16, 400, true);
    documentControlRows(meta, { title, snapshotKey: data.snapshotKey, generatedAt: data.snapshotCapturedAt }).forEach(([label, value], i) => {
      const y = 440 - i * 19;
      if (i % 2 === 0) p.drawRectangle({ x: PAD, y: y - 5, width: WIDTH - 2 * PAD, height: 19, color: PALE });
      text(p, label, PAD + 6, y, 10, 180, true);
      text(p, value, PAD + 200, y, 10, WIDTH - 2 * PAD - 210);
    });
    if (meta.revisions?.length) {
      const top = 440 - 15 * 19 - 10;
      text(p, "Revision history", PAD, top, 11, 300, true);
      meta.revisions.slice(-6).forEach((r, i) => text(p, [r.revision, r.date, r.by, r.note].filter(Boolean).join(" | "), PAD + 6, top - 16 - i * 14, 9));
    }
  }
  async function save() {
    const pages = pdf.getPages();
    const ref = meta?.documentRef ? `${meta.documentRef} Rev ${meta.revision}` : `Revision ${data.revision || "unavailable"}`;
    for (const [index, p] of pages.entries()) {
      const w = p.getWidth();
      p.drawLine({ start: { x: PAD, y: 45 }, end: { x: w - PAD, y: 45 }, thickness: 0.6, color: ACCENT });
      text(p, [data.name, meta?.company || data.settings.company, meta?.preparedBy || data.settings.designer].filter(Boolean).join(" | "), PAD, 29, 9, 646, true);
      text(p, [meta?.site || data.settings.address, data.scope?.label, ref, `Snapshot ${(data.snapshotKey || "not recorded").slice(0, 16)}`].filter(Boolean).join(" | "), PAD, 16, 8, 646);
      if (meta?.confidentialityText) text(p, meta.confidentialityText, PAD, 5, 6.5, WIDTH - 2 * PAD);
      text(p, `Page ${index + 1} / ${pages.length}`, w - 105, 23, 9, 70);
    }
    // A3: the A4 layout scaled up (vectors and text stay sharp)
    const size = PAGE_SIZES[meta?.pageSize] || PAGE_SIZES.A4;
    if (size.id !== "A4") for (const p of pages) p.scale(size.widthPt / WIDTH, size.heightPt / HEIGHT);
    return pdf.save();
  }
  // wrapped text; returns the y below the last line
  function paragraph(page, value, x, y, size, width, lineHeight = size + 3) {
    const words = clean(value).split(" ");
    let line = "";
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (line && font.widthOfTextAtSize(next, size) > width) {
        page.drawText(line, { x, y, size, font, color: INK });
        y -= lineHeight;
        line = word;
      } else line = next;
    }
    if (line) page.drawText(line, { x, y, size, font, color: INK });
    return y - lineHeight;
  }
  await control();
  return { pdf, page, text, paragraph, picture, save, font };
}

function designRoutes(data, floorId, styles) {
  return data.cables.flatMap((cable) => {
    const runs = [];
    let current = [];
    for (const point of cable.route) {
      if (point.floorId === floorId) current.push(point);
      else if (current.length) { runs.push(current); current = []; }
    }
    if (current.length) runs.push(current);
    return runs.map((points) => ({ points, interfloor: cable.fromNode?.floorId !== cable.toNode?.floorId,
      colors: styles.forCable(cable.id).map(({ color }) => color) }));
  });
}

function floorPicture(data, floor, coverage, styles = null) {
  const design = Boolean(styles);
  const eligible = (node) => !Array.isArray(coverage?.carrier.sectorIds) ||
    coverage.carrier.sectorIds.includes(node.sectorId || data.plan.cellular?.sectors?.[0]?.id || "sector-1");
  const aps = [...data.nodes.values()].filter((node) => node.floorId === floor.id &&
    (design || (node.kind === "cellular" && eligible(node))))
    .map((node) => styles?.antenna(node.id) ? { ...node, color: styles.antenna(node.id).color } : node);
  const row = coverage?.pages.find((item) => item.floor.id === floor.id);
  const color = coverage?.flat ? rangesColorFn(coverage.ranges) : null;
  return renderFloorImage({
    plan: data.plan, floorId: floor.id, aps, routes: design ? designRoutes(data, floor.id, styles) : [],
    cells: color ? row?.cells.map((cell) => ({ ...cell, fill: `rgb(${color(cell.dbm).join(",")})` })) : row?.cells,
    ranges: coverage?.ranges, flat: coverage?.flat, legend: [], dimensions: false, roomLabels: design,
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
const white = rgb(1, 1, 1);
const pdfColor = (hex) => rgb(...[1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255));
function symbolAt(page, symbol, x, y, radius = 7) {
  const color = pdfColor(symbol.color);
  if (symbol.round) page.drawCircle({ x, y, size: radius, color });
  else page.drawRectangle({ x: x - radius, y: y - radius, width: 2 * radius, height: 2 * radius, color });
  for (const stroke of symbol.strokes) for (let i = 1; i < stroke.length; i++) {
    const [ax, ay] = stroke[i - 1], [bx, by] = stroke[i];
    page.drawLine({ start: { x: x + ax * radius, y: y - ay * radius }, end: { x: x + bx * radius, y: y - by * radius }, thickness: 1.15, color: white });
  }
}

function equipmentLegend(doc, page, y) {
  Object.values(equipmentSymbols).forEach((symbol, index) => {
    const x = PAD + 8 + index * 104;
    symbolAt(page, symbol, x, y, 6);
    doc.text(page, symbol.label, x + 11, y - 3, 8, 85);
  });
}

const sectorLegendHeight = (styles, width) => Math.ceil((styles.legend.length + 1) / Math.max(1, Math.floor((width - 2 * PAD) / 144))) * 13;
function sectorLegend(doc, page, styles, top, width = WIDTH) {
  const items = [...styles.legend, styles.unassigned];
  const perRow = Math.max(1, Math.floor((width - 2 * PAD) / 144));
  items.forEach((sector, i) => {
    const x = PAD + i % perRow * 144, y = top - Math.floor(i / perRow) * 13;
    page.drawLine({ start: { x, y }, end: { x: x + 17, y }, color: pdfColor(sector.color), thickness: 2.5 });
    doc.text(page, sector.name || sector.id, x + 22, y - 3, 8, 116);
  });
}

function sectorLine(page, start, end, styles, thickness = 1.3) {
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  if (length < 0.01) return;
  styles.forEach(({ color }, index) => {
    page.drawLine({ start, end, thickness, color: pdfColor(color),
      ...(styles.length > 1 ? { dashArray: [4, 4 * (styles.length - 1)], dashPhase: (styles.length - index) * 4 } : {}) });
  });
}

function designFeedStyles(data) {
  const { feeds, nodeFeeds, cableFeeds } = schematicFeeds([...data.nodes.values()], data.cables);
  if (!feeds.length) return reportSectorStyles(data.nodes, data.cables, data.sectors || []);
  const saved = data.plan.designPlan?.feedColors || {};
  const legend = feeds.map((feed) => ({
    ...feed,
    color: /^#[0-9a-f]{6}$/i.test(saved[feed.id]) ? saved[feed.id] : feed.color,
  }));
  const unassigned = { name: "Unfed", color: "#687780" };
  return {
    legend, unassigned,
    antenna: (id) => nodeFeeds.get(id)?.size === 1 ? legend.find((feed) => nodeFeeds.get(id).has(feed.id)) : undefined,
    forCable(id) {
      const assigned = legend.filter((feed) => cableFeeds.get(id)?.has(feed.id));
      return assigned.length ? assigned : [unassigned];
    },
  };
}

const portCaption = (cable) => cable.port?.replace(/^out(\d+)$/, "Out $1").replace(/^\w/, (first) => first.toUpperCase());
const lengthCaption = (cable) =>
  Number.isFinite(cable.length) ? `${cable.estimated ? "~" : ""}${cable.length.toFixed(2)} m` : "";
const shaftCaption = (node) => (node.name || node.id).replace(/^\S+\s+S\d+\s+(?=Shaft)/i, "");

function trunkingPages(doc, data, styles, scope) {
  const feedTitle = (id) => styles.forCable(id).map((feed) => feed.name || feed.id).join(" + ");
  const branches = trunkBranches(data.cables)
    .map(([first, ...next]) => ({
      first,
      edges: [first, ...next].filter(({ fromNode, toNode }) => scope.has(fromNode.floorId) || scope.has(toNode.floorId)),
    }))
    .filter(({ edges }) => edges.length)
    .sort((a, b) => feedTitle(a.first.id).localeCompare(feedTitle(b.first.id), undefined, { numeric: true })
      || String(a.first.port || "").localeCompare(String(b.first.port || ""), undefined, { numeric: true }));

  if (!branches.length) {
    const page = doc.page("Trunking diagram", data.name);
    doc.text(page, "No inter-floor cables in this scope.", PAD, 475);
    return;
  }

  for (let offset = 0; offset < branches.length; offset += 8) {
    const columns = branches.slice(offset, offset + 8);
    const endpoints = new Set(columns.flatMap(({ edges }) => edges.flatMap(({ fromNode, toNode }) => [fromNode.floorId, toNode.floorId])));
    const floors = [...data.floors].filter((floor) => scope.has(floor.id) || endpoints.has(floor.id)).sort((a, b) => b.elevation - a.elevation);
    const floorIndex = new Map(floors.map((floor, i) => [floor.id, i]));
    const left = PAD + 102;
    const colWidth = Math.min(158, (WIDTH - PAD - left) / columns.length);

    for (let firstRow = 0; firstRow < floors.length; firstRow += 12) {
      const bands = floors.slice(firstRow, firstRow + 12);
      const lastRow = firstRow + bands.length - 1;
      const bandHeight = Math.min(47, 395 / bands.length);
      const centreY = (index) => 457 - (index - firstRow + 0.5) * bandHeight;
      const subtitle = [
        data.name,
        branches.length > 8 ? `Feeders ${offset + 1}?${offset + columns.length}` : "",
        floors.length > 12 ? `${bands[0].name} to ${bands.at(-1).name}` : "",
      ].filter(Boolean).join(" | ");
      const page = doc.page("Trunking diagram", subtitle);
      doc.text(page, "Floor / elevation", PAD + 5, 480, 9, 99, true);
      for (const [i, floor] of bands.entries()) {
        const y = centreY(firstRow + i);
        if (i % 2 === 0) page.drawRectangle({ x: PAD, y: y - bandHeight / 2, width: WIDTH - 2 * PAD, height: bandHeight, color: PALE });
        doc.text(page, floor.name, PAD + 5, y + 2, 9, 95, true);
        if (Number.isFinite(floor.elevation)) doc.text(page, `${floor.elevation} m`, PAD + 5, y - 10, 7.5, 95);
      }
      for (const [index, { first, edges }] of columns.entries()) {
        const x = left + index * colWidth;
        const lane = x + 9;
        page.drawLine({ start: { x, y: 457 }, end: { x, y: 457 - bands.length * bandHeight }, color: rgb(0.78, 0.85, 0.83), thickness: 0.45 });
        const feed = feedTitle(first.id);
        if (index === 0 || feed !== feedTitle(columns[index - 1].first.id)) {
          const next = columns.findIndex(({ first }, i) => i > index && feedTitle(first.id) !== feed);
          const width = (next < 0 ? columns.length - index : next - index) * colWidth;
          const color = pdfColor(styles.forCable(first.id)[0].color);
          page.drawLine({ start: { x: x + 3, y: 482 }, end: { x: x + width - 4, y: 482 }, color, thickness: 1.2 });
          doc.text(page, feed, x + 4, 490, 9, width - 8, true);
        }
        doc.text(page, [portCaption(first), shaftCaption(first.toNode)].filter(Boolean).join(" / "), x + 4, 473, 7.5, colWidth - 7);
        for (const cable of edges) {
          const from = floorIndex.get(cable.fromNode.floorId), to = floorIndex.get(cable.toNode.floorId);
          if (from == null || to == null || Math.max(from, to) < firstRow || Math.min(from, to) > lastRow) continue;
          const down = from < to;
          const present = (row) => row >= firstRow && row <= lastRow;
          const bounded = (row, delta) => row < firstRow ? 456
            : row > lastRow ? 457 - bands.length * bandHeight + 1 : centreY(row) + delta;
          const start = bounded(from, down ? -8 : 8), end = bounded(to, down ? 8 : -8);
          const lineStyles = styles.forCable(cable.id);
          const color = pdfColor(lineStyles[0].color);
          sectorLine(page, { x: lane, y: start }, { x: lane, y: end }, lineStyles, 1.7);
          if (present(from)) {
            page.drawCircle({ x: lane, y: start, size: 2, color });
            const source = cable.id === first.id ? cable.fromNode.name : [cable.fromNode.name, portCaption(cable)].filter(Boolean).join(" / ");
            doc.text(page, source, lane + 6, start - 2, 7, colWidth - 17);
          }
          if (present(to)) {
            page.drawCircle({ x: lane, y: end, size: 2, borderColor: color, borderWidth: 1, color: white });
            doc.text(page, shaftCaption(cable.toNode), lane + 6, end - 2, 7.5, colWidth - 17, true);
            doc.text(page, lengthCaption(cable), lane + 6, end - (down ? 11 : -9), 7, colWidth - 17);
          }
          if (!present(from)) doc.text(page, `From ${floorOf(data, cable.fromNode.floorId)}`, lane + 5, start + (down ? -8 : 5), 6.5, colWidth - 16);
          if (!present(to)) doc.text(page, `To ${floorOf(data, cable.toNode.floorId)}`, lane + 5, end + (down ? 5 : -8), 6.5, colWidth - 16);
        }
      }
      doc.text(page, "Filled dot: feeder output   |   Open dot: destination   |   ~ estimated cable length", PAD, 55, 8);
    }
  }
}

export async function designPdf(data, progress = () => {}) {
  const doc = await documentFor(data, "Cellular design report", { drawing: true });
  const on = (id) => sectionOn(data.meta, id);
  const reportFloors = [...(data.reportFloors || data.floors)].sort((a, b) => b.elevation - a.elevation);
  const reportFloorIds = new Set(reportFloors.map((floor) => floor.id));
  const styles = designFeedStyles(data);
  const sources = [...data.nodes.values()].filter((node) => node.dasType === "source");
  const antennaCount = (id) => [...data.nodes.values()].filter((node) => node.kind === "cellular" && node.floorId === id).length;
  if (on("summary")) {
    rowsPage(doc, "Design summary", data.name, [["Item", 170], ["Design information", 600]], [
      ["Site", data.meta?.site || data.settings.address || data.name],
      ["Scope", data.scope?.label || "Whole building"],
      ["Floors", reportFloors.length],
      ["Recorded floor area", `${(data.scopeArea ?? data.area).toFixed(1)} m²`],
      ["Antennas", reportFloors.reduce((sum, floor) => sum + antennaCount(floor.id), 0)],
      ...sources.map((node) => ["BTS location", `${node.name} - ${floorOf(data, node.floorId)}`]),
      ...data.designCarriers.map((carrier) => ["Carrier", carrierHeading(carrier)]),
    ]);
    rowsPage(doc, "Floor area and equipment", data.name, [["Floor", 222], ["Elevation (m)", 105], ["Area (m²)", 110], ["Antennas", 85], ["Area basis", 245]],
      reportFloors.map((floor) => [floor.name, floor.elevation, floor.area.toFixed(1), antennaCount(floor.id), floor.areaBasis]));
  }
  if (on("schematics")) trunkingPages(doc, data, styles, reportFloorIds);
  if (on("floorPlans")) for (const floor of reportFloors) {
    progress(`Rendering design for ${floor.name}`);
    const hasBts = sources.some((node) => node.floorId === floor.id);
    const page = doc.page(`${floor.name} - ${hasBts ? "BTS and antenna plan" : "Floor and antenna plan"}`, data.name);
    const legendHeight = sectorLegendHeight(styles, WIDTH);
    sectorLegend(doc, page, styles, 64 + legendHeight);
    const imageBottom = 83 + legendHeight;
    await doc.picture(page, await floorPicture(data, floor, null, styles), { x: PAD, y: imageBottom, w: WIDTH - PAD * 2, h: 503 - imageBottom });
    equipmentLegend(doc, page, 58);
  }
  if (!doc.pdf.getPageCount()) throw Error("The design PDF has no selected sections.");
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

const fmt = (value, unit) => Number.isFinite(value) ? `${value.toFixed(1)}${unit ? ` ${unit}` : ""}` : "-";
const area = (value) => Number.isFinite(value) ? value.toFixed(1) : "-";

function roomPages(doc, item) {
  const rows = item.pages.flatMap(({ floor, rooms = [] }) => rooms.map((room) => [
    floor.name, room.name,
    room.empty ? "No evaluated area" : area(room.areaM2.evaluated),
    room.empty ? "-" : `${room.coveredPct.toFixed(1)}%`,
    room.empty ? "-" : fmt(room.percentiles?.p10, item.unit),
    room.empty ? "-" : fmt(room.median, item.unit),
    room.empty ? "-" : `${(room.noSignalPct ?? 0).toFixed(1)}%`,
  ]));
  if (!rows.length) return;
  rowsPage(doc, "Room statistics", `${carrierHeading(item.carrier)} | ${signalThreshold(item)} | area-weighted per room`,
    [["Floor", 140], ["Room", 200], ["Area (m²)", 85], ["Coverage", 85], ["P10", 95], ["Median", 95], ["No signal", 75]], rows);
}

// A histogram (bars) and the CDF (line) of the area-weighted distribution.
function distributionChart(doc, p, stats, item, box) {
  const { histogram, cdf } = stats;
  p.drawRectangle({ x: box.x, y: box.y, width: box.w, height: box.h, borderColor: ACCENT, borderWidth: 0.5 });
  if (!histogram?.length || !cdf?.length) {
    doc.text(p, "No valid samples.", box.x + 8, box.y + box.h / 2, 9);
    return;
  }
  const lo = histogram[0].from, hi = histogram[histogram.length - 1].to;
  const xAt = (v) => box.x + 30 + ((v - lo) / (hi - lo || 1)) * (box.w - 40);
  const yAt = (pctValue) => box.y + 22 + (pctValue / 100) * (box.h - 34);
  const top = Math.max(...histogram.map((b) => b.pct), 1);
  for (const bin of histogram) {
    const h = (bin.pct / top) * (box.h - 34);
    p.drawRectangle({ x: xAt(bin.from) + 1, y: box.y + 22, width: Math.max(1, xAt(bin.to) - xAt(bin.from) - 2), height: h, color: PALE, borderColor: ACCENT, borderWidth: 0.3 });
  }
  let prev = null;
  for (const point of cdf) {
    const next = { x: xAt(point.value), y: yAt(point.pct) };
    if (prev) p.drawLine({ start: prev, end: next, thickness: 1.1, color: INK });
    prev = next;
  }
  if (Number.isFinite(item.threshold) && item.threshold >= lo && item.threshold <= hi)
    p.drawLine({ start: { x: xAt(item.threshold), y: box.y + 20 }, end: { x: xAt(item.threshold), y: box.y + box.h - 8 }, thickness: 0.8, color: rgb(0.75, 0.2, 0.2), dashArray: [3, 2] });
  const step = Math.max(1, Math.ceil(histogram.length / 8));
  histogram.forEach((bin, i) => { if (i % step === 0) doc.text(p, String(bin.from), xAt(bin.from) - 6, box.y + 8, 7, 40); });
  doc.text(p, String(hi), xAt(hi) - 10, box.y + 8, 7, 40);
  for (const v of [0, 50, 100]) doc.text(p, `${v}%`, box.x + 3, yAt(v) - 3, 7, 26);
}

function buildingPage(doc, data, item) {
  const p = doc.page(`${data.scope?.kind === "floors" ? "Selected floors" : "Building"} summary`, `${carrierHeading(item.carrier)} | ${item.label?.long || metricName(item)}`);
  const b = item.building;
  const lines = b ? [
    `Evaluated area ${area(b.areaM2.evaluated)} m² | Coverage ${b.coveredPct.toFixed(1)}% (${signalThreshold(item)}) | No signal ${(b.noSignalPct ?? 0).toFixed(1)}% | Excluded ${area(b.areaM2.excluded)} m²`,
    `Percentiles: min ${fmt(b.percentiles?.min, item.unit)} | P5 ${fmt(b.percentiles?.p5, item.unit)} | P10 ${fmt(b.percentiles?.p10, item.unit)} | median ${fmt(b.median, item.unit)} | P90 ${fmt(b.percentiles?.p90, item.unit)} | P95 ${fmt(b.percentiles?.p95, item.unit)} | max ${fmt(b.percentiles?.max, item.unit)}`,
    ...(Number.isFinite(b.linearMeanDbm) ? [`Linear (mW) area-weighted mean ${fmt(b.linearMeanDbm, "dBm")}; dB values are not averaged arithmetically.`] : []),
  ] : ["No evaluated area."];
  lines.forEach((line, i) => doc.text(p, line, PAD, 489 - i * 14, 9, WIDTH - 2 * PAD, i === 0));
  let y = doc.paragraph(p, `Definition: ${item.label?.definition || "not recorded"}`, PAD, 489 - lines.length * 14, 8, WIDTH - 2 * PAD);
  y = doc.paragraph(p, `Receiver height ${Number.isFinite(item.receiverHeightM) ? `${item.receiverHeightM.toFixed(2)} m above each floor` : "not recorded"}. ${b?.policy || ""}`, PAD, y, 7, WIDTH - 2 * PAD);
  const rows = item.pages.map(({ floor, stats }) => [floor.name, stats ? area(stats.areaM2.evaluated) : "-", stats ? `${stats.coveredPct.toFixed(1)}%` : "No samples",
    fmt(stats?.percentiles?.p10, item.unit), fmt(stats?.median, item.unit), fmt(stats?.percentiles?.p90, item.unit)]);
  const top = y - 12;
  ["Floor", "Area (m²)", "Coverage", "P10", "Median", "P90"].forEach((h, c) => doc.text(p, h, PAD + c * 62, top, 8, 60, true));
  rows.slice(0, 22).forEach((row, r) => row.forEach((v, c) => doc.text(p, v, PAD + c * 62, top - 14 - r * 13, 8, 60)));
  if (rows.length > 22) doc.text(p, `${rows.length - 22} more floors in the compliance workbook.`, PAD, 64, 8);
  if (b) {
    doc.text(p, "Area share per bin (bars, scaled to the largest) and CDF (line, % of area); dashed = threshold", 420, top, 8, 385, true);
    distributionChart(doc, p, b, item, { x: 420, y: 70, w: 385, h: top - 85 });
  }
}

export async function coveragePdfs(data, selection, progress) {
  const files = [];
  const pictures = new Map();
  const picture = (item, floor) => {
    const key = JSON.stringify([item.carrier.id, item.metric, floor.id]);
    if (!pictures.has(key)) pictures.set(key, floorPicture(data, floor, item));
    return pictures.get(key);
  };
  const render = async (doc, item) => {
    for (const { floor, stats } of sectionOn(data.meta, "coverageMaps") ? item.pages : []) {
      progress(`Rendering ${floor.name} at ${item.carrier.freqMHz} MHz`);
      const p = doc.page(floor.name, `${carrierHeading(item.carrier)} | ${metricName(item)}`);
      doc.text(p, `${signalThreshold(item)} | Coverage ${pct(stats)} | Median ${valueStat(stats?.median, item.unit)} | Min ${valueStat(stats?.min, item.unit)} / Max ${valueStat(stats?.max, item.unit)}`, PAD, 489, 10, 710, true);
      doc.text(p, provenance(item), PAD, 473, 8);
      legend(doc, p, item, 697, 102);
      await doc.picture(p, await picture(item, floor), { x: PAD, y: 60, w: 645, h: 397 });
    }
    if (sectionOn(data.meta, "roomStatistics")) roomPages(doc, item);
    if (sectionOn(data.meta, "buildingSummary")) buildingPage(doc, data, item);
  };
  if (selection.includes("coverage")) {
    for (const item of data.coverage) {
      const doc = await documentFor(data, "Cellular coverage");
      await render(doc, item);
      if (!doc.pdf.getPageCount()) throw Error("The coverage PDF has no selected sections.");
      files.push({ suffix: `${carrierHeading(item.carrier)}-${item.carrier.id}-${item.metric}-coverage.pdf`, bytes: await doc.save(), type: "application/pdf" });
    }
  }
  if (selection.includes("coverageBook")) {
    const doc = await documentFor(data, "Frequency-wise prediction");
    rowsPage(doc, "Prediction index", data.scope.label, [["Carrier", 440], ["Metric", 155], ["Coverage", 110]],
      data.coverage.map((item) => [carrierHeading(item.carrier), metricName(item), pct(item.building)]));
    for (const item of data.coverage) await render(doc, item);
    files.push({ suffix: "Frequency_Wise_Prediction.pdf", bytes: await doc.save(), type: "application/pdf", folder: "02_RF_Predictions" });
  }
  if (selection.includes("comparison")) {
    const doc = await documentFor(data, "Cellular coverage comparison");
    const comparable = data.coverage.filter((item) => !item.notComparable);
    const metrics = [...new Set(comparable.map((item) => item.metric))].filter((metric) => comparable.filter((item) => item.metric === metric).length > 1);
    for (const metric of metrics) {
      const sameMetric = comparable.filter((item) => item.metric === metric);
      for (const other of sameMetric.slice(1)) {
        const pair = [sameMetric[0], other];
        const floorPages = pair[0].pages;
        rowsPage(doc, "Coverage comparison", "Each carrier is evaluated against its displayed threshold on the same receiver grid",
          [["Floor", 170], ...pair.map((item) => [`${item.carrier.freqMHz} MHz ${signalThreshold(item)}`, 250]), ["Change (pp)", 100]],
          floorPages.map(({ floor, stats: baseline }) => {
            const stats = other.pages.find((page) => page.floor.id === floor.id)?.stats;
            return [floor.name, pct(baseline), pct(stats), baseline && stats ? (stats.coveredPct - baseline.coveredPct).toFixed(1) : ""];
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
    }
    files.push({ suffix: `coverage-comparison-${metrics.join("-")}.pdf`, bytes: await doc.save(), type: "application/pdf" });
  }
  return files;
}
