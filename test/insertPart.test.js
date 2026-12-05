// "Insert before": a part put in front of another takes over its feed, feeds it
// from its main output, and on the Design plan takes its place (the chain moves on).
import { test } from "node:test";
import assert from "node:assert/strict";
import { insertBefore } from "../src/infra/cellular/insertPart.js";
import { designPlanCableIds, designPlanIds, designPlanLayout } from "../src/infra/cellular/designPlanView.js";

const plan = () => ({
  floors: [{ id: "f1", name: "Level 1", elevation: 0 }],
  rooms: [],
  sources: [
    { id: "cp1", name: "CP1", kind: "das", dasType: "coupler", partId: "c10", floorId: "f1", x: 10, z: 5 },
    { id: "cp2", name: "CP2", kind: "das", dasType: "coupler", partId: "c7", floorId: "f1", x: 20, z: 5 },
    { id: "sp1", name: "SP1", kind: "das", dasType: "splitter", partId: "s2", floorId: "f1", x: 30, z: 5 },
  ],
  cellular: {
    cables: [
      { id: "k1", from: "cp1", port: "through", to: "cp2", toPort: "in", cableId: "1/2", points: [{ floorId: "f1", x: 15, z: 6 }] },
      { id: "k2", from: "cp2", port: "through", to: "sp1", toPort: "in", cableId: "1/2" },
    ],
  },
  designPlan: { version: 2, pos: { cp2: { floorId: "f1", x: 500, dy: 10 } }, hidden: [], hiddenCables: [] },
});
const layout = (p) => {
  const ids = designPlanIds(p);
  return designPlanLayout(p, ids, designPlanCableIds(p, ids)).pos;
};

test("a splitter before the first coupler feeds it, and the chain moves one column on", () => {
  const p = plan();
  const before = layout(p);
  const r = insertBefore(p, "cp1", { dasType: "splitter", partId: "s2" }, { part: "new", cable: "nc" });
  assert.equal(r.problem, undefined);
  assert.deepEqual([r.part.floorId, r.part.x, r.part.z], ["f1", 9, 5]);
  const nc = r.plan.cellular.cables.find((c) => c.id === "nc");
  assert.deepEqual([nc.from, nc.port, nc.to, nc.toPort], ["new", "out1", "cp1", "in"]);
  assert.equal(r.feedId, null, "CP1 had no feed");
  const after = layout(r.plan);
  assert.equal(after.get("new").x, before.get("cp1").x, "the new part takes CP1's column");
  assert.ok(after.get("cp1").x > before.get("cp1").x, "CP1 moves on");
});

test("a coupler before a fed part takes its feed (same cable) and its Design plan place", () => {
  const p = plan();
  const r = insertBefore(p, "cp2", { dasType: "coupler", partId: "c5" }, { part: "new", cable: "nc" });
  const k1 = r.plan.cellular.cables.find((c) => c.id === "k1");
  assert.deepEqual([k1.from, k1.port, k1.to, k1.toPort, k1.cableId, k1.points.length], ["cp1", "through", "new", "in", "1/2", 1]);
  const nc = r.plan.cellular.cables.find((c) => c.id === "nc");
  assert.deepEqual([nc.from, nc.port, nc.to, nc.toPort], ["new", "through", "cp2", "in"]);
  assert.equal(r.feedId, "k1");
  // the new coupler takes CP2's dragged place; CP2 is laid out from it again
  assert.deepEqual(r.plan.designPlan.pos.new, { floorId: "f1", x: 500, dy: 10 });
  assert.equal(r.plan.designPlan.pos.cp2, undefined);
  assert.ok(layout(r.plan).get("cp2").x > layout(r.plan).get("new").x);
  // nothing else changed
  assert.deepEqual(r.plan.cellular.cables.find((c) => c.id === "k2"), p.cellular.cables[1]);
  assert.equal(p.sources.length, 3, "the original plan is not changed");
});

test("nothing is inserted before a BTS or with an unknown type", () => {
  const p = plan();
  p.sources.push({ id: "bts", name: "BTS1", kind: "das", dasType: "source", floorId: "f1", x: 0, z: 0 });
  assert.match(insertBefore(p, "bts", { dasType: "splitter", partId: "s2" }).problem, /input/);
  assert.match(insertBefore(p, "cp1", { dasType: "antenna" }).problem, /splitter, coupler or combiner/);
});
