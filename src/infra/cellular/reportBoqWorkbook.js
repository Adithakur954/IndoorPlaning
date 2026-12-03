import { dasCatalogue } from "./das.js";
import { cellularOf } from "./model.js";
import { boqCategoryName, cellularBoqOptions } from "./reportBoq.js";

// Quantity cells: metres with two decimals; counts as whole numbers ("1", not
// "1." as "#,##0.##" shows in Excel), with decimals only when a count has them.
// A formula cell follows the numbers of its row.
const cellNumber = (cell) => (typeof cell.value === "number" ? cell.value : cell.value?.result);
export function quantityFormat(unit, values) {
  if (unit === "m") return "#,##0.00";
  return values.filter(Number.isFinite).every(Number.isInteger) ? "#,##0" : "#,##0.##";
}
function setQuantityFormats(row, columns, unit) {
  const rowValues = columns.map((column) => cellNumber(row.getCell(column)));
  for (const column of columns) {
    const own = cellNumber(row.getCell(column));
    row.getCell(column).numFmt = quantityFormat(unit, Number.isFinite(own) ? [own] : rowValues);
  }
}

const excelString = (value) => String(value ?? "");
// text inside an Excel header/footer: "&" starts a code there
const excelHeaderText = (value) => String(value ?? "").replace(/&/g, "&&");
const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const excelQuote = (name) => `'${String(name).replace(/'/g, "''")}'`;
const formulaCell = (formula, result) => ({ formula: formula.replace(/^=/, ""), result });

