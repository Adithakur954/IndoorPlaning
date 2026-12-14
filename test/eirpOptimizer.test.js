import { test } from "node:test";
import assert from "node:assert/strict";
import { applyEirpChanges, connectionChecks, eirpRows, optimizeEirp } from "../src/infra/cellular/eirpOptimizer.js";
import { eirpPlan as plan, twoFloors } from "./helpers/eirpPlans.js";
import { usesPortAwareRf } from "../src/infra/cellular/rfSignals.js";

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

test("a band's own EIRP range is used instead of the common one", async () => {
  const p = plan();
  const [carrier] = p.cellular.carriers;
  // the common range is impossible; the band's own range holds every antenna
  const r = await optimizeEirp(p, { min: -99, max: -98, limits: { [carrier.id]: { min: -50, max: 60 } } });
  assert.equal(r.status, "in-range");
  assert.deepEqual(r.limits[carrier.id], { min: -50, max: 60 });
  await assert.rejects(optimizeEirp(p, { min: 0, max: 10, limits: { [carrier.id]: { min: 20, max: 10 } } }), /at or below the maximum/);
});

test("an antenna that is too strong gets an attenuator before it, named AT1", async () => {
  const p = plan();
  const a1 = eirp(p, "A1"), a2 = eirp(p, "A2");
  // A1 (through port) about 8 dB above the range; only an attenuator can lower it
  const max = a1 - 8, min = Math.min(a2, max) - 30;
  const r = await optimizeEirp(p, { min, max, allow: { ports: false, coupler: false, splitter: false, combiner: false, cable: false } });
  assert.equal(r.status, "fixed", JSON.stringify(r.unmet.map((u) => u.advice)));
  assert.deepEqual(r.changes.map((c) => c.kind), ["attenuator"]);
  const fixed = applyEirpChanges(p, r.changes);
  const att = fixed.sources.find((s) => s.role === "attenuator");
  assert.equal(att.name, "AT1");
  assert.ok(eirp(fixed, "A1") <= max + 1e-6 && eirp(fixed, "A1") >= min);
  // the old cable now ends at the attenuator, a jumper joins it to the antenna
  assert.equal(fixed.cellular.cables.find((c) => c.id === "k1").to, att.id);
  assert.ok(fixed.cellular.cables.some((c) => c.from === att.id && c.to === "a1"));
  assert.deepEqual(connectionChecks(fixed).filter((c) => c.level === "error"), []);
  // not allowed: the antenna stays too strong and the advice names the attenuator
  const off = await optimizeEirp(p, { min, max, allow: { ports: false, coupler: false, splitter: false, combiner: false, cable: false, attenuator: false } });
  assert.equal(off.status, "partial");
  assert.match(off.unmet.find((u) => u.name === "A1").advice, /attenuator of at least/);
});
