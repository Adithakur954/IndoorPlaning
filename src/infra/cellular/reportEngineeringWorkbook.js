import { carrierHeading } from "./reportData.js";
import { clientLinkBudgetSheets } from "./reportLinkBudgetSheet.js";
import { channelConnections, physicalFeederGroups, physicalShafts, riserChannels, shaftEntries } from "./physicalShafts.js";

const num = "0.00";
const whole = "0";
const cyan = "FFDFF1EC";
const navy = "FF153E37";
const floorName = (data, id) => data.floors.find((f) => f.id === id)?.name ?? id;
const formula = (expression, result) => ({ formula: expression, result });

export function engineeringSheet(book, data, name, groups, rows, { freeze = 2, print = true, title = name, note } = {}) {
  const columns = groups.flatMap(([, fields]) => fields);
  if (columns.length > 16384) throw Error(`${name} exceeds Excel's column limit. Export fewer carriers or use the normalized path worksheet.`);
  const ws = book.addWorksheet(name, {
    views: [{ state: "frozen", xSplit: freeze, ySplit: 4 }],
    pageSetup: { paperSize: print ? 8 : 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    headerFooter: { oddFooter: "&L&S &B&B&RPage &P of &N" },
  });
  ws.columns = columns.map(([, width, numFmt]) => ({ width, style: numFmt ? { numFmt } : {} }));
  const span = (row, first, last, value, fill, color) => {
    if (first !== last) ws.mergeCells(row, first, row, last);
    const cell = ws.getCell(row, first);
    cell.value = value;
    cell.font = { bold: true, color: { argb: color }, size: row === 1 ? 15 : 10 };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
    cell.alignment = { vertical: "middle", wrapText: true };
  };
  span(1, 1, columns.length, title, navy, "FFFFFFFF");
  span(2, 1, columns.length, [data.name, data.meta?.company || data.settings?.company, data.meta?.documentRef,
    data.meta?.revision && `Rev ${data.meta.revision}`, data.scope?.label, note].filter(Boolean).join(" | "), cyan, navy);
  ws.getRow(1).height = 27;
  ws.getRow(2).height = 21;
  let first = 1;
  for (const [heading, fields] of groups) {
    span(3, first, first + fields.length - 1, heading, navy, "FFFFFFFF");
    first += fields.length;
  }
  ws.getRow(4).values = columns.map(([label]) => label);
  ws.getRow(4).height = 34;
  for (let i = 1; i <= columns.length; i++) {
    const cell = ws.getCell(4, i);
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: cyan } };
    cell.font = { bold: true, color: { argb: navy } };
    cell.alignment = { wrapText: true, vertical: "middle" };
  }
  ws.addRows(rows);
  if (rows.length) ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: columns.length } };
  ws.pageSetup.printTitlesRow = "1:4";
  ws.pageSetup.printArea = `A1:${ws.getCell(4, columns.length).address.replace(/4$/, "")}${4 + rows.length}`;
  return ws;
}

const identityColumns = [["Floor", 15], ["Antenna", 18], ["Carrier ID", 18], ["Frequency (MHz)", 14, num], ["Sector", 17]];
const identity = ({ floor, row, carrier }) => [floor, row.node.name, carrier.id, carrier.freqMHz, row.sector];
const identityFull = [
  ["Path ID", 28], ["Antenna ID", 22], ["Operator", 23], ["Technology", 12], ["Band", 12], ["Bandwidth (MHz)", 14, num],
  ["Source", 24], ["Source ID", 22], ["Source output", 14],
];
const full = ({ row, carrier }) => [row.pathId, row.node.id, carrier.operator || carrier.name, carrier.technology, carrier.band,
  carrier.bandwidthMHz, row.source, row.sourceId, row.sourcePort];
const signedLoss = (loss) => Number.isFinite(loss) ? -loss : undefined;
const powerColumns = [
  ["Source (dBm)", 14, num], ["Passive loss (dB)", 15, num], ["Active gain (dB)", 15, num], ["Total DAS Gain/Loss (dB)", 17, num],
  ["Antenna input (dBm)", 16, num], ["Peak gain (dBi)", 15, num], ["Peak EIRP (dBm)", 15, num],
  ["Min EIRP (dBm)", 15, num], ["Max EIRP (dBm)", 15, num], ["Range margin (dB)", 15, num],
  ["EIRP check", 18], ["Equipment power check", 24], ["Frequency status", 23], ["Engineering warnings", 65],
];

