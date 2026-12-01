// Prediction contract v1 (contracts/prediction): schemas, examples and the
// adapters to the current worker payloads (backward compatibility).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { validate, assertValid } from "../src/infra/prediction/schemaValidator.js";
import {
  CONTRACT_VERSION,
  buildingToScene,
  cellularContractRequest,
  contractToCellularRequest,
  contractToWifiSettings,
  legacyMapToContract,
  legacyResultToContract,
  sceneToBuilding,
  wifiContractRequest,
} from "../src/infra/prediction/adapters.js";
import { LEGACY_CAPABILITIES, fetchCapabilities, supportsMetric, workerFor } from "../src/infra/prediction/capabilities.js";
import { buildCellularRequest } from "../src/infra/cellular/request.js";
import { dasPowers } from "../src/infra/cellular/das.js";
import {
  band2300,
  cellPlan,
  cellularWorkerMap,
  cellularWorkerResult,
  dasPlan,
  nrCarrier,
  wifiWorkerMap,
  wifiWorkerResult,
} from "./fixtures/predictionPlans.js";

const dir = fileURLToPath(new URL("../contracts/prediction/", import.meta.url));
const schemas = Object.fromEntries(
  readdirSync(dir)
    .filter((f) => f.endsWith(".schema.json"))
    .map((f) => [f, JSON.parse(readFileSync(path.join(dir, f), "utf8"))]),
);
const schemaFor = (name) => schemas[`${name}.schema.json`];
const example = (f) => JSON.parse(readFileSync(path.join(dir, "examples", f), "utf8"));
const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));

test("every schema file is present and every example matches its schema", () => {
  for (const name of ["request", "result", "radio-map", "capabilities", "progress", "error", "calibration"])
    assert.ok(schemaFor(name), `${name}.schema.json`);
  const kind = (f) =>
    f.includes(".request.") ? "request" : f.includes(".result.") ? "result" : f.includes(".radio-map.") ? "radio-map"
      : f.startsWith("capabilities") ? "capabilities" : f.startsWith("progress") ? "progress" : f.startsWith("error") ? "error" : "calibration";
  const files = readdirSync(path.join(dir, "examples")).filter((f) => f.endsWith(".json"));
  assert.ok(files.length >= 12);
  for (const f of files) assert.deepEqual(validate(schemaFor(kind(f)), example(f), schemas), [], f);
  for (const t of ["wifi", "lte", "nr", "das"]) assert.ok(files.includes(`${t}.request.json`), `${t} request example`);
});

test("the validator rejects what the contract forbids", () => {
  const req = example("lte.request.json");
  const errs = (v) => validate(schemaFor("request"), v, schemas).map((e) => `${e.path} ${e.message}`);
  assert.ok(errs({ ...req, contractVersion: "2.0.0" }).some((e) => /contractVersion/.test(e)));
  assert.ok(errs({ ...req, surprise: 1 }).some((e) => /unknown property "surprise"/.test(e)));
  const { solver, ...noSolver } = req;
  assert.ok(errs(noSolver).some((e) => /missing "solver"/.test(e)));
  assert.ok(errs({ ...req, solver: { ...solver, maxDepth: 99 } }).some((e) => /maxDepth must be <= 20/.test(e)));
  assert.ok(errs({ ...req, receivers: { ...req.receivers, gridSizeM: 0 } }).some((e) => /gridSizeM/.test(e)));
  const tx = req.transmitters[0];
  assert.ok(errs({ ...req, transmitters: [{ ...tx, power: { ...tx.power, reference: "magic" } }] }).some((e) => /reference must be one of/.test(e)));
  assert.throws(() => assertValid(schemaFor("error"), { code: "nope", message: "x" }, schemas, "error"), /error does not match/);
  assert.throws(() => validate({ type: "object", oneOf: [] }, {}), /Unsupported schema keyword "oneOf"/);
});

test("cellular: plan -> contract -> worker request is exactly what the application sends today (LTE, NR, DAS)", () => {
  const cases = [
    [cellPlan(), "c1"],
    [cellPlan(nrCarrier), "n78"],
    [dasPlan(), band2300.id],
  ];
  for (const [plan, carrierId] of cases) {
    const legacy = buildCellularRequest(plan, carrierId).request;
    const contract = cellularContractRequest(plan, legacy, { requestId: "t" });
    assert.deepEqual(validate(schemaFor("request"), contract, schemas), [], carrierId);
    const back = contractToCellularRequest(contract);
    assert.deepEqual(back.unsupported, []);
    same(back.request, legacy);
  }
});

