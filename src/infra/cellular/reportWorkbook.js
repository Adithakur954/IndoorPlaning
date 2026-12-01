import { carrierHeading, signalName } from "./reportData.js";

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
    return ws;
  }
  sheet("Summary", [["Item", 28], ["Value", 82]], [
    ["Project", data.name], ["Saved revision", data.revision], ["Export snapshot", data.snapshotKey || "Not recorded"],
    ["Snapshot captured", data.snapshotCapturedAt || "Not recorded"], ["Company", data.settings.company],
    ["Designer", data.settings.designer], ["Site", data.settings.address], ["Floors", data.floors.length],
    ["Recorded floor area (m²)", data.area], ["Cable runs", data.cables.length],
    ...(kind === "boq" ? [["Supply buffer (%)", Number(data.settings.bufferPct)]] : []),
    ...(kind === "costing" ? [["Currency", data.settings.currency]] : []),
  ]);
  if (kind === "boq") {
    sheet("Supply", [["Item code", 18], ["Part ID", 22], ["Item", 44], ["Unit", 10], ["Quantity", 13], ["Buffer", 13], ["Total", 13]],
      data.boq.map((row) => [row.code, row.partId, row.name, row.unit, row.qty, row.buffer, row.total]));
    sheet("Service", [["Rate ID", 22], ["Service", 32], ["Unit", 14], ["Quantity", 15]],
      data.services.map((row) => [row.partId, row.name, row.unit, row.total]));
    sheet("Cable schedule", [["From", 25], ["To", 25], ["Port", 13], ["Cable", 28], ["Length (m)", 13], ["Length basis", 18]],
      data.cables.map((cable) => [cable.fromNode?.name || cable.from, cable.toNode?.name || cable.to,
        cable.port, cable.label, cable.length, cable.estimated ? "Estimated" : "Design length"]));
  }
  if (kind === "link") {
    sheet("Antenna power", [["Carrier", 39], ["Floor", 18], ["Antenna", 23], ["Source", 23], ["Path loss (dB)", 15],
      ["Port power (dBm)", 19], ["Gain (dBi)", 14], ["EIRP (dBm)", 15], ["Power basis", 23]],
      data.budgets.flatMap(({ carrier, rows }) => rows.map((row) => [carrierHeading(carrier),
        data.floors.find((f) => f.id === row.node.floorId)?.name, row.node.name, row.source, row.loss, row.power, row.gain, row.eirp,
        row.source ? "DAS feed" : Number.isFinite(row.power) ? "Entered in plan" : "Unavailable"])));
    sheet("Path steps", [["Carrier", 39], ["Antenna", 21], ["Step", 10], ["Type", 17], ["Component or cable", 46],
      ["Port", 14], ["Cable length (m)", 17], ["Loss (dB)", 13], ["Power after (dBm)", 20]],
      data.budgets.flatMap(({ carrier, rows }) => rows.flatMap((row) => row.steps.map((step, i) => [
        carrierHeading(carrier), row.node.name, i + 1, step.kind, step.label, step.port, step.lengthM, step.lossDb, step.powerAfterDbm,
      ]))));
    sheet("Budget notes", [["Carrier", 39], ["Level", 15], ["Note", 100]], data.budgets.flatMap((item) => [
      ...(item.errors || []).map((error) => [carrierHeading(item.carrier), "Error", error]),
      ...(item.warnings || []).map((warning) => [carrierHeading(item.carrier), "Warning", warning]),
    ]));
  }
  if (kind === "compliance") {
    const ws = sheet("Floor coverage", [["Carrier", 39], ["Floor", 18], ["Metric", 14], ["Threshold", 18],
      ["Coverage", 15], ["Required", 15], ["Status", 18], ["Receiver samples", 18], ["Run ID", 39], ["Run date", 25], ["Model version", 23]],
      data.coverage.flatMap((item) => item.pages.map(({ floor, stats }) => [
        carrierHeading(item.carrier), floor.name, item.metric === "sinr" ? "SINR" : signalName(item.carrier), item.threshold,
        stats ? stats.coveredPct / 100 : null, data.goal === null ? null : data.goal / 100,
        !stats ? "No samples" : data.goal === null ? "No target set" : stats.coveredPct >= data.goal ? "Pass" : "Fail",
        stats?.cells, item.run.jobId, item.run.finishedAt, item.model,
      ])));
    ws.getColumn(5).numFmt = ws.getColumn(6).numFmt = "0.0%";
  }
  if (kind === "costing") {
    const rows = [...data.boq.map((row) => ({ ...row, group: "Supply" })), ...data.services.map((row) => ({ ...row, group: "Service" }))];
    const ws = sheet("Costing", [["Group", 16], ["Rate ID", 22], ["Item", 40], ["Unit", 13], ["Quantity", 13], ["Unit rate", 17], ["Amount", 18]],
      rows.map((row, i) => [row.group, row.partId, row.name, row.unit, row.total, data.rates.get(row.partId),
        { formula: `ROUND(E${i + 2}*F${i + 2},2)`, result: Math.round(row.total * data.rates.get(row.partId) * 100) / 100 }]));
    ws.getColumn(6).numFmt = ws.getColumn(7).numFmt = "#,##0.00";
    ws.addRow(["Total", "", "", "", "", "", { formula: `SUM(G2:G${rows.length + 1})`,
      result: rows.reduce((sum, row) => sum + Math.round(row.total * data.rates.get(row.partId) * 100) / 100, 0) }]).font = { bold: true };
  }
  return book.xlsx.writeBuffer();
}
