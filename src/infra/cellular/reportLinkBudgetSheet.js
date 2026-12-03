// The client-facing downlink link budget: one sheet per carrier, laid out like
// the supplied iBwave "Horizontal Link Budget Report" (title framed by red
// lines, a six-row grey header: section / loss type / manufacturer / model /
// loss per unit / Qty, blank gaps between sections, rows grouped by floor).
// Every column comes from the parts on the evaluated paths, so only the parts
// used in the design appear, with their catalogue (Settings) losses.
import { lossSection } from "./reportEngineering.js";

const GREY = "FF666666";
const LINE = "FF454545";
const RED = "FFCC0A1E";
const INK = "FF191919";
const BAND = "FFD9D9D9";
const WHITE = "FFFFFFFF";
const thin = { style: "thin", color: { argb: LINE } };
const box = { top: thin, left: thin, bottom: thin, right: thin };
const font = (extra = {}) => ({ name: "Calibri", size: 10, color: { argb: INK }, ...extra });

const SECTIONS = [
  ["through", "Coupler", "Thru Loss"],
  ["tap", "Coupler", "Tap Loss"],
  ["splitter", "Splitter", "Loss"],
  ["cable", "Cable", "Attenuation"],
  ["other", "Other", "Loss / Gain"],
];
const SUMMARY = [
  ["Sys Out Pwr", "(dBm)", 12],
  ["Total DAS Gain/Loss", "(dB)", 14],
  ["Antenna Gain *", "(dBi)", 12],
  ["Antenna EIRP", "(dBm)", 13],
  ["Total Passive Gain/Loss", "(dB)", 15],
];

// "1st Floor" -> 1F, "Ground Floor" -> GF, "Basement Floor" -> BF, else the name
export function floorCode(name = "") {
  const level = /^([0-9]+)(?:st|nd|rd|th)?\s*Floor$/i.exec(name)?.[1];
  if (level) return `${level}F`;
  if (/^ground/i.test(name)) return "GF";
  const basement = /^basement\s*(?:floor)?\s*([0-9]*)$/i.exec(name);
  if (basement) return `B${basement[1] || "F"}`;
  return name;
}

// 3500 -> "3.5 GHz", 2140 -> "2.14 GHz"; a frequency that GHz would round stays in MHz (1842.5 MHz)
export const frequencyText = (freqMHz) => (freqMHz >= 1000 && Number.isInteger(freqMHz / 10) ? `${freqMHz / 1000} GHz` : `${freqMHz} MHz`);
const technologyText = (t) => (t === "NR" ? "5G NR" : t === "LTE" ? "4G LTE" : t || "");
export const systemId = (carrier, sector) =>
  [frequencyText(carrier.freqMHz), technologyText(carrier.technology), sector].filter(Boolean).join(" - ");

const signed = (loss) => (Number.isFinite(loss) ? -loss : undefined);
const dbText = (value) => `${value > 0 ? "+" : ""}${value.toFixed(2)} dB`;