test("transmitter power and gain: one reference point each, gain never added twice", () => {
  const plan = cellPlan();
  const wifi = wifiContractRequest(plan, { resolutionM: 1, maxDepth: 5, samplesPerTx: 1e6 }, { requestId: "w" });
  const ap1 = wifi.transmitters.find((t) => t.id === "ap1");
  assert.deepEqual(ap1.power, { reference: "conducted", dBm: 20, source: "typed" });
  assert.equal(ap1.antenna.gainDbi, 4);
  assert.equal(ap1.antenna.gainIncludedInPower, false);
  const lte = cellularContractRequest(plan, buildCellularRequest(plan, "c1").request, { requestId: "c" });
  const a1 = lte.transmitters.find((t) => t.id === "a1");
  assert.equal(a1.power.reference, "antennaPort");
  assert.equal(a1.power.dBm, 12);
  assert.equal(a1.antenna.gainDbi, lte.antennaPatterns[a1.antenna.patternId].gainDbi);
  // DAS: the port power is the network's (source - cables - splitter), marked as DAS-fed
  const das = dasPlan();
  const powers = dasPowers(das, band2300);
  const fed = Object.fromEntries(Object.keys(powers.antennas).map((id) => [id, { sourceId: "src", estimated: true }]));
  const d = cellularContractRequest(das, buildCellularRequest(das, band2300.id).request, { requestId: "d", dasFed: fed });
  const t1 = d.transmitters.find((t) => t.id === "a1");
  assert.ok(Math.abs(t1.power.dBm - powers.antennas.a1.powerDbm) < 1e-3);
  assert.equal(t1.power.source, "das");
  assert.equal(t1.feed.kind, "das");
  assert.equal(d.transmitters.find((t) => t.id === "a3").power.source, "typed");
});

test("coordinates: building <-> scene are inverse; antenna heights in building and floor terms", () => {
  for (const p of [{ x: 1, y: 2, z: 3 }, { x: -4.5, y: 0, z: 10.25 }]) {
    assert.deepEqual(sceneToBuilding(buildingToScene(p)), { ...p, z: p.z + 0 });
  }
  const plan = cellPlan();
  const lte = cellularContractRequest(plan, buildCellularRequest(plan, "c1").request, { requestId: "c" });
  const a2 = lte.transmitters.find((t) => t.id === "a2");
  // 3.5 m wanted in a 3 m room on a floor at 4 m: placed 5 cm under the ceiling
  assert.deepEqual(a2.positionM, { x: 16, y: 6.95, z: 5 });
  assert.equal(a2.mountingHeightM, 2.95);
  assert.equal(a2.antenna.azimuthDeg, 180);
  assert.equal(a2.antenna.downtiltDeg, 4);
});

test("prediction areas come from the plan geometry; excluded rooms are excluded", () => {
  const plan = cellPlan();
  const lte = cellularContractRequest(plan, buildCellularRequest(plan, "c1").request, { requestId: "c" });
  const f1 = lte.receivers.areas.find((a) => a.floorId === "f1");
  assert.deepEqual(f1.include.map((p) => p.id), ["r1"]);
  assert.deepEqual(f1.exclude.map((p) => p.id), ["r2"]);
});

test("Wi-Fi: contract -> current job settings; unsupported options are reported, not dropped", () => {
  const settings = { device: "auto", resolutionM: 0.5, maxDepth: 6, samplesPerTx: 2e6, noiseFloor24Dbm: -86, noiseFloor5Dbm: -90, weakThresholdDbm: -67, receiverGainDbi: 0, seed: 7 };
  const req = wifiContractRequest(cellPlan(), settings, { floorIds: ["f0"], requestId: "w" });
  assert.deepEqual(validate(schemaFor("request"), req, schemas), []);
  const { settings: back, unsupported } = contractToWifiSettings(req);
  assert.deepEqual(unsupported, []);
  for (const k of ["device", "resolutionM", "maxDepth", "samplesPerTx", "weakThresholdDbm", "receiverGainDbi", "seed", "noiseFloor5Dbm", "noiseFloor24Dbm"])
    assert.equal(back[k], settings[k], k);
  assert.deepEqual(back.floorIds, ["f0"]);
  const wanting = { ...req, metrics: ["rssi", "sinr"], receivers: { ...req.receivers, heightsM: [1, 1.5] }, solver: { ...req.solver, diffuseReflection: true } };
  assert.deepEqual(contractToWifiSettings(wanting).unsupported.sort(), ["diffuse reflection (Wi-Fi job)", "metric sinr", "multiple receiver heights"]);
});

