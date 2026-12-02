import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs/dist/exceljs.min.js";
import { initialPlan } from "../src/models/plan.js";
import { newDasPart } from "../src/infra/cellular/das.js";
import { newAntennaFields } from "../src/infra/cellular/model.js";
import { buildCellularBoqModel } from "../src/infra/cellular/reportBoq.js";
import {
  cellularEngineeringWorkbook,
  uniqueBoqSheetNames,
} from "../src/infra/cellular/reportBoqWorkbook.js";
import {
  buildCellularReportData,
  reportSettings,
} from "../src/infra/cellular/reportData.js";

function multiFloorPlan() {
  const plan = initialPlan();
  plan.floors = [
    { id: "b1", name: "Basement", elevation: -3 },
    { id: "g", name: "Ground Floor", elevation: 0 },
    { id: "f1", name: "First Floor", elevation: 3 },
    { id: "t", name: "Terrace", elevation: 6 },
  ];
  const source = {
    ...newDasPart(plan, "source", "b1", { x: 1, z: 1 }, "headend"),
    name: "BTS Headend",
    partId: "headend",
  };
  const splitter = {
    ...newDasPart(plan, "splitter", "g", { x: 3, z: 1 }, "splitter-1"),
    partId: "s2",
  };
  const antenna = (id, floorId, z) => ({
    ...newAntennaFields(plan),
    id,
    name: id,
    floorId,
    x: 7,
    z,
    antennaModelId: "builtin-omni-siso",
  });
  plan.sources = [
    source,
    splitter,
    antenna("ant-g", "g", 2),
    antenna("ant-f1", "f1", 3),
  ];
  plan.cellular = {
    carriers: [
      {
        id: "lte-1800",
        name: "LTE 1800",
        operator: "Operator A",
        freqMHz: 1800,
      },
      { id: "nr-3500", name: "NR 3500", operator: "Operator A", freqMHz: 3500 },
    ],
    sectors: [{ id: "s1", name: "Sector 1" }],
    cables: [
      {
        id: "c1",
        from: "headend",
        to: "splitter-1",
        cableId: "1/2",
        specifiedLengthM: 12,
        connectors: 2,
      },
      {
        id: "c2",
        from: "splitter-1",
        to: "ant-g",
        cableId: "jumper",
        specifiedLengthM: 1,
        connectors: 2,
      },
      {
        id: "c3",
        from: "splitter-1",
        to: "ant-f1",
        cableId: "1/2",
        specifiedLengthM: 25.25,
        connectors: 2,
      },
    ],
  };
  return plan;
}

