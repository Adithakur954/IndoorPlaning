// Benchmarks of the DAS optimiser against exact answers on small networks:
// every single change and every pair of changes is tried by brute force with the
// plan's own link budget, and the repair must need no more changes than the
// fewest that pass.
import test from "node:test";
import assert from "node:assert/strict";
import { applyRepair, repairFloor, topologyChanges } from "../src/infra/cellular/dasRepair.js";
import { eirpCandidates, eirpRows } from "../src/infra/cellular/eirpOptimizer.js";
import { rfReadiness } from "../src/infra/cellular/physicalPorts.js";
import { rfReady } from "../src/infra/cellular/rfEngine.js";

const chainPlan = (n) => {
  const sources = [{ id: "bts", kind: "das", dasType: "source", name: "BTS1", floorId: "f", x: 1, z: 1, heightM: 3, powerDbm: { c: 30 } }];
  const cables = [];
  let from = "bts";
  for (let i = 1; i <= n; i++) {
    sources.push({ id: `sp${i}`, kind: "das", dasType: "splitter", partId: "s2", name: `SP${i}`, floorId: "f", x: i * 12, z: 6, heightM: 3 });
    sources.push({ id: `a${i}`, kind: "cellular", name: `A${i}`, floorId: "f", x: i * 12 + 2, z: 6, heightM: 3, antennaModelId: "builtin-omni-siso", mount: "ceiling" });
    cables.push({ id: `c${i}`, from, to: `sp${i}`, cableId: "1/2", extraM: 0, connectors: 2 }, { id: `d${i}`, from: `sp${i}`, to: `a${i}`, cableId: "1/2", extraM: 0, connectors: 2 });
    from = `sp${i}`;
  }
  return {
    floors: [{ id: "f", name: "Ground", elevation: 0 }], rooms: [], doors: [], windows: [], interiorWalls: [], boundaries: [], furniture: [], sources,
    cellular: { carriers: [{ id: "c", technology: "LTE", band: "B3", freqMHz: 1842.5, bandwidthMHz: 20, scsKHz: 15 }], sectors: [{ id: "s1", name: "Sector 1" }], cables, settings: {} },
  };
};
const worst = (p) => {
  const rows = eirpRows(p).rows;
  const antennas = p.sources.filter((s) => s.kind === "cellular").length;
  return rows.length === antennas ? Math.min(...rows.map((r) => r.eirpDbm)) : -Infinity; // an antenna lost: never passes
};

test("benchmark: on a 3-splitter chain the repair needs no more changes than the exact fewest", async () => {
  await rfReady;
  const plan = chainPlan(3);
  const bands = [{ id: "c", freqMHz: 1842.5 }];
  const rows = eirpRows(plan).rows;
  const target = { min: -999, max: 999 };
  const swaps = eirpCandidates(plan, { outKeys: rows, limits: { c: target }, target, floorIds: ["f"], allow: { ports: true, coupler: true, splitter: true, combiner: true, cable: true, attenuator: false }, bands }).offered;
  const all = [...swaps, ...topologyChanges(plan, "f", { bands })];
  const uses = (c) => new Set([c.key.split(":").slice(0, 2).join(":"), ...(c.uses || [])]);
  const ok = (changes) => {
    const p = applyRepair(plan, changes);
    return rfReadiness(p).ready ? worst(p) : -Infinity;
  };
  // exact: the best one change, then a target only a pair can reach
  const one = Math.max(...all.map((c) => ok([c])));
  let two = -Infinity;
  for (let i = 0; i < all.length; i++)
    for (let j = i + 1; j < all.length; j++) {
      const [a, b] = [uses(all[i]), uses(all[j])];
      if ([...a].some((u) => b.has(u))) continue;
      two = Math.max(two, ok([all[i], all[j]]));
    }
  assert.ok(two > one + 0.2, `a pair must do better than one change (${one} / ${two})`);
  const min = (one + two) / 2; // one change cannot reach it, the best pair can
  const r = await repairFloor(plan, "f", { minEirpDbm: min, maxEirpDbm: null, balanceDb: null });
  assert.equal(r.status, "fixed", JSON.stringify(r.unmet));
  assert.ok(r.changes.filter((c) => !c.key.startsWith("end:")).length <= 2, r.changes.map((c) => c.text).join("\n"));
  assert.ok(worst(r.plan) >= min - 0.05);
});

