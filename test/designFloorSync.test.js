// Design Plan ↔ Floor Plan synchronization: automatic visibility, floor-relative
// schematic places, floor reassignment (drag and property), cables, RF and
// prediction freshness, hiding vs deletion, history, copy, duplication, reopening.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BAND_PAD,
  MIN_X,
  NODE_H,
  cleanDesignPlan,
  currentDesignPlan,
  designPlanCableIds,
  designPlanIds,
  designPlanLayout,
  hiddenOnDesignPlan,
  migrateDesignPlan,
  networkBranch,
  nodeHeight,
  schematicDrop,
  withDesignPlanVisibility,
  withSchematicPosition,
} from "../src/infra/cellular/designPlanView.js";
import { cableRouteReview, placementStatus, reassignFloor } from "../src/infra/cellular/floorReassignment.js";
import { cableLengthM, dasPowers, newDasPart, withoutLooseCables } from "../src/infra/cellular/das.js";
import { dasDesignInput } from "../src/infra/cellular/designInput.js";
import { carrierFeeds, rfSignalFlow } from "../src/infra/cellular/rfSignals.js";
import { cellularStamp, cellularStampMatches } from "../src/utils/savedResults.js";
import { migratePlan } from "../src/utils/planSchema.js";
import { duplicateFloor } from "../src/utils/duplicateFloor.js";
import { copySelection, pasteClipboard } from "../src/utils/clipboard.js";
import { createHistory, recordEdit, stepHistory } from "../src/utils/editHistory.js";
import { c18, c21, connect, ep, multiOperator } from "./helpers/rfPlans.js";

// multiOperator(): BTS-A (Airtel RU, 2 ports) and BTS-B (VI RU) → combiner → riser → splitter
// → A1, A2 on "First"; A3 on "Ground"; A4 standalone. Here: two more floors and a coupler.
function building() {
  let plan = multiOperator();
  plan = {
    ...plan,
    floors: [...plan.floors, { id: "f2", name: "Second", elevation: 8 }, { id: "f3", name: "Plant", elevation: 12 }],
    rooms: [...plan.rooms,
      { id: "r2", floorId: "f2", name: "Open office", shape: "rectangle", x: 0, z: 0, width: 40, depth: 20, height: 3.5, material: "concrete" },
      { id: "r3", floorId: "f3", name: "Plant room", shape: "rectangle", x: 30, z: 15, width: 6, depth: 4, height: 3, material: "concrete" }],
  };
  plan = { ...plan, sources: [...plan.sources, { ...newDasPart(plan, "coupler", "f1", { x: 25, z: 12 }, "cp", { partId: "c10" }), name: "CP-01" }] };
  plan = { ...plan, sources: [...plan.sources, { id: "a5", floorId: "f1", kind: "cellular", name: "A5", x: 28, z: 6, heightM: 3, antennaModelId: "builtin-omni-siso", sectorId: "sector-1" }] };
  plan = connect(plan, ep("cp", "tap"), ep("a5", "ant"), "k9");
  return migratePlan(plan).plan;
}
const stampOf = (plan, carrier) => cellularStamp(plan, dasDesignInput(plan, carrier.id, null));
const dasIds = (plan) => plan.sources.filter((s) => s.kind === "das" || s.kind === "cellular").map((s) => s.id).sort();
const layoutOf = (plan) => {
  const shown = designPlanIds(plan);
  return designPlanLayout(plan, shown, designPlanCableIds(plan, shown));
};
const bandOf = (layout, floorId) => layout.bands.find((b) => b.floor.id === floorId);

test("every DAS item and valid cable of every floor is shown, Wi-Fi equipment is not", () => {
  let plan = building();
  plan = { ...plan, sources: [...plan.sources, { id: "ap1", kind: "wifi", floorId: "f0", x: 1, z: 1, name: "AP" }] };
  assert.deepEqual([...designPlanIds(plan)].sort(), dasIds(plan).filter((id) => id !== "ap1"));
  assert.equal(designPlanIds(plan).has("ap1"), false);
  assert.deepEqual([...designPlanCableIds(plan)].sort(), plan.cellular.cables.map((c) => c.id).sort());
  // every node sits inside its own floor's band
  const l = layoutOf(plan);
  for (const s of l.items) {
    const b = bandOf(l, s.floorId);
    const p = l.pos.get(s.id);
    assert.ok(p.y >= b.y && p.y + nodeHeight(s) <= b.y + b.h, `${s.id} inside ${s.floorId}`);
    assert.ok(p.x >= MIN_X, `${s.id} clear of the floor names`);
  }
});

