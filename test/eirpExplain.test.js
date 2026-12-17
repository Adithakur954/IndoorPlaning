import { test } from "node:test";
import assert from "node:assert/strict";
import { eirpRows, explainEirpChanges, optimizeEirp } from "../src/infra/cellular/eirpOptimizer.js";
import { eirpPlan as plan } from "./helpers/eirpPlans.js";

const eirp = (p, name) => eirpRows(p).rows.find((r) => r.name === name).eirpDbm;

test("each change says why, what it raises and where it is on the plan", async () => {
  const p = plan();
  const a1 = eirp(p, "A1"), a2 = eirp(p, "A2");
  const min = Math.ceil(a2) + 3, max = Math.ceil(a1) + 1;
  const r = await optimizeEirp(p, { min, max, allow: { ports: false } });
  const why = explainEirpChanges(p, r);
  assert.equal(why.length, r.changes.length);
  const coupler = why.find((w) => w.kind === "coupler");
  assert.ok(coupler, JSON.stringify(why));
  assert.deepEqual(coupler.sources, [coupler.item]);
  assert.ok(coupler.floorId);
  assert.match(coupler.why, /coupling value sends more power to the tap output/);
  assert.ok(coupler.effects.some((e) => e.name === "A2" && e.deltaDb > 0), JSON.stringify(coupler.effects));
  assert.ok(coupler.neededFor.some((n) => n.startsWith("A2")), coupler.neededFor.join("; "));
});

test("cable changes point at the cable", async () => {
  const p = plan();
  const a2 = eirp(p, "A2");
  const r = await optimizeEirp(p, { min: a2 + 0.5, max: a2 + 30, allow: { ports: false, coupler: false, splitter: false, combiner: false, attenuator: false } });
  const why = explainEirpChanges(p, r);
  for (const w of why.filter((x) => x.kind === "cable")) {
    assert.deepEqual(w.cables, [w.item]);
    assert.match(w.why, /saves/);
  }
});

test("no result, no explanation", () => {
  assert.deepEqual(explainEirpChanges(plan(), null), []);
});
