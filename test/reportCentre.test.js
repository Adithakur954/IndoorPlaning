// Report Centre (priority 2): document control metadata, sections, page size
// and the unified selection, applied to cellular PDFs, workbooks and decks.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import JSZip from "jszip";

mock.module("../src/utils/reportImages.js", {
  exports: {
    renderFloorImage: async () => null,
    bandLabel: (r) => `${r.min} to ${r.max}`,
  },
});
// the browser bundle of ExcelJS cannot write in Node; the same library's Node build stands in
const ExcelNode = (await import("exceljs")).default;
mock.module("exceljs/dist/exceljs.min.js", { defaultExport: ExcelNode });
const { documentControlRows, documentMetadata, metadataProblems, reportCentreSelection, sectionOn } = await import("../src/infra/export/reportCentre.js");
const { buildCellularReportData } = await import("../src/infra/cellular/reportData.js");
const { designPdf } = await import("../src/infra/cellular/reportPdf.js");
const { cellularWorkbook } = await import("../src/infra/cellular/reportWorkbook.js");
const { exportCellularReports } = await import("../src/infra/cellular/reportExport.js");
const { cellPlan, cellularWorkerMap, dasPlan } = await import("./fixtures/predictionPlans.js");
const { dasDesignInput } = await import("../src/infra/cellular/designInput.js");
const { cellularStamp } = await import("../src/utils/savedResults.js");
const { createExportMapCache } = await import("../src/infra/export/mapCache.js");

test("metadata defaults, legacy fallbacks and validation", () => {
  const m = documentMetadata({}, { company: "Legacy Co", designer: "L. Designer", address: "Site 1" }, "Tower");
  assert.equal(m.projectName, "Tower");
  assert.equal(m.company, "Legacy Co");
  assert.equal(m.preparedBy, "L. Designer");
  assert.equal(m.site, "Site 1");
  assert.equal(m.revision, "A");
  assert.equal(m.pageSize, "A4");
  assert.equal(m.confidentialityText, "");
  assert.equal(sectionOn(m, "roomStatistics"), true);
  assert.equal(documentMetadata({ pageSize: "B5", logo: "javascript:alert(1)", confidentiality: "x" }).pageSize, "A4");
  assert.equal(documentMetadata({ logo: "javascript:alert(1)" }).logo, null, "only PNG/JPEG data URLs are accepted as logos");
  assert.deepEqual(metadataProblems(documentMetadata({ approvedBy: "X", preparedBy: "P" })), ["An approved document needs a checker."]);
  assert.match(metadataProblems(documentMetadata({ revisionDate: "1/2/26" })).join(), /YYYY-MM-DD/);
  assert.match(metadataProblems(documentMetadata({ confidentiality: "custom" })).join(), /notice text/);
  const rows = documentControlRows(documentMetadata({ documentRef: "D-1", checkedBy: "C", checkedDate: "2026-12-01", preparedBy: "P", confidentiality: "confidential" }), { title: "Design" });
  assert.deepEqual(rows.find((r) => r[0] === "Checked"), ["Checked", "C, 2026-12-01"]);
  assert.ok(rows.some((r) => r[0] === "Confidentiality"));
  assert.ok(!rows.some((r) => r[0] === "Approved"), "empty fields are left out");
});

test("unified selection spans Wi-Fi and cellular documents and rejects unknown ones", () => {
  const plan = { floors: [{ id: "f0" }] };
  const s = reportCentreSelection({ documents: ["wifi-report", "design", "boq"], floorIds: ["f0"], profile: "internal" }, plan);
  assert.deepEqual(s.networks, ["wifi", "cellular"]);
  assert.deepEqual(s.cellular, ["design", "boq"]);
  assert.equal(s.profile, "internal");
  assert.equal(reportCentreSelection({}, plan).profile, "customer");
  assert.throws(() => reportCentreSelection({ documents: ["nope"] }, plan), /Unknown report document/);
  assert.throws(() => reportCentreSelection({ floorIds: ["gone"] }, plan), /no longer in this project/);
});

const settings = { company: "", designer: "", address: "", observations: "", photos: [], itemCodes: "", rates: "", currency: "", bufferPct: 0, goalPct: "" };

