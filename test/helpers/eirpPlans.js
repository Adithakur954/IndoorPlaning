// Networks shared by the Fix EIRP tests and the Rust/JavaScript search parity test.
import { linkRadioUnitCarriers } from "../../src/infra/cellular/radioUnitCarrierLink.js";

// one floor: a BTS radio unit (4G B3, 30 dBm) feeding coupler CP1; A1 on the
// through port 10 m away, A2 on the tap 30 m away
export function eirpPlan({ coupler = "c10", power = 30, lockCoupler = false } = {}) {
  let n = 0;
  const unit = {
    id: "ru1", name: "RU1", operator: "Op", technology: "LTE", band: "B3", freqMHz: 1842.5, bandwidthMHz: 20,
    power: { value: power, unit: "dBm", basis: "total" }, ports: [{ id: "ru1-p1", name: "P1" }],
  };
  const base = {
    floors: [{ id: "f1", name: "Ground", elevation: 0 }], selectedFloorId: "f1", rooms: [], rf: {},
    sources: [
      { id: "bts", name: "BTS1", kind: "das", dasType: "source", floorId: "f1", x: 0, z: 0, radioUnits: [unit] },
      { id: "cp1", name: "CP1", kind: "das", dasType: "coupler", partId: coupler, floorId: "f1", x: 5, z: 0, ...(lockCoupler && { locked: true }) },
      { id: "a1", name: "A1", kind: "cellular", floorId: "f1", x: 15, z: 0, heightM: 3, antennaModelId: "builtin-omni-siso" },
      { id: "a2", name: "A2", kind: "cellular", floorId: "f1", x: 5, z: 30, heightM: 3, antennaModelId: "builtin-omni-siso" },
    ],
    cellular: {
      carriers: [],
      cables: [
        { id: "k0", from: "bts", fromUnitId: "ru1", port: "ru1-p1", to: "cp1", toPort: "in", cableId: "1/2", connectors: 2, extraM: 0 },
        { id: "k1", from: "cp1", port: "through", to: "a1", toPort: "ant", cableId: "1/2", connectors: 2, extraM: 0 },
        { id: "k2", from: "cp1", port: "tap", to: "a2", toPort: "ant", cableId: "1/2", connectors: 2, extraM: 0 },
      ],
    },
  };
  return linkRadioUnitCarriers(base, { newId: () => `c${++n}` });
}
// two floors: on the ground floor the BTS feeds splitter SP0 (A0 on one output);
// its other output goes up the riser to coupler CP2 on the first floor (A1 through, A2 tap)
export function twoFloors() {
  let n = 0;
  const unit = {
    id: "ru1", name: "RU1", operator: "Op", technology: "LTE", band: "B3", freqMHz: 1842.5, bandwidthMHz: 20,
    power: { value: 40, unit: "dBm", basis: "total" }, ports: [{ id: "ru1-p1", name: "P1" }],
  };
  const base = {
    floors: [{ id: "f1", name: "Ground", elevation: 0 }, { id: "f2", name: "First", elevation: 4 }], selectedFloorId: "f2", rooms: [], rf: {},
    sources: [
      { id: "bts", name: "BTS1", kind: "das", dasType: "source", floorId: "f1", x: 0, z: 0, radioUnits: [unit] },
      { id: "sp0", name: "SP0", kind: "das", dasType: "splitter", partId: "s2", floorId: "f1", x: 2, z: 0 },
      { id: "a0", name: "A0", kind: "cellular", floorId: "f1", x: 12, z: 0, heightM: 3, antennaModelId: "builtin-omni-siso" },
      { id: "cp2", name: "CP2", kind: "das", dasType: "coupler", partId: "c10", floorId: "f2", x: 2, z: 0 },
      { id: "a1", name: "A1", kind: "cellular", floorId: "f2", x: 12, z: 0, heightM: 3, antennaModelId: "builtin-omni-siso" },
      { id: "a2", name: "A2", kind: "cellular", floorId: "f2", x: 2, z: 25, heightM: 3, antennaModelId: "builtin-omni-siso" },
    ],
    cellular: {
      carriers: [],
      cables: [
        { id: "k0", from: "bts", fromUnitId: "ru1", port: "ru1-p1", to: "sp0", toPort: "in", cableId: "1/2", connectors: 2, extraM: 0 },
        { id: "k1", from: "sp0", port: "out1", to: "a0", toPort: "ant", cableId: "1/2", connectors: 2, extraM: 0 },
        { id: "k2", from: "sp0", port: "out2", to: "cp2", toPort: "in", cableId: "7/8", connectors: 2, extraM: 0 },
        { id: "k3", from: "cp2", port: "through", to: "a1", toPort: "ant", cableId: "1/2", connectors: 2, extraM: 0 },
        { id: "k4", from: "cp2", port: "tap", to: "a2", toPort: "ant", cableId: "1/2", connectors: 2, extraM: 0 },
      ],
    },
  };
  return linkRadioUnitCarriers(base, { newId: () => `c${++n}` });
}


// the one-floor network without radio units: a legacy BTS with a power per band
// and a second band, so the legacy (tree) engine is the design's calculation
export function legacyEirpPlan({ coupler = "c10" } = {}) {
  const p = eirpPlan({ coupler });
  const bts = { id: "bts", name: "BTS1", kind: "das", dasType: "source", floorId: "f1", x: 0, z: 0, powerDbm: { b3: 30, b1: 33 } };
  return {
    ...p,
    sources: p.sources.map((s) => (s.id === "bts" ? bts : s)),
    cellular: {
      ...p.cellular,
      carriers: [
        { id: "b3", operator: "Op", technology: "LTE", band: "B3", freqMHz: 1842.5, bandwidthMHz: 20 },
        { id: "b1", operator: "Op", technology: "LTE", band: "B1", freqMHz: 2140, bandwidthMHz: 20 },
      ],
      cables: p.cellular.cables.map((c) => (c.id === "k0" ? { id: "k0", from: "bts", to: "cp1", cableId: "1/2", connectors: 2, extraM: 0 } : c)),
    },
  };
}
