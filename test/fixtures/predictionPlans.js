// Deterministic plans and worker-format result fixtures for prediction tests
// and the contract examples. The map values are SYNTHETIC (chosen by hand to
// exercise the formats); they are not RF predictions.
import { initialPlan } from "../../src/models/plan.js";
import { newCable, newDasPart } from "../../src/infra/cellular/das.js";
import { BAND_PRESETS, presetCarrierFields } from "../../src/infra/cellular/bands.js";

export const FIXTURE_NOTE = "SYNTHETIC FIXTURE: illustrative values, not an RF prediction.";

const omni = {
  id: "test-omni",
  name: "Test omni",
  type: "omni",
  bands: [
    { fromMHz: 1710, toMHz: 2170, gainDbi: 4, hBeamwidthDeg: 360, vBeamwidthDeg: 78 },
    { fromMHz: 2170, toMHz: 2700, gainDbi: 5, hBeamwidthDeg: 360, vBeamwidthDeg: 70 },
    { fromMHz: 3300, toMHz: 3800, gainDbi: 6, hBeamwidthDeg: 360, vBeamwidthDeg: 50 },
  ],
};
const panel = {
  id: "test-panel",
  name: "Test panel",
  type: "panel",
  bands: [
    { fromMHz: 1710, toMHz: 2700, gainDbi: 8, hBeamwidthDeg: 65, vBeamwidthDeg: 60, frontToBackDb: 15 },
    { fromMHz: 3300, toMHz: 3800, gainDbi: 9, hBeamwidthDeg: 65, vBeamwidthDeg: 45, frontToBackDb: 20 },
  ],
};

export const cellPlan = (carrier = { id: "c1", operator: "Op", technology: "LTE", band: "B40", freqMHz: 2350, bandwidthMHz: 20, sectorIds: null }) => ({
  ...initialPlan(),
  projectType: "cellular",
  floors: [
    { id: "f0", name: "Ground", elevation: 0 },
    { id: "f1", name: "First", elevation: 4 },
  ],
  rooms: [
    { id: "r0", floorId: "f0", name: "Hall", shape: "rectangle", x: 0, z: 0, width: 20, depth: 10, height: 3.5, material: "concrete" },
    { id: "r1", floorId: "f1", name: "Office", shape: "rectangle", x: 0, z: 0, width: 20, depth: 10, height: 3, material: "concrete" },
    { id: "r2", floorId: "f1", name: "Plant", shape: "rectangle", x: 20, z: 0, width: 4, depth: 10, height: 3, material: "concrete", receiverGrid: "excluded" },
  ],
  sources: [
    { id: "ap1", floorId: "f0", kind: "wifi", name: "AP-1", x: 5, z: 5, heightM: 2.7, txPowerDbm: 20, antennaGainDbi: 4, freqMHz: 5180, bandwidthMHz: 40, channel: 36 },
    { id: "ap2", floorId: "f0", kind: "wifi", name: "AP-2", x: 15, z: 5, heightM: 2.7, txPowerDbm: 17, antennaGainDbi: 3, freqMHz: 2437, bandwidthMHz: 20, channel: 6 },
    { id: "a1", floorId: "f0", kind: "cellular", name: "GF-A1", x: 4, z: 5, heightM: 3.4, antennaModelId: "test-omni", sectorId: "s2", inputPowerDbm: 12, downtiltDeg: 0 },
    { id: "a2", floorId: "f1", kind: "cellular", name: "1F-A1", x: 16, z: 5, heightM: 3.5, antennaModelId: "test-panel", sectorId: "s1", mount: "wall", azimuthDeg: 180, downtiltDeg: 4, inputPowerDbm: 10 },
  ],
  cellular: {
    catalogue: { antennas: { "test-omni": omni, "test-panel": panel } },
    sectors: [
      { id: "s1", name: "Sector 1" },
      { id: "s2", name: "Sector 2" },
    ],
    carriers: [carrier],
  },
});

