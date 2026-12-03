import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { renderFloorImage, bandLabel } from "../../utils/reportImages.js";
import { rangesColorFn } from "../../utils/heatmapImage.js";
import { carrierHeading, signalName } from "./reportData.js";
import { PAGE_SIZES, documentControlRows, sectionOn } from "../export/reportCentre.js";
import { equipmentSymbol, equipmentSymbols } from "./equipmentSymbols.js";
import { reportSectorStyles, trunkBranches } from "./reportTopology.js";
import { schematicFeeds } from "./schematicWires.js";
import { sourceNetworkLayouts } from "./reportNetworkLayout.js";
import { dasCatalogue } from "./das.js";
import { render3dImage } from "../../utils/report3d.js";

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
  const catalogue = dasCatalogue(data.plan);
  const eligible = (node) => !Array.isArray(coverage?.carrier.sectorIds) ||
    coverage.carrier.sectorIds.includes(node.sectorId || data.plan.cellular?.sectors?.[0]?.id || "sector-1");
  const aps = [...data.nodes.values()].filter((node) => node.floorId === floor.id &&
    (design || (node.kind === "cellular" && eligible(node))))
    .map((node) => {
      const symbolType = node.kind === "cellular" ? (/panel/i.test(catalogue.antennas?.[node.antennaModelId]?.type || "") ? "directionalAntenna" : "antenna")
        : node.dasType === "splitter" ? `splitter${catalogue.splitters?.[node.partId]?.ways || ""}` : node.dasType;
      return { ...node, symbolType, ...(styles?.antenna(node.id) ? { color: styles.antenna(node.id).color } : {}) };
    });
  const row = coverage?.pages.find((item) => item.floor.id === floor.id);
  const color = coverage?.flat ? rangesColorFn(coverage.ranges) : null;
  return renderFloorImage({
    plan: data.plan, floorId: floor.id, aps, routes: design ? designRoutes(data, floor.id, styles) : [],
    cells: color ? row?.cells.map((cell) => ({ ...cell, fill: `rgb(${color(cell.dbm).join(",")})` })) : row?.cells,
    ranges: coverage?.ranges, flat: coverage?.flat, legend: [], dimensions: false, roomLabels: design, scaleBar: design,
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

function equipmentLegend(doc, page, items, catalogue, top) {
  const symbols = [...new Map(items.map((node) => { const symbol = rfSymbol(node, catalogue); return [symbol.type, symbol]; })).values()];
  const perRow = Math.max(1, Math.floor((WIDTH - 2 * PAD) / 150));
  symbols.forEach((symbol, index) => {
    const x = PAD + 8 + index % perRow * 150, y = top - Math.floor(index / perRow) * 13;
    symbolAt(page, symbol, x, y, 5);
    doc.text(page, symbol.label, x + 10, y - 3, 7.5, 136);
  });
  return Math.max(1, Math.ceil(symbols.length / perRow)) * 13;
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
const reportNodeLabel = (node, allNodes) => {
  const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
  if (node.name && !uuid.test(node.name)) return node.name;
  const kind = node.kind === "cellular" ? "Antenna" : node.dasType === "source" ? "BTS" : node.dasType || "RF device";
  const index = allNodes.filter((item) => item.kind === node.kind && item.dasType === node.dasType)
    .sort((a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true }))
    .findIndex((item) => item.id === node.id) + 1;
  return `${kind} ${index || 1}`;
};

function trunkingPages(doc, data, styles, scope) {
  const feedTitle = (id) => styles.forCable(id).map((feed) => feed.name || feed.id).join(" + ");
  const catalogue = dasCatalogue(data.plan);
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

  // Four vertical feeder lanes per sheet give each floor transition room for
  // its component icon, shaft name, port and cable length.
  for (let offset = 0; offset < branches.length; offset += 4) {
    const columns = branches.slice(offset, offset + 4);
    const endpoints = new Set(columns.flatMap(({ edges }) => edges.flatMap(({ fromNode, toNode }) => [fromNode.floorId, toNode.floorId])));
    const floors = [...data.floors].filter((floor) => scope.has(floor.id) || endpoints.has(floor.id)).sort((a, b) => b.elevation - a.elevation);
    const floorIndex = new Map(floors.map((floor, i) => [floor.id, i]));
    const left = PAD + 102;
    const colWidth = Math.min(180, (WIDTH - PAD - left) / columns.length);

    for (let firstRow = 0; firstRow < floors.length; firstRow += 12) {
      const bands = floors.slice(firstRow, firstRow + 12);
      const lastRow = firstRow + bands.length - 1;
      const bandHeight = Math.min(47, 395 / bands.length);
      const centreY = (index) => 457 - (index - firstRow + 0.5) * bandHeight;
      const subtitle = [
        data.name,
        branches.length > 4 ? `Feeders ${offset + 1}-${offset + columns.length}` : "",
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
          sectorLine(page, { x: lane, y: start }, { x: lane, y: end }, lineStyles, 1.7);
          if (present(from)) {
            symbolAt(page, rfSymbol(cable.fromNode, catalogue), lane, start, 5.5);
            const source = cable.id === first.id ? cable.fromNode.name : [cable.fromNode.name, portCaption(cable)].filter(Boolean).join(" / ");
            doc.text(page, source, lane + 9, start - 2, 7, colWidth - 20);
          }
          if (present(to)) {
            // Match component pictograms with the detailed RF sheet.
            symbolAt(page, rfSymbol(cable.toNode, catalogue), lane, end, 5.5);
            doc.text(page, shaftCaption(cable.toNode), lane + 9, end - 2, 7.5, colWidth - 20, true);
            doc.text(page, lengthCaption(cable), lane + 9, end - (down ? 11 : -9), 7, colWidth - 20);
          }
          if (!present(from)) doc.text(page, `From ${floorOf(data, cable.fromNode.floorId)}`, lane + 5, start + (down ? -8 : 5), 6.5, colWidth - 16);
          if (!present(to)) doc.text(page, `To ${floorOf(data, cable.toNode.floorId)}`, lane + 5, end + (down ? 5 : -8), 6.5, colWidth - 16);
        }
      }
      doc.text(page, "Vertical line: configured feeder   |   component symbol: floor transition   |   ~ estimated cable length", PAD, 55, 8);
    }
  }
}

function rfSymbol(node, catalogue) {
  if (node.kind === "cellular") return /panel/i.test(catalogue.antennas?.[node.antennaModelId]?.type || "")
    ? equipmentSymbols.directionalAntenna : equipmentSymbols.antenna;
  if (node.dasType === "splitter") return equipmentSymbols[`splitter${catalogue.splitters?.[node.partId]?.ways || ""}`] || equipmentSymbols.splitter;
  return equipmentSymbols[node.dasType] || equipmentSymbols.equipment;
}

function rfDistributionPages(doc, data, styles) {
  const nodes = [...data.nodes.values()], graph = sourceNetworkLayouts(nodes, data.cables);
  const catalogue = dasCatalogue(data.plan), index = [];
  const antennasPerSheet = 4;
  const ranksPerSheet = 7;
  const sourceLayouts = graph.networks.filter((item) => item.edges.length);
  const edgeRefs = new Map(data.cables.map((edge, i) => [edge.id, `RF-C${String(i + 1).padStart(3, "0")}`]));
  const displayNodeName = (node) => {
    if (node.name && !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(node.name)) return node.name;
    const category = node.kind === "cellular" ? "Antenna" : node.dasType === "source" ? "BTS" : node.dasType || "RF device";
    return `${category} ${nodes.filter((item) => item.kind === node.kind && item.dasType === node.dasType && item.id.localeCompare(node.id) <= 0).length}`;
  };
  if (!sourceLayouts.length) {
    const page = doc.page("RF distribution | configured sources", data.name);
    doc.text(page, "No connected BTS-to-end-antenna network is configured in this project scope.", PAD, 450, 11, WIDTH - 2 * PAD, true);
  }
  sourceLayouts.forEach((layout, sourceIndex) => {
    const sourceLabel = (layout.sources || [layout.source]).map(displayNodeName).join(" + ");
    const antennas = layout.terminals.filter((node) => node.kind === "cellular")
      .sort((a, b) => (data.floors.find((floor) => floor.id === b.floorId)?.elevation || 0) - (data.floors.find((floor) => floor.id === a.floorId)?.elevation || 0)
        || displayNodeName(a).localeCompare(displayNodeName(b), undefined, { numeric: true }));
    const terminals = antennas.length ? antennas : layout.terminals.length ? layout.terminals : layout.nodes;
    const incoming = new Map(), outgoing = new Map();
    for (const edge of layout.edges) {
      if (!incoming.has(edge.to)) incoming.set(edge.to, []);
      if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
      incoming.get(edge.to).push(edge);
      outgoing.get(edge.from).push(edge);
    }
    const rankById = new Map(layout.columns.flatMap((column, rank) => column.map((node) => [node.id, rank])));
    const ordered = [...layout.nodes].sort((a, b) => (rankById.get(b.id) || 0) - (rankById.get(a.id) || 0));
    const minX = PAD + 110, maxX = WIDTH - PAD - 110;
    for (let batchStart = 0; batchStart < terminals.length; batchStart += antennasPerSheet) {
      const batch = terminals.slice(batchStart, batchStart + antennasPerSheet);
      const slots = new Map(batch.map((node, i) => [node.id, i]));
      const included = new Set(), queue = batch.map((node) => node.id);
      while (queue.length) {
        const id = queue.pop();
        if (included.has(id)) continue;
        included.add(id);
        for (const edge of incoming.get(id) || []) queue.push(edge.from);
      }
      const descendants = new Map();
      for (const node of ordered) {
        if (!included.has(node.id)) continue;
        const leafSlots = new Set(slots.has(node.id) ? [slots.get(node.id)] : []);
        for (const edge of outgoing.get(node.id) || []) {
          for (const slot of descendants.get(edge.to) || []) leafSlots.add(slot);
        }
        descendants.set(node.id, [...leafSlots]);
      }
      const positions = new Map();
      for (const node of included) {
        const leafSlots = descendants.get(node) || [];
        const x = leafSlots.length
          ? minX + leafSlots.reduce((sum, slot) => sum + (batch.length === 1 ? (maxX - minX) / 2 : slot * (maxX - minX) / (batch.length - 1)), 0) / leafSlots.length
          : (minX + maxX) / 2;
        positions.set(node, { x, rank: rankById.get(node) || 0 });
      }
      const byRank = new Map();
      for (const id of included) {
        const rank = positions.get(id).rank;
        if (!byRank.has(rank)) byRank.set(rank, []);
        byRank.get(rank).push(id);
      }
      for (const ids of byRank.values()) {
        ids.sort((a, b) => positions.get(a).x - positions.get(b).x || displayNodeName(layout.nodes.find((node) => node.id === a)).localeCompare(displayNodeName(layout.nodes.find((node) => node.id === b))));
        const minGap = 124;
        for (let i = 1; i < ids.length; i++) {
          const prev = positions.get(ids[i - 1]), current = positions.get(ids[i]);
          if (current.x - prev.x < minGap) current.x = prev.x + minGap;
        }
        const overflow = positions.get(ids.at(-1)).x - maxX;
        if (overflow > 0) for (const id of ids) positions.get(id).x -= overflow;
      }
      const maxRank = Math.max(0, ...[...included].map((id) => positions.get(id).rank));
      const groupRef = `RF-S${String(sourceIndex + 1).padStart(2, "0")}-${String(batchStart / antennasPerSheet + 1).padStart(3, "0")}`;
      const rankStep = ranksPerSheet - 1;
      for (let firstRank = 0; firstRank <= maxRank; firstRank += rankStep) {
        const lastRank = Math.min(maxRank, firstRank + ranksPerSheet - 1);
        const segment = Math.floor(firstRank / rankStep) + 1;
        const pageRef = segment === 1 ? groupRef : `${groupRef}-${segment}`;
        const siblingNote = batchStart + batch.length < terminals.length ? " | additional antenna paths on separate sheets" : "";
        const page = doc.page(`RF distribution | ${sourceLabel}`, `${data.name} | ${pageRef} | antennas ${batchStart + 1}-${batchStart + batch.length} of ${terminals.length}${siblingNote}`);
        const rankGap = lastRank === firstRank ? 52 : Math.min(58, 340 / (lastRank - firstRank));
        const yAt = (rank) => 444 - (rank - firstRank) * rankGap;
        const visible = new Set([...included].filter((id) => {
          const rank = positions.get(id).rank;
          return rank >= firstRank && rank <= lastRank;
        }));
        for (const edge of layout.edges) {
          const a = positions.get(edge.from), b = positions.get(edge.to);
          const fromVisible = visible.has(edge.from), toVisible = visible.has(edge.to);
          if (fromVisible && toVisible) {
            const fromY = yAt(a.rank), toY = yAt(b.rank), midY = (fromY + toY) / 2;
            const feedStyles = styles.forCable(edge.id);
            sectorLine(page, { x: a.x, y: fromY - 22 }, { x: a.x, y: midY }, feedStyles, 1.2);
            sectorLine(page, { x: a.x, y: midY }, { x: b.x, y: midY }, feedStyles, 1.2);
            sectorLine(page, { x: b.x, y: midY }, { x: b.x, y: toY + 22 }, feedStyles, 1.2);
            const port = edge.outputLabel ? `${edge.outputLabel} ` : "";
            const cableCaption = `${port}${edgeRefs.get(edge.id)} ${lengthCaption(edge)}`.trim();
            const labelX = Math.max(PAD + 2, Math.min(WIDTH - PAD - 118, (a.x + b.x) / 2 - 56));
            const siblings = outgoing.get(edge.from) || [];
            const labelShift = (siblings.indexOf(edge) - (siblings.length - 1) / 2) * 7;
            doc.text(page, cableCaption, labelX, midY + 3 + labelShift, 6.6, 116);
          } else if (fromVisible || toVisible) {
            const current = fromVisible ? edge.from : edge.to;
            const p = positions.get(current), y = yAt(p.rank);
            const direction = fromVisible ? "down" : "up";
            const sign = direction === "down" ? -1 : 1;
            page.drawLine({ start: { x: p.x, y: y + sign * 22 }, end: { x: p.x, y: y + sign * 34 }, thickness: 0.9, color: ACCENT, dashArray: [3, 2] });
          }
        }
        for (const id of visible) {
          const node = layout.nodes.find((item) => item.id === id), p = positions.get(id), y = yAt(p.rank);
          const symbol = rfSymbol(node, catalogue);
          const part = node.partId ? catalogue.splitters?.[node.partId] || catalogue.couplers?.[node.partId] || catalogue.inline?.[node.partId] || catalogue.risers?.[node.partId] : null;
          page.drawRectangle({ x: p.x - 56, y: y - 21, width: 112, height: 42, color: white, borderColor: pdfColor(symbol.color), borderWidth: 1.2 });
          symbolAt(page, symbol, p.x - 39, y, 8);
          doc.text(page, displayNodeName(node), p.x - 27, y + 5, 7.3, 80, true);
          doc.text(page, `${symbol.label} | ${floorOf(data, node.floorId)}`, p.x - 27, y - 5, 6.5, 80);
          if (part?.name) doc.text(page, part.name, p.x - 27, y - 15, 6.2, 80);
        }
        const offPageBranches = [...visible].filter((id) => (outgoing.get(id) || []).some((edge) => included.has(edge.to) && !visible.has(edge.to)));
        if (offPageBranches.length) doc.text(page, "Dashed vertical ends continue on the next drawing sheet.", PAD, 71, 7.2, WIDTH - 2 * PAD);
        const warnings = [layout.cyclic.length ? `Cycle/ambiguous path: ${layout.cyclic.join(", ")}` : "", layout.multiInput.length ? `Multiple inputs: ${layout.multiInput.length} multi-input component(s)` : ""].filter(Boolean);
        if (warnings.length) doc.text(page, warnings.join(" | "), PAD, 59, 7.2, WIDTH - 2 * PAD);
        else doc.text(page, "Vertical flow: BTS to RF components to antennas | cable labels show port, reference and length", PAD, 59, 7.2, WIDTH - 2 * PAD);
        index.push([pageRef, sourceLabel, `Antenna paths ${batchStart + 1}-${batchStart + batch.length}; segment ${segment}`]);
      }
    }
  });
  if (index.length) rowsPage(doc, "RF distribution drawing index", data.name, [["Drawing reference", 180], ["Configured source", 250], ["Contents", 340]], index);
  const unconnected = nodes.filter((node) => node.kind === "cellular" && !graph.layouts.some((layout) => layout.nodes.some((item) => item.id === node.id)));
  if (graph.disconnected.length || graph.invalidEdges.length || unconnected.length) {
    rowsPage(doc, "RF network items requiring review", data.name, [["Item", 190], ["Classification", 180], ["Details", 400]], [
      ...unconnected.map((node) => [displayNodeName(node), "Unfed antenna", floorOf(data, node.floorId)]),
      ...graph.disconnected.filter((node) => node.kind !== "cellular").map((node) => [displayNodeName(node), "Disconnected component", `${node.dasType || node.kind} | ${floorOf(data, node.floorId)}`]),
      ...graph.invalidEdges.map((edge) => [edgeRefs.get(edge.id), "Unresolved cable endpoint", `${displayNodeName(data.nodes.get(edge.from) || { id: edge.from })} -> ${displayNodeName(data.nodes.get(edge.to) || { id: edge.to })}`]),
    ]);
  }
}

/** Build just the port-aware RF sheets and index for package-level regression. */
export async function rfDistributionPdf(data) {
  const doc = await documentFor(data, "RF distribution schematic", { drawing: true });
  rfDistributionPages(doc, data, designFeedStyles(data));
  return doc.save();
}

export async function designPdf(data, progress = () => {}) {
  const doc = await documentFor(data, "Cellular design report", { drawing: true });
  const on = (id) => sectionOn(data.meta, id);
  const reportFloors = [...(data.reportFloors || data.floors)].sort((a, b) => b.elevation - a.elevation);
  const reportFloorIds = new Set(reportFloors.map((floor) => floor.id));
  const styles = designFeedStyles(data);
  const catalogue = dasCatalogue(data.plan);
  const sources = [...data.nodes.values()].filter((node) => node.dasType === "source");
  const antennaCount = (id) => [...data.nodes.values()].filter((node) => node.kind === "cellular" && node.floorId === id).length;
  if (on("summary")) {
    const networkLayouts = sourceNetworkLayouts([...data.nodes.values()], data.cables).layouts;
    const sourceLabels = networkLayouts.map((layout) => layout.source.name || layout.source.id);
    const allocatedAntennaIds = new Set(networkLayouts.flatMap((layout) => layout.terminals
      .filter((node) => node.kind === "cellular" && reportFloorIds.has(node.floorId)).map((node) => node.id)));
    const evaluatedArea = data.coverage[0]?.building?.areaM2?.evaluated;
    rowsPage(doc, "Design summary", data.name, [["Item", 170], ["Design information", 600]], [
      ["Site", data.meta?.site || data.settings.address || data.name],
      ["Address", data.settings.address],
      ["Building type", data.settings.buildingType || data.plan.buildingType || data.plan.building?.type],
      ["Scope", data.scope?.label || "Whole building"],
      ["Floors", `${reportFloors.length} (${reportFloors.filter((floor) => /terrace|roof/i.test(floor.name)).map((floor) => floor.name).join(", ") || "no terrace recorded"})`],
      ["Basement floors", reportFloors.filter((floor) => /basement|cellar/i.test(floor.name)).map((floor) => floor.name).join(", ") || "None recorded"],
      ["Total building area", `${data.area.toFixed(1)} m² (${reportFloors[0]?.areaBasis || "recorded floor areas"})`],
      ["Intended design area", `${(data.scopeArea ?? data.area).toFixed(1)} m²`],
      ["Evaluated prediction area", Number.isFinite(evaluatedArea) ? `${evaluatedArea.toFixed(1)} m² (${carrierHeading(data.coverage[0].carrier)} | ${data.coverage[0].metric.toUpperCase()} saved map)` : "Not available (no saved map loaded)"],
      ["Antennas", `${reportFloors.reduce((sum, floor) => sum + antennaCount(floor.id), 0)} (${allocatedAntennaIds.size} physically reachable, ${reportFloors.reduce((sum, floor) => sum + antennaCount(floor.id), 0) - allocatedAntennaIds.size} not physically connected)`],
      ["RF equipment", [...data.nodes.values()].filter((node) => node.kind === "das").length],
      ["BTS / RF sources", sourceLabels.join(", ") || "None configured"],
      ["Shaft locations", [...data.nodes.values()].filter((node) => node.dasType === "riser").map((node) => `${node.name} | ${floorOf(data, node.floorId)}`).join(", ")],
      ["Sectors", `${data.sectors?.length || 0}`],
      ["Operators / configured carriers", `${new Set(data.designCarriers.map((carrier) => carrier.operator || carrier.operatorName).filter(Boolean)).size} / ${data.designCarriers.length}`],
      ["Frequency range", [...new Set(data.designCarriers.map((carrier) => `${carrier.freqMHz} MHz`))].join(", ")],
      ["Antenna configuration", [...new Set([...data.nodes.values()].filter((node) => node.kind === "cellular").map((node) => catalogue.antennas?.[node.antennaModelId]?.name).filter(Boolean))].join(", ") || "Not recorded"],
      ...sources.map((node) => ["BTS location", `${node.name} - ${floorOf(data, node.floorId)}`]),
      ...data.designCarriers.map((carrier) => ["Carrier", carrierHeading(carrier)]),
      ["Network architecture", data.settings.architecture || data.plan.cellular?.architecture],
      ["Designer", data.meta?.preparedBy || data.settings.designer],
      ["Company", data.meta?.company || data.settings.company],
      ["Project reference", data.meta?.projectRef],
      ["Revision", [data.meta?.revision, data.meta?.revisionDate].filter(Boolean).join(" | ")],
    ]);
    rowsPage(doc, "Floor area and equipment", data.name, [["Floor", 222], ["Elevation (m)", 105], ["Area (m²)", 110], ["Antennas", 85], ["Area basis", 245]],
      reportFloors.map((floor) => [floor.name, floor.elevation, floor.area.toFixed(1), antennaCount(floor.id), floor.areaBasis]));
    const allocation = reportFloors.flatMap((floor) => networkLayouts.map((layout) => {
      const antennas = layout.terminals.filter((node) => node.kind === "cellular" && node.floorId === floor.id);
      if (!antennas.length) return null;
      const crossings = layout.edges.filter((edge) => edge.toNode.floorId === floor.id && edge.fromNode.floorId !== floor.id);
      return [floor.name, `${floor.elevation} m`, floor.area.toFixed(1), layout.source.name || layout.source.id,
        crossings.map((edge) => `${edge.id} ${edge.outputLabel || ""}`).join(", ") || "On-floor feed", antennas.length,
        antennas.map((node) => reportNodeLabel(node, [...data.nodes.values()])).join(", "), "0"];
    }).filter(Boolean));
    const fedByFloor = new Map(reportFloors.map((floor) => [floor.id, new Set(networkLayouts.flatMap((layout) => layout.terminals.filter((node) => node.kind === "cellular" && node.floorId === floor.id).map((node) => node.id)))]));
    for (const floor of reportFloors) {
      const unfed = [...data.nodes.values()].filter((node) => node.kind === "cellular" && node.floorId === floor.id && !fedByFloor.get(floor.id).has(node.id));
      if (unfed.length) allocation.push([floor.name, `${floor.elevation} m`, floor.area.toFixed(1), "Unfed", "-", unfed.length, unfed.map((node) => reportNodeLabel(node, [...data.nodes.values()])).join(", "), unfed.length]);
    }
    rowsPage(doc, "Floor-wise sector allocation", "Actual source-to-antenna reachability from the configured RF network", [
      ["Floor", 105], ["Elevation", 65], ["Area m²", 60], ["Source / sector", 90], ["Feeder branches", 115], ["Antennas", 50], ["Antenna IDs", 205], ["Unfed", 50],
    ], allocation);
    if (data.budgets.length) rowsPage(doc, "Carrier feed validation", "Physical graph reachability and evaluated RF feed are reported separately", [
      ["Carrier", 150], ["Physical graph", 110], ["Valid RF feeds", 110], ["Needs review", 110], ["Issues", 240],
    ], data.budgets.map(({ carrier, rows, errors = [], warnings = [] }) => {
      const carrierPhysical = rows.filter((row) => allocatedAntennaIds.has(row.node.id));
      const valid = carrierPhysical.filter((row) => Number.isFinite(row.power) && row.sourceId);
      const review = carrierPhysical.filter((row) => !Number.isFinite(row.power) || !row.sourceId);
      const issues = [...errors, ...warnings, ...review.flatMap((row) => row.warnings || [])];
      return [carrierHeading(carrier), `${carrierPhysical.length} reachable`, `${valid.length} of ${carrierPhysical.length}`, `${review.length}`, [...new Set(issues)].slice(0, 3).join("; ") || "None recorded"];
    }));
  }
  if (on("schematics")) trunkingPages(doc, data, styles, reportFloorIds);
  if (on("rfDistribution")) rfDistributionPages(doc, data, styles);
  const missing3dFloors = [];
  if (on("threeDOverview")) for (const floor of reportFloors) {
    const equipment = [...data.nodes.values()].filter((node) => node.floorId === floor.id && ["cellular", "das"].includes(node.kind)).map((node) => ({
      ...node, kind: node.kind, antennaType: node.kind === "cellular" ? catalogue.antennas?.[node.antennaModelId]?.type : undefined,
      heightM: node.heightM || (node.kind === "das" ? 1.5 : 2.8), color: node.kind === "cellular" ? styles.antenna(node.id)?.color : equipmentSymbol(node).color,
    }));
    const image = await render3dImage({ plan: data.plan, floorId: floor.id, aps: equipment,
      rfLegend: [...styles.legend, styles.unassigned].map(({ name, color }) => ({ label: name || "Unassigned feed", color })),
      title: `${floor.name} | 3D building and RF distribution` });
    if (!image || image.fallback) {
      missing3dFloors.push([floor.name, image?.fallback
        ? "A true 3D render was unavailable; the isometric preview was omitted."
        : "No usable saved floor geometry or image renderer was available."]);
      continue;
    }
    const page = doc.page(`${floor.name} | 3D design overview`, `${data.name} | actual project geometry and configured RF equipment`);
    await doc.picture(page, image, { x: PAD, y: 76, w: WIDTH - 2 * PAD, h: 440 });
  }
  if (missing3dFloors.length) rowsPage(doc, "3D overview generation warnings", data.name,
    [["Floor", 180], ["Warning", 560]], missing3dFloors);
  if (on("floorPlans")) for (const floor of reportFloors) {
    progress(`Rendering design for ${floor.name}`);
    const hasBts = sources.some((node) => node.floorId === floor.id);
    const page = doc.page(`${floor.name} - ${hasBts ? "BTS and antenna plan" : "Floor and antenna plan"}`, data.name);
    const floorEquipment = [...data.nodes.values()].filter((node) => node.floorId === floor.id && ["cellular", "das"].includes(node.kind));
    const legendHeight = sectorLegendHeight(styles, WIDTH);
    sectorLegend(doc, page, styles, 64 + legendHeight);
    const equipmentHeight = equipmentLegend(doc, page, floorEquipment, catalogue, 77 + legendHeight);
    const imageBottom = 83 + legendHeight + equipmentHeight;
    await doc.picture(page, await floorPicture(data, floor, null, styles), { x: PAD, y: imageBottom, w: WIDTH - PAD * 2, h: 503 - imageBottom });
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
