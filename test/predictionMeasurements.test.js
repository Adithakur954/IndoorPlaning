// Milestone 6: measurement import, predicted-versus-measured, calibration
// requests and the capacity interface.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { calibrationRequest, logsFromTable, measurementsFromLogs, parseCsv, parseMeasurementWorkbook, predictedVsMeasured, purposeOf } from "../src/infra/prediction/measurements.js";
import { capacityInputsFromRadioMap, throughputAvailability } from "../src/infra/prediction/capacityBridge.js";
import { LEGACY_CAPABILITIES } from "../src/infra/prediction/capabilities.js";
import { legacyMapToContract } from "../src/infra/prediction/adapters.js";
import { validate } from "../src/infra/prediction/schemaValidator.js";
import { cellularWorkerMap, wifiWorkerMap } from "./fixtures/predictionPlans.js";

const schema = JSON.parse(readFileSync(fileURLToPath(new URL("../contracts/prediction/calibration.schema.json", import.meta.url)), "utf8"));
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) <= e, `expected ${b}, got ${a}`);
const floors = [{ id: "f0", name: "Ground", elevation: 0 }, { id: "f1", name: "First", elevation: 4 }];

test("CSV: quotes, separators, header detection, rows with errors reported", () => {
  const csv = 'X;Y;Floor;RSRP;SINR;PCI;Time\n1,5;2;Ground;-80;12;101;"2026-11-20 09:15"\n3;4;First;-95;;102;\n5;x;Ground;-70;;;\n7;8;Roof;-70;;;\n9;9;;;;;\n';
  const table = parseCsv(csv);
  assert.deepEqual(table.header, ["X", "Y", "Floor", "RSRP", "SINR", "PCI", "Time"]);
  const { logs, errors } = logsFromTable(table, { floorId: "f0", floors, idPrefix: "t" });
  assert.equal(logs.length, 2);
  assert.deepEqual(logs[0], { id: "t1", floorId: "f0", x: 1.5, z: 2, source: "measurement-import", cellId: "101", time: "2026-11-20 09:15", rsrp: -80, sinr: 12 });
  assert.equal(logs[1].floorId, "f1");
  assert.deepEqual(errors.map((e) => e.row), [4, 5, 6]);
  assert.match(errors[1].message, /Unknown floor "Roof"/);
  const bad = logsFromTable(parseCsv("a,b\n1,2\n"), { floorId: "f0", floors });
  assert.equal(bad.logs.length, 0);
  assert.equal(bad.errors.length, 2);
});

test("Excel measurement import reads the first worksheet as measurement rows", async () => {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Walk test");
  sheet.addRow(["x", "z", "floor", "height", "technology", "RSSI", "SINR"]);
  sheet.addRow([1.5, 2, "Ground", 1.2, "Wi-Fi", -63, 24]);
  const table = await parseMeasurementWorkbook(await workbook.xlsx.writeBuffer());
  const { logs, errors } = logsFromTable(table, { floorId: "f0", floors, idPrefix: "xls" });
  assert.equal(errors.length, 0);
  assert.deepEqual(logs[0], { id: "xls1", floorId: "f0", x: 1.5, z: 2, source: "measurement-import", heightM: 1.2, technology: "Wi-Fi", rssi: -63, sinr: 24 });
});

test("measurements: contract form with a deterministic calibration / validation split", () => {
  const plan = { floors, logs: Array.from({ length: 40 }, (_, i) => ({ id: `p${i}`, floorId: "f0", x: i, z: 1, rssi: -60 - i, technology: "Wi-Fi" })) };
  const m = measurementsFromLogs(plan, { fraction: 0.5 });
  assert.equal(m.length, 40);
  assert.deepEqual(measurementsFromLogs(plan, { fraction: 0.5 }).map((x) => x.purpose), m.map((x) => x.purpose), "same split every time");
  const cal = m.filter((x) => x.purpose === "calibration").length;
  assert.ok(cal > 10 && cal < 30, `${cal} of 40 for calibration`);
  assert.equal(m[0].technology, "wifi");
  assert.equal(m[0].rssiDbm, -60);
  assert.equal(purposeOf("p1", 0), "validation");
  assert.equal(purposeOf("p1", 1), "calibration");
  // an explicit purpose on a log is kept
  plan.logs[0].purpose = "validation";
  assert.equal(measurementsFromLogs(plan, { fraction: 1 })[0].purpose, "validation");
  const req = calibrationRequest(m, { file: "walk.csv" });
  assert.deepEqual(validate(schema, req), []);
});