export const nrCarrier = { id: "n78", operator: "Op", technology: "NR", band: "n78", freqMHz: 3500, bandwidthMHz: 100, scsKHz: 30, sectorIds: null };

export const band2300 = { id: "b2300", ...presetCarrierFields(BAND_PRESETS.find((p) => p.mhz === 2300)) };

// source (43 dBm) -> 10 m 1/2" -> 2-way splitter -> two omni antennas; a third antenna is not connected
export function dasPlan() {
  let plan = {
    ...initialPlan(),
    projectType: "cellular",
    floors: [
      { id: "f0", name: "Ground", elevation: 0 },
      { id: "f1", name: "First", elevation: 4 },
    ],
    rooms: [{ id: "r0", floorId: "f0", name: "Hall", shape: "rectangle", x: 0, z: 0, width: 30, depth: 20, height: 3.5, material: "concrete" }],
    sources: [
      { id: "a1", floorId: "f0", kind: "cellular", name: "A1", x: 15, z: 5, heightM: 3, antennaModelId: "builtin-omni-siso", sectorId: "sector-1", inputPowerDbm: 15 },
      { id: "a2", floorId: "f0", kind: "cellular", name: "A2", x: 3, z: 17, heightM: 3, antennaModelId: "builtin-omni-siso", sectorId: "sector-1", inputPowerDbm: 15 },
      { id: "a3", floorId: "f0", kind: "cellular", name: "A3", x: 25, z: 15, heightM: 3, antennaModelId: "builtin-omni-siso", sectorId: "sector-1", inputPowerDbm: 12 },
    ],
    cellular: { carriers: [band2300] },
  };
  const add = (s) => (plan = { ...plan, sources: [...plan.sources, s] });
  add({ ...newDasPart(plan, "source", "f0", { x: 0, z: 10 }, "src"), powerDbm: { b2300: 43 } });
  add(newDasPart(plan, "splitter", "f0", { x: 10, z: 10 }, "sp"));
  const cable = (from, to, id) => {
    plan = { ...plan, cellular: { ...plan.cellular, cables: [...(plan.cellular.cables || []), newCable(plan, from, to, id)] } };
  };
  cable("src", "sp", "c1");
  cable("sp", "a1", "c2");
  cable("sp", "a2", "c3");
  return plan;
}

// A 3 x 2 worker map (rows = z, columns = x), Wi-Fi format of sionna_worker/simulate.py
export const wifiWorkerMap = () => ({
  floorId: "f0",
  floorName: "Ground",
  frequencyMHz: 5180,
  quantity: "Predicted received power at the receiver position (dBm). Physics-based estimate; not a measured Wi-Fi RSSI.",
  planeHeightM: 1.5,
  cellSizeM: 1,
  shape: [2, 3],
  xCentersM: [0.5, 1.5, 2.5],
  zCentersM: [0.5, 1.5],
  accessPoints: [
    { id: "ap1", name: "AP-1" },
    { id: "ap2", name: "AP-2" },
  ],
  bestDbm: [
    [-41.2, -48.5, null],
    [-52.3, -60.1, -71.4],
  ],
  bestSnrDb: [
    [46.8, 39.5, null],
    [35.7, 27.9, 16.6],
  ],
  snr: { definition: "Strongest AP's received power minus the noise floor of its band and channel width.", band: "5" },
  bestApIndex: [
    [0, 0, 0],
    [0, 1, 1],
  ],
  totalDbm: [
    [-41.0, -48.1, null],
    [-51.9, -59.2, -70.8],
  ],
  perApDbm: [
    [
      [-41.2, -48.5, null],
      [-52.3, -62.0, -75.0],
    ],
    [
      [-55.0, -58.0, null],
      [-60.0, -60.1, -71.4],
    ],
  ],
  nullMeans: "no received power reached the cell",
});