test("an existing (version 1) project shows all its equipment; consistent old places are kept, others are not taken as floor moves", () => {
  const plan = building();
  const old = { ...plan, designPlan: { ids: ["btsA", "com", "a3"], cableIds: ["k1", "k8"], pos: {} } };
  // the old drawing: bands of the imported items only
  const oldShown = new Set(["btsA", "com", "a3"]);
  const oldLayout = designPlanLayout({ ...old, designPlan: { version: 2 } }, oldShown, new Set(["k1", "k8"]), { manual: false });
  const ground = bandOf(oldLayout, "f0");
  const first = bandOf(oldLayout, "f1");
  old.designPlan.pos = {
    com: { x: 400, y: ground.y + 30 }, // on its own floor (Ground): kept
    a3: { x: 500, y: first.y + 5 }, // drawn in another floor's band: not a floor move
  };
  const { plan: migrated, changes } = migratePlan(old);
  assert.equal(migrated.designPlan.version, 2);
  assert.deepEqual(migrated.designPlan.pos.com, { floorId: "f0", x: 400, dy: 30 });
  assert.equal(migrated.designPlan.pos.a3, undefined);
  assert.equal(migrated.sources.find((s) => s.id === "a3").floorId, "f0");
  assert.ok(changes.some((c) => /another floor's band/.test(c)));
  assert.deepEqual([...designPlanIds(migrated)].sort(), dasIds(plan));
  assert.deepEqual(migrated.sources, plan.sources, "presentation migration changes no equipment");
  assert.deepEqual(migrated.cellular, plan.cellular);
  // reopening a migrated project changes nothing
  assert.deepEqual(migratePlan(JSON.parse(JSON.stringify(migrated))).plan.designPlan, migrated.designPlan);
});

test("equipment added on a floor plan, pasted or from a duplicated floor appears without import", () => {
  let plan = building();
  const added = newDasPart(plan, "splitter", "f2", { x: 10, z: 10 }, "sp2", { partId: "s2" });
  plan = { ...plan, sources: [...plan.sources, added] };
  assert.ok(designPlanIds(plan).has("sp2"));
  assert.ok(layoutOf(plan).pos.get("sp2").y >= bandOf(layoutOf(plan), "f2").y);
  // a new cable appears too
  plan = connect(plan, ep("cp", "through"), ep("sp2", "in"), "kx");
  assert.ok(designPlanCableIds(plan).has("kx"), "a new cable is drawn at once");
  // copy / paste
  let n = 0;
  const clip = copySelection(plan, [{ type: "source", id: "a1" }]);
  const pasted = pasteClipboard(plan, clip, { floorId: "f2", dx: 2, dz: 2, makeId: () => `paste-${++n}` });
  const copyId = pasted.items.find((x) => x.type === "source")?.id;
  assert.ok(copyId && designPlanIds(pasted.plan).has(copyId));
  // floor duplication: copies are shown, in the new band, at the originals' places
  const placed = withSchematicPosition(plan, "a1", { floorId: "f1", x: 700, dy: 40 });
  let m = 0;
  const dup = duplicateFloor(placed, "f1", { id: "f1b", name: "First copy", elevation: 16 }, () => `dup-${++m}`);
  const copies = dup.sources.filter((s) => s.floorId === "f1b");
  assert.ok(copies.length >= 4 && copies.every((s) => designPlanIds(dup).has(s.id)));
  const a1Copy = copies.find((s) => s.name === "A1");
  assert.deepEqual(dup.designPlan.pos[a1Copy.id], { floorId: "f1b", x: 700, dy: 40 });
  const l = layoutOf(dup);
  assert.equal(l.pos.get(a1Copy.id).y, bandOf(l, "f1b").y + 40);
});

test("same-floor dragging changes the schematic place only: no physical change, predictions stay current", () => {
  const plan = building();
  const l = layoutOf(plan);
  const sp = plan.sources.find((s) => s.id === "sp");
  const band = bandOf(l, "f1");
  const drop = schematicDrop(l.bands, sp, 900, band.y + 60);
  assert.equal(drop.floorId, "f1");
  const r = reassignFloor(plan, "sp", drop.floorId, { schematic: { x: drop.x, dy: drop.dy } });
  assert.equal(r.changed, false);
  assert.deepEqual(r.plan.sources, plan.sources);
  assert.deepEqual(r.plan.cellular, plan.cellular);
  assert.deepEqual(r.plan.designPlan.pos.sp, { floorId: "f1", x: 900, dy: 60 });
  for (const c of [c18, c21]) assert.ok(cellularStampMatches(stampOf(plan, c), stampOf(r.plan, c)), `${c.id} stamp kept`);
  assert.equal(layoutOf(r.plan).pos.get("sp").y, band.y + 60);
});

test("dragging onto another floor band moves the equipment to that floor, keeping ids, ports and cables", () => {
  const plan = building();
  const l = layoutOf(plan);
  const com = plan.sources.find((s) => s.id === "com");
  const second = bandOf(l, "f2");
  const drop = schematicDrop(l.bands, com, 600, second.y + 20);
  assert.equal(drop.floorId, "f2", "the band under the node's centre (real node height) decides");
  const lengthsBefore = Object.fromEntries(plan.cellular.cables.map((c) => [c.id, cableLengthM(plan, c)]));
  const r = reassignFloor(plan, "com", "f2", { schematic: { x: drop.x, dy: drop.dy } });
  assert.equal(r.changed, true);
  const moved = r.plan.sources.find((s) => s.id === "com");
  assert.equal(moved.floorId, "f2");
  assert.deepEqual({ ...moved, floorId: com.floorId }, com, "only the floor changes");
  assert.equal(r.plan.sources.length, plan.sources.length, "no copy");
  assert.deepEqual(r.plan.cellular.cables, plan.cellular.cables, "cables keep ids, endpoints, ports, types and points");
  assert.deepEqual(r.cableIds.sort(), ["k1", "k2", "k3"]);
  // the BTS radio units and their port ids are untouched
  assert.deepEqual(r.plan.sources.find((s) => s.id === "btsA"), plan.sources.find((s) => s.id === "btsA"));
  // the cables to the moved combiner are longer now (8 m up), the others unchanged
  for (const c of r.plan.cellular.cables) {
    const after = cableLengthM(r.plan, c);
    if (["k1", "k2", "k3"].includes(c.id)) assert.ok(Math.abs(after - lengthsBefore[c.id]) > 1, `${c.id} length recalculated`);
    else assert.equal(after, lengthsBefore[c.id]);
  }
  // the schematic place is relative to the new band
  assert.equal(r.plan.designPlan.pos.com.floorId, "f2");
  const l2 = layoutOf(r.plan);
  const p = l2.pos.get("com");
  const b2 = bandOf(l2, "f2");
  assert.ok(p.y >= b2.y && p.y < b2.y + b2.h);
  // BTS-A → combiner now crosses two floors without a riser: flagged, not rerouted
  assert.ok(r.warnings.some((w) => /no riser, shaft or route/.test(w)));
  assert.equal(r.plan.cellular.cables.find((c) => c.id === "k1").cableId, plan.cellular.cables.find((c) => c.id === "k1").cableId, "cable type kept");
});

test("RF results and predictions follow a floor move; an undo restores everything", () => {
  const plan = building();
  const r = reassignFloor(plan, "sp", "f2");
  for (const c of [c18, c21]) assert.ok(!cellularStampMatches(stampOf(plan, c), stampOf(r.plan, c)), `${c.id} prediction is stale`);
  const before = carrierFeeds(plan, "c21").antennas.a1.powerDbm;
  const after = carrierFeeds(r.plan, "c21").antennas.a1.powerDbm;
  assert.ok(Number.isFinite(after) && Math.abs(after - before) > 0.01, "the longer feeders change the antenna power");
  const legacyShape = dasPowers(r.plan, c21);
  assert.ok(Math.abs(legacyShape.antennas.a1.powerDbm - after) < 1e-9, "link budget and prediction input agree");
  // one mutation = one undo step
  const h = createHistory();
  recordEdit(h, plan, { now: 1000 });
  const current = r.plan;
  const undone = stepHistory(h, "past", current);
  assert.equal(undone, plan);
  assert.equal(stepHistory(h, "future", undone), current);
});

test("the property floor field uses the same reassignment and the item is laid out in its new band", () => {
  const plan = withSchematicPosition(building(), "a3", { floorId: "f0", x: 800, dy: 10 });
  const r = reassignFloor(plan, "a3", "f2");
  assert.equal(r.plan.sources.find((s) => s.id === "a3").floorId, "f2");
  assert.equal(r.plan.designPlan.pos.a3, undefined, "an old place on the previous floor is not reused");
  const l = layoutOf(r.plan);
  const b = bandOf(l, "f2");
  assert.ok(l.pos.get("a3").y >= b.y && l.pos.get("a3").y < b.y + b.h);
  assert.equal(reassignFloor(plan, "a3", "nope").problem, "Choose an existing floor.");
  assert.equal(reassignFloor(plan, "ghost", "f2").problem, "That equipment is not in the project.");
});

test("destination placement is validated against the floor geometry, never moved silently", () => {
  const plan = building();
  // Plant floor: only a 6 x 4 m plant room at (30, 15)
  const out = reassignFloor(plan, "sp", "f3");
  const sp = out.plan.sources.find((s) => s.id === "sp");
  assert.equal(sp.x, 20);
  assert.equal(sp.z, 10, "plan position kept, not invented");
  assert.equal(placementStatus(out.plan, sp).status, "outside");
  assert.ok(out.warnings.some((w) => /outside every room/.test(w)));
  assert.equal(placementStatus(plan, plan.sources.find((s) => s.id === "a4")).status, "inside");
  const bare = { ...plan, floors: [...plan.floors, { id: "f9", name: "Roof", elevation: 16 }] };
  assert.equal(placementStatus(bare, { ...sp, floorId: "f9" }).status, "unverified");
  // a mounting height above the destination's clear height is reported
  const tall = { ...plan, sources: plan.sources.map((s) => (s.id === "a1" ? { ...s, heightM: 3.4 } : s)) };
  assert.ok(reassignFloor(tall, "a1", "f3").warnings.some((w) => /clear height/.test(w)));
});

test("cable route review: risers carry floor changes, stale route points are reported", () => {
  const plan = building();
  assert.deepEqual(cableRouteReview(plan, plan.cellular.cables.find((c) => c.id === "k4")), [], "riser to riser is a valid floor change");
  const routed = { ...plan, cellular: { ...plan.cellular, cables: plan.cellular.cables.map((c) => (c.id === "k8" ? { ...c, points: [{ floorId: "f1", x: 5, z: 5 }] } : c)) } };
  assert.match(cableRouteReview(routed, routed.cellular.cables.find((c) => c.id === "k8")).join(), /passes another floor/);
});

test("floor-relative places survive band growth, shrinking, elevation changes and reordering", () => {
  let plan = withSchematicPosition(building(), "a3", { floorId: "f0", x: 760, dy: 50 });
  const yIn = (p) => {
    const l = layoutOf(p);
    return l.pos.get("a3").y - bandOf(l, "f0").y;
  };
  assert.equal(yIn(plan), 50);
  // the floor above grows (many antennas on "First")
  for (let i = 0; i < 8; i++) plan = { ...plan, sources: [...plan.sources, { id: `x${i}`, floorId: "f1", kind: "cellular", name: `X${i}`, x: 5 + i, z: 5, antennaModelId: "builtin-omni-siso" }] };
  assert.equal(yIn(plan), 50);
  // ...and shrinks again
  plan = { ...plan, sources: plan.sources.filter((s) => !/^x\d$/.test(s.id)) };
  assert.equal(yIn(plan), 50);
  // Ground becomes the top floor
  plan = { ...plan, floors: plan.floors.map((f) => (f.id === "f0" ? { ...f, elevation: 30 } : f)) };
  const l = layoutOf(plan);
  assert.equal(l.bands[0].floor.id, "f0");
  assert.equal(yIn(plan), 50);
  // a BTS gaining radio units grows its box; its band grows with it, nothing overlaps
  plan = { ...plan, sources: plan.sources.map((s) => (s.id === "btsA" ? { ...s, radioUnits: [...s.radioUnits, ...["u2", "u3", "u4", "u5"].map((id) => ({ id, name: id.toUpperCase() }))] } : s)) };
  const l2 = layoutOf(plan);
  const bts = l2.items.find((s) => s.id === "btsA");
  const b = bandOf(l2, "f0");
  assert.ok(nodeHeight(bts) > NODE_H && l2.pos.get("btsA").y + nodeHeight(bts) <= b.y + b.h);
});

test("automatic layout places new items around dragged ones without overlap and never moves equipment", () => {
  let plan = building();
  const l0 = layoutOf(plan);
  const autoA1 = l0.pos.get("a1");
  // drag A5 exactly onto A1's automatic place
  plan = withSchematicPosition(plan, "a5", { floorId: "f1", x: autoA1.x, dy: autoA1.y - bandOf(l0, "f1").y });
  const l = layoutOf(plan);
  const rects = l.items.map((s) => ({ id: s.id, ...l.pos.get(s.id), h: nodeHeight(s), floorId: s.floorId }));
  for (const a of rects)
    for (const b of rects)
      if (a.id < b.id && a.floorId === b.floorId)
        assert.ok(!(a.x < b.x + 140 && b.x < a.x + 140 && a.y < b.y + b.h && b.y < a.y + a.h), `${a.id} overlaps ${b.id}`);
  // "Auto arrange" clears schematic places only
  const arranged = { ...plan, designPlan: { ...plan.designPlan, pos: {} } };
  assert.deepEqual(arranged.sources, plan.sources);
  assert.ok(cellularStampMatches(stampOf(plan, c18), stampOf(arranged, c18)));
  const first = bandOf(layoutOf(arranged), "f1");
  assert.equal(layoutOf(arranged).pos.get("a1").y - first.y, BAND_PAD + (76 - NODE_H) / 2 + (autoA1.y - bandOf(l0, "f1").y - BAND_PAD - (76 - NODE_H) / 2));
});

test("hiding is presentation only; deletion removes the equipment and its cables after cleanup", () => {
  const plan = building();
  const hidden = withDesignPlanVisibility(plan, { hide: ["sp"], hideCables: ["k8"] });
  assert.equal(designPlanIds(hidden).has("sp"), false);
  assert.equal(designPlanCableIds(hidden).has("k6"), false, "a cable to a hidden part is not drawn");
  assert.equal(designPlanCableIds(hidden).has("k8"), false);
  assert.deepEqual(hiddenOnDesignPlan(hidden), { items: ["sp"], cables: ["k8"] });
  // still in the network, the calculations and the prediction input
  assert.deepEqual(hidden.sources, plan.sources);
  assert.equal(rfSignalFlow(hidden).antennas.a1.state, "evaluated");
  for (const c of [c18, c21]) assert.ok(cellularStampMatches(stampOf(plan, c), stampOf(hidden, c)));
  const all = withDesignPlanVisibility(hidden, { showAll: true });
  assert.deepEqual([...designPlanIds(all)].sort(), dasIds(plan));
  // deletion: the part and its cables go, the presentation references with them
  const placed = withSchematicPosition(hidden, "sp", { floorId: "f1", x: 500, dy: 10 });
  const deleted = cleanDesignPlan(withoutLooseCables({ ...placed, sources: placed.sources.filter((s) => s.id !== "sp") }));
  assert.equal(deleted.sources.some((s) => s.id === "sp"), false);
  assert.equal(deleted.cellular.cables.some((c) => c.from === "sp" || c.to === "sp"), false);
  assert.equal(deleted.designPlan.pos.sp, undefined);
  assert.deepEqual(currentDesignPlan(deleted).hidden, []);
  assert.deepEqual(currentDesignPlan(deleted).hiddenCables, ["k8"]);
});

test("branch filter: the selected part's path to its sources and everything it feeds", () => {
  const plan = building();
  const branch = networkBranch(plan, "sp");
  for (const id of ["sp", "a1", "a2", "r1", "r0", "com", "btsA", "btsB"]) assert.ok(branch.has(id), id);
  for (const id of ["a3", "a4", "cp", "a5"]) assert.equal(branch.has(id), false, id);
});

test("migration of a project without a design plan and of a Wi-Fi project", () => {
  const plan = multiOperator();
  delete plan.designPlan;
  const migrated = migratePlan(plan).plan;
  assert.equal(migrated.designPlan.version, 2);
  const wifi = migratePlan({ floors: [{ id: "f", elevation: 0 }], rooms: [], sources: [{ id: "ap", kind: "wifi", floorId: "f" }] }).plan;
  assert.equal(wifi.designPlan, undefined);
  assert.equal(migrateDesignPlan({ designPlan: { version: 2, pos: {}, hidden: ["gone"] }, sources: [] }).designPlan.hidden[0], "gone", "version 2 kept as is");
});
