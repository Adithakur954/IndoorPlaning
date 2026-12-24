import test from "node:test";
import assert from "node:assert/strict";
import { autoDesign, designRequirements, readRequirements } from "../src/infra/cellular/autoDesign.js";
import { coverageRequest, hasAntennaMaps, reduceAntennas } from "../src/infra/cellular/antennaReduction.js";
import { rfVerification } from "../src/infra/cellular/dasVerify.js";
import { eirpRows } from "../src/infra/cellular/eirpOptimizer.js";
import { cellularAntennas } from "../src/infra/cellular/model.js";
import { rfCall, rfReady } from "../src/infra/cellular/rfEngine.js";

const room = (id, x, width) => ({ id, name: id, floorId: "f", x, z: 0, width, depth: 14, height: 3, material: "drywall" });
const carrier = { id: "c", technology: "LTE", band: "B3", freqMHz: 1842.5, bandwidthMHz: 20, scsKHz: 15 };
// one floor, eight antennas placed by the user: far more than the floor needs
function crowded() {
  const plan = {
    floors: [{ id: "f", name: "Ground", elevation: 0 }],
    rooms: [room("r1", 0, 20), room("r2", 20, 20), room("r3", 40, 20)],
    doors: [], windows: [], interiorWalls: [], boundaries: [], furniture: [],
    sources: [{ id: "bts", kind: "das", dasType: "source", name: "BTS1", floorId: "f", x: 1, z: 1, heightM: 3, powerDbm: { c: 33 } }],
    cellular: { carriers: [carrier], sectors: [{ id: "s1", name: "Sector 1" }], cables: [], settings: {} },
  };
  for (let i = 0; i < 8; i++)
    plan.sources.push({ id: `a${i}`, kind: "cellular", name: `A${i + 1}`, floorId: "f", x: 4 + i * 7.5, z: 7, heightM: 3, antennaModelId: "builtin-omni-siso", sectorId: "s1" });
  return plan;
}
const values = (plan, patch = {}) => readRequirements({ ...designRequirements(plan), rsrpDbm: -80, coveragePct: 95, start: "placed", ...patch }).values;

// a stand-in for the real prediction: each antenna's free-space map at its EIRP (RSRP per resource element)
function predict(plan) {
  const xs = Array.from({ length: 60 }, (_, i) => i + 0.5), zs = Array.from({ length: 14 }, (_, i) => i + 0.5);
  const eirp = Object.fromEntries(eirpRows(plan, { carriers: [carrier] }).rows.map((r) => [r.antennaId, r.eirpDbm]));
  const offset = 10 * Math.log10(12 * 100);
  const own = {};
  for (const a of cellularAntennas(plan, "f"))
    own[a.id] = zs.map((z) => xs.map((x) => {
      const d = Math.max(1, Math.hypot(a.x - x, a.z - z, 1.5));
      return Math.round((eirp[a.id] - offset - (20 * Math.log10(d) + 20 * Math.log10(carrier.freqMHz) - 27.55) - 0.4 * d) * 10) / 10;
    }));
  const sum = zs.map((_, iy) => xs.map((_, ix) => {
    const w = Object.values(own).reduce((t, g) => t + 10 ** (g[iy][ix] / 10), 0);
    return Math.round(10 * Math.log10(w) * 10) / 10;
  }));
  return { xCentersM: xs, zCentersM: zs, cellSizeM: 1, bestDbm: sum, sectorSumRsrpDbm: sum, antennaRsrpDbm: own };
}

test("the floor rebuilt from each antenna's map gives the prediction's own coverage", async () => {
  await rfReady;
  const plan = crowded();
  const r = await autoDesign(plan, { floorId: "f", values: values(plan) });
  assert.equal(r.problem, undefined, r.problem);
  const map = predict(r.plan);
  const v = values(plan);
  const eirp = Object.fromEntries(eirpRows(r.plan, { carriers: [carrier], floorIds: ["f"] }).rows.map((x) => [x.antennaId, x.eirpDbm]));
  const check = rfCall(coverageRequest(r.plan, "f", map, v, carrier, eirp));
  const rf = rfVerification(r.plan, "f", map, v);
  assert.ok(Math.abs(check.coveredPct - rf.coveredPct) < 0.5, `${check.coveredPct} vs ${rf.coveredPct}`);
  assert.equal(hasAntennaMaps({ f: map }, ["f"]), true);
  assert.equal(hasAntennaMaps({ f: { bestDbm: [] } }, ["f"]), false);
});

test("antennas the floor does not need are taken out; what is kept still passes on the real maps", async () => {
  await rfReady;
  const plan = crowded();
  const v = values(plan);
  const r = await autoDesign(plan, { floorId: "f", values: v });
  const maps = { f: predict(r.plan) };
  const out = await reduceAntennas(r.plan, maps, { floorIds: ["f"], values: v, carrier });
  const left = cellularAntennas(out.plan, "f").length;
  assert.ok(left < 8 && left >= 1, `${left} antennas left`);
  assert.equal(out.removed.length, 8 - left);
  assert.equal(out.floors[0].pass, true);
  assert.ok(out.floors[0].coveredPct >= v.coveragePct - 0.05);
  // every antenna left keeps the EIRP limits on every band, and is fed
  for (const row of eirpRows(out.plan, { floorIds: ["f"] }).rows) assert.ok(row.eirpDbm >= v.minEirpDbm - 0.05, `${row.name} ${row.eirpDbm}`);
  // a confirming prediction of the reduced design meets the target too
  assert.ok(rfVerification(out.plan, "f", predict(out.plan), v).verified);
});

test("a per-room minimum keeps the antenna a room needs", async () => {
  await rfReady;
  const plan = crowded();
  const loose = values(plan, { coveragePct: 60 });
  const strict = values(plan, { coveragePct: 60, roomMinPct: 100 });
  const r = await autoDesign(plan, { floorId: "f", values: loose });
  const maps = { f: predict(r.plan) };
  const a = await reduceAntennas(r.plan, maps, { floorIds: ["f"], values: loose, carrier });
  const b = await reduceAntennas(r.plan, maps, { floorIds: ["f"], values: strict, carrier });
  assert.ok(cellularAntennas(b.plan, "f").length >= cellularAntennas(a.plan, "f").length);
  assert.ok(b.floors[0].worstRoomPct >= 100 - 0.05);
});

test("layouts compared: coupler chains keep 2-way splitters only, a splitter tree has no couplers", async () => {
  await rfReady;
  const { compareLayouts } = await import("../src/infra/cellular/layoutOptions.js");
  const { dasCatalogue } = await import("../src/infra/cellular/das.js");
  const plan = crowded();
  plan.sources = plan.sources.filter((s) => s.kind !== "cellular"); // an empty floor: each layout places its own antennas
  const v = values(plan, { start: "new" });
  const current = await autoDesign(plan, { floorId: "f", values: v });
  const rows = await compareLayouts(plan, { current, floorIds: ["f"], values: v });
  assert.deepEqual(rows.map((r) => r.layout), ["current", "chain", "tree"]);
  assert.equal(rows[0].result, current);
  const cat = dasCatalogue(plan);
  const chain = rows[1], tree = rows[2];
  if (!chain.problem) for (const s of chain.result.plan.sources.filter((x) => x.dasType === "splitter")) assert.equal(cat.splitters[s.partId].ways ?? 2, 2);
  if (!tree.problem) assert.equal(tree.figures.couplers, 0);
  assert.ok(rows.every((r) => r.problem || r.figures.antennas > 0));
  // the typed requirements stay with the chosen layout
  assert.deepEqual(tree.result?.values.without ?? v.without, v.without);
});