test("worksheet names are unique, Excel-valid and preserve duplicate floor names", () => {
  const names = uniqueBoqSheetNames([
    { id: "a", name: "Basement/Plant" },
    { id: "b", name: "Basement/Plant" },
    { id: "c", name: "This is an exceptionally long terrace floor name" },
    { id: "d", name: "BOQ Summary" },
  ]);
  assert.equal(
    new Set([...names.values()].map((name) => name.toLowerCase())).size,
    4,
  );
  for (const name of names.values()) {
    assert.ok(name.length <= 31);
    assert.doesNotMatch(name, /[\\/*?:\[\]]/);
  }
});

test("standard multi-floor workbook opens and reconciles per-floor, shared, cable and buffered quantities", async () => {
  const plan = multiFloorPlan();
  const floors = plan.floors.map((floor) => ({
    ...floor,
    area: 800 + floor.elevation * 10,
  }));
  const boqModel = buildCellularBoqModel({ plan, floors, bufferPct: 10 });
  assert.deepEqual(
    boqModel.selectedFloors.map((floor) => floor.id),
    ["b1", "g", "f1", "t"],
  );
  assert.equal(boqModel.wholeBuilding, true);
  assert.equal(
    boqModel.rows
      .filter((row) => row.group === "antennas")
      .reduce((sum, row) => sum + row.totalDesignQty, 0),
    2,
    "multiple frequencies must not duplicate physical antennas",
  );
  assert.equal(
    boqModel.sharedRows.find((row) => row.group === "sources")?.sharedQty,
    1,
    "the central source must be procured once as shared infrastructure",
  );
  const antennaRow = boqModel.rows.find((row) => row.group === "antennas");
  assert.equal(
    antennaRow.bufferQty,
    1,
    "building-level rounding creates one antenna spare for two installed units",
  );
  assert.equal(
    [...antennaRow.floorBuffers.values()].reduce(
      (sum, value) => sum + value,
      0,
    ),
    0,
    "discrete spares are not silently allocated to floor sheets",
  );
  assert.equal(
    antennaRow.roundingAdjustment,
    1,
    "the central spare appears as an explicit procurement adjustment",
  );
  assert.equal(
    boqModel.rows.find((row) => row.partId === "1/2")?.totalDesignQty,
    37.25,
    "feeder cable is allocated once to its destination floor",
  );

  const data = {
    name: "Four Storey Test Building",
    revision: "R3",
    snapshotKey: "snapshot-test",
    settings: {
      company: "Example Systems",
      address: "Test site",
      customer: "Customer A",
      documentRevision: "R3",
      currency: "INR",
    },
    plan,
    floors,
    area: floors.reduce((sum, floor) => sum + floor.area, 0),
    nodes: new Map(plan.sources.map((node) => [node.id, node])),
    cables: plan.cellular.cables.map((cable) => ({
      ...cable,
      fromNode: plan.sources.find((node) => node.id === cable.from),
      toNode: plan.sources.find((node) => node.id === cable.to),
      route: [],
      length: cable.specifiedLengthM,
      estimated: false,
      label: cable.cableId,
    })),
    services: [
      { partId: "site-survey", name: "Site survey", unit: "site", total: 1 },
    ],
    rates: null,
    boqModel,
  };
  const bytes = await cellularEngineeringWorkbook(data, {
    boqOptions: boqModel.options,
  });
  const opened = new ExcelJS.Workbook();
  await opened.xlsx.load(bytes);
  assert.deepEqual(
    opened.worksheets.map((sheet) => sheet.name),
    [
      "BOQ Summary",
      "Building BOQ",
      "Basement",
      "Ground Floor",
      "First Floor",
      "Terrace",
      "Shared Infrastructure",
      "Service BOQ",
    ],
  );
  const building = opened.getWorksheet("Building BOQ");
  const floorSheets = floors.map((floor) => opened.getWorksheet(floor.name));
  const shared = opened.getWorksheet("Shared Infrastructure");
  assert.equal(building.columnCount, 7);
  assert.equal(building.getCell("A1").value, "Site Name");
  assert.equal(building.getCell("A3").value, "Specification for IBS BOQ");
  assert.deepEqual(building.getRow(4).values.slice(1), [
    "S. No.", "Item Code", "Item Name", "Unit", "Quantity", "Buffer Quantity", "Total Qty",
  ]);
  assert.equal(building.getCell("A5").value, "Antennas");
  assert.ok(floorSheets.every(Boolean));
  for (const item of boqModel.rows.filter((row) => row.totalDesignQty > 0)) {
    let buildingRow;
    building.eachRow((row) => {
      if (row.getCell(3).value === item.supplyName) buildingRow = row;
    });
    assert.ok(buildingRow, `missing building row for ${item.name}`);
    const designCol = buildingRow.getCell(building.columnCount - 2);
    const matchingFloorQty = floors.reduce(
      (sum, floor) => sum + (item.allocations.get(floor.id) || 0),
      0,
    );
    let sharedRow;
    shared.eachRow((row) => {
      if (row.getCell(3).value === item.name) sharedRow = row;
    });
    const sharedQty = item.sharedQty
      ? Number(sharedRow?.getCell(5).value || 0)
      : 0;
    assert.ok(
      Math.abs(matchingFloorQty + sharedQty - Number(designCol.value.result)) <
        0.011,
      `${item.name} allocations must reconcile`,
    );
    assert.equal(typeof designCol.value.formula, "string");
    assert.match(designCol.value.formula, /^ROUND\(/);
    assert.ok(
      Number(buildingRow.getCell(building.columnCount).value.result) >=
        item.totalDesignQty,
    );
  }
  assert.equal(
    building.views[0].ySplit,
    4,
    "keep the supply header visible while scrolling",
  );
  assert.equal(building.pageSetup.orientation, "landscape");
  assert.equal(
    opened.getWorksheet("BOQ Summary").getCell(5, 1).value,
    "Customer",
  );
  const summary = opened.getWorksheet("BOQ Summary");
  let cableSubtotal;
  summary.eachRow((row) => {
    if (row.getCell(1).value === "Total rf feeder cables") cableSubtotal = row.getCell(2).value;
  });
  assert.equal(cableSubtotal.result, 37.25);
  assert.match(cableSubtotal.formula, /^SUM\('Building BOQ'!E\d+:E\d+\)$/);
  assert.equal(
    opened.getWorksheet("Ground Floor").getCell(6, 1).value.text,
    "Back to BOQ Summary",
  );

  data.boqModel = buildCellularBoqModel({
    plan,
    floors,
    bufferPct: 10,
    options: { mode: "detailed" },
  });
  const detailedBytes = await cellularEngineeringWorkbook(data, {
    boqOptions: data.boqModel.options,
  });
  const detailed = new ExcelJS.Workbook();
  await detailed.xlsx.load(detailedBytes);
  for (const sheetName of [
    "Detailed Supply",
    "Equipment Specifications",
    "Cable Schedule",
    "Calculation Rules",
    "Engineering Warnings",
  ])
    assert.ok(
      detailed.getWorksheet(sheetName),
      `detailed mode includes ${sheetName}`,
    );
});

test("selected-floor export is explicitly named and does not claim whole-building scope", () => {
  const plan = multiFloorPlan();
  const floors = plan.floors.map((floor) => ({ ...floor, area: 100 }));
  const model = buildCellularBoqModel({
    plan,
    floors,
    floorIds: ["g"],
    bufferPct: 0,
  });
  assert.equal(model.scopeLabel, "Selected Floors");
  assert.equal(model.wholeBuilding, false);
  assert.deepEqual(
    model.selectedFloors.map((floor) => floor.id),
    ["g"],
  );
});

test("zero-quantity catalogue mode remains separate from the default standard workbook", () => {
  const plan = multiFloorPlan();
  const floors = plan.floors.map((floor) => ({ ...floor, area: 100 }));
  const standard = buildCellularBoqModel({ plan, floors });
  const expanded = buildCellularBoqModel({
    plan,
    floors,
    options: { includeZeroItems: true },
  });
  assert.ok(expanded.rows.length > standard.rows.length);
  assert.ok(expanded.rows.some((row) => row.totalDesignQty === 0));
});

test("building supply uses approved descriptions and includes calculated accessories only once", async () => {
  const plan = multiFloorPlan();
  plan.sources.push(newDasPart(plan, "riser", "f1", { x: 1, z: 1 }, "shaft"));
  const settings = reportSettings({
    itemCodes: "s2,CODE-2W",
    itemDescriptions: "s2,Approved splitter model, two way",
    commercial: JSON.stringify({ accessories: [{ id: "clips", name: "Clips", basis: "antennas", factor: 4, unit: "nos", bufferPct: 25 }] }),
  });
  const data = await buildCellularReportData({ project: { name: "Supply test", plan }, settings, selection: { reports: ["boq"] } });
  const model = data.boqModel;
  assert.ok(!model.rows.some(({ partId }) => partId === "riser"));
  const splitter = model.rows.find(({ partId }) => partId === "s2");
  assert.equal(splitter.supplyName, "Approved splitter model, two way");
  assert.equal(splitter.code, "CODE-2W");
  const clips = model.rows.find(({ partId }) => partId === "clips");
  assert.deepEqual([clips.totalDesignQty, clips.bufferQty, clips.finalQty], [8, 2, 10]);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await cellularEngineeringWorkbook(data));
  const clipRows = [];
  book.getWorksheet("Building BOQ").eachRow((row) => {
    if (row.getCell(3).value === "Clips") clipRows.push(row);
  });
  assert.equal(clipRows.length, 1);
  assert.match(clipRows[0].getCell(6).value.formula, /\*25\/100/);
});

test("accessories follow buffered cable, specific equipment and other unrounded accessory estimates", async () => {
  const plan = multiFloorPlan();
  for (const cable of plan.cellular.cables) {
    delete cable.specifiedLengthM;
    cable.connectors = 0;
  }
  const rule = (id, basis, extra) => ({ id, name: id, unit: "nos", basis, bufferPct: 0, ...extra });
  const settings = reportSettings({ bufferPct: 5, commercial: JSON.stringify({ accessories: [
    rule("saddles", "feederPurchaseMetres", { factor: 0.6 }),
    rule("screws", "accessoryQty", { accessoryId: "saddles", factor: 2 }),
    rule("clamps", "partQty", { partId: "builtin-omni-siso", factor: 0.6 }),
    rule("tape", "connectorPurchaseQty", { per: 10, showZero: true }),
  ] }) });
  const totals = async () => {
    const data = await buildCellularReportData({
      project: { name: "Accessory test", plan }, settings, selection: { reports: ["boq"] },
    });
    const rows = new Map(data.boqModel.rows.map((row) => [row.partId, row]));
    const feeder = rows.get("1/2").finalQty;
    assert.equal(rows.get("saddles").totalDesignQty, Math.ceil(feeder * 0.6));
    assert.equal(rows.get("screws").totalDesignQty, Math.ceil(feeder * 0.6 * 2));
    assert.equal(rows.get("clamps").totalDesignQty, 2);
    assert.equal(rows.get("tape").totalDesignQty, 0);
    assert.match(rows.get("tape").basis.join(" "), /no connectors recorded/);
    return rows.get("saddles").totalDesignQty;
  };
  const before = await totals();
  plan.sources.find(({ id }) => id === "ant-f1").x += 8;
  assert.ok(await totals() > before);
});

test("report data attaches the BOQ model to the immutable export path and prices configured services", async () => {
  const plan = initialPlan();
  const settings = reportSettings({
    currency: "INR",
    rates: "site-survey,1200\nwalk-test,850",
    boqOptions: { includeCostSummary: true },
  });
  const data = await buildCellularReportData({
    project: { name: "BOQ Integration Test", updatedAt: "R4", plan },
    settings,
    selection: {
      reports: ["boq"],
      carrierIds: [],
      floorIds: [],
      metrics: ["rsrp"],
      boqOptions: settings.boqOptions,
    },
  });
  assert.ok(data.boqModel);
  assert.equal(data.boqModel.wholeBuilding, true);
  assert.ok(data.rates instanceof Map);
  assert.equal(data.rates.get("site-survey"), 1200);
  assert.ok(data.services.some((service) => service.partId === "walk-test"));
  const workbookBytes = await cellularEngineeringWorkbook(data, {
    boqOptions: settings.boqOptions,
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(workbookBytes);
  assert.ok(workbook.getWorksheet("Cost Summary"));
  assert.equal(
    workbook.getWorksheet("Cost Summary").getCell(8, 6).value.result,
    2050,
  );
  let costSummaryRow;
  workbook.getWorksheet("BOQ Summary").eachRow((row) => {
    if (row.getCell(1).value === "Material and service cost summary")
      costSummaryRow = row;
  });
  assert.match(costSummaryRow.getCell(2).value.formula, /Cost Summary/);
});