test("benchmark: an already good network is left alone, an impossible one is named, never hidden", async () => {
  await rfReady;
  const plan = chainPlan(2);
  const now = worst(plan);
  assert.equal((await repairFloor(plan, "f", { minEirpDbm: now - 1, maxEirpDbm: null, balanceDb: null })).changes.length, 0);
  const r = await repairFloor(plan, "f", { minEirpDbm: 60, maxEirpDbm: null, balanceDb: null });
  assert.equal(r.status, "partial");
  assert.equal(r.network.verified, false);
  assert.ok(r.unmet.every((u) => u.gapDb > 0));
});

// exact fewest changes (up to kMax) among the buildable changes the repair itself sees
import { repairOptions } from "../src/infra/cellular/dasRepair.js";
import { branched, couplerChain } from "./fixtures/dasBenchNetworks.js";
const worstAll = (p) => {
  if (!rfReadiness(p).ready) return -Infinity;
  const e = eirpRows(p);
  const need = p.sources.filter((s) => s.kind === "cellular").length * p.cellular.carriers.length;
  return e.errors.length || e.rows.length !== need ? -Infinity : Math.min(...e.rows.map((r) => r.eirpDbm));
};
function exactFewest(plan, offered, min, kMax) {
  const sets = offered.map((c) => new Set([c.key.split(":").slice(0, 2).join(":"), ...(c.uses || [])]));
  const free = (idx) => { const seen = new Set(); for (const i of idx) for (const u of sets[i]) { if (seen.has(u)) return false; seen.add(u); } return true; };
  for (let k = 1; k <= kMax; k++) {
    const idx = [];
    const rec = (start) => {
      if (idx.length === k) return worstAll(applyRepair(plan, idx.map((i) => offered[i]))) >= min - 0.05;
      for (let i = start; i < offered.length; i++) { idx.push(i); if (free(idx) && rec(i + 1)) return true; idx.pop(); }
      return false;
    };
    if (rec(0)) return k;
  }
  return null;
}

test("benchmark: branched, nested and coupler networks on two bands: the repair needs no more changes than the exact fewest (up to 3)", async () => {
  await rfReady;
  // [network, dB above its weakest antenna/band, exact search depth]
  const cases = [[branched, 1, 3], [branched, 3, 3], [couplerChain, 6, 3], [couplerChain, 10, 3]];
  for (const [make, d, kMax] of cases) {
    const plan = make();
    const min = worstAll(plan) + d;
    const r = await repairFloor(plan, "f", { minEirpDbm: min, maxEirpDbm: null, balanceDb: null });
    assert.equal(r.status, "fixed", `${make.name} +${d}`);
    assert.ok(worstAll(r.plan) >= min - 0.05, "every antenna on both bands meets the minimum");
    const offered = repairOptions(plan, ["f"], { minEirpDbm: min, maxEirpDbm: null }, { maxLevel: r.level }).offered;
    const exact = exactFewest(plan, offered, min, kMax);
    const used = r.changes.filter((c) => !c.key.startsWith("end:") && c.kind !== "terminate").length;
    assert.ok(exact != null && used <= exact, `${make.name} +${d} dB: repair ${used} changes, exact fewest ${exact}`);
  }
});

test("benchmark: an impossible repair is named as short, and brute force confirms no small repair exists", async () => {
  await rfReady;
  const plan = couplerChain();
  const min = worstAll(plan) + 40;
  const r = await repairFloor(plan, "f", { minEirpDbm: min, maxEirpDbm: null, balanceDb: null });
  assert.equal(r.status, "partial");
  assert.deepEqual(r.levels.map((l) => l.level), [1, 2, 3]); // every level was tried before giving up
  assert.ok(r.unmet.length > 0 && r.unmet.every((u) => u.gapDb > 0));
  assert.equal(exactFewest(plan, repairOptions(plan, ["f"], { minEirpDbm: min, maxEirpDbm: null }).offered, min, 2), null);
});
