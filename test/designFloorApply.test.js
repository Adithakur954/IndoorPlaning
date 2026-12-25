// One floor of a several-floor design added on its own: the floor's DAS and
// what feeds it upstream come from the design; other floors stay as they are.
import test from "node:test";
import assert from "node:assert/strict";
import { applyDesignedFloor } from "../src/infra/cellular/designFloorApply.js";

const src = (id, floorId, extra = {}) => ({ id, kind: "das", dasType: "splitter", name: id, floorId, x: 0, z: 0, ...extra });
const ant = (id, floorId) => ({ id, kind: "cellular", name: id, floorId, x: 1, z: 1 });
const cable = (id, from, to) => ({ id, from, to });
const plan = (sources, cables) => ({ floors: [{ id: "g" }, { id: "u" }], sources, cellular: { cables } });

test("a designed floor brings its own DAS and the changed parts feeding it", () => {
  // now: BTS → SP1 (ground) → old antenna on the ground floor; nothing upstairs
  const current = plan(
    [src("bts", "g", { dasType: "source" }), src("sp1", "g"), ant("a-old", "g"), ant("a-up-old", "u")],
    [cable("k1", "bts", "sp1"), cable("k2", "sp1", "a-old")],
  );
  // design: SP1 becomes a 3 dB coupler feeding a riser to the upper floor with two antennas;
  // the ground floor gets a new antenna too
  const designed = plan(
    [src("bts", "g", { dasType: "source" }), src("sp1", "g", { dasType: "coupler" }), ant("a-g", "g"),
      src("r1", "g", { dasType: "riser" }), src("r2", "u", { dasType: "riser" }), ant("a1", "u"), ant("a2", "u"), src("sp2", "u")],
    [cable("k1", "bts", "sp1"), cable("k3", "sp1", "a-g"), cable("k4", "sp1", "r1"), cable("k5", "r1", "r2"),
      cable("k6", "r2", "sp2"), cable("k7", "sp2", "a1"), cable("k8", "sp2", "a2")],
  );
  const { plan: next, upstreamChanged } = applyDesignedFloor(current, designed, "u");
  const ids = next.sources.map((s) => s.id).sort();
  // upper floor replaced (a-up-old gone), its feed chain added, ground floor's own antenna untouched
  assert.deepEqual(ids, ["a-old", "a1", "a2", "bts", "r1", "r2", "sp1", "sp2"]);
  assert.equal(next.sources.find((s) => s.id === "sp1").dasType, "coupler");
  assert.deepEqual(upstreamChanged.map((s) => s.id).sort(), ["r1", "sp1"]);
  assert.deepEqual(next.cellular.cables.map((c) => c.id).sort(), ["k1", "k2", "k4", "k5", "k6", "k7", "k8"]);
  // the ground floor's designed antenna is not added with the upper floor
  assert.ok(!next.sources.some((s) => s.id === "a-g"));
});

test("adding each floor in turn gives the whole design", () => {
  const current = plan([src("bts", "g", { dasType: "source" })], []);
  const designed = plan(
    [src("bts", "g", { dasType: "source" }), src("sp", "g"), ant("a", "g"), src("r1", "g", { dasType: "riser" }), src("r2", "u", { dasType: "riser" }), ant("b", "u")],
    [cable("k1", "bts", "sp"), cable("k2", "sp", "a"), cable("k3", "sp", "r1"), cable("k4", "r1", "r2"), cable("k5", "r2", "b")],
  );
  const one = applyDesignedFloor(current, designed, "u").plan;
  const both = applyDesignedFloor(one, designed, "g").plan;
  assert.deepEqual(both.sources.map((s) => s.id).sort(), designed.sources.map((s) => s.id).sort());
  assert.deepEqual(both.cellular.cables.map((c) => c.id).sort(), designed.cellular.cables.map((c) => c.id).sort());
});
