import { test } from "node:test";
import assert from "node:assert/strict";
import { applyEirpChanges, connectionChecks, eirpRows, optimizeEirp } from "../src/infra/cellular/eirpOptimizer.js";
import { linkRadioUnitCarriers } from "../src/infra/cellular/radioUnitCarrierLink.js";
import { usesPortAwareRf } from "../src/infra/cellular/rfSignals.js";

// one floor: a BTS radio unit (4G B3, 30 dBm) feeding coupler CP1; A1 on the
// through port 10 m away, A2 on the tap 30 m away
function plan({ coupler = "c10", power = 30, lockCoupler = false } = {}) {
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
const eirp = (p, name) => eirpRows(p).rows.find((r) => r.name === name).eirpDbm;

test("a network fed from radio unit ports is optimised (it was refused before)", async () => {
  const p = plan();
  assert.equal(usesPortAwareRf(p), true);
  const a1 = eirp(p, "A1"), a2 = eirp(p, "A2");
  // limits around A1, with A2 (on the 10 dB tap) too weak
  const min = Math.ceil(a2) + 3, max = Math.ceil(a1) + 1;
  assert.ok(a1 >= min && a1 <= max);
  const r = await optimizeEirp(p, { min, max });
  assert.equal(r.status, "fixed");
  assert.ok(r.changes.length >= 1 && r.changes.length <= 2, r.changes.map((c) => c.text).join("; "));
  // the cheapest kind of change first: swapping tap and through is enough here
  assert.deepEqual(r.changes.map((c) => c.kind), ["ports"]);
  const inRange = (q) => ["A1", "A2"].every((name) => eirp(q, name) >= min - 1e-6 && eirp(q, name) <= max + 1e-6);
  assert.ok(inRange(applyEirpChanges(p, r.changes)));
  // without port swaps, a lower-value coupler lifts the tap instead
  const noSwap = await optimizeEirp(p, { min, max, allow: { ports: false } });
  assert.equal(noSwap.status, "fixed");
  assert.ok(noSwap.changes.some((c) => c.kind === "coupler"), noSwap.changes.map((c) => c.text).join("; "));
  assert.ok(inRange(applyEirpChanges(p, noSwap.changes)));
});

test("nothing to change when every antenna is in range", async () => {
  const p = plan();
  const r = await optimizeEirp(p, { min: -50, max: 60 });
  assert.equal(r.status, "in-range");
  assert.deepEqual(r.changes, []);
});

test("locked parts are never changed, and what cannot be reached is explained", async () => {
  const p = plan({ lockCoupler: true });
  const a2 = eirp(p, "A2");
  const r = await optimizeEirp(p, { min: a2 + 20, max: a2 + 25, allow: { cable: false } });
  assert.equal(r.status, "partial");
  assert.ok(r.changes.every((c) => c.item !== "cp1"));
  const short = r.unmet.find((u) => u.name === "A2");
  assert.ok(short.low && short.gapDb > 0);
  assert.match(short.advice, /short/);
});

test("no antenna ends further outside the range than it was", async () => {
  const p = plan();
  const a1 = eirp(p, "A1"), a2 = eirp(p, "A2");
  // A1 too strong and A2 too weak at once: nothing may trade one for the other
  const r = await optimizeEirp(p, { min: a2 + 1, max: a1 - 1 });
  const before = new Map(r.before.map((x) => [x.key, x.eirpDbm]));
  const out = (e) => Math.max(0, a2 + 1 - e, e - (a1 - 1));
  for (const row of r.after) assert.ok(out(row.eirpDbm) <= out(before.get(row.key)) + 1e-6, row.name);
});

test("open outputs and parts that feed nothing are reported before optimising", () => {
  const p = plan();
  const cut = { ...p, cellular: { ...p.cellular, cables: p.cellular.cables.filter((c) => c.id !== "k2") } };
  const checks = connectionChecks(cut);
  assert.ok(checks.some((c) => c.id === "cp1" && /open/.test(c.text)));
  const none = { ...p, cellular: { ...p.cellular, cables: p.cellular.cables.filter((c) => c.from !== "cp1") } };
  assert.ok(connectionChecks(none).some((c) => c.level === "error" && /feeds nothing/.test(c.text)));
});

// two floors: on the ground floor the BTS feeds splitter SP0 (A0 on one output);
// its other output goes up the riser to coupler CP2 on the first floor (A1 through, A2 tap)
function twoFloors() {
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

test("a floor run changes only that floor: the riser feed and the other floors stay as they are", async () => {
  const p = twoFloors();
  const a0 = eirp(p, "A0"), a2 = eirp(p, "A2");
  const r = await optimizeEirp(p, { min: a2 + 2, max: eirp(p, "A1") + 1, floorIds: ["f2"] });
  assert.ok(r.changes.length > 0);
  const onF2 = new Set(p.sources.filter((s) => s.floorId === "f2").map((s) => s.id));
  for (const c of r.changes)
    for (const patch of c.patches) {
      if (patch.target === "source") assert.ok(onF2.has(patch.id), c.text);
      else {
        const cable = p.cellular.cables.find((k) => k.id === patch.id);
        assert.ok(onF2.has(cable.from) && onF2.has(cable.to), c.text);
      }
    }
  assert.ok(Math.abs(eirp(applyEirpChanges(p, r.changes), "A0") - a0) < 0.01, "the ground floor is untouched");
  assert.ok(r.before.every((row) => row.floorId === "f2"));
  const feed = r.feeds.find((f) => f.into === "CP2" && f.from === "SP0");
  assert.ok(feed && Number.isFinite(feed.dbm), JSON.stringify(r.feeds));
});
