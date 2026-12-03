import { carrierHeading, signalName } from "./reportData.js";
import { documentControlRows } from "../export/reportCentre.js";
import { boqEngineeringSheets, cableEngineeringSheets, engineeringSheet, linkEngineeringSheets } from "./reportEngineeringWorkbook.js";
import { quantityFormat } from "./reportBoqWorkbook.js";

export async function cellularWorkbook(data, kind) {
  const module = await import("exceljs/dist/exceljs.min.js");
  const Excel = module.default || module;
  const book = new Excel.Workbook();
  function sheet(name, columns, rows) {
    const ws = book.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
    ws.columns = columns.map(([header, width]) => ({ header, width }));
    ws.getRow(1).font = { bold: true };
    ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8F5F0" } };
    ws.addRows(rows);
    if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
    return ws;
  }
  if (kind === "link") linkEngineeringSheets(book, data);
  if (data.meta) {
    const titles = { boq: "Bill of quantities", link: "Link budget", compliance: "RF prediction analysis", costing: "Costing", cableSchedule: "RF cable schedule" };
    const control = sheet("Document control", [["Item", 28], ["Value", 90]], documentControlRows(data.meta, { title: titles[kind] || kind, snapshotKey: data.snapshotKey, generatedAt: data.snapshotCapturedAt }));
    if (kind === "link") control.state = "hidden";
  }
  if (kind !== "link") sheet("Summary", [["Item", 28], ["Value", 82]], [
    ["Project", data.name], ["Saved revision", data.revision], ["Export snapshot", data.snapshotKey || "Not recorded"],
    ["Snapshot captured", data.snapshotCapturedAt || "Not recorded"], ["Scope", data.scope?.label || "Whole building"],
    ["Company", data.settings.company],
    ["Designer", data.settings.designer], ["Site", data.settings.address], ["Floors", data.floors.length],
    ["Recorded floor area (m²)", data.area], ...(data.scope?.kind === "floors" ? [["Floor area in scope (m²)", data.scopeArea]] : []),
    ["Cable runs", data.cables.length], ...(data.scope?.kind === "floors" ? [["Cable runs in scope (by fed floor)", data.scopeCables.length]] : []),
    ...(data.skipped?.length ? [["Not included", data.skipped.map((s) => s.reason).join(" ")]] : []),
    ...(kind === "boq" ? [["Supply buffer (%)", Number(data.settings.bufferPct)]] : []),
    ...(kind === "costing" ? [["Currency", data.settings.currency]] : []),
  ]);
  if (kind === "boq") {
    const supply = boqEngineeringSheets(book, data);
    const supplySheet = sheet("Supply", [["S. No.", 8], ["Item Code", 23], ["Item Name", 60], ["Unit", 10], ["Quantity", 14],
      ["Buffer Quantity", 17], ["Total Qty", 14]], supply.map((row, i) => {
      const n = i + 5;
      const linked = (column, result) => ({ formula: `'Detailed supply'!${column}${n}`, result });
      return [i + 1, row.code, row.description, row.unit, linked("W", row.qty), linked("Z", row.buffer), linked("AB", row.total)];
    }));
    // whole counts without a trailing "." (metres keep two decimals)
    supply.forEach((row, i) => {
      const cells = supplySheet.getRow(i + 2);
      for (const column of [5, 6, 7]) cells.getCell(column).numFmt = quantityFormat(row.unit, [row.qty, row.buffer, row.total].map(Number));
    });
    sheet("Service", [["S. No.", 8], ["Item Code", 23], ["Item Description", 60], ["Item Category", 20], ["Units", 13], ["Quantity", 15]],
      data.services.map((row, i) => [i + 1, row.code, row.name, "DAS services", row.unit, row.total]));
    if (data.boqByFloor?.length)
      sheet("Supply by floor", [["Floor", 20], ["Item code", 18], ["Part ID", 22], ["Item", 44], ["Unit", 10], ["Quantity", 13], ["Buffer", 13], ["Total", 13]],
        [...data.boqByFloor.flatMap(({ floor, lines }) => lines.map((row) => [floor.name, row.code, row.partId, row.name, row.unit, row.qty, row.buffer, row.total])),
          ...data.boq.filter((row) => row.group === "accessories").map((row) => ["Shared across scope", row.code, row.partId, row.name, row.unit, row.qty, row.buffer, row.total])]);
    const floorName = (id) => data.floors.find((f) => f.id === id)?.name || "Unassigned";
    const scheduled = data.scopeCables || data.cables;
    const ws = sheet("Cable schedule", [["From", 25], ["From floor", 16], ["To", 25], ["Fed floor", 16], ["Port", 13], ["Cable", 28], ["Length (m)", 13], ["Length basis", 18]],
      scheduled.map((cable) => [cable.fromNode?.name || cable.from, floorName(cable.fromNode?.floorId), cable.toNode?.name || cable.to, floorName(cable.toNode?.floorId),
        cable.port, cable.label, cable.length, cable.estimated ? "Estimated" : "Design length"]));
    ws.getColumn(7).numFmt = "0.00";
    if (scheduled.length) ws.addRow(["Total", "", "", "", "", "", { formula: `SUM(G2:G${scheduled.length + 1})`, result: scheduled.reduce((t, c) => t + c.length, 0) }]).font = { bold: true };
    cableEngineeringSheets(book, data);
  }
  if (kind === "link") {
    const groupedNotes = new Map();
    const addNote = (carrier, level, note) => {
      const key = JSON.stringify([level, note]);
      if (!groupedNotes.has(key)) groupedNotes.set(key, { level, note, carriers: new Set() });
      groupedNotes.get(key).carriers.add(carrier);
    };
    const routeNote = "Some cable lengths and losses use estimated route heights. See Length basis in Detailed path steps for the affected runs.";
    for (const item of data.budgets) {
      const carrier = carrierHeading(item.carrier);
      for (const error of item.errors || []) addNote(carrier, "Error", error);
      for (const warning of item.warnings || []) {
        const estimate = /: (estimated cable route height|cable length and calculated loss use an estimated 3D route height\.)$/.test(warning);
        addNote(carrier, "Warning", estimate ? routeNote : warning);
      }
      for (const row of item.rows) {
        for (const warning of row.warnings || []) {
          if (warning === "Estimated route lengths") addNote(carrier, "Warning", routeNote);
          else addNote(carrier, "Antenna", `${row.node.name}: ${warning}`);
        }
      }
    }
    const issues = [...groupedNotes.values()].map(({ level, note, carriers }) => [[...carriers].join("\n"), level, note]);
    const notes = sheet("Budget notes", [["Carrier", 39], ["Level", 15], ["Note", 100]], [["All", "Convention", "Loss and gain are positive magnitudes. Antenna input = source output − passive loss + active gain. Peak EIRP = antenna input + peak antenna gain."],
      ["All", "Client summary", "The horizontal sheet displays losses as negative dB. Total DAS Gain/Loss = antenna input minus system output. Total Passive Gain/Loss follows the supplied workbook heading and equals antenna EIRP minus system output."],
      ["All", "Scope", "The worker evaluates one feed per antenna per selected carrier. Unsupported multiple feeds and loops are reported as errors."],
      ["All", "Blank cells", "A blank value is unavailable, inapplicable or unrecorded. A reported zero is a calculated quantity."],
      ...issues,
    ]);
    notes.getColumn(1).alignment = { wrapText: true, vertical: "top" };
    if (!issues.length) notes.state = "hidden";
  }
  if (kind === "cableSchedule") cableEngineeringSheets(book, data);
  if (kind === "compliance") {
    const name = (item) => item.label?.short || (item.metric === "sinr" ? "SINR" : signalName(item.carrier));
    const status = (stats) => !stats ? "No samples" : data.goal === null ? "No target set" : stats.coveredPct >= data.goal ? "Pass" : "Fail";
    const ws = sheet("Floor coverage", [["Carrier", 39], ["Floor", 18], ["Metric", 24], ["Threshold", 12],
      ["Coverage", 12], ["Required", 12], ["Status", 14], ["Evaluated area (m²)", 18], ["No signal", 12], ["P10", 10], ["Median", 10], ["P90", 10],
      ["Receiver cells", 15], ["Run ID", 39], ["Run date", 25], ["Model version", 23]],
      data.coverage.flatMap((item) => [...item.pages.map(({ floor, stats }) => [
        carrierHeading(item.carrier), floor.name, name(item), item.threshold,
        stats ? stats.coveredPct / 100 : null, data.goal === null ? null : data.goal / 100, status(stats),
        stats?.areaM2.evaluated ?? null, stats ? (stats.noSignalPct ?? 0) / 100 : null,
        stats?.percentiles?.p10 ?? null, stats?.median ?? null, stats?.percentiles?.p90 ?? null,
        stats?.cells, item.run.jobId, item.run.finishedAt, item.model,
      ]), [carrierHeading(item.carrier), data.scope?.kind === "floors" ? "Selected floors" : "Whole building", name(item), item.threshold,
        item.building ? item.building.coveredPct / 100 : null, data.goal === null ? null : data.goal / 100, status(item.building),
        item.building?.areaM2.evaluated ?? null, item.building ? (item.building.noSignalPct ?? 0) / 100 : null,
        item.building?.percentiles?.p10 ?? null, item.building?.median ?? null, item.building?.percentiles?.p90 ?? null,
        item.building?.cells, item.run.jobId, item.run.finishedAt, item.model]]));
    ws.getColumn(5).numFmt = ws.getColumn(6).numFmt = ws.getColumn(9).numFmt = "0.0%";
    ws.getColumn(8).numFmt = "0.0";
    const rooms = sheet("Room coverage", [["Carrier", 39], ["Floor", 18], ["Room", 28], ["Metric", 24], ["Threshold", 12], ["Evaluated area (m²)", 18],
      ["Coverage", 12], ["No signal", 12], ["P10", 10], ["Median", 10], ["P90", 10]],
      data.coverage.flatMap((item) => item.pages.flatMap(({ floor, rooms: list = [] }) => list.map((room) => [
        carrierHeading(item.carrier), floor.name, room.name, name(item), item.threshold, room.empty ? null : room.areaM2.evaluated,
        room.empty ? null : room.coveredPct / 100, room.empty ? null : (room.noSignalPct ?? 0) / 100,
        room.empty ? null : room.percentiles?.p10 ?? null, room.empty ? null : room.median, room.empty ? null : room.percentiles?.p90 ?? null,
      ]))));
    rooms.getColumn(7).numFmt = rooms.getColumn(8).numFmt = "0.0%";
    rooms.getColumn(6).numFmt = "0.0";
    sheet("Definitions", [["Carrier", 39], ["Metric", 28], ["Unit", 8], ["Receiver height (m)", 18], ["Definition", 110]],
      [...data.coverage.map((item) => [carrierHeading(item.carrier), item.label?.long || name(item), item.unit, item.receiverHeightM, item.label?.definition || ""]),
        ["Statistics policy", "", "", "", data.coverage[0]?.building?.policy || ""]]);
    engineeringSheet(book, data, "RF distributions", [["Prediction", [["Carrier", 40], ["Floor", 17], ["Metric", 24], ["Unit", 10], ["Statistic", 14]]],
      ["Area-weighted results", [["Lower or sample level", 20, "0.00"], ["Upper level", 16, "0.00"], ["Area share / CDF", 17, "0.00%"]]]],
    data.coverage.flatMap((item) => [...item.pages, { floor: { name: "Scope total" }, stats: item.building }].flatMap(({ floor, stats }) => {
      const key = [carrierHeading(item.carrier), floor.name, name(item), item.unit];
      return [...(stats?.histogram || []).map((bin) => [...key, "Histogram", bin.from, bin.to, bin.pct / 100]),
        ...(stats?.cdf || []).map((point) => [...key, "CDF", point.value, null, point.pct / 100])];
    })));
  }
  if (kind === "costing") {
    const rows = [...data.boq.map((row) => ({ ...row, group: "Supply" })), ...data.services.map((row) => ({ ...row, group: "Service" }))];
    const priced = (row) => data.rates.has(row.partId);
    const amount = (row) => Math.round(row.total * data.rates.get(row.partId) * 100) / 100;
    const ws = sheet("Costing", [["Group", 16], ["Rate ID", 22], ["Item", 40], ["Unit", 13], ["Quantity", 13], ["Unit rate", 17], ["Amount", 18], ["Price status", 18]],
      rows.map((row, i) => [row.group, row.partId, row.name, row.unit, row.total, priced(row) ? data.rates.get(row.partId) : null,
        priced(row) ? { formula: `ROUND(E${i + 2}*F${i + 2},2)`, result: amount(row) } : null, priced(row) ? "Priced" : "MISSING PRICE"]));
    ws.getColumn(6).numFmt = ws.getColumn(7).numFmt = "#,##0.00";
    const unpriced = rows.filter((row) => !priced(row)).length;
    ws.addRow([unpriced ? `Total of priced items (${unpriced} item${unpriced === 1 ? "" : "s"} without a price)` : "Total", "", "", "", "", "",
      { formula: `SUM(G2:G${rows.length + 1})`, result: rows.filter(priced).reduce((sum, row) => sum + amount(row), 0) }]).font = { bold: true };
    const material = rows.filter((r) => r.group === "Supply" && priced(r)).reduce((sum, r) => sum + amount(r), 0);
    const service = rows.filter((r) => r.group === "Service" && priced(r)).reduce((sum, r) => sum + amount(r), 0);
    const scope = data.scopeArea;
    const costs = sheet("Cost summary", [["Item", 36], ["Value", 24], ["Basis", 75]], [
      ["Material", rows.length ? { formula: `SUMIF(Costing!A2:A${rows.length + 1},"Supply",Costing!G2:G${rows.length + 1})`, result: material } : 0, data.settings.currency],
      ["Services", rows.length ? { formula: `SUMIF(Costing!A2:A${rows.length + 1},"Service",Costing!G2:G${rows.length + 1})`, result: service } : 0, data.settings.currency],
      ["Project total", { formula: "SUM(B2:B3)", result: material + service }, unpriced ? "Priced items only" : data.settings.currency],
      ["Recorded area (m²)", scope],
      ["Cost per m²", scope > 0 ? { formula: "B4/B5", result: (material + service) / scope } : null, data.settings.currency],
      ["Cost per ft²", scope > 0 ? { formula: "B4/(B5*10.7639104167)", result: (material + service) / (scope * 10.7639104167) } : null, data.settings.currency],
    ]);
    costs.getColumn(2).numFmt = "#,##0.00";
    if (data.missingPrices?.length)
      sheet("Price warnings", [["Rate ID", 24], ["Warning", 90]], data.missingPrices.map((id) => [id, "No rate in the rate card: the amount is blank and not in the total. Use 0 for items included at no charge."]));
  }
  return book.xlsx.writeBuffer();
}