test("worker maps become contract radio maps: row-major z,x, values as simulated, no-signal cells stay null", () => {
  const w = legacyMapToContract(wifiWorkerMap(), { network: "wifi" });
  assert.deepEqual(validate(schemaFor("radio-map"), w, schemas), []);
  assert.equal(w.grid.order, "row-major:z,x");
  assert.equal(w.metrics.rssi.values.length, w.grid.nx * w.grid.nz);
  assert.equal(w.metrics.rssi.values[1 * 3 + 2], -71.4); // row z=1.5, column x=2.5
  assert.equal(w.metrics.rssi.values[2], null);
  assert.equal(w.metrics.bestAp.values[2], null, "no AP is 'best' where nothing was received");
  assert.equal(w.metrics.bestAp.values[4], 1);
  assert.deepEqual(w.labels.accessPoints.map((a) => a.id), ["ap1", "ap2"]);
  assert.equal(w.perTransmitter.values[1][5], -71.4);
  const c = legacyMapToContract(cellularWorkerMap(), { network: "cellular" });
  assert.deepEqual(validate(schemaFor("radio-map"), c, schemas), []);
  assert.equal(c.technology, "lte");
  assert.equal(c.carrierId, "c1");
  assert.deepEqual(Object.keys(c.metrics).sort(), ["bestAntenna", "bestServer", "rsrp", "sinr"]);
  assert.equal(c.metrics.sinr.values[5], -1.2);
  assert.equal(c.labels.antennas[1].sectorId, "s1");
});

test("worker results become contract results with model and provenance", () => {
  const w = legacyResultToContract(wifiWorkerResult(), { network: "wifi", jobId: "j" });
  const c = legacyResultToContract(cellularWorkerResult(), { network: "cellular", jobId: "k" });
  for (const r of [w, c]) assert.deepEqual(validate(schemaFor("result"), r, schemas), []);
  assert.equal(w.model.modelVersion, "fixture000000000");
  assert.equal(w.maps[0].file, "maps/f0__5180MHz.json");
  assert.equal(c.carrier.technology, "lte");
  assert.ok(c.provenance.assumptions[0].includes("SYNTHETIC"));
  assert.equal(CONTRACT_VERSION.split(".")[0], "1");
});

test("capabilities: the built-in description of the current workers, and the service's when offered", async () => {
  assert.deepEqual(validate(schemaFor("capabilities"), LEGACY_CAPABILITIES, schemas), []);
  assert.equal(supportsMetric(LEGACY_CAPABILITIES, "rssi", "wifi"), true);
  assert.equal(supportsMetric(LEGACY_CAPABILITIES, "sinr", "wifi"), false, "Wi-Fi SINR is not computed by the current worker");
  assert.equal(supportsMetric(LEGACY_CAPABILITIES, "sinr", "lte"), true);
  assert.equal(supportsMetric(LEGACY_CAPABILITIES, "rsrq", "nr"), false);
  assert.equal(workerFor(LEGACY_CAPABILITIES, "nr").name, "cellular_worker");
  // no endpoint (404) or no service: the built-in description
  assert.equal((await fetchCapabilities(async () => ({ ok: false }))).source, "legacy-builtin");
  assert.equal((await fetchCapabilities(async () => { throw new Error("down"); })).source, "legacy-builtin");
  const offered = { ...LEGACY_CAPABILITIES, source: "service", workers: [] };
  assert.equal((await fetchCapabilities(async () => ({ ok: true, json: async () => offered }))).source, "service");
  // an incompatible contract version from the service is not trusted
  assert.equal((await fetchCapabilities(async () => ({ ok: true, json: async () => ({ ...offered, contractVersion: "2.0.0" }) }))).source, "legacy-builtin");
});
