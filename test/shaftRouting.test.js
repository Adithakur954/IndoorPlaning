import test from "node:test";
import assert from "node:assert/strict";
import { needsShaft, routeThroughShaft, shaftChoices } from "../src/infra/cellular/shaftRouting.js";

const floors = [
  { id: "f0", name: "Ground", elevation: 0 },
  { id: "f1", name: "First", elevation: 3.5 },
  { id: "f2", name: "Second", elevation: 7 },
];
const part = (id, dasType, floorId, x, z, extra = {}) => ({ id, name: id, kind: "das", dasType, floorId, x, z, heightM: 3, ...extra });
const base = (sources, cables) => ({ floors, sources, cellular: { cables } });
const ids = () => { let n = 0; return () => `n${++n}`; };
const names = (plan) => (plan.cellular.cables || []).map((c) => `${c.from}>${c.to}`).sort();

test("a floor-changing cable uses the selected shaft and leaves unrelated entries unassigned", () => {
  const plan = base(
    [part("BTS", "source", "f0", 0, 0), part("SP", "splitter", "f1", 20, 10, { partId: "s2" }), part("R1", "riser", "f0", 5, 5), part("R2", "riser", "f1", 30, 30)],
    [{ id: "c", from: "BTS", to: "SP", cableId: "7/8", connectors: 2, specifiedLengthM: 40 }],
  );
  assert.equal(needsShaft(plan, plan.cellular.cables[0]), true);
  assert.deepEqual(shaftChoices(plan, plan.cellular.cables[0]).map((c) => c.id), ["R1", "R2"]);
  const r = routeThroughShaft(plan, "c", { riserId: "R1", newId: ids() });
  assert.equal(r.problem, undefined);
  assert.deepEqual(names(r.plan), ["BTS>R1", "R1>n1", "n1>SP"]);
  const r2 = r.plan.sources.find((s) => s.id === "R2");
  assert.deepEqual([r2.x, r2.z], [30, 30]); // the entry placed on the other floor stays where it was placed
  const r1 = r.plan.sources.find((s) => s.id === "R1");
  assert.ok(r1.shaftId);
  assert.equal(r2.shaftId, undefined);
  assert.ok(r.plan.cellular.cables.every((c) => !needsShaft(r.plan, c) && c.cableId === "7/8" && !("specifiedLengthM" in c)));
  assert.ok(r.changes.some((t) => /Proposed entry/.test(t)) && r.changes.some((t) => /specified length/.test(t)));
  assert.equal(r.plan.cellular.cables.reduce((total, cable) => total + cable.connectors, 0), 2);
});

test("no shaft on either floor: one shared shaft entry is created on every crossed floor", () => {
  const plan = base([part("A", "splitter", "f0", 0, 0, { partId: "s2" }), part("B", "splitter", "f2", 9, 9, { partId: "s2" })], [{ id: "c", from: "A", to: "B", cableId: "1/2" }]);
  const r = routeThroughShaft(plan, "c", { riserId: "new", newId: ids() });
  const risers = r.plan.sources.filter((s) => s.dasType === "riser");
  assert.equal(risers.length, 3);
  assert.deepEqual(risers.map((s) => [s.floorId, s.x, s.z]), [["f0", 1, 0], ["f1", 1, 0], ["f2", 1, 0]]);
  assert.equal(new Set(risers.map((s) => s.shaftId)).size, 1);
  assert.equal(names(r.plan).length, 4);
  assert.deepEqual(names(r.plan), ["A>n1", "n1>n2", "n2>n3", "n3>B"]);
});

test("a cable from a shaft entry to another floor gets its matching entry; busy shafts and same-floor cables are refused", () => {
  const plan = base(
    [part("R", "riser", "f1", 4, 4), part("SP", "splitter", "f0", 9, 9, { partId: "s2" }), part("X", "splitter", "f1", 0, 0, { partId: "s2" }), part("Y", "splitter", "f1", 1, 1, { partId: "s2" })],
    [{ id: "c", from: "R", to: "SP", cableId: "7/8" }, { id: "d", from: "X", to: "Y" }],
  );
  const r = routeThroughShaft(plan, "c", { newId: ids() });
  assert.deepEqual(names(r.plan), ["R>n1", "X>Y", "n1>SP"]);
  assert.match(routeThroughShaft(plan, "d").problem, /one floor/);
  const busy = base(plan.sources.concat(part("Q", "splitter", "f0", 2, 2, { partId: "s2" })), [{ id: "c", from: "Q", to: "X" }, { id: "e", from: "Y", to: "R" }]);
  assert.match(routeThroughShaft(busy, "c", { riserId: "R" }).problem, /already carries/);
  assert.match(routeThroughShaft({ ...plan, cellular: { cables: [{ id: "c", from: "R", to: "SP", locked: true }] } }, "c").problem, /locked/);
});