test("predicted vs measured: errors per purpose; points without both values are counted, not compared", () => {
  const measurements = [
    { id: "a", floorId: "f0", x: 0.5, z: 0.5, purpose: "calibration", rssiDbm: -45 },
    { id: "b", floorId: "f0", x: 1.5, z: 0.5, purpose: "validation", rssiDbm: -50 },
    { id: "c", floorId: "f0", x: 2.5, z: 0.5, purpose: "validation", rssiDbm: -70 }, // no signal predicted
    { id: "d", floorId: "f0", x: 9, z: 9, purpose: "validation", rssiDbm: -70 }, // outside the map
    { id: "e", floorId: "f0", x: 0.5, z: 1.5, purpose: "validation", rssiDbm: null }, // nothing measured
  ];
  const map = legacyMapToContract(wifiWorkerMap(), { network: "wifi" });
  const { nx, xCentersM, zCentersM } = map.grid;
  const at = (fid, x, z) => {
    const c = xCentersM.findIndex((v) => Math.abs(v - x) <= 0.5),
      r = zCentersM.findIndex((v) => Math.abs(v - z) <= 0.5);
    return c < 0 || r < 0 ? undefined : map.metrics.rssi.values[r * nx + c];
  };
  const r = predictedVsMeasured(measurements, at, "rssi");
  assert.deepEqual(r.counts, { measurements: 5, compared: 2, noMeasurement: 1, noPrediction: 1, noSignal: 1 });
  // a: -41.2 - -45 = 3.8 ; b: -48.5 - -50 = 1.5
  near(r.all.meanError, (3.8 + 1.5) / 2, 1e-9);
  near(r.all.rmse, Math.sqrt((3.8 ** 2 + 1.5 ** 2) / 2), 1e-9);
  near(r.calibration.meanError, 3.8, 1e-9);
  near(r.validation.mae, 1.5, 1e-9);
  assert.equal(r.histogram.reduce((t, h) => t + h.count, 0), 2);
});

test("capacity: throughput only from SNR/SINR with a model, labelled as an estimate; never from received power alone", () => {
  const wifi = throughputAvailability(LEGACY_CAPABILITIES, "wifi");
  assert.equal(wifi.available, true);
  assert.equal(wifi.source, "capacity-engine");
  assert.ok(wifi.caveats.some((c) => /Upper bound/.test(c)));
  assert.equal(throughputAvailability(LEGACY_CAPABILITIES, "lte").available, false);
  assert.equal(throughputAvailability({ ...LEGACY_CAPABILITIES, metrics: [] }, "wifi").available, false);
  const reported = { ...LEGACY_CAPABILITIES, metrics: [...LEGACY_CAPABILITIES.metrics, { id: "throughputDl", technologies: ["nr"], worker: "cellular_worker" }] };
  assert.equal(throughputAvailability(reported, "nr").source, "worker");
  const inputs = capacityInputsFromRadioMap(legacyMapToContract(cellularWorkerMap(), { network: "cellular" }));
  assert.equal(inputs.quality, "sinr");
  assert.equal(inputs.cells[2].qualityDb, null, "no-signal cell stays null");
  assert.equal(inputs.cells[0].server, 1);
  const rssiOnly = legacyMapToContract({ ...wifiWorkerMap(), bestSnrDb: undefined }, { network: "wifi" });
  assert.match(capacityInputsFromRadioMap(rssiOnly).error, /received power alone/);
});