export function uniqueBoqSheetNames(
  floors,
  reserved = [
    "BOQ Summary",
    "Building BOQ",
    "Shared Infrastructure",
    "Service BOQ",
    "Cost Summary",
    "Detailed Supply",
    "Equipment Specifications",
    "Cable Schedule",
    "Calculation Rules",
    "Engineering Warnings",
  ],
) {
  const used = new Set(reserved.map((name) => name.toLocaleLowerCase()));
  const result = new Map();
  for (const floor of floors) {
    const base = (
      String(floor.name || "Floor")
        .replace(/[\\/*?:\[\]]/g, " ")
        .trim() || "Floor"
    ).slice(0, 31);
    let candidate = base,
      suffix = 2;
    while (used.has(candidate.toLocaleLowerCase())) {
      const tail = ` (${suffix++})`;
      candidate = `${base.slice(0, 31 - tail.length)}${tail}`;
    }
    used.add(candidate.toLocaleLowerCase());
    result.set(floor.id, candidate);
  }
  return result;
}

function setupSheet(
  ws,
  {
    frozenRows = 1,
    frozenColumns = 0,
    pageSize = "A4",
    repeatRows = null,
    repeatColumns = null,
  } = {},
) {
  ws.views = [{ state: "frozen", ySplit: frozenRows, xSplit: frozenColumns }];
  ws.pageSetup = {
    paperSize: pageSize === "A3" ? 8 : 9,
    orientation: "landscape",
    fitToPage: false,
    fitToWidth: 0,
    fitToHeight: 0,
    showGridLines: false,
    ...(repeatRows ? { printTitlesRow: repeatRows } : {}),
    ...(repeatColumns ? { printTitlesColumn: repeatColumns } : {}),
  };
  ws.headerFooter.oddFooter =
    "&LIndoorPlanning | Engineering BOQ&CPage &P of &N&RConfidential";
  ws.properties.defaultRowHeight = 18;
  ws.pageMargins = {
    left: 0.25,
    right: 0.25,
    top: 0.45,
    bottom: 0.45,
    header: 0.2,
    footer: 0.2,
  };
}

function titleBlock(ws, title, project, metadata = []) {
  const last = Math.max(ws.columnCount, 7);
  ws.mergeCells(1, 1, 1, last);
  ws.getCell(1, 1).value = title;
  ws.getCell(1, 1).font = {
    name: "Aptos Display",
    size: 18,
    bold: true,
    color: { argb: "FF153E37" },
  };
  ws.getCell(1, 1).alignment = { vertical: "middle" };
  ws.getRow(1).height = 32;
  ws.mergeCells(2, 1, 2, last);
  // when this workbook was made: tells a new export from an older one still open
  const created = ws.workbook?.created;
  ws.getCell(2, 1).value = [project, ...metadata, created && `Exported ${created.toLocaleString()}`].filter(Boolean).join(" | ");
  ws.getCell(2, 1).font = { size: 10, color: { argb: "FF36504A" } };
  ws.getCell(2, 1).alignment = { wrapText: true };
  ws.getRow(2).height = 24;
}

function styleHeader(row) {
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF245B50" },
  };
  row.alignment = { vertical: "middle", wrapText: true };
  row.height = 34;
  row.eachCell((cell) => {
    cell.border = { bottom: { style: "medium", color: { argb: "FF153E37" } } };
  });
}

function styleDataRow(row, categoryStart = false) {
  row.alignment = { vertical: "top", wrapText: true };
  if (categoryStart) {
    row.font = { bold: true, color: { argb: "FF153E37" } };
    row.border = { top: { style: "medium", color: { argb: "FF7A9A91" } } };
  }
}

function styleCategoryRow(ws, row, lastColumn) {
  ws.mergeCells(row.number, 1, row.number, lastColumn);
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF52786E" },
  };
  row.alignment = { vertical: "middle" };
  row.height = 22;
}

const tableColumns = [
  ["S. No.", 9],
  ["Item Code", 18],
  ["Item Name", 48],
  ["Unit", 11],
  ["Quantity", 14],
  ["Buffer Quantity", 16],
  ["Total Qty", 14],
];
const costNumberFormat = "#,##0.00;[Red]-#,##0.00;–";
const supplyFill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFA0CF6A" } };
const supplyBorder = Object.fromEntries(["top", "bottom", "left", "right"]
  .map((side) => [side, { style: "thin", color: { argb: "FF46553B" } }]));

function supplyCaption(ws, range, text, label = false) {
  const [from, to] = range.split(":");
  if (from !== to) ws.mergeCells(range);
  const cell = ws.getCell(from);
  cell.value = text;
  cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  cell.font = { bold: true, color: { argb: "FF202A17" } };
  cell.border = supplyBorder;
  if (label) cell.fill = supplyFill;
}

function floorSheet(ws, { floor, model, data, options, projectName, company }) {
  setupSheet(ws, {
    frozenRows: 8,
    pageSize: options.pageSize,
    repeatRows: "1:8",
  });
  ws.columns = tableColumns.map(([header, width]) => ({ header, width }));
  titleBlock(ws, `${floor.name} — Floor BOQ`, projectName, [
    company,
    `Floor area: ${number(floor.area).toFixed(2)} m²`,
    `Elevation: ${number(floor.elevation).toFixed(2)} m`,
    `Revision: ${data.settings.documentRevision || data.revision || "Not recorded"}`,
  ]);
  ws.getCell(3, 1).value = "Design type";
  ws.getCell(3, 2).value = data.settings.designType || "Cellular / DAS";
  ws.getCell(3, 4).value = "Frequency range";
  ws.getCell(3, 5).value = frequencyList(data);
  ws.getCell(4, 1).value = "Buffer policy";
  ws.getCell(4, 2).value =
    `${model.bufferPct}% building-level procurement buffer`;
  ws.mergeCells(4, 2, 4, 7);
  const floorRows = model.rows.filter(
    (item) => (item.allocations.get(floor.id) || 0) > 0,
  );
  const antennaCount = floorRows
    .filter((item) => item.group === "antennas")
    .reduce((sum, item) => sum + item.allocations.get(floor.id), 0);
  const passiveCount = floorRows
    .filter((item) =>
      ["splitters", "couplers", "inline", "terminations"].includes(item.group),
    )
    .reduce((sum, item) => sum + item.allocations.get(floor.id), 0);
  const cableSummary =
    floorRows
      .filter((item) => item.group === "cables")
      .map(
        (item) =>
          `${item.name}: ${item.allocations.get(floor.id).toFixed(2)} m`,
      )
      .join("; ") || "No RF feeder cable allocated";
  ws.mergeCells(5, 1, 5, 7);
  ws.getCell(5, 1).value =
    `Floor summary — ${antennaCount} antennas | ${passiveCount} passive RF components | ${cableSummary}`;
  ws.getCell(5, 1).alignment = { wrapText: true, vertical: "middle" };
  ws.getRow(5).height = 30;
  ws.getCell(6, 1).value = {
    text: "Back to BOQ Summary",
    hyperlink: `#${excelQuote("BOQ Summary")}!A1`,
  };
  ws.getCell(6, 1).font = { color: { argb: "FF0563C1" }, underline: true };
  ws.mergeCells(6, 1, 6, 7);
  ws.mergeCells(7, 1, 7, 7);
  ws.getCell(7, 1).value =
    "Floor quantities are installation allocations. Building-level discrete-item buffer stays centralized.";
  ws.getCell(7, 1).font = {
    italic: true,
    size: 9,
    color: { argb: "FF52655F" },
  };
  const headerRow = ws.getRow(8);
  headerRow.values = tableColumns.map(([header]) => header);
  styleHeader(headerRow);
  const allocations = model.rows.filter(
    (row) => options.includeZeroItems || row.allocations.get(floor.id) > 0,
  );
  let previousCategory = null,
    serial = 0;
  const rowIndexByKey = new Map();
  for (const item of allocations) {
    if (item.category !== previousCategory) {
      const categoryRow = ws.addRow([item.category]);
      styleCategoryRow(ws, categoryRow, 7);
      previousCategory = item.category;
    }
    const row = ws.addRow([
      ++serial,
      item.code,
      item.name,
      item.unit,
      item.allocations.get(floor.id) || 0,
      item.floorBuffers.get(floor.id) || 0,
      formulaCell(
        `=E${ws.rowCount + 1}+F${ws.rowCount + 1}`,
        number(item.allocations.get(floor.id)) +
          number(item.floorBuffers.get(floor.id)),
      ),
    ]);
    const r = row.number;
    row.getCell(7).value = formulaCell(
      `=E${r}+F${r}`,
      number(item.allocations.get(floor.id)) +
        number(item.floorBuffers.get(floor.id)),
    );
    styleDataRow(row);
    rowIndexByKey.set(item.key, r);
    setQuantityFormats(row, [5, 6, 7], item.unit);
    row.outlineLevel = 1;
  }
  ws.autoFilter = {
    from: { row: 8, column: 1 },
    to: { row: Math.max(8, ws.rowCount), column: 7 },
  };
  if (!allocations.length)
    ws.addRow(["No material is allocated to this floor."]);
  const noteRow = ws.rowCount + 2;
  ws.mergeCells(noteRow, 1, noteRow, 7);
  ws.getCell(noteRow, 1).value =
    "Floor quantities are an installation allocation. Discrete procurement quantities and purchase rounding are determined at building level; see the Shared Infrastructure sheet for any rounding adjustment.";
  ws.getCell(noteRow, 1).alignment = { wrapText: true, vertical: "top" };
  ws.getCell(noteRow, 1).font = {
    italic: true,
    size: 9,
    color: { argb: "FF52655F" },
  };
  ws.getRow(noteRow).height = 34;
  ws.printArea = `A1:G${noteRow}`;
  return { ws, rowIndexByKey };
}

function sharedSheet(ws, model, data, options, projectName) {
  ws.columns = tableColumns.map(([header, width]) => ({ header, width }));
  setupSheet(ws, {
    frozenRows: 6,
    pageSize: options.pageSize,
    repeatRows: "1:6",
  });
  titleBlock(ws, "Shared Infrastructure", projectName, [
    "Building-level and unallocated items",
  ]);
  ws.mergeCells(3, 1, 3, 7);
  ws.getCell(3, 1).value =
    "Only items without a floor destination are listed here. Inter-floor cable remains allocated once to its destination floor.";
  ws.getCell(3, 1).alignment = { wrapText: true };
  ws.getRow(3).height = 30;
  ws.getCell(4, 1).value = {
    text: "Back to BOQ Summary",
    hyperlink: `#${excelQuote("BOQ Summary")}!A1`,
  };
  ws.getCell(4, 1).font = { color: { argb: "FF0563C1" }, underline: true };
  ws.mergeCells(4, 1, 4, 7);
  const headerRow = ws.getRow(6);
  headerRow.values = tableColumns.map(([header]) => header);
  styleHeader(headerRow);
  const rowIndexByKey = new Map();
  let serial = 0,
    prior = null;
  for (const item of model.sharedRows) {
    if (item.sharedQty <= 0 && !options.includeZeroItems) continue;
    if (item.category !== prior) {
      const categoryRow = ws.addRow([item.category]);
      styleCategoryRow(ws, categoryRow, 7);
      prior = item.category;
    }
    const row = ws.addRow([
      ++serial,
      item.code,
      item.name,
      item.unit,
      item.sharedQty,
      item.sharedBuffer,
      formulaCell(
        `=E${ws.rowCount + 1}+F${ws.rowCount + 1}`,
        item.sharedQty + item.sharedBuffer,
      ),
    ]);
    const r = row.number;
    row.getCell(7).value = formulaCell(
      `=E${r}+F${r}`,
      item.sharedQty + item.sharedBuffer,
    );
    styleDataRow(row);
    rowIndexByKey.set(item.key, r);
  }
  if (rowIndexByKey.size)
    ws.autoFilter = {
      from: { row: 6, column: 1 },
      to: { row: ws.rowCount, column: 7 },
    };
  else ws.addRow(["No unallocated shared physical items."]);
  let next = ws.rowCount + 2;
  if (model.adjustments.length) {
    ws.mergeCells(next, 1, next, 7);
    ws.getCell(next, 1).value =
      "Building-level procurement rounding adjustments (not additional physical design items)";
    ws.getCell(next, 1).font = { bold: true, color: { argb: "FF153E37" } };
    next++;
    ws.getRow(next).values = [
      "Item Code",
      "Item",
      "Unit",
      "Adjustment Qty",
      "Buffer %",
      "Building Final Qty",
      "Allocation Basis",
    ];
    styleHeader(ws.getRow(next));
    next++;
    for (const item of model.adjustments) {
      ws.getRow(next).values = [
        item.code,
        item.name,
        item.unit,
        item.roundingAdjustment,
        item.bufferPct,
        item.finalQty,
        "Building-level rounding",
      ];
      styleDataRow(ws.getRow(next));
      next++;
    }
  }
  ws.printArea = `A1:G${Math.max(6, ws.rowCount)}`;
  return { ws, rowIndexByKey };
}

function buildingSheet(
  ws,
  model,
  floorSheets,
  shared,
  data,
  options,
  projectName,
) {
  const widths = [9, 29, 69, 9, 14, 16, 13];
  ws.columns = tableColumns.map(([, width], i) => ({ width: widths[i] ?? width }));
  setupSheet(ws, {
    frozenRows: 4,
    pageSize: options.pageSize,
    repeatRows: "1:4",
  });
  const site = data.settings.siteName || data.meta?.site || projectName;
  supplyCaption(ws, "A1:C1", "Site Name", true);
  supplyCaption(ws, "D1:G1", model.wholeBuilding ? site : `${site} - ${model.scopeLabel}`);
  supplyCaption(ws, "A2:C2", "Recorded Floor Area (m²)", true);
  supplyCaption(ws, "D2:E2", model.selectedFloors.reduce((sum, floor) => sum + number(floor.area), 0));
  ws.getCell("D2").numFmt = "#,##0.00";
  supplyCaption(ws, "F2:F2", "Type of Design", true);
  supplyCaption(ws, "G2:G2", data.settings.designType || "Cellular / DAS");
  supplyCaption(ws, "A3:C3", "Specification for IBS BOQ", true);
  supplyCaption(ws, "D3:E3", data.settings.supplyFrequencyRange || frequencyList(data));
  supplyCaption(ws, "F3:F3", "Design Compatibility", true);
  supplyCaption(ws, "G3:G3", data.settings.compatibility || "Not recorded");
  for (const i of [1, 2, 3]) ws.getRow(i).height = 27;
  const header = ws.getRow(4);
  header.values = tableColumns.map(([name]) => name);
  header.height = 23;
  header.eachCell((cell) => {
    cell.fill = supplyFill;
    cell.font = { bold: true };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.border = supplyBorder;
  });
  const rowIndexByKey = new Map();
  const categoryRanges = new Map();
  const accessories = model.rows.filter((item) => item.category === "Accessories");
  const allAccessoriesEstimated = accessories.length > 0 && accessories.every((item) => item.estimated);
  let category = null;
  let serial = 0;
  for (const item of model.rows) {
    if (category !== item.category) {
      category = item.category;
      const row = ws.addRow([category]);
      supplyCaption(ws, `A${row.number}:G${row.number}`,
        category === "Accessories" && allAccessoriesEstimated ? "Accessories (estimated)" : category, true);
      row.height = 19;
    }
    const row = ws.addRow([
      ++serial,
      item.code,
      item.supplyName,
      item.unit === "nos" ? "EA" : item.unit,
    ]);
    const r = row.number;
    // Keep worksheet links for the tabs included in the export. Read any
    // allocations without a worksheet directly from the same BOQ model.
    const quantityRefs = [];
    let unlinkedQty = 0;
    for (const [floorId, qty] of item.allocations) {
      const floorSheet = floorSheets.get(floorId);
      const floorRow = floorSheet?.rowIndexByKey.get(item.key);
      if (floorRow) quantityRefs.push(`${excelQuote(floorSheet.ws.name)}!E${floorRow}`);
      else unlinkedQty += qty;
    }
    const sharedRow = shared?.rowIndexByKey.get(item.key);
    if (sharedRow) quantityRefs.push(`${excelQuote(shared.ws.name)}!E${sharedRow}`);
    else unlinkedQty += item.sharedQty;
    const quantityExpression = [...quantityRefs, unlinkedQty].join("+");
    row.getCell(5).value = quantityRefs.length && quantityExpression.length < 8000
      ? formulaCell(`=ROUND(${quantityExpression},2)`, item.totalDesignQty)
      : item.totalDesignQty;
    if (item.group === "accessories" && item.basis.length) {
      row.getCell(5).note = [item.estimated ? "Estimated from the current BOQ." : "", ...item.basis, item.source].filter(Boolean).join("\n");
    }
    const decimals = item.unit === "m" ? 2 : 0;
    row.getCell(6).value = item.bufferPct ? formulaCell(
      `=IF(E${r}<=0,0,ROUNDUP(E${r}*${item.bufferPct}/100,${decimals}))`,
      item.bufferQty,
    ) : 0;
    row.getCell(7).value = formulaCell(`=E${r}+F${r}`, item.finalQty);
    row.height = Math.max(18, 5 + 13 * Math.ceil(item.supplyName.length / 65));
    row.eachCell({ includeEmpty: true }, (cell, column) => {
      cell.border = supplyBorder;
      cell.alignment = { horizontal: column === 3 ? "left" : column >= 5 ? "right" : "center", vertical: "middle", wrapText: true };
    });
    row.getCell(7).font = { bold: true };
    setQuantityFormats(row, [5, 6, 7], item.unit);
    const range = categoryRanges.get(category);
    categoryRanges.set(category, { start: range?.start ?? r, end: r });
    rowIndexByKey.set(item.key, r);
  }
  ws.pageSetup.fitToPage = true;
  ws.pageSetup.fitToWidth = 1;
  ws.pageSetup.printArea = `A1:G${ws.rowCount}`;
  // the client layout keeps its 7 columns: the export time is in the printed footer
  const exported = ws.workbook?.created ? ` | Exported ${excelHeaderText(ws.workbook.created.toLocaleString())}` : "";
  ws.headerFooter.oddFooter = `&LIndoorPlanning | Saved revision ${excelHeaderText(data.revision || "Not recorded")}${exported}&RPage &P of &N`;
  return { ws, rowIndexByKey, categoryRanges };
}

function frequencyList(data) {
  const carriers = cellularOf(data.plan).carriers;
  return (
    [
      ...new Set(
        carriers
          .map((carrier) => `${carrier.freqMHz} MHz`)
          .filter((value) => !value.startsWith("undefined")),
      ),
    ].join(", ") || "Not configured"
  );
}

function summarySheet(
  ws,
  { model, building, floorSheets, data, options, projectName, costSheetName },
) {
  setupSheet(ws, {
    frozenRows: 4,
    pageSize: options.pageSize,
    repeatRows: "1:4",
  });
  ws.columns = [
    ["Project / BOQ Summary", 34],
    ["Value", 45],
    ["Notes", 56],
  ].map(([header, width]) => ({ header, width }));
  titleBlock(ws, "BOQ Summary", projectName, [
    data.settings.company,
    data.settings.address,
    `Revision ${data.settings.documentRevision || data.revision || "Not recorded"}`,
  ]);
  const carriers = cellularOf(data.plan).carriers;
  const metadata = [
    ["Project name", data.name, ""],
    [
      "Site name",
      data.settings.siteName || data.settings.address || "Not configured",
      "",
    ],
    ["Customer", data.settings.customer || "Not configured", ""],
    [
      "Operator",
      data.settings.operator ||
        [
          ...new Set(
            carriers
              .map((carrier) => carrier.operator || carrier.name)
              .filter(Boolean),
          ),
        ].join(", ") ||
        "Not configured",
      "",
    ],
    ["Building type", data.settings.buildingType || "Not configured", ""],
    ["Design type", data.settings.designType || "Cellular / DAS", ""],
    [
      "Network architecture",
      data.settings.networkArchitecture || "Not configured",
      "",
    ],
    ["Supported frequencies", frequencyList(data), ""],
    [
      "Design compatibility",
      data.settings.compatibility || "Not assessed",
      "",
    ],
    [
      "Document revision",
      data.settings.documentRevision || data.revision || "Not recorded",
      "",
    ],
    [
      "Floors in scope",
      model.selectedFloors.length,
      model.wholeBuilding ? "Complete building" : "Selected floors only",
    ],
    ["Total project floors", model.floors.length, ""],
    [
      "Total building area (m²)",
      model.selectedFloors.reduce((sum, floor) => sum + number(floor.area), 0),
      model.wholeBuilding ? "" : "Selected-floor area",
    ],
    [
      "Evaluated coverage area (m²)",
      data.coverage?.[0]
        ? data.coverage[0].pages.reduce(
            (sum, page) => sum + number(page.stats?.evaluatedAreaM2),
            0,
          )
        : "Not included",
      data.coverage?.[0]
        ? `From saved ${data.coverage[0].metric.toUpperCase()} result for ${data.coverage[0].carrier.operator || data.coverage[0].carrier.name || data.coverage[0].carrier.id}; not summed across frequencies.`
        : "No saved coverage report was selected for this BOQ export.",
    ],
    [
      "Number of BTS sources",
      [...data.nodes.values()].filter((node) => node.dasType === "source")
        .length,
      "Physical source count",
    ],
    ["Number of sectors", cellularOf(data.plan).sectors.length, ""],
  ];
  for (const row of metadata) ws.addRow(row);
  let row = ws.rowCount + 2;
  ws.getCell(row, 1).value = "Building procurement quantities";
  ws.getCell(row, 1).font = {
    bold: true,
    size: 13,
    color: { argb: "FF153E37" },
  };
  row++;
  const buildingName = building?.ws.name;
  for (const category of [
    "Antennas",
    "Splitters",
    "Couplers",
    "Combiners and terminators",
    "Connectors",
    "Jumpers",
    "RF feeder cables",
    "Active RF equipment",
    "Accessories",
  ]) {
    const unit = category === "RF feeder cables" ? "m" : "nos";
    const range = building?.categoryRanges.get(category);
    const quantity = model.rows
      .filter((item) => item.category === category)
      .reduce((sum, item) => sum + item.totalDesignQty, 0);
    ws.addRow([
      `Total ${category.toLowerCase()}`,
      range
        ? formulaCell(`=SUM(${excelQuote(buildingName)}!E${range.start}:E${range.end})`, quantity)
        : buildingName ? quantity : "Not included",
      `${unit}; building design quantity`,
    ]);
  }
  ws.addRow([
    "Buffer percentage",
    model.bufferPct,
    "Applied once to in-scope building quantity; discrete items rounded up at building level.",
  ]);
  ws.addRow([
    "Final purchase quantities",
    buildingName ? `See item rows in ${buildingName}` : "Not included",
    "Units remain separate; quantities are not combined across units.",
  ]);
  const byCable = model.rows.filter((item) => item.group === "cables");
  if (byCable.length) {
    row = ws.rowCount + 1;
    ws.addRow(["Cable length by type", "Design quantity", "Unit"]);
    styleHeader(ws.getRow(row));
    for (const item of byCable) {
      ws.addRow([
        item.name,
        buildingName
          ? formulaCell(
              `=${excelQuote(buildingName)}!E${building.rowIndexByKey.get(item.key)}`,
              item.totalDesignQty,
            )
          : item.totalDesignQty,
        "m",
      ]);
    }
  }
  row = ws.rowCount + 2;
  ws.getCell(row, 1).value = "Floor summary";
  ws.getCell(row, 1).font = {
    bold: true,
    size: 13,
    color: { argb: "FF153E37" },
  };
  row++;
  const floorHeader = ws.getRow(row);
  floorHeader.values = ["Floor", "Area (m²)", "Antenna Quantity"];
  styleHeader(floorHeader);
  row++;
  const antennaItems = model.rows.filter((item) => item.group === "antennas");
  for (const floor of model.selectedFloors) {
    const floorSheet = floorSheets.get(floor.id);
    const floorName = floorSheet?.ws.name;
    const rowQty = antennaItems
      .reduce((sum, item) => sum + (item.allocations.get(floor.id) || 0), 0);
    const floorLink = floorName
      ? { text: floor.name, hyperlink: `#${excelQuote(floorName)}!A1` }
      : floor.name;
    const antennaRows = antennaItems.map((item) => floorSheet?.rowIndexByKey.get(item.key)).filter(Boolean);
    const formula = antennaRows.length
      ? formulaCell(`=SUM(${excelQuote(floorName)}!E${antennaRows[0]}:E${antennaRows.at(-1)})`, rowQty)
      : rowQty;
    const r = ws.addRow([floorLink, number(floor.area), formula]);
    r.getCell(1).font = { color: { argb: "FF0563C1" }, underline: true };
  }
  if (costSheetName) {
    row = ws.rowCount + 2;
    ws.addRow([
      "Material and service cost summary",
      formulaCell(
        `=${excelQuote(costSheetName)}!${data.costSummaryTotalCell}`,
        data.costTotal || 0,
      ),
      data.settings.currency || "",
    ]);
  }
  if (!model.wholeBuilding) {
    row = ws.rowCount + 2;
    ws.mergeCells(row, 1, row, 3);
    ws.getCell(row, 1).value =
      "Partial report: this workbook covers selected floors only and must not be presented as a complete building BOQ.";
    ws.getCell(row, 1).font = { bold: true, color: { argb: "FF9C5700" } };
    ws.getCell(row, 1).alignment = { wrapText: true };
    ws.getRow(row).height = 32;
  }
  ws.printArea = `A1:C${ws.rowCount}`;
  return ws;
}

function writeServices(ws, data, options) {
  setupSheet(ws, {
    frozenRows: 5,
    pageSize: options.pageSize,
    repeatRows: "1:5",
  });
  ws.columns = [
    ["S. No.", 9],
    ["Service Code", 22],
    ["Service", 44],
    ["Unit", 13],
    ["Quantity", 16],
    ["Unit Rate", 16],
    ["Amount", 18],
    ["Notes", 44],
  ].map(([header, width]) => ({ header, width }));
  titleBlock(ws, "Service BOQ", data.name, [
    data.settings.company,
    data.settings.address,
    "Building-level services; site charges are listed once.",
  ]);
  const header = ws.getRow(5);
  header.values = ws.columns.map((column) => column.header);
  styleHeader(header);
  const rates = data.rates instanceof Map ? data.rates : new Map();
  let i = 1;
  for (const service of data.services || []) {
    const r = ws.addRow([
      i++,
      service.partId,
      service.name,
      service.unit,
      service.total,
      rates.has(service.partId) ? rates.get(service.partId) : null,
      rates.has(service.partId)
        ? formulaCell(
            `=E${ws.rowCount + 1}*F${ws.rowCount + 1}`,
            service.total * rates.get(service.partId),
          )
        : null,
      "From configured cellular report service rules",
    ]);
    r.getCell(7).numFmt = costNumberFormat;
  }
  ws.autoFilter = {
    from: { row: 5, column: 1 },
    to: { row: Math.max(5, ws.rowCount), column: 8 },
  };
  ws.printArea = `A1:H${ws.rowCount}`;
  return ws;
}

function writeCostSummary(ws, model, data, options, projectName) {
  setupSheet(ws, {
    frozenRows: 5,
    pageSize: options.pageSize,
    repeatRows: "1:5",
  });
  ws.columns = [
    ["Group", 22],
    ["Item / Service", 42],
    ["Unit", 12],
    ["Final Qty", 15],
    ["Unit Cost", 16],
    ["Amount", 18],
  ].map(([header, width]) => ({ header, width }));
  titleBlock(ws, "Cost Summary", projectName, [
    data.settings.currency || "Currency not configured",
    "Only configured rate-card entries are priced",
  ]);
  const header = ws.getRow(5);
  header.values = ws.columns.map((column) => column.header);
  styleHeader(header);
  const rates = data.rates instanceof Map ? data.rates : new Map();
  const items = [
    ...model.rows.map((item) => ({
      group: "Material",
      item: item.name,
      partId: item.partId,
      unit: item.unit,
      qty: item.finalQty,
    })),
    ...(data.services || []).map((item) => ({
      group: "Service",
      item: item.name,
      partId: item.partId,
      unit: item.unit,
      qty: item.total,
    })),
  ];
  for (const item of items) {
    const row = ws.addRow([
      item.group,
      item.item,
      item.unit,
      item.qty,
      rates.has(item.partId) ? rates.get(item.partId) : null,
      null,
    ]);
    if (rates.has(item.partId))
      row.getCell(6).value = formulaCell(
        `=D${row.number}*E${row.number}`,
        item.qty * rates.get(item.partId),
      );
    row.getCell(5).numFmt = row.getCell(6).numFmt = costNumberFormat;
  }
  const totalRow = ws.addRow(["Total", "", "", "", "", null]);
  if (items.length)
    totalRow.getCell(6).value = formulaCell(
      `=SUM(F6:F${totalRow.number - 1})`,
      items.reduce(
        (sum, item) => sum + item.qty * (rates.get(item.partId) || 0),
        0,
      ),
    );
  totalRow.font = { bold: true };
  data.costSummaryTotalCell = `F${totalRow.number}`;
  ws.autoFilter = {
    from: { row: 5, column: 1 },
    to: { row: Math.max(5, totalRow.number - 1), column: 6 },
  };
  ws.printArea = `A1:F${ws.rowCount}`;
  data.costTotal = items.reduce(
    (sum, item) => sum + item.qty * (rates.get(item.partId) || 0),
    0,
  );
  return ws;
}

function writeDetailedSheets(book, model, data, options, projectName) {
  const catalogue = dasCatalogue(data.plan);
  const supply = book.addWorksheet("Detailed Supply");
  setupSheet(supply, {
    frozenRows: 5,
    pageSize: options.pageSize,
    repeatRows: "1:5",
  });
  supply.columns = [
    ["Category", 25],
    ["Item Code", 18],
    ["Catalogue ID", 24],
    ["Item Name", 48],
    ["Unit", 10],
    ["Design Qty", 16],
    ["Buffer %", 12],
    ["Buffer Qty", 16],
    ["Purchase Qty", 16],
    ["Calculation Basis", 60],
    ["Catalogue Source", 36],
  ].map(([header, width]) => ({ header, width }));
  titleBlock(supply, "Detailed Supply and Calculation Basis", projectName, [
    data.snapshotKey || "Snapshot unavailable",
  ]);
  const header = supply.getRow(5);
  header.values = supply.columns.map((column) => column.header);
  styleHeader(header);
  for (const item of model.rows)
    supply.addRow([
      item.category,
      item.code,
      item.partId,
      item.name,
      item.unit,
      item.totalDesignQty,
      item.bufferPct,
      item.bufferQty,
      item.finalQty,
      item.basis.join("; "),
      item.source,
    ]);
  supply.autoFilter = {
    from: { row: 5, column: 1 },
    to: { row: Math.max(5, supply.rowCount), column: 11 },
  };
  supply.printArea = `A1:K${supply.rowCount}`;

  const specs = book.addWorksheet("Equipment Specifications");
  setupSheet(specs, {
    frozenRows: 5,
    pageSize: options.pageSize,
    repeatRows: "1:5",
  });
  specs.columns = [
    ["Category", 25],
    ["Catalogue ID", 24],
    ["Name", 42],
    ["Manufacturer", 25],
    ["Model", 30],
    ["Frequency range (MHz)", 22],
    ["Gain (dBi)", 14],
    ["Ways / outputs", 15],
    ["Loss (dB)", 13],
    ["Connector", 20],
    ["Catalogue source", 36],
  ].map(([header, width]) => ({ header, width }));
  titleBlock(
    specs,
    "Equipment Specifications and Catalogue Provenance",
    projectName,
    [],
  );
  const specHeader = specs.getRow(5);
  specHeader.values = specs.columns.map((column) => column.header);
  styleHeader(specHeader);
  const seen = new Set();
  for (const item of model.rows) {
    if (seen.has(item.key)) continue;
    seen.add(item.key);
    const group =
      item.group === "connectors"
        ? "connector"
        : item.group === "jumpers"
          ? "cables"
          : item.group;
    const part =
      group === "connector"
        ? catalogue.connector
        : catalogue[group]?.[item.partId];
    if (!part) continue;
    specs.addRow([
      item.category,
      item.partId,
      item.name,
      part.manufacturer || "",
      part.model || "",
      Number.isFinite(part.fromMHz) || Number.isFinite(part.toMHz)
        ? `${part.fromMHz ?? ""}-${part.toMHz ?? ""}`
        : "",
      part.gainDbi ?? null,
      part.ways ?? part.outputs ?? null,
      part.lossDb ??
        part.datasheetInsertionLossDb ??
        part.throughLossDb ??
        null,
      part.connectorFamily || part.connector || "",
      part.source || item.source,
    ]);
  }
  specs.autoFilter = {
    from: { row: 5, column: 1 },
    to: { row: Math.max(5, specs.rowCount), column: 11 },
  };
  specs.printArea = `A1:K${specs.rowCount}`;

  const cables = book.addWorksheet("Cable Schedule");
  setupSheet(cables, {
    frozenRows: 5,
    pageSize: options.pageSize,
    repeatRows: "1:5",
  });
  cables.columns = [
    ["Cable ID", 22],
    ["Cable Type", 35],
    ["Source", 25],
    ["Source Port", 16],
    ["Destination", 25],
    ["Floor Allocation", 22],
    ["Calculated Length (m)", 20],
    ["Length Basis", 16],
    ["Route Breakdown", 72],
  ].map(([header, width]) => ({ header, width }));
  titleBlock(cables, "Detailed Cable Schedule", projectName, []);
  const cableHeader = cables.getRow(5);
  cableHeader.values = cables.columns.map((column) => column.header);
  styleHeader(cableHeader);
  const scopedFloors = new Set(model.selectedFloors.map((floor) => floor.id));
  for (const cable of data.cables || []) {
    if (
      !scopedFloors.has(cable.toNode?.floorId) &&
      !(options.includeShared && !cable.toNode?.floorId)
    )
      continue;
    const points = cable.route3d?.points || cable.route || [];
    const route = points
      .map(
        (point) =>
          `${data.floors.find((floor) => floor.id === point.floorId)?.name || point.floorId}: x=${point.x}, z=${point.z}` +
          (Number.isFinite(point.y) ? `, y=${point.y} m` : "") +
          (Number.isFinite(point.heightAboveFloorM)
            ? ` (${point.heightAboveFloorM} m above floor)`
            : "") +
          (point.estimated ? " [estimated]" : ""),
      )
      .join(" → ");
    cables.addRow([
      cable.id,
      cable.label,
      cable.fromNode?.name || cable.from,
      cable.port || "",
      cable.toNode?.name || cable.to,
      data.floors.find((floor) => floor.id === cable.toNode?.floorId)?.name ||
        "Shared / unallocated",
      cable.length,
      cable.estimated || cable.route3d?.estimated
        ? "Estimated"
        : "Design length",
      route,
    ]);
  }
  cables.autoFilter = {
    from: { row: 5, column: 1 },
    to: { row: Math.max(5, cables.rowCount), column: 9 },
  };
  cables.printArea = `A1:I${cables.rowCount}`;

  const rules = book.addWorksheet("Calculation Rules");
  setupSheet(rules, {
    frozenRows: 4,
    pageSize: options.pageSize,
    repeatRows: "1:4",
  });
  rules.columns = [
    ["Topic", 28],
    ["Rule", 112],
  ].map(([header, width]) => ({ header, width }));
  titleBlock(rules, "Calculation Rules", projectName, []);
  const rulesHeader = rules.getRow(4);
  rulesHeader.values = ["Topic", "Rule"];
  styleHeader(rulesHeader);
  [
    [
      "Quantity source",
      "Physical equipment, cables and connectors use dasFloorBoq and the current DAS catalogue. This workbook does not recalculate RF paths.",
    ],
    [
      "Cable floor allocation",
      "Each cable is allocated once to the destination equipment floor; its route may pass through other floors.",
    ],
    [
      "Shared items",
      "Items without a destination floor are listed as shared infrastructure. They are not repeated on floor sheets.",
    ],
    [
      "Buffer",
      `Buffer is ${model.bufferPct}% of in-scope design quantity. Whole units round up once at building procurement level; cable lengths round up to 0.01 m.`,
    ],
    [
      "Floor worksheets",
      "Floor quantities are installation allocations. They are not independent procurement orders; discrete-item buffers are held at building level.",
    ],
    [
      "Frequency",
      `Carrier frequencies in the project: ${frequencyList(data)}. Physical equipment quantities are counted once, not once per frequency.`,
    ],
    ["Snapshot", data.snapshotKey || "Unavailable"],
  ].forEach((row) => rules.addRow(row));
  rules.printArea = `A1:B${rules.rowCount}`;

  if (options.includeWarnings) {
    const warnings = book.addWorksheet("Engineering Warnings");
    setupSheet(warnings, {
      frozenRows: 4,
      pageSize: options.pageSize,
      repeatRows: "1:4",
    });
    warnings.columns = [
      ["Level", 16],
      ["Warning", 110],
    ].map(([header, width]) => ({ header, width }));
    titleBlock(warnings, "Engineering Warnings", projectName, []);
    const warningHeader = warnings.getRow(4);
    warningHeader.values = ["Level", "Warning"];
    styleHeader(warningHeader);
    const caveats = [
      ...model.warnings,
      ...(data.cables || []).flatMap((cable) => [
        ...(cable.route3d?.issues || []).map(
          (warning) => `${cable.id}: ${warning}`,
        ),
        ...(cable.estimated || cable.route3d?.estimated
          ? [
              `${cable.id}: cable length is estimated from the current route geometry.`,
            ]
          : []),
      ]),
      ...(data.budgets || []).flatMap((budget) => budget.warnings || []),
    ];
    for (const warning of caveats)
      warnings.addRow(["Review", excelString(warning)]);
    if (!caveats.length)
      warnings.addRow([
        "Info",
        "No additional warnings were recorded for this BOQ export.",
      ]);
    warnings.autoFilter = {
      from: { row: 4, column: 1 },
      to: { row: Math.max(4, warnings.rowCount), column: 2 },
    };
    warnings.printArea = `A1:B${warnings.rowCount}`;
  }
}

export async function cellularEngineeringWorkbook(data, selection = {}) {
  const module = await import("exceljs/dist/exceljs.min.js");
  const Excel = module.default || module;
  const book = new Excel.Workbook();
  book.creator = data.settings.company || "IndoorPlanning";
  book.subject = "Building-wise and floor-wise cellular BOQ";
  book.title = `${data.name} — ${data.boqModel?.scopeLabel || "Whole Building"} BOQ`;
  book.company = data.settings.company || "";
  book.created = data.snapshotCapturedAt
    ? new Date(data.snapshotCapturedAt)
    : new Date();
  const model = data.boqModel;
  if (!model)
    throw Error(
      "The cellular BOQ allocation model is missing from this report snapshot.",
    );
  const options = cellularBoqOptions(selection.boqOptions || model.options);
  const projectName = data.name;
  const buildingName =
    model.selectedFloors.length < model.floors.length
      ? "Selected Floors BOQ"
      : options.includeShared
        ? "Building BOQ"
        : "Floor Allocations BOQ";
  const floorNames = uniqueBoqSheetNames(model.selectedFloors, [
    "BOQ Summary",
    buildingName,
    "Shared Infrastructure",
    "Service BOQ",
    "Cost Summary",
    "Detailed Supply",
    "Equipment Specifications",
    "Cable Schedule",
    "Calculation Rules",
    "Engineering Warnings",
  ]);
  const summary = book.addWorksheet("BOQ Summary");
  const buildingWs = options.includeBuildingBoq
    ? book.addWorksheet(buildingName)
    : null;
  const floorSheets = new Map();
  if (options.includeFloorSheets)
    for (const floor of model.selectedFloors) {
      floorSheets.set(floor.id, {
        ws: book.addWorksheet(floorNames.get(floor.id)),
      });
    }
  const sharedNeeded =
    options.includeShared &&
    (model.sharedRows.length || model.adjustments.length);
  const sharedWs = sharedNeeded
    ? book.addWorksheet("Shared Infrastructure")
    : null;
  const serviceWs =
    options.includeServiceBoq && data.services?.length
      ? book.addWorksheet("Service BOQ")
      : null;
  const costWs = options.includeCostSummary
    ? book.addWorksheet("Cost Summary")
    : null;
  for (const floor of model.selectedFloors)
    if (floorSheets.has(floor.id)) {
      const current = floorSheets.get(floor.id);
      floorSheets.set(
        floor.id,
        floorSheet(current.ws, {
          floor,
          model,
          data,
          options,
          projectName,
          company: data.settings.company,
        }),
      );
    }
  let shared = null;
  if (sharedWs)
    shared = sharedSheet(sharedWs, model, data, options, projectName);
  let building = null;
  if (buildingWs)
    building = buildingSheet(
      buildingWs,
      model,
      floorSheets,
      shared,
      data,
      options,
      projectName,
    );
  if (serviceWs) writeServices(serviceWs, data, options);
  let costSheetName = null;
  if (options.includeCostSummary) {
    if (!(data.rates instanceof Map))
      throw Error("Configure a valid rate card before including BOQ costing.");
    writeCostSummary(costWs, model, data, options, projectName);
    costSheetName = "Cost Summary";
  }
  if (options.mode === "detailed" || options.includeCalculationDetails)
    writeDetailedSheets(book, model, data, options, projectName);
  summarySheet(summary, {
    model,
    building,
    floorSheets,
    data,
    options,
    projectName,
    costSheetName,
  });
  return book.xlsx.writeBuffer();
}
