// The Fix EIRP search in the Rust RF engine (rfcore/src/eirp.rs) against the
// JavaScript search it replaced (test/helpers/eirpReference.js): on every
// network, range and set of allowed changes below, both pick the same changes,
// evaluate the same number of designs and give the same EIRPs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { eirpRows, optimizeEirp } from "../src/infra/cellular/eirpOptimizer.js";
import { usesPortAwareRf } from "../src/infra/cellular/rfSignals.js";
import { eirpPlan, legacyEirpPlan, twoFloors } from "./helpers/eirpPlans.js";
import { referenceSearch } from "./helpers/eirpReference.js";

const NONE = { ports: false, coupler: false, splitter: false, combiner: false, cable: false, attenuator: false };
const ALLOWS = [{}, { ports: false }, { ...NONE, attenuator: true }, { ...NONE, cable: true }, { ...NONE, coupler: true, splitter: true }];

function ranges(plan) {
  const e = eirpRows(plan).rows.map((r) => r.eirpDbm);
  const lo = Math.min(...e), hi = Math.max(...e), mid = (lo + hi) / 2;
  return [
    { min: mid - 1, max: mid + 1 }, // both ends out
    { min: lo - 20, max: hi - 6 }, // the strongest too strong
    { min: lo + 4, max: hi + 5 }, // the weakest too weak
    { min: hi + 15, max: hi + 20 }, // out of reach
  ];
}

async function compare(name, plan, opts) {
  const ref = referenceSearch(plan, opts);
  const got = await optimizeEirp(plan, opts);
  const label = `${name} ${JSON.stringify(opts)}`;
  if (ref.status === "in-range") {
    assert.equal(got.status, "in-range", label);
    return 0;
  }
  assert.notEqual(got.status, "blocked", `${label}: ${got.problems}`);
  assert.deepEqual(got.changes.map((c) => c.text), ref.changes.map((c) => c.text), label);
  assert.equal(got.evaluated, ref.evaluated, `${label}: designs evaluated`);
  const want = new Map(ref.rows.map((r) => [r.key, r.eirpDbm]));
  for (const r of got.after) assert.ok(Math.abs(r.eirpDbm - want.get(r.key)) <= 1e-6, `${label}: ${r.name} ${r.eirpDbm} vs ${want.get(r.key)}`);
  return got.changes.length;
}

test("Rust and JavaScript searches agree: one floor, radio unit network", async () => {
  let changes = 0;
  for (const coupler of ["c10", "c7", "c15"]) {
    const plan = eirpPlan({ coupler });
    assert.equal(usesPortAwareRf(plan), true);
    for (const r of ranges(plan)) for (const allow of ALLOWS) changes += await compare(`eirpPlan ${coupler}`, plan, { ...r, allow });
  }
  assert.ok(changes > 20, `the grid made ${changes} changes`);
});

test("Rust and JavaScript searches agree: legacy BTS (tree engine), two bands, per-band ranges", async () => {
  const plan = legacyEirpPlan();
  assert.equal(usesPortAwareRf(plan), false);
  for (const r of ranges(plan)) {
    for (const allow of ALLOWS) await compare("legacy", plan, { ...r, allow });
    await compare("legacy per band", plan, { ...r, limits: { b1: { min: r.min + 2, max: r.max + 2 } } });
  }
});

test("Rust and JavaScript searches agree: two floors, all floors and one floor", async () => {
  const plan = twoFloors();
  for (const r of ranges(plan))
    for (const allow of ALLOWS) {
      await compare("twoFloors", plan, { ...r, allow });
      await compare("twoFloors f2", plan, { ...r, allow, floorIds: ["f2"] });
    }
});