// The same grid in the cellular worker's format (cellular_worker/predict.py)
export const cellularWorkerMap = () => ({
  network: "cellular",
  floorId: "f0",
  floorName: "Ground",
  carrier: { id: "c1", label: "Op LTE B40", technology: "LTE", band: "B40", frequencyMHz: 2350, bandwidthMHz: 20, resourceBlocks: 100 },
  frequencyMHz: 2350,
  quantity: "RSRP of the best cell (dBm per resource element). Physics-based estimate, not a measurement.",
  planeHeightM: 1.5,
  cellSizeM: 1,
  shape: [2, 3],
  xCentersM: [0.5, 1.5, 2.5],
  zCentersM: [0.5, 1.5],
  sectors: [
    { id: "s1", name: "Sector 1" },
    { id: "s2", name: "Sector 2" },
  ],
  accessPoints: [
    { id: "s1", name: "Sector 1" },
    { id: "s2", name: "Sector 2" },
  ],
  bestDbm: [
    [-72.1, -80.4, null],
    [-85.3, -90.2, -101.7],
  ],
  bestApIndex: [
    [1, 1, 0],
    [1, 0, 0],
  ],
  bestSinrDb: [
    [18.2, 12.5, null],
    [8.1, 3.3, -1.2],
  ],
  perSectorRsrpDbm: [
    [
      [-90.0, -93.0, null],
      [-95.0, -90.2, -101.7],
    ],
    [
      [-72.1, -80.4, null],
      [-85.3, -96.0, -108.0],
    ],
  ],
  antennas: [
    { id: "a1", name: "GF-A1", sectorId: "s2" },
    { id: "a2", name: "1F-A1", sectorId: "s1" },
  ],
  bestAntennaIndex: [
    [0, 0, 0],
    [0, 1, 1],
  ],
  noisePerReDbm: -125.2,
  nullMeans: "no received power reached the cell",
});

export const wifiWorkerResult = () => ({
  status: "ok",
  sceneSha256: "0".repeat(64),
  settings: { resolution_m: 1, max_depth: 5, samples_per_tx: 1000000 },
  backend: { device: "cpu", variant: "llvm_ad_mono_polarized" },
  versions: { "sionna-rt": "1.x", mitsuba: "3.x", drjit: "1.x", python: "3.13" },
  model: { modelVersion: "fixture000000000" },
  weakThresholdDbm: -75,
  floors: [{ floorId: "f0", frequencyMHz: 5180, file: "maps/f0__5180MHz.json", cells: 6, weakCells: 0, weakFraction: 0, bestDbmMin: -71.4, bestDbmMedian: -52.3, bestDbmMax: -41.2, solveSeconds: 0.5 }],
  resources: { wallSeconds: 1.2, peakProcessRssMb: 512 },
  exportWarnings: [],
  materialOverrides: [],
  assumptions: [FIXTURE_NOTE],
});

export const cellularWorkerResult = () => ({
  status: "ok",
  network: "cellular",
  carrier: { id: "c1", label: "Op LTE B40", frequencyMHz: 2350, bandwidthMHz: 20, technology: "LTE", resourceBlocks: 100, rsrpOffsetDb: 30.792 },
  sectors: [
    { id: "s1", name: "Sector 1" },
    { id: "s2", name: "Sector 2" },
  ],
  antennaCount: 2,
  receiver: { antennaGainDbi: 0, bodyLossDb: 0, netAdjustmentDb: 0, noiseFigureDb: 7 },
  patterns: {},
  backend: { device: "cpu" },
  versions: { "sionna-rt": "1.x" },
  model: { modelVersion: "fixture000000001" },
  floors: [{ floorId: "f0", file: "maps/f0__2350MHz.json", cells: 6, rsrpMinDbm: -101.7, rsrpMedianDbm: -85.3, rsrpMaxDbm: -72.1, solveSeconds: 0.4 }],
  materialOverrides: [],
  assumptions: [FIXTURE_NOTE],
});
