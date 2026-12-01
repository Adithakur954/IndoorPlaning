// Writes contracts/prediction/examples/*.json from the application's own code
// (request builders + contract adapters), so the examples cannot drift from
// what the application sends and reads. Result and radio-map examples come
// from SYNTHETIC worker-format fixtures (test/fixtures/predictionPlans.js):
// their values illustrate the format and are not RF predictions.
//   node scripts/build-prediction-examples.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { buildCellularRequest } from "../src/infra/cellular/request.js";
import { dasPowers } from "../src/infra/cellular/das.js";
import {
  CONTRACT_VERSION,
  cellularContractRequest,
  legacyMapToContract,
  legacyResultToContract,
  wifiContractRequest,
} from "../src/infra/prediction/adapters.js";
import { LEGACY_CAPABILITIES } from "../src/infra/prediction/capabilities.js";
import {
  FIXTURE_NOTE,
  band2300,
  cellPlan,
  cellularWorkerMap,
  cellularWorkerResult,
  dasPlan,
  nrCarrier,
  wifiWorkerMap,
  wifiWorkerResult,
} from "../test/fixtures/predictionPlans.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = path.join(root, "contracts/prediction/examples");
mkdirSync(dir, { recursive: true });
const write = (name, value) => writeFileSync(path.join(dir, name), `${JSON.stringify(value, null, 2)}\n`);
const fixedId = (id) => ({ requestId: id });

const WIFI_SETTINGS = {
  device: "auto",
  resolutionM: 1,
  maxDepth: 5,
  samplesPerTx: 1000000,
  noiseFloor24Dbm: -86,
  noiseFloor5Dbm: -88,
  noiseFloor6Dbm: -88,
  weakThresholdDbm: -67,
  receiverGainDbi: 0,
};
write("wifi.request.json", wifiContractRequest(cellPlan(), WIFI_SETTINGS, { floorIds: ["f0"], ...fixedId("example-wifi") }));

const lte = cellPlan();
write("lte.request.json", cellularContractRequest(lte, buildCellularRequest(lte, "c1").request, fixedId("example-lte")));

const nr = cellPlan(nrCarrier);
const nrBuilt = buildCellularRequest(nr, "n78");
if (nrBuilt.problems?.length) throw new Error(`NR example: ${nrBuilt.problems.join("; ")}`);
write("nr.request.json", cellularContractRequest(nr, nrBuilt.request, fixedId("example-nr")));

const das = dasPlan();
const dasBuilt = buildCellularRequest(das, band2300.id);
if (dasBuilt.problems?.length) throw new Error(`DAS example: ${dasBuilt.problems.join("; ")}`);
const powers = dasPowers(das, band2300);
const dasFed = Object.fromEntries(Object.keys(powers.antennas).map((id) => [id, { sourceId: "src", estimated: powers.warnings.length > 0 }]));
write("das.request.json", cellularContractRequest(das, dasBuilt.request, { ...fixedId("example-das"), dasFed }));

write("wifi.radio-map.json", legacyMapToContract(wifiWorkerMap(), { network: "wifi", carrierId: "wifi-5180-40", modelVersion: "fixture000000000" }));
write("lte.radio-map.json", legacyMapToContract(cellularWorkerMap(), { network: "cellular", modelVersion: "fixture000000001" }));
write("wifi.result.json", legacyResultToContract(wifiWorkerResult(), { network: "wifi", jobId: "job-wifi-example", requestId: "example-wifi" }));
write("lte.result.json", legacyResultToContract(cellularWorkerResult(), { network: "cellular", jobId: "job-lte-example", requestId: "example-lte" }));
write("capabilities.legacy.json", LEGACY_CAPABILITIES);
write("progress.example.json", { jobId: "job-lte-example", phase: "running", stage: "Ground: ray tracing", done: 1, total: 2, fraction: 0.5, floorId: "f0", transmitterIndex: null, message: null, updatedAt: "2026-12-01T10:00:00Z" });
write("error.example.json", { code: "unsupported-capability", message: "The connected worker does not compute Wi-Fi SINR.", field: "metrics", retryable: false, details: { metric: "sinr", technology: "wifi" } });
write("calibration.example.json", {
  contractVersion: CONTRACT_VERSION,
  profileId: null,
  source: { file: "walk-test.csv", importedAt: "2026-12-01T10:00:00Z" },
  measurements: [
    { id: "m1", floorId: "f0", x: 4.5, z: 2.5, receiverHeightM: 1.5, purpose: "calibration", technology: "lte", operator: "Op", carrierId: "c1", frequencyMHz: 2350, cellId: 101, rsrpDbm: -78.5, rsrqDb: -10.5, rssiDbm: null, sinrDb: 12.1, snrDb: null, timestamp: "2026-11-20T09:15:00Z", device: "Scanner X" },
    { id: "m2", floorId: "f0", x: 9.5, z: 7.5, receiverHeightM: 1.5, purpose: "validation", technology: "lte", operator: "Op", carrierId: "c1", frequencyMHz: 2350, cellId: 101, rsrpDbm: -91.0, rsrqDb: -12.0, rssiDbm: null, sinrDb: 4.0, snrDb: null, timestamp: "2026-11-20T09:16:00Z", device: "Scanner X" },
  ],
  requestedCorrections: ["materialLoss"],
});
console.log(`examples written to ${dir} (${FIXTURE_NOTE})`);