function powerValues({ row }, { min, max } = {}) {
  const margins = Number.isFinite(row.eirp) ? [min === undefined ? undefined : row.eirp - min, max === undefined ? undefined : max - row.eirp].filter(Number.isFinite) : [];
  const margin = margins.length ? Math.min(...margins) : undefined;
  return [row.sourcePower, row.passiveLoss, row.activeGain, signedLoss(row.loss), row.power, row.gain, row.eirp, min, max,
    margin, min === undefined && max === undefined ? "No target" : margin === undefined ? "Unavailable" : margin < -1e-6 ? "Outside range" : "Within range",
    row.equipmentCheck, Number.isFinite(row.gain) ? row.sourceId ? "Path evaluated" : "Antenna gain available" : "Antenna gain unavailable",
    row.warnings.join("; ")];
}

export function linkEngineeringSheets(book, data) {
  const floorOrder = new Map(data.floors.map((floor, i) => [floor.id, i]));
  const paths = data.budgets.flatMap(({ carrier, rows }) =>
    [...rows].sort((a, b) => (floorOrder.get(a.node.floorId) ?? Infinity) - (floorOrder.get(b.node.floorId) ?? Infinity)
      || String(a.node.name).localeCompare(String(b.node.name), undefined, { numeric: true }))
      .map((row) => ({ carrier, row, floor: floorName(data, row.node.floorId) })));
  // the client sheets: one per carrier, in the supplied report's layout
  clientLinkBudgetSheets(book, data, data.budgets.map(({ carrier, rows }) => ({ carrier, rows })));
  if (!data.budgets.length)
    book.addWorksheet("Link budget").addRow(["No carrier was evaluated. See Budget notes."]);
  const schedule = engineeringSheet(book, data, "Antenna schedule", [["Antenna and carrier", [...identityColumns, ...identityFull]],
    ["Installation", [["Model", 24], ["Type", 14], ["Mount height (m)", 15, num], ["Azimuth (°)", 14, num], ["Tilt (°)", 13, num], ["Mount", 14]]],
    ["Cable and passive losses", [["Cable loss (dB)", 14, num], ["Remaining passive loss (dB)", 17, num]]],
    ["Power and engineering checks", powerColumns]],
  paths.map((p) => {
    const { row } = p;
    return [...identity(p), ...full(p), row.model?.model || row.model?.name, row.model?.type, row.node.heightM, row.node.azimuthDeg,
      row.node.downtiltDeg, row.node.mount, row.totals.cable,
      Number.isFinite(row.passiveLoss) && Number.isFinite(row.totals.cable) ? row.passiveLoss - row.totals.cable : undefined, ...powerValues(p, data.eirpTarget)];
  }));
  if (paths.length) {
    const marginColumn = schedule.getRow(4).values.indexOf("Range margin (dB)");
    const first = schedule.getCell(5, marginColumn).address;
    schedule.addConditionalFormatting({
      ref: `${first}:${schedule.getCell(paths.length + 4, marginColumn).address}`,
      // Two rules, one style each: exceljs writes a combined style with the fill
      // before the font, which Excel rejects (it has to repair the workbook).
      rules: [
        { type: "expression", priority: 1, formulae: [`AND(ISNUMBER(${first}),${first}<-0.000001)`],
          style: { font: { bold: true, color: { argb: "FF8E1B1B" } } } },
        { type: "expression", priority: 2, formulae: [`AND(ISNUMBER(${first}),${first}<-0.000001)`],
          style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFFCE6E5" } } } },
      ],
    });
  }
  schedule.state = "hidden";
  const detail = engineeringSheet(book, data, "Detailed path steps", [["Antenna and carrier", [...identityColumns, ["Path ID", 28], ["Step", 8, whole]]],
    ["Component", [["Component or cable ID", 25], ["Label", 36], ["Category", 15], ["Catalogue ID", 20], ["Manufacturer", 21], ["Model", 23], ["Part number", 20],
      ["From floor", 16], ["To floor", 16], ["Input port", 14], ["Output / path port", 15], ["Destination port", 15], ["Quantity", 11, whole]]],
    ["RF trace", [["Input (dBm)", 14, num], ["Loss (dB)", 13, num], ["Gain (dB)", 13, num], ["Cable (m)", 13, num],
      ["Cable dB/100 m", 15, num], ["Output (dBm)", 14, num], ["Cumulative net loss (dB)", 17, num], ["Length basis", 20]]]],
  paths.flatMap((p) => p.row.steps.map((s, index) => [...identity(p), p.row.pathId, index + 1, s.componentId, s.label, s.kind,
    s.partId, s.manufacturer, s.model, s.partNumber, floorName(data, s.fromFloorId), floorName(data, s.toFloorId), s.inputPort, s.port, s.destinationPort, s.quantity,
    s.inputPower, s.lossDb, s.gainDb, s.lengthM, s.lengthM > 0 && Number.isFinite(s.lossDb) ? s.lossDb * 100 / s.lengthM : undefined,
    s.powerAfterDbm, s.cumulativeLoss, s.lengthBasis])));
  detail.state = "hidden";
}

export function cableEngineeringSheets(book, data) {
  const scoped = data.scopeCables || data.cables;
  const feederGroups = physicalFeederGroups(data.cables);
  const scopedIds = new Set(scoped.map((cable) => cable.continuousFeederId || cable.id));
  const shafts = data.plan ? physicalShafts(data.plan) : [];
  if (shafts.length) engineeringSheet(book, data, "Physical shafts", [
    ["Shaft", [["Shaft ID", 23], ["Name", 25], ["Status", 15], ["Location", 28], ["Start floor", 17], ["End floor", 17]]],
    ["Floor entry", [["Floor", 18], ["Entry", 26], ["Entry ID", 23], ["Position status", 18], ["X (m)", 12, num],
      ["Z (m)", 12, num], ["Height (m)", 13, num], ["Channels", 12, whole], ["Occupied", 12, whole]]],
  ], shafts.flatMap((shaft) => shaftEntries(data.plan, shaft.id).filter((entry) =>
    !data.scope?.floorIds || data.scope.floorIds.includes(entry.floorId)).map((entry) => {
    const channels = riserChannels(data.plan, entry);
    return [shaft.id, shaft.name, shaft.status, shaft.location, floorName(data, shaft.startFloorId),
      floorName(data, shaft.endFloorId), floorName(data, entry.floorId), entry.name, entry.entryId || entry.id,
      entry.positionStatus || "proposed", entry.x, entry.z, entry.heightM, channels.length,
      channels.filter((channel) => channelConnections(data.plan, [entry], channel).length).length];
  })));
  if (scoped.some((cable) => cable.continuousFeederId)) engineeringSheet(book, data, "Physical feeders", [
    ["Cable", [["Feeder ID", 25], ["Catalogue ID", 18], ["Shafts", 28], ["Segments", 12, whole], ["Crossed floors", 40],
      ["Total length (m)", 17, num], ["Physical connectors", 19, whole], ["Status", 18]]],
    ["Endpoints", [["Source", 25], ["Source RU ID", 22], ["Source port", 18], ["Destination", 25], ["Destination port", 18]]],
  ], [...feederGroups].filter(([id]) => scopedIds.has(id)).map(([id, runs]) => {
    const first = runs[0], last = runs.at(-1);
    return [id, first.cableId, [...new Set(runs.flatMap((cable) =>
      [cable.fromNode?.shaftName, cable.toNode?.shaftName]).filter(Boolean))].join(", "), runs.length,
    [...new Set(runs.flatMap((cable) => [cable.fromNode?.floorId, cable.toNode?.floorId]))]
      .map((floor) => floorName(data, floor)).join(" → "),
    runs.reduce((sum, run) => sum + run.length, 0), runs.reduce((sum, run) => sum + Number(run.connectors ?? 2), 0),
    runs.some((run) => run.estimated) ? "Estimated" : "Measured route", first.fromNode?.name || first.from,
    first.fromUnitId, first.port, last.toNode?.name || last.to, last.toPort];
  }));
  engineeringSheet(book, data, "RF cable schedule", [
    ["Physical cable", [["Cable ID", 22], ["Catalogue ID", 19], ["Model", 24], ["Manufacturer", 21], ["Part number", 19], ["Type", 15]]],
    ["Route endpoints", [["Start", 23], ["Start port", 14], ["Start floor", 16], ["Destination", 23], ["Dest. port", 14], ["Fed floor", 16]]],
    ["Route lengths and procurement", [["Horizontal (m)", 16, num], ["Vertical (m)", 15, num], ["Riser (m)", 14, num], ["End drops (m)", 15, num],
      ["Centreline (m)", 15, num], ["Extra (m)", 14, num], ["Specified (m)", 15, num], ["BOQ length basis (m)", 17, num],
      ["Length basis", 22], ["Connector quantity", 14, whole], ["Bend radius", 20], ["Route warnings", 65],
      ["Physical feeder ID", 23], ["Logical segment", 15, whole]]],
  ], scoped.map((c) => [c.id, c.cableId, c.part?.model || c.label, c.part?.manufacturer || c.part?.vendor,
    c.part?.partNumber || c.part?.mpn, c.part?.fixedLengthM ? "Jumper" : "Feeder", c.fromNode?.name || c.from, c.port,
    floorName(data, c.fromNode?.floorId), c.toNode?.name || c.to, c.toPort || (c.toNode?.kind === "cellular" ? "ant" : "in"), floorName(data, c.toNode?.floorId),
    c.geometry?.horizontal, c.geometry?.vertical, c.geometry?.riser, c.geometry?.drops, c.geometry?.centreline, c.extraM, c.specifiedLengthM,
    c.length, c.lengthBasis, c.connectors ?? 2, "Not checked", c.routeWarnings?.join("; "), c.continuousFeederId, c.feederSegment]));
  if (!data.budgets.length) return;
  engineeringSheet(book, data, "Cable loss by carrier", [["Cable and carrier", [["Cable ID", 22], ["Fed floor", 16], ["Carrier", 42], ["Frequency (MHz)", 15, num]]],
    ["Worker cable loss", [["Length (m)", 14, num], ["Effective dB/100 m", 16, num], ["Cable (dB)", 14, num], ["Connectors (dB)", 15, num],
      ["Total (dB)", 14, num], ["Status", 50]]]],
  data.budgets.flatMap(({ carrier, cableLosses }) => (data.scopeCables || data.cables).map((c) => {
    const loss = cableLosses?.[c.id];
    return [c.id, floorName(data, c.toNode?.floorId), carrierHeading(carrier), carrier.freqMHz, loss?.lengthM,
      loss?.lengthM > 0 && Number.isFinite(loss.cableDb) ? loss.cableDb * 100 / loss.lengthM : undefined, loss?.cableDb, loss?.connectorsDb,
      loss?.totalDb, loss?.error || (loss ? loss.estimated ? "Estimated route" : "Evaluated" : "Unavailable")];
  })));
}

export function boqEngineeringSheets(book, data) {
  const lines = [...data.boq].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  const stations = [...data.nodes.values()].filter((node) => node.dasType === "source");
  const operators = [...new Set(data.designCarriers.map((carrier) => carrier.operator).filter(Boolean))];
  const sectors = new Map();
  for (const operator of operators) {
    const carriers = data.designCarriers.filter((band) => band.operator === operator);
    sectors.set(operator, new Set(carriers.flatMap((band) => band.sectorIds ?? data.sectors.map((s) => s.id))).size);
  }
  const fields = [
    ["Site", data.meta?.site || data.settings.address], ["Site ID", data.settings.siteId], ["Customer", data.meta?.customer],
    ["Business partner", data.settings.businessPartner], ["Request reference", data.meta?.projectRef], ["Anchor", data.settings.anchorName],
    ["BOQ reference", data.meta?.documentRef], ["Revision", data.meta?.revision], ["Building type", data.settings.buildingType],
    ["Recorded area in scope (m²)", data.scopeArea], ["Recorded area in scope (ft²)", data.scopeArea * 10.7639104167],
    ["Evaluated coverage area", "See prediction analysis by carrier and metric"], ["Uncovered area", "See prediction analysis by carrier and metric"],
    ["Reason for uncovered area", data.settings.uncoveredReason], ["Design type", data.settings.designType],
    ["Network architecture", data.settings.architecture], ["Compatibility", data.settings.compatibility],
    ["BTS / POI location", stations.map((n) => `${n.name} (${floorName(data, n.floorId)})`).join(", ")],
    ["BTS sources", stations.length], ["Operators", operators.join(", ")], ["Named operators", operators.length],
    ["Sectors per named operator", [...sectors].map(([op, count]) => `${op} (${count})`).join(", ")],
    ["Configured sectors", data.sectors?.map((sector) => sector.name || sector.id).join(", ")],
    ["Carriers", data.designCarriers.map(carrierHeading).join("; ")], ["Engineering remarks", data.settings.observations],
  ];
  const summary = engineeringSheet(book, data, "BOQ summary", [["Project information", [["Field", 35], ["Value", 76]]]], fields, { freeze: 0 });
  const detail = engineeringSheet(book, data, "Detailed supply", [
    ["Procurement identity", [["No.", 8, whole], ["Category", 24], ["Item code", 20], ["Catalogue ID", 23], ["Manufacturer", 19], ["Model", 24], ["Part number", 20], ["Technical description", 50]]],
    ["Catalogue specifications", [["Min MHz", 13, num], ["Max MHz", 13, num], ["Ranges (MHz)", 24], ["Connector", 16], ["Power (W)", 13, num], ["PIM (dBc)", 14, num],
      ["VSWR", 11, num], ["Isolation (dB)", 14, num], ["Insertion loss (dB)", 15, num], ["Gain by band (dBi)", 26], ["Cable attenuation", 35], ["Source", 30], ["Data status", 40]]],
    ["Design and purchase", [["Unit", 12], ["Design qty", 13, num], ["Rule qty", 13, num], ["Buffer", 13, "0.00%"], ["Buffer qty", 14, num],
      ["Required qty", 15, num], ["Purchase qty", 15, num], ["Allocation / calculation basis", 65]]],
  ], lines.map((r, i) => {
    const n = i + 5;
    return [i + 1, r.category, r.code, r.partId, r.manufacturer, r.model, r.partNumber, r.description, r.freqMin, r.freqMax,
      r.ranges, r.connector, r.power, r.pim, r.vswr, r.isolation, r.insertion, r.gain, r.cableSpec, r.reference, r.specStatus,
      r.unit, r.qty, r.calculatedQty, r.bufferPct / 100,
      formula(`W${n}*Y${n}`, r.buffer), formula(`W${n}+Z${n}`, r.required),
      formula(`ROUNDUP(ROUND(AA${n},10),IF(V${n}="m",2,0))`, r.total), r.basis];
  }));
  const totals = new Map();
  lines.forEach((r, i) => {
    const key = JSON.stringify([r.category, r.unit]);
    if (!totals.has(key)) totals.set(key, { label: `${r.category} (${r.unit})`, refs: [], total: 0 });
    const row = totals.get(key);
    row.refs.push(i + 5);
    row.total += r.total;
  });
  summary.addRow(["Consolidated purchase quantities", "Supply quantities include configured buffer"]).font = { bold: true };
  for (const { label, refs, total } of totals.values()) {
    const groups = [];
    for (const index of refs) {
      const previous = groups.at(-1);
      if (previous?.[1] === index - 1) previous[1] = index;
      else groups.push([index, index]);
    }
    summary.addRow([label, formula(`SUM(${groups.map(([from, to]) => `'${detail.name}'!AB${from}${from === to ? "" : `:AB${to}`}`).join(",")})`, total)]);
  }
  summary.pageSetup.printArea = `A1:B${summary.rowCount}`;
  engineeringSheet(book, data, "Service quantities", [["Procurement identity", [["No.", 8, whole], ["Rate ID", 23], ["Item code", 19], ["Service", 35]]],
    ["Quantity basis", [["Unit", 13], ["Rule qty", 15, num], ["Billable qty", 15, num], ["Calculation or override reason", 85]]]],
  data.services.map((r, i) => [i + 1, r.partId, r.code, r.name, r.unit, r.calculatedQty, r.total, r.basis]));
  if (data.coverage.length) engineeringSheet(book, data, "Coverage area basis", [["Saved prediction", [["Carrier", 43], ["Metric", 27], ["Threshold", 14, num], ["Unit", 12]]],
    ["Scope area (m²)", [["Evaluated", 15, num], ["Covered", 15, num], ["Below threshold", 16, num], ["Excluded", 15, num]]]],
  data.coverage.map((item) => {
    const area = item.building?.areaM2;
    return [carrierHeading(item.carrier), item.label?.short, item.threshold, item.unit, area?.evaluated, area?.covered, area?.uncovered, area?.excluded];
  }));
  return lines;
}
