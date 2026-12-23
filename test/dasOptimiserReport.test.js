import test from "node:test";
import assert from "node:assert/strict";
import { optimiserReportCsv } from "../src/infra/cellular/dasOptimiserReport.js";
import { repairFloor } from "../src/infra/cellular/dasRepair.js";
import { eirpRows } from "../src/infra/cellular/eirpOptimizer.js";
import { rfReady } from "../src/infra/cellular/rfEngine.js";

const plan = () => {
  const sources = [
    { id: "bts", kind: "das", dasType: "source", name: "BTS1", floorId: "f", x: 1, z: 1, heightM: 3, powerDbm: { c: 30 } },
    { id: "w", kind: "das", dasType: "splitter", partId: "s2", name: "SPW", floorId: "f", x: 5, z: 6, heightM: 3 },
    { id: "a1", kind: "cellular", name: "A1", floorId: "f", x: 20, z: 6, heightM: 3, antennaModelId: "builtin-omni-siso", mount: "ceiling" },
  ];
  const cables = [
    { id: "c1", from: "bts", to: "w", cableId: "1/2", extraM: 0, connectors: 2 },
    { id: "c2", from: "w", to: "a1", cableId: "1/2", extraM: 0, connectors: 2 },
  ];
  return {
    floors: [{ id: "f", name: "Ground", elevation: 0 }], rooms: [], doors: [], windows: [], interiorWalls: [], boundaries: [], furniture: [], sources,
    cellular: { carriers: [{ id: "c", technology: "LTE", band: "B3", freqMHz: 1842.5, bandwidthMHz: 20, scsKHz: 15 }], sectors: [{ id: "s1", name: "Sector 1" }], cables, settings: {} },
  };
};

test("the record of a repair holds what was asked, every change, each antenna before and after, and the checks", async () => {
  await rfReady;
  const p = plan();
  const min = eirpRows(p).rows[0].eirpDbm + 2;
  const r = await repairFloor(p, "f", { minEirpDbm: min, maxEirpDbm: null, balanceDb: null, rsrpDbm: -90, coveragePct: 95 });
  assert.equal(r.status, "fixed");
  const csv = optimiserReportCsv(p, r, "repair", { now: new Date("2026-12-23T10:00:00Z") });
  assert.match(csv, /Repair \(simplest changes first\)/);
  assert.match(csv, /^1,Part swaps \(Fix EIRP\),partial/m);
  assert.match(csv, /^1,"Take out SPW.*work: join the .*barrel connector.*",remove,2$/m);
  assert.match(csv, /Minimum EIRP \(dBm\),/);
  assert.match(csv, /2026-12-23T10:00:00/);
  assert.match(csv, /Take out SPW/);
  assert.match(csv, /^A1,Ground,.*,\d+\.\d,\d+\.\d,/m);
  assert.match(csv, /"Network \(link budget, every band\)",verified/);
  assert.match(csv, /^Engine,rf-core \d/m);
  assert.match(csv, /RF \(real prediction\),not part of this record/);
});