// Sheet names: Excel allows 31 characters and no []:*?/\
function sheetName(carrier, used, single) {
  const base = (single ? "Link budget" : [carrier.operator, frequencyText(carrier.freqMHz), carrier.technology, carrier.band].filter(Boolean).join(" "))
    .replace(/[[\]:*?/\\]/g, "-").slice(0, 31).trim() || "Link budget";
  let name = base;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, 31 - ` (${n})`.length)} (${n})`;
  used.add(name.toLowerCase());
  return name;
}

// The part columns of one section: every model on the carrier's paths that
// changes the budget (a zero-loss floor transition or connector is left out).
function sectionModels(rows, key) {
  const models = new Map();
  for (const row of rows)
    for (const step of row.steps) {
      if (lossSection(step) !== key) continue;
      const id = JSON.stringify([key, step.partId || step.model || step.kind]);
      if (!models.has(id))
        models.set(id, { id, model: step.partNumber || step.model || step.partId || step.kind, manufacturer: step.manufacturer || "", steps: [] });
      models.get(id).steps.push(step);
    }
  const matters = (m) => m.steps.some((s) => (s.lossDb || 0) !== 0 || (s.gainDb || 0) !== 0);
  return [...models.values()].filter((m) => key === "cable" || matters(m))
    .sort((a, b) => a.manufacturer.localeCompare(b.manufacturer) || String(a.model).localeCompare(String(b.model), undefined, { numeric: true }));
}

function unitText(model, key) {
  if (key === "cable") {
    const s = model.steps.find((x) => x.lengthM > 0 && Number.isFinite(x.lossDb));
    return s ? `${(-(s.lossDb * 100) / s.lengthM).toFixed(2)} dB/100 m` : "";
  }
  const s = model.steps.find((x) => Number.isFinite(x.lossDb) || Number.isFinite(x.gainDb));
  if (!s) return "";
  const net = ((s.gainDb || 0) - (s.lossDb || 0)) / (s.quantity || 1);
  return dbText(net);
}

function cellValue(steps, key) {
  if (!steps?.length) return undefined;
  if (key === "cable") return steps.every((s) => Number.isFinite(s.lengthM)) ? steps.reduce((t, s) => t + s.lengthM, 0) : undefined;
  return steps.reduce((t, s) => t + (s.quantity || 1), 0);
}

/**
 * carriers: [{ carrier, rows }] with rows from engineeringPath.
 * Adds one sheet per carrier and returns them.
 */
export function clientLinkBudgetSheets(book, data, carriers) {
  const used = new Set();
  const floors = [...(data.floors || [])]
    .map((floor, index) => ({ floor, index }))
    .sort((a, b) => (Number(a.floor.elevation) || 0) - (Number(b.floor.elevation) || 0) || a.index - b.index)
    .map(({ floor }) => floor);
  const order = new Map(floors.map((f, i) => [f.id, i]));
  const exported = new Date();
  return carriers.map(({ carrier, rows }) => {
    const ws = book.addWorksheet(sheetName(carrier, used, carriers.length === 1), {
      properties: { defaultRowHeight: 17 },
      views: [{ state: "frozen", xSplit: 3, ySplit: 0, showGridLines: false }],
      pageSetup: { paperSize: 8, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0,
        margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } },
    });

    // columns: identity | gap | section parts + subtotal | gap ... | summary
    const columns = [{ width: 13, kind: "id" }, { width: 11, kind: "id" }, { width: 30, kind: "id" }];
    const sections = [];
    for (const [key, category, sub] of SECTIONS) {
      const models = sectionModels(rows, key);
      if (!models.length) continue;
      columns.push({ width: 1.6, kind: "gap" });
      const first = columns.length + 1;
      for (const model of models)
        columns.push({ width: Math.max(key === "cable" ? 16 : 13, Math.min(26, String(model.model).length + 2)), kind: "model", model });
      columns.push({ width: 13, kind: "subtotal" });
      sections.push({ key, category, sub, models, first, subtotal: columns.length });
    }
    columns.push({ width: 1.6, kind: "gap" });
    const summaryFirst = columns.length + 1;
    for (const [, , width] of SUMMARY) columns.push({ width, kind: "summary" });
    const last = columns.length;
    ws.columns = columns.map(({ width }) => ({ width }));
    const gaps = columns.map((c, i) => (c.kind === "gap" ? i + 1 : 0)).filter(Boolean);
    const titleWidth = Math.min(last, 12); // the title block stays on the first screen, like the client sheet

    const style = (cell, { fill, bold, color = INK, align = "center", border = box, numFmt, size = 10, wrap = false } = {}) => {
      cell.font = font({ bold, color: { argb: color }, size });
      if (fill) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
      cell.alignment = { horizontal: align, vertical: "middle", wrapText: wrap };
      if (border) cell.border = border;
      if (numFmt) cell.numFmt = numFmt;
    };
    const block = (r1, c1, r2, c2, value, options) => {
      if (r1 !== r2 || c1 !== c2) ws.mergeCells(r1, c1, r2, c2);
      for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) style(ws.getCell(r, c), options);
      ws.getCell(r1, c1).value = value ?? null;
    };
    const redLine = (row, side) => {
      ws.getRow(row).height = 5;
      for (let c = 1; c <= titleWidth; c++) ws.getCell(row, c).border = { [side]: { style: "thick", color: { argb: RED } } };
    };
    const head = { fill: GREY, color: WHITE, wrap: true };

    // title block
    let r = 1;
    redLine(r++, "bottom");
    block(r, 1, r, titleWidth, "Downlink Link Budget Report", { bold: true, size: 14, border: null });
    ws.getRow(r++).height = 24;
    redLine(r++, "top");
    const meta = data.meta || {};
    const info = [
      ["Project name:", meta.site || meta.projectName || data.name],
      ["Design company:", meta.company || data.settings?.company],
      ["Designer:", meta.preparedBy || data.settings?.designer],
      ["System ID:", [carrier.operator, systemId(carrier), carrier.band, carrier.bandwidthMHz && `${carrier.bandwidthMHz} MHz`].filter(Boolean).join(" · ")],
      ["Revision:", [meta.revision && `Rev ${meta.revision}`, data.scope?.label].filter(Boolean).join(" · ")],
      ["Exported:", exported.toLocaleString()],
    ].filter(([, value]) => value);
    for (const [label, value] of info) {
      block(r, 1, r, 2, label, { bold: true, align: "left", border: null });
      block(r, 3, r, titleWidth, value, { align: "left", border: null });
      ws.getRow(r++).height = 15;
    }
    redLine(r++, "bottom");
    redLine(r++, "top");

    // six-row header
    const top = r;
    ["Antenna ID", "Operator", "System ID"].forEach((label, i) => block(top, i + 1, top + 5, i + 1, label, { ...head, bold: true }));
    for (const section of sections) {
      const end = section.subtotal;
      block(top, section.first, top, end, section.category, { ...head, bold: true });
      block(top + 1, section.first, top + 1, end, section.sub, head);
      // manufacturer: one merged cell per run of the same manufacturer
      let start = section.first;
      section.models.forEach((model, i) => {
        const col = section.first + i;
        const next = section.models[i + 1];
        if (!next || next.manufacturer !== model.manufacturer) {
          block(top + 2, start, top + 2, col, model.manufacturer, head);
          start = col + 1;
        }
        block(top + 3, col, top + 3, col, model.model, head);
        block(top + 4, col, top + 4, col, unitText(model, section.key), head);
        block(top + 5, col, top + 5, col, section.key === "cable" ? "Length (m)" : "Qty", head);
      });
      block(top + 2, end, top + 4, end, null, head);
      block(top + 5, end, top + 5, end, "Subtotal (dB)", head);
    }
    block(top, summaryFirst, top, last, "Summary", { ...head, bold: true });
    SUMMARY.forEach(([label, unit], i) => {
      block(top + 1, summaryFirst + i, top + 4, summaryFirst + i, label, head);
      block(top + 5, summaryFirst + i, top + 5, summaryFirst + i, unit, head);
    });
    for (let i = 0; i < 6; i++) ws.getRow(top + i).height = i === 3 ? 30 : 17;
    const gapBorder = { left: thin, right: thin };
    r = top + 6;

    // rows, grouped by floor (lowest floor first)
    const sorted = [...rows].sort((a, b) =>
      (order.get(a.node.floorId) ?? Infinity) - (order.get(b.node.floorId) ?? Infinity)
      || String(a.node.name).localeCompare(String(b.node.name), undefined, { numeric: true }));
    let floorId;
    for (const row of sorted) {
      if (row.node.floorId !== floorId) {
        floorId = row.node.floorId;
        const floor = floors.find((f) => f.id === floorId);
        const count = sorted.filter((x) => x.node.floorId === floorId).length;
        block(r, 1, r, last, `${floor?.name || "Unassigned floor"}  ·  ${count} antenna${count === 1 ? "" : "s"}`, { fill: BAND, bold: true, align: "left" });
        ws.getRow(r++).height = 18;
      }
      const floor = floors.find((f) => f.id === row.node.floorId);
      const code = floor ? floorCode(floor.name) : "";
      // plain antenna numbers get the floor code, as in the client sheet (1F-A1)
      const id = code && /^A\d+$/i.test(row.node.name) ? `${code}-${row.node.name}` : row.node.name;
      const values = new Map([[1, id], [2, carrier.operator || ""], [3, systemId(carrier, row.sector)]]);
      for (const section of sections) {
        const steps = new Map();
        for (const step of row.steps) {
          if (lossSection(step) !== section.key) continue;
          const key = JSON.stringify([section.key, step.partId || step.model || step.kind]);
          (steps.get(key) || steps.set(key, []).get(key)).push(step);
        }
        section.models.forEach((model, i) => values.set(section.first + i, cellValue(steps.get(model.id), section.key)));
        const any = row.steps.some((s) => lossSection(s) === section.key);
        const gain = section.key === "other"
          ? row.steps.filter((s) => lossSection(s) === "other").reduce((t, s) => t + (s.gainDb || 0), 0) : 0;
        values.set(section.subtotal, any && Number.isFinite(row.totals[section.key]) ? gain - row.totals[section.key] : undefined);
      }
      [row.sourcePower, signed(row.loss), row.gain, row.eirp,
        Number.isFinite(row.eirp) && Number.isFinite(row.sourcePower) ? row.eirp - row.sourcePower : undefined]
        .forEach((v, i) => values.set(summaryFirst + i, v));
      for (let c = 1; c <= last; c++) {
        const cell = ws.getCell(r, c);
        const column = columns[c - 1];
        if (column.kind === "gap") {
          cell.border = gapBorder;
          continue;
        }
        const v = values.get(c);
        cell.value = Number.isFinite(v) || typeof v === "string" ? v : null;
        if (column.kind === "id") style(cell, { fill: GREY, color: WHITE });
        else style(cell, { fill: WHITE, align: "right",
          numFmt: column.kind === "model" && column.model && sections.find((s) => s.models.includes(column.model))?.key !== "cable" ? "0" : "0.00" });
      }
      ws.getRow(r++).height = 17;
    }
    if (!sorted.length) {
      block(r, 1, r, last, "No antenna on this carrier has an evaluated feed. See Budget notes.", { align: "left" });
      r++;
    }

    // totals and notes
    r++;
    block(r, 1, r, 2, "Total number of antennas:", { bold: true, align: "left", border: null });
    block(r, 3, r, 3, sorted.length, { align: "left", border: null });
    r += 2;
    const notes = [
      "* 'Antenna Gain' is the datasheet gain of each antenna model in this carrier's band.",
      "Losses are negative dB. Total DAS Gain/Loss = antenna input − Sys Out Pwr. Total Passive Gain/Loss = Antenna EIRP − Sys Out Pwr.",
      ...(rows.some((row) => row.warnings?.includes("Estimated route lengths"))
        ? ["Some cable lengths use an estimated route height; see Budget notes."] : []),
    ];
    for (const note of notes) block(r, 1, r++, last, note, { align: "left", border: null, size: 9 });
    for (const c of gaps) for (let row = top; row < top + 6; row++) ws.getCell(row, c).border = gapBorder;

    ws.views = [{ state: "frozen", xSplit: 3, ySplit: top + 5, topLeftCell: ws.getCell(top + 6, 4).address, showGridLines: false }];
    ws.pageSetup.printTitlesRow = `${top}:${top + 5}`;
    ws.pageSetup.printArea = `A1:${ws.getCell(1, last).address.replace(/\d+$/, "")}${r}`;
    ws.headerFooter = { oddFooter: `&L${(data.meta?.projectName || data.name || "").replace(/&/g, "&&")} · ${exported.toLocaleString()}&RPage &P of &N` };
    return ws;
  });
}