test("cellular design PDF: document control page, sections, A3 and confidentiality; workbook control sheet", async () => {
  const plan = dasPlan();
  plan.reportCentre = { metadata: { documentRef: "DAS-001", revision: "C", preparedBy: "P. Rep", confidentiality: "customer", pageSize: "A3", sections: ["documentControl", "summary", "schematics"] } };
  const data = await buildCellularReportData({ project: { name: "DAS", plan }, settings, selection: { reports: ["design", "boq"] }, snapshotKey: "abc" });
  assert.equal(data.meta.documentRef, "DAS-001");
  assert.equal(data.budgets.length, 1, "the design report evaluates configured carrier feeds for its validation page");
  const pdf = await PDFDocument.load(await designPdf(data, () => {}));
  const page = pdf.getPage(0);
  assert.ok(Math.abs(page.getWidth() - 1190.55) < 0.5 && Math.abs(page.getHeight() - 841.89) < 0.5, "A3 landscape");
  assert.deepEqual(pdf.getKeywords(), "DAS-001 Rev C");
  // control + summary + floor summary + trunking (no inter-floor cables: one page) ; floor plans are off
  const pages = pdf.getPageCount();
  const full = await PDFDocument.load(await designPdf({ ...data, meta: { ...data.meta, pageSize: "A4", sections: ["summary", "floorPlans", "schematics"] } }, () => {}));
  assert.ok(full.getPageCount() > pages - 1, "floor plan pages added when the section is on");
  assert.equal(full.getPage(0).getWidth(), 842);
  await assert.rejects(designPdf({ ...data, meta: { ...data.meta, sections: [] } }, () => {}), /no selected sections/);

  const ExcelJS = (await import("exceljs")).default;
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await cellularWorkbook(data, "boq"));
  assert.equal(book.worksheets[0].name, "Document control");
  const values = [];
  book.worksheets[0].eachRow((r) => values.push(r.values.slice(1).join("=")));
  assert.ok(values.includes("Document reference=DAS-001"));
  assert.ok(values.some((v) => v.startsWith("Confidentiality=Prepared for the named customer")));
});

test("invalid document control stops the cellular export before any document is built", async () => {
  const plan = dasPlan();
  await assert.rejects(buildCellularReportData({ project: { name: "DAS", plan }, settings, selection: { reports: ["design"], metadata: { checkedBy: "C" } } }), /needs a preparer/);
});

test("legacy schematic selections download the same single design report", async () => {
  const project = { name: "DAS", plan: dasPlan() };
  const result = await exportCellularReports({
    project, settings, selection: { reports: ["design", "schematic"] }, progress: () => {},
  });
  assert.match(result.name, /^DAS-\d{8}-\d{4}-design-report\.pdf$/, "the export time is in the file name");
  assert.equal(result.blob.type, "application/pdf");
  const pdf = await PDFDocument.load(await result.blob.arrayBuffer());
  assert.ok(pdf.getPageCount() > 4 + project.plan.floors.length, "the selected design PDF includes the connected RF distribution section");
});

test("per-frequency exports preserve the PDF extension and distinguish metrics for long carrier names", async () => {
  const carrierId = "09ace857-5d13-4ee2-bbac-658b770cdf4a";
  const plan = cellPlan({ ...cellPlan().cellular.carriers[0], id: carrierId, operator: "Long carrier name ".repeat(12) });
  plan.savedResults = { cellular: { runs: { [carrierId]: {
    jobId: "fixture", stamp: cellularStamp(plan, dasDesignInput(plan, carrierId, null)),
  } } } };
  const map = cellularWorkerMap();
  const maps = createExportMapCache({
    getSimulation: async () => ({ status: "done", result: { carrier: { id: carrierId }, floors: [{ floorId: "f0", file: "f0.json" }] } }),
    getMap: async () => ({ ...map, bestSinrDb: [[8, 5, 0], [4, 2, -2]] }),
  });
  const selection = { reports: ["coverage"], carrierIds: [carrierId], floorIds: ["f0"], bundle: false, metrics: ["rsrp"] };
  const options = { project: { name: "DAS", plan }, settings, maps, progress: () => {} };
  const direct = await exportCellularReports({ ...options, selection });
  assert.ok(direct.name.endsWith(`${carrierId}-rsrp-coverage.pdf`));
  assert.equal(direct.blob.type, "application/pdf");
  const bundled = await exportCellularReports({ ...options, selection: { ...selection, metrics: ["rsrp", "sinr"] } });
  const zip = await JSZip.loadAsync(await bundled.blob.arrayBuffer());
  const pdfs = Object.keys(zip.files).filter((name) => name.endsWith(".pdf"));
  assert.equal(pdfs.length, 2);
  assert.ok(pdfs.includes(`02_RF_Predictions/${direct.name}`));
  assert.ok(pdfs.some((name) => name.endsWith(`${carrierId}-sinr-coverage.pdf`)));
});

test("BOQ lines carry category, manufacturer and model; unpriced items are warnings, not silently costed", async () => {
  const plan = dasPlan();
  const data = await buildCellularReportData({ project: { name: "DAS", plan }, settings: { ...settings, currency: "EUR", rates: "site-survey,500\nwalk-test,300" },
    selection: { reports: ["boq", "costing"] } });
  assert.ok(data.boq.every((l) => "manufacturer" in l && "model" in l && l.group));
  assert.ok(data.missingPrices.length > 0 && !data.missingPrices.includes("site-survey"));
  const ExcelJS = (await import("exceljs")).default;
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await cellularWorkbook(data, "costing"));
  const costing = book.getWorksheet("Costing");
  const last = costing.getRow(costing.rowCount).values.slice(1);
  assert.match(String(last[0]), /Total of priced items \(\d+ items? without a price\)/);
  assert.equal(last[6].result, 800);
  assert.equal(book.getWorksheet("Price warnings").rowCount - 1, data.missingPrices.length);
  const statuses = [];
  costing.eachRow((r, i) => i > 1 && i < costing.rowCount && statuses.push(r.getCell(8).value));
  assert.ok(statuses.includes("MISSING PRICE") && statuses.includes("Priced"));
});
