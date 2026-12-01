import { dasFloorBoq, dasFloorEngineering, dasFloorPowerComparison } from "./optimizer.js";
import { dasCatalogue } from "./das.js";
import { DAS_APPROVAL_GROUPS } from "./optimizerParts.js";

export async function dasEngineeringWorkbook({ manual, optimized, floorId, carrierId, search, layout }) {
  const module = await import("exceljs/dist/exceljs.min.js");
  const ExcelJS = module.default || module;
  const workbook = new ExcelJS.Workbook();
  const engineering = dasFloorEngineering(optimized, floorId, carrierId);
  const sheet = (name, columns, rows) => {
    const page = workbook.addWorksheet(name);
    page.columns = columns.map(([header, width]) => ({ header, width }));
    page.getRow(1).font = { bold: true };
    page.views = [{ state: "frozen", ySplit: 1 }];
    page.addRows(rows);
  };
  const carrier = optimized.cellular.carriers.find((item) => item.id === carrierId);
  const policy = optimized.cellular.optimizationParts;
  sheet("Summary", [["Item", 35], ["Value", 65]], [
    ["Floor", optimized.floors.find((floor) => floor.id === floorId)?.name],
    ["Carrier", `${carrier.operator || carrier.name || ""} ${carrier.freqMHz} MHz`.trim()],
    ["Report status", "Engineering proposal for review"],
    ["New equipment and substitutions", policy?.mode === "approved" ? "Approved parts only" : "Eligible catalogue parts"],
    ["Predicted coverage status", search?.outcome ?? "Layout search was not run"],
    ["Predicted layouts", search?.trials],
    ["RSRP threshold (dBm)", layout?.rsrpThreshold],
    ["RSRP coverage target (%)", layout?.coveragePct],
    ["Predicted RSRP coverage (%)", search?.score.rsrp],
    ["Minimum EIRP (dBm)", layout?.target?.min],
    ["Maximum EIRP (dBm)", layout?.target?.max],
    ["Cable lengths with inferred heights", engineering.cableRuns.filter((run) => run.estimated).length],
  ]);
  if (policy?.mode === "approved") {
    const catalogue = dasCatalogue(optimized);
    sheet("Approved parts", [["Group", 24], ["Catalogue ID", 30], ["Model", 38], ["Source", 55]],
      Object.entries(DAS_APPROVAL_GROUPS).flatMap(([group, name]) => (policy[group] || []).map((id) =>
        [name, id, catalogue[group][id]?.model || catalogue[group][id]?.name, catalogue[group][id]?.source])));
  }
  sheet("BoQ", [["Group", 18], ["Catalogue ID", 22], ["Part or material", 43], ["Qty", 10], ["Unit", 10], ["Basis", 60], ["Source", 58]],
    dasFloorBoq(optimized, floorId).map((row) => [row.group, row.partId, row.name, row.qty, row.unit, row.basis, row.source]));
  sheet("Cable schedule", [["From", 25], ["Port", 14], ["To", 25], ["Cable type", 20], ["Length (m)", 14], ["Estimated length", 18]],
    engineering.cableRuns.map((run) => [run.from, run.port, run.to, run.cableId, run.metres, run.estimated ? "Yes" : "No"]));
  sheet("Antenna power", [["Antenna", 25], ["Manual port (dBm)", 20], ["Optimized port (dBm)", 23], ["Gain (dBi)", 14], ["EIRP (dBm)", 15]],
    dasFloorPowerComparison(manual, optimized, floorId, carrierId).map((row) =>
      [row.name, row.manualDbm, row.optimizedDbm, row.gainDbi, row.optimizedEirpDbm]));
  sheet("Link budget", [["BTS", 24], ["Antenna", 24], ["Step", 10], ["Component or run", 37], ["Port", 14], ["Loss (dB)", 14], ["Power after (dBm)", 21]],
    engineering.linkBudgets.flatMap((budget) => budget.steps.map((step, i) =>
      [budget.source, budget.antenna, i + 1, step.name, step.port, step.lossDb, step.powerAfterDbm])));
  if (search) sheet("Room coverage", [["Room", 35], ["RSRP coverage (%)", 22], ["Room target (%)", 20]],
    search.score.rooms.map((room) => [room.name, room.rsrp, room.target]));
  return workbook.xlsx.writeBuffer();
}
