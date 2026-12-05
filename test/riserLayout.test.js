// The Design plan's automatic layout is a riser schematic: a run to a lower
// floor goes straight down, a floor's own branch goes to the right, a second
// riser takes its own column, and no part sits on a vertical run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { designPlanCableIds, designPlanIds, designPlanLayout, NODE_W } from "../src/infra/cellular/designPlanView.js";

const floors = [
  { id: "roof", name: "terrace", elevation: 25.6 },
  { id: "l8", name: "Level 8", elevation: 22.4 },
  { id: "l7", name: "Level 7", elevation: 19.2 },
  { id: "l6", name: "Level 6", elevation: 16 },
  { id: "l4", name: "Level 4", elevation: 9.6 },
];
const part = (id, floorId, dasType = "coupler") => ({ id, name: id, kind: "das", dasType, floorId, x: 0, z: 0 });
const cable = (id, from, port, to) => ({ id, from, port, to, toPort: "in" });
const riser = (extra = {}) => ({
  floors,
  sources: [
    part("bts", "roof", "source"), part("cb", "roof", "combiner"),
    part("cp1", "l8"), part("tap8", "l8", "splitter"), { id: "a8", name: "A8", kind: "cellular", floorId: "l8", x: 0, z: 0 },
    part("cp2", "l7"), part("tap7", "l7", "splitter"),
    part("sp6", "l6", "splitter"), part("cp6", "l6"),
    part("cp4", "l4"),
  ],
  cellular: {
    carriers: [],
    cables: [
      cable("k0", "bts", "p1", "cb"),
      cable("k1", "cb", "out1", "cp1"),
      cable("k2", "cp1", "tap", "tap8"), cable("k3", "tap8", "out1", "a8"),
      cable("k4", "cp1", "through", "cp2"),
      cable("k5", "cp2", "tap", "tap7"), cable("k6", "cp2", "through", "sp6"),
      cable("k7", "sp6", "out1", "cp6"),
      cable("k8", "cb", "out2", "cp4"),
    ],
  },
  ...extra,
});
const layoutOf = (plan) => {
  const shown = designPlanIds(plan);
  return designPlanLayout(plan, shown, designPlanCableIds(plan, shown));
};

test("a riser runs straight down; each floor's branch goes to the right", () => {
  const l = layoutOf(riser());
  const p = (id) => l.pos.get(id);
  assert.ok(p("cb").x > p("bts").x, "the combiner to the right of the BTS");
  assert.equal(p("cp1").x, p("cb").x, "8F straight under the combiner");
  assert.equal(p("cp2").x, p("cp1").x, "7F straight under 8F");
  assert.equal(p("sp6").x, p("cp2").x, "6F straight under 7F");
  assert.ok(p("tap8").x > p("cp1").x && p("a8").x > p("tap8").x, "8F branch to the right");
  assert.equal(p("tap8").y, p("cp1").y, "on the riser part's row");
  assert.equal(p("tap7").y, p("cp2").y);
  assert.ok(p("cp6").x > p("sp6").x);
  // each riser part is on the first row of its floor
  for (const id of ["cp1", "cp2", "sp6", "cp4"]) {
    const band = l.bands.find((b) => b.floor.id === l.items.find((s) => s.id === id).floorId);
    assert.ok(p(id).y - band.y < 40, `${id} on the first row`);
  }
});

test("a second riser takes its own column clear of every part on the floors it passes", () => {
  const l = layoutOf(riser());
  const x = l.pos.get("cp4").x;
  for (const s of l.items) {
    if (!["l8", "l7", "l6"].includes(s.floorId)) continue;
    const px = l.pos.get(s.id).x;
    assert.ok(px + NODE_W < x + 24 || px > x + 24, `${s.id} not on the 4F run`);
  }
});

test("a dragged part keeps its place", () => {
  const l = layoutOf(riser({ designPlan: { version: 2, pos: { cp2: { floorId: "l7", x: 900, dy: 20 } }, hidden: [], hiddenCables: [] } }));
  assert.equal(l.pos.get("cp2").x, 900);
  assert.ok(l.manual.has("cp2"));
});

test("parts laid out from a dragged part follow it: the riser stays straight under it", () => {
  const l0 = layoutOf(riser());
  const cbX = l0.pos.get("cb").x;
  const l = layoutOf(riser({ designPlan: { version: 2, pos: { cb: { floorId: "roof", x: cbX + 42, dy: 10 } }, hidden: [], hiddenCables: [] } }));
  assert.equal(l.pos.get("cp1").x, cbX + 42);
  assert.equal(l.pos.get("cp2").x, cbX + 42);
  assert.equal(l.pos.get("tap8").x, l0.pos.get("tap8").x + 42);
});
