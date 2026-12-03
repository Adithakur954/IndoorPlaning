import assert from "node:assert/strict";
import test from "node:test";
import Excel from "exceljs";
import { PDFDocument } from "pdf-lib";
import { buildCellularReportData, reportSettings } from "../src/infra/cellular/reportData.js";
import { engineeringPath } from "../src/infra/cellular/reportEngineering.js";
import { cellularWorkbook } from "../src/infra/cellular/reportWorkbook.js";
import { designPdf } from "../src/infra/cellular/reportPdf.js";
import { dasDesignInput } from "../src/infra/cellular/designInput.js";
import { cellularStamp, cellularStampMatches } from "../src/utils/savedResults.js";
import { floorTopology, reportSectorStyles, trunkBranches } from "../src/infra/cellular/reportTopology.js";
import { dasPlan } from "./fixtures/predictionPlans.js";

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} differs from ${b}`);
const open = async (data, kind) => {
  const book = new Excel.Workbook();
  await book.xlsx.load(Buffer.from(await cellularWorkbook(data, kind)));
  return book;
};

test("catalogue display changes leave a saved prediction current and RF changes invalidate it", () => {
  const plan = dasPlan();
  const input = dasDesignInput(plan, "b2300", null);
  const original = cellularStamp(plan, input);
  const changed = structuredClone(input);
  changed.catalogue.antennas["builtin-omni-siso"].name = "New display name";
  changed.catalogue.antennas["builtin-omni-siso"].polarization = "New catalogue text";
  changed.profile.patterns["builtin-omni-siso"].model = "New display name";
  assert.ok(cellularStampMatches(original, cellularStamp(plan, changed)));
  changed.catalogue.antennas["builtin-omni-siso"].bands[0].gainDbi += 1;
  assert.ok(!cellularStampMatches(original, cellularStamp(plan, changed)));
  assert.ok(!cellularStampMatches(original, cellularStamp({ ...plan, floors: plan.floors.slice(1) }, input)));
});

test("horizontal and detailed traces reconcile the reference calculation and a second carrier", async () => {
  const data = await buildCellularReportData({ project: { name: "Engineering fixture", plan: dasPlan() }, settings: reportSettings(),
    selection: { reports: ["boq"] } });
  const node = { id: "fixture-a", name: "Fixture antenna", floorId: "f0", antennaModelId: "test", sectorId: "s1" };
  const root = { id: "fixture-bts", name: "Fixture BTS", floorId: "f1" };
  const nodes = new Map([[root.id, root], ["coupler", { id: "coupler", partId: "c", name: "C1", floorId: "f1" }],
    ["splitter", { id: "splitter", partId: "s", name: "SP1", floorId: "f0" }]]);
  const cable = { id: "feeder", fromNode: root, toNode: node, cableId: "feeder", connectors: 2, lengthBasis: "Specified length" };
  const catalogue = { antennas: { test: { name: "Fixture antenna", bands: [{ fromMHz: 2000, toMHz: 4000, gainDbi: 4 }] } },
    couplers: { c: { name: "Fixture coupler" } }, splitters: { s: { name: "Fixture splitter" } },
    cables: { feeder: { name: "Fixture feeder" } }, connector: { id: "plugs" } };
  data.budgets = [2300, 3500].map((freqMHz, i) => {
    let powerDbm = 43;
    const carrier = { id: `c${i}`, freqMHz, operator: "Test", technology: "NR" };
    const step = (kind, id, lossDb, extra) => ({ kind, id, lossDb, powerAfterDbm: powerDbm -= lossDb, ...extra });
    const steps = [step("coupler", "coupler", 4.2, { port: "through" }), step("splitter", "splitter", 10.5, { port: "out2" }),
      step("cable", "a->b", i ? 16 : 14.69, { edgeId: "feeder", cableId: "feeder", lengthM: 50 }),
      step("connectors", "a->b", 6.7, { edgeId: "feeder" })];
    if (i) steps.push(step("active", "amplifier", -3, {}));
    const budget = { antennas: { [node.id]: { sourceId: root.id, sourcePort: "out1", sourcePowerDbm: 43,
      powerDbm, pathLossDb: 43 - powerDbm, steps } } };
    const row = engineeringPath({ node, carrier, budget, cablesById: new Map([[cable.id, cable]]),
      cablesByEndpoints: new Map(), nodes, catalogue, incoming: true, sectors: [{ id: "s1", name: "Sector 1" }] });
    row.warnings.push("Estimated route lengths");
    return { carrier, rows: [row],
      warnings: ["Cable A: estimated cable route height", "Cable B to C: cable length and calculated loss use an estimated 3D route height."],
      errors: ["A separate feed failed validation"],
    };
  });
  const expected = data.budgets[0].rows[0];
  near(expected.passiveLoss, 36.09);
  near(expected.power, 6.91);
  near(expected.eirp, 10.91);
  near(data.budgets[1].rows[0].activeGain, 3);
  const book = await open(data, "link");
  // one client-layout sheet per carrier, first in the workbook
  const [first, second] = book.worksheets;
  assert.deepEqual([first.name, second.name], ["Test 2.3 GHz NR", "Test 3.5 GHz NR"]);
  const top = Number(first.pageSetup.printTitlesRow.split(":")[0]);
  assert.equal(first.pageSetup.printTitlesRow, `${top}:${top + 5}`);
  assert.equal(first.views[0].ySplit, top + 5);
  assert.deepEqual([1, 2, 3].map((c) => first.getCell(top, c).value), ["Antenna ID", "Operator", "System ID"]);
  // header rows: section, loss type, manufacturer, model, loss per unit, Qty / Subtotal
  const headerColumn = (ws, row, text) => ws.getRow(row).values.indexOf(text);
  const cableColumn = headerColumn(first, top, "Cable");
  assert.ok(cableColumn > 0);
  assert.equal(first.getCell(top + 3, cableColumn).value, "Fixture feeder");
  assert.equal(first.getCell(top + 5, cableColumn).value, "Length (m)");
  const splitter = headerColumn(first, top, "Splitter");
  assert.equal(first.getCell(top + 4, splitter).value, "-10.50 dB");
  // a floor band row, then the antenna
  assert.equal(first.getCell(top + 6, 1).value, "Ground  ·  1 antenna");
  const row = top + 7;
  assert.equal(first.getCell(row, 1).value, "Fixture antenna");
  assert.equal(first.getCell(row, 3).value, "2.3 GHz - 5G NR - Sector 1");
  const summary = (ws, label, r) => ws.getCell(r, headerColumn(ws, top + 1, label)).value;
  near(summary(first, "Antenna EIRP", row), 10.91);
  near(summary(first, "Total DAS Gain/Loss", row), -36.09);
  near(summary(first, "Total Passive Gain/Loss", row), -32.09);
  near(summary(first, "Antenna Gain *", row), 4);
  // the cable subtotal of the 3.5 GHz carrier, and the amplifier counted as a gain in "Other"
  const cableSubtotal = second.getRow(top + 5).values.indexOf("Subtotal (dB)", headerColumn(second, top, "Cable"));
  near(second.getCell(row, cableSubtotal).value, -16);
  near(summary(second, "Total DAS Gain/Loss", row), -36.09 - 16 + 14.69 + 3);
  const value = (ws, title, r) => ws.getRow(r).getCell(ws.getRow(4).values.indexOf(title)).value;
  const detail = book.getWorksheet("Detailed path steps");
  assert.equal(detail.state, "hidden");
  assert.equal(value(detail, "From floor", 7), "First");
  assert.equal(value(detail, "Length basis", 7), "Specified length");
  near(value(detail, "Output (dBm)", 8), 6.91);
  near(value(detail, "Gain (dB)", 13), 3);
  const notes = book.getWorksheet("Budget notes");
  const estimates = notes.getColumn(3).values.filter((v) => typeof v === "string" && /estimated route height/i.test(v));
  assert.equal(estimates.length, 1);
  const estimateRow = notes.getColumn(3).values.indexOf(estimates[0]);
  assert.match(notes.getCell(estimateRow, 1).value, /2300 MHz.*\n.*3500 MHz/);
  assert.equal(notes.getColumn(3).values.filter((v) => v === "A separate feed failed validation").length, 1);
});

test("the design report can export trunking alone as a single normal drawing sheet", async () => {
  const plan = dasPlan();
  const antenna = plan.sources.find(({ id }) => id === "a2");
  antenna.floorId = "f1";
  const data = await buildCellularReportData({
    project: { name: "Engineering fixture", plan },
    settings: reportSettings(),
    selection: { reports: ["design", "schematic"], metadata: { sections: ["schematics"] } },
  });
  assert.deepEqual(data.selection.reports, ["design"]);
  const pdf = await PDFDocument.load(await designPdf(data));
  assert.deepEqual(pdf.getPages().map((page) => page.getSize()), [{ width: 842, height: 595 }]);
});

test("trunk branches continue through same-floor couplers and put a split feeder in another lane", () => {
  const edge = (id, from, to, fromFloor, toFloor) => ({
    id, from, to, fromNode: { floorId: fromFloor }, toNode: { floorId: toFloor },
  });
  const links = [
    edge("roof", "bts", "shaft", "roof", "f5"),
    edge("local", "shaft", "coupler", "f5", "f5"),
    edge("through", "coupler", "f4-shaft", "f5", "f4"),
    edge("tap", "coupler", "f3-shaft", "f5", "f3"),
    edge("other-bts", "source2", "f2-shaft", "roof", "f2"),
  ];
  assert.deepEqual(trunkBranches(links).map((branch) => branch.map(({ id }) => id)), [
    ["roof", "through"], ["other-bts"], ["tap"],
  ]);
});

test("BOQ workbook formulas reconcile with a single shared feeder schedule and configurable commercial rules", async () => {
  const plan = dasPlan();
  plan.cellular.cables[0].specifiedLengthM = 10.123;
  const commercial = JSON.stringify({
    accessories: [{ id: "clips", name: "Cable clips", unit: "nos", basis: "feederMetres", per: 2 }],
    services: [{ id: "extra-floor", name: "Extra floor survey", unit: "nos", basis: "floors", included: 1 },
      { id: "testing", name: "Testing", unit: "nos", basis: "antennas", quantity: 1, reason: "One acceptance visit" }],
  });
  const data = await buildCellularReportData({ project: { name: "Engineering fixture", plan }, settings: reportSettings({ bufferPct: 10, commercial }),
    selection: { reports: ["boq"] } });
  const metres = data.scopeCables.reduce((sum, cable) => sum + cable.length, 0);
  near(data.boq.find((r) => r.group === "cables").qty, metres);
  const clips = data.boq.find((r) => r.partId === "clips");
  near(clips.qty, metres / 2);
  assert.equal(clips.total, Math.ceil(metres / 2 * 1.1));
  assert.equal(data.services[0].total, 1);
  assert.match(data.services[1].basis, /One acceptance visit/);
  const book = await open(data, "boq");
  const supply = book.getWorksheet("Detailed supply");
  const clipsRow = Array.from({ length: data.boq.length }, (_, i) => supply.getRow(5 + i)).find((row) => row.getCell(4).value === "clips");
  assert.equal(clipsRow.getCell("AB").value.result, clips.total);
  assert.match(clipsRow.getCell("AB").value.formula, /ROUNDUP/);
  assert.equal(book.getWorksheet("RF cable schedule").rowCount, data.scopeCables.length + 4);
  assert.ok(book.getWorksheet("BOQ summary").getColumn(2).values.some((v) => v?.formula?.includes("'Detailed supply'!")));
  assert.deepEqual(book.getWorksheet("Supply").getRow(1).values.slice(1),
    ["S. No.", "Item Code", "Item Name", "Unit", "Quantity", "Buffer Quantity", "Total Qty"]);
});

test("sector colours follow connected antennas through shared and separate feeders", () => {
  const nodes = new Map([
    ["bts", { id: "bts", kind: "das" }], ["mid", { id: "mid", kind: "das" }],
    ["a1", { id: "a1", kind: "cellular", sectorId: "s1" }], ["a2", { id: "a2", kind: "cellular", sectorId: "s2" }],
    ["unused", { id: "unused", kind: "das" }],
  ]);
  const cables = [{ id: "riser", from: "bts", to: "mid" }, { id: "branch-1", from: "mid", to: "a1" },
    { id: "branch-2", from: "mid", to: "a2" }, { id: "unused", from: "bts", to: "unused" }];
  const styles = reportSectorStyles(nodes, cables, [{ id: "s1", name: "Sector 1" }, { id: "s2", name: "Sector 2" }]);
  const assigned = (id) => styles.forCable(id).map((sector) => sector.id);
  assert.deepEqual(assigned("riser"), ["s1", "s2"]);
  assert.deepEqual(assigned("branch-1"), ["s1"]);
  assert.deepEqual(assigned("branch-2"), ["s2"]);
  assert.equal(styles.forCable("unused")[0], styles.unassigned);
  assert.notEqual(styles.antenna("a1").color, styles.antenna("a2").color);
  assert.deepEqual(floorTopology([...nodes.values()], cables).map((col) => col.map((node) => node.id)),
    [["bts"], ["mid", "unused"], ["a1", "a2"]]);
});

test("BOQ quantities show whole counts without a trailing decimal point and metres with two decimals", async () => {
  const { cellularEngineeringWorkbook, quantityFormat } = await import("../src/infra/cellular/reportBoqWorkbook.js");
  assert.equal(quantityFormat("nos", [1, 0, 1]), "#,##0");
  assert.equal(quantityFormat("nos", [2.5]), "#,##0.##");
  assert.equal(quantityFormat("m", [10]), "#,##0.00");
  const data = await buildCellularReportData({ project: { name: "Formats", plan: dasPlan() }, settings: reportSettings({}), selection: { reports: ["boq"] } });
  for (const bytes of [await cellularWorkbook(data, "boq"), await cellularEngineeringWorkbook(data, { reports: ["boq"] })]) {
    const book = new Excel.Workbook();
    await book.xlsx.load(Buffer.from(bytes));
    // every whole-number count cell uses the whole-number format
    book.eachSheet((ws) => ws.eachRow((row) => row.eachCell((cell) => {
      const v = typeof cell.value === "number" ? cell.value : cell.value?.result;
      if (Number.isInteger(v) && /0\.##$/.test(cell.numFmt || "")) assert.fail(`${ws.name}!${cell.address} shows ${v} as "${v}."`);
    })));
  }
});
