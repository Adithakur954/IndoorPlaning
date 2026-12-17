import test from "node:test";
import assert from "node:assert/strict";
import { designWifiCabling, positionLinkLengths } from "../src/infra/wifi/design.js";

// Two floors, one rack on the ground floor and a riser: the optimiser's reach test must measure a position the same
// way the cabling design measures an AP there.
const plan = {
  floors: [{ id: "f1", name: "Ground", elevation: 0 }, { id: "f2", name: "First", elevation: 3.2 }],
  rooms: ["f1", "f2"].map((f) => ({ id: `r-${f}`, floorId: f, name: f, shape: "rectangle", x: 0, z: 0, width: 60, depth: 12, height: 3 })),
  doors: [], windows: [], interiorWalls: [], boundaries: [], sources: [],
};
const racks = [{ id: "k1", name: "Rack 1", floorId: "f1", x: 0.75, z: 5.75 }];
const risers = [{ id: "s", name: "Shaft", x: 30.25, z: 5.75 }];
const pathway = { ceiling: { type: "false", voidAccess: "accessible", partitionToSlab: "no" } };
const positions = [
  { id: "near", floorId: "f1", x: 10.25, z: 3.25, heightM: 2.5 },
  { id: "far", floorId: "f1", x: 58.25, z: 9.25, heightM: 2.5 },
  { id: "upstairs", floorId: "f2", x: 35.25, z: 3.25, heightM: 2.5 },
];

test("a position's link is the length the cabling design gives an AP there (same floor and through a riser)", () => {
  const reach = positionLinkLengths({ plan, racks, risers, pathway, positions });
  for (const p of positions) {
    const design = designWifiCabling({
      plan: { ...plan, sources: [{ id: p.id, kind: "wifi", name: p.id, floorId: p.floorId, x: p.x, z: p.z, heightM: p.heightM }] },
      racks, risers, pathway,
    });
    const run = design.runs.find((r) => r.apId === p.id);
    const got = reach.find((r) => r.id === p.id);
    assert.ok(run, `the design routes ${p.id}`);
    assert.equal(got.rackId, "k1");
    // the design measures on its 3D route; the reach test on the same route pieces: within a metre
    assert.ok(Math.abs(got.permanentLinkM - run.permanentLinkM) <= 1, `${p.id}: ${got.permanentLinkM} vs ${run.permanentLinkM}`);
  }
  assert.equal(reach.find((r) => r.id === "upstairs").riserId, "s");
  assert.ok(reach.find((r) => r.id === "far").permanentLinkM > reach.find((r) => r.id === "near").permanentLinkM);
});

test("no rack on a reachable floor: no link", () => {
  const [r] = positionLinkLengths({ plan, racks, risers: [], pathway, positions: [positions[2]] });
  assert.equal(r.permanentLinkM, Infinity);
  assert.equal(r.rackId, null);
});

test("the optimiser leaves out positions whose cable to a rack is over the link limit, and says so", async () => {
  const { withCablingReach } = await import("../src/utils/apCandidateCabling.js");
  const cand = (id, floorId, x, z) => ({ id, floorId, x, z, heightM: 2.5, kind: "ceiling", roomName: "r" });
  const generated = {
    valid: [cand("near", "f1", 10.25, 3.25), cand("far", "f1", 58.25, 9.25)],
    rejected: [], stats: { valid: 2, rejected: 0, byReason: {} },
  };
  // a 40 m limit puts the far end of the 60 m floor out of reach
  const withRack = { ...plan, cabling: { racks, risers, pathway, rules: { maxPermanentLinkM: 40 } } };
  const out = withCablingReach(withRack, generated);
  assert.deepEqual(out.valid.map((c) => c.id), ["near"]);
  assert.equal(out.rejected[0].reason, "cable");
  assert.match(out.rejected[0].reasonText, /over the 40 m link limit/);
  assert.equal(out.cabling.beyond, 1);
  // no rack placed: nothing is left out, and the summary says it was not checked
  const none = withCablingReach(plan, generated);
  assert.equal(none.valid.length, 2);
  assert.equal(none.cabling.checked, false);
});
