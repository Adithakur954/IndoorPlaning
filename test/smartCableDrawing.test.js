// Smart DAS cable drawing: port choice (auto, picker, occupied, incompatible),
// routing modes, the draft, continuous drawing, cancellation, keyboard
// shortcuts, cross-floor cables, route editing, RF invalidation, Design Plan
// synchronization, undo and legacy cables; the footer and Design Plan Cursor.
import "./helpers/jsx.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_DRAFT,
  cableDraftReducer,
  clickBends,
  constrainPoint,
  draftActive,
  draftLengthM,
  moveRouteSegment,
  nextOutputSuggestion,
  orientedEnds,
  orthogonalElbow,
  portChoices,
  previewPath,
  resetRouteBends,
  resolvePortClick,
  routeBends,
  routeFlags,
  routingMode,
} from "../src/infra/cellular/cableDrawing.js";
import { DRAWING_SHORTCUTS, drawingShortcut, isTypingTarget } from "../src/utils/drawingShortcuts.js";
import { connectorLayout, nearestPort } from "../src/components/planner/connectorLayout.js";
import { buildConnection, cableEndpoints, rfCables, withCable } from "../src/infra/cellular/physicalPorts.js";
import { cableLengthM, cableRoute, newDasPart } from "../src/infra/cellular/das.js";
import { designPlanCableIds, designPlanIds, designPlanLayout } from "../src/infra/cellular/designPlanView.js";
import { dasDesignInput } from "../src/infra/cellular/designInput.js";
import { cellularStamp, cellularStampMatches } from "../src/utils/savedResults.js";
import { migratePlan } from "../src/utils/planSchema.js";
import { createHistory, recordEdit, stepHistory } from "../src/utils/editHistory.js";
import { antenna, c18, connect, ep, legacyPlan, multiOperator } from "./helpers/rfPlans.js";

// multiOperator(): BTS-A / BTS-B → combiner → riser → splitter SP-01 → A1, A2 (First);
// A3 (Ground) on BTS-A P2; A4 standalone. Here a free 4-way splitter SP-04 and a
// coupler CP-01 on First, free antennas F1..F3 there, a wall between them, and
// B1 on Ground.
function floorPlan() {
  let plan = multiOperator();
  const add = (s) => (plan = { ...plan, sources: [...plan.sources, s] });
  add({ ...newDasPart(plan, "splitter", "f1", { x: 10, z: 10 }, "sp4", { partId: "s4" }), name: "SP-04" });
  add({ ...newDasPart(plan, "coupler", "f1", { x: 26, z: 4 }, "cp", { partId: "c10" }), name: "CP-01" });
  add(antenna("f1a", "f1", 4, 2));
  add(antenna("f2a", "f1", 4, 18));
  add(antenna("f3a", "f1", 16, 18));
  add(antenna("b1", "f0", 12, 12));
  plan = { ...plan, interiorWalls: [{ id: "w1", floorId: "f1", x1: 7, z1: 0, x2: 7, z2: 20, material: "drywall", height: 3 }] };
  return migratePlan(plan).plan;
}
const at = (plan, id) => {
  const s = plan.sources.find((x) => x.id === id);
  return { floorId: s.floorId, x: +s.x, z: +s.z };
};
const startOf = (plan, id, port) => {
  const c = portChoices(plan, id).find((x) => x.id === port);
  return { id, port, dir: c.dir, radioUnitId: c.radioUnitId, floorId: plan.sources.find((s) => s.id === id).floorId };
};
// the planner's completion: orient, apply the routing mode, build and add
function complete(plan, start, choice, points, { mode = "manual", first = "horizontal" } = {}) {
  const ends = orientedEnds(start, { componentId: choice.componentId, port: choice.id, dir: choice.dir, radioUnitId: choice.radioUnitId });
  if (ends.problem) return { problem: ends.problem };
  const bends = routeBends(mode, at(plan, start.id), points, at(plan, choice.componentId), { first });
  const built = buildConnection(plan, ends.from, ends.to, `new-${choice.componentId}`, { points: ends.reversed ? [...bends].reverse() : bends, routeMode: routingMode(mode) });
  return built.problem ? { problem: built.problem } : { plan: withCable(plan, built.cable), cable: built.cable };
}
const stampOf = (plan) => cellularStamp(plan, dasDesignInput(plan, c18.id, null));

test("a click on equipment with one compatible port uses it at once; several open the picker", () => {
  const plan = floorPlan();
  // an antenna has one free input: no question
  const one = resolvePortClick(plan, "f1a", null);
  assert.equal(one.kind, "port");
  assert.equal(one.choice.id, "ant");
  // a free 4-way splitter: input and four outputs are all possible starts
  const many = resolvePortClick(plan, "sp4", null);
  assert.equal(many.kind, "pick");
  assert.equal(many.choices.filter((c) => c.status === "compatible").length, 5);
  // from an antenna input the splitter offers its four outputs: still a choice, never guessed
  const fromAntenna = resolvePortClick(plan, "sp4", startOf(plan, "f1a", "ant"));
  assert.equal(fromAntenna.kind, "pick");
  assert.deepEqual(fromAntenna.choices.filter((c) => c.status === "compatible").map((c) => c.id), ["out1", "out2", "out3", "out4"]);
  assert.equal(fromAntenna.choices.find((c) => c.id === "in").status, "incompatible");
  // from a splitter output, a coupler's only compatible port is its input: used at once
  const toCoupler = resolvePortClick(plan, "cp", startOf(plan, "sp4", "out1"));
  assert.equal(toCoupler.kind, "port");
  assert.equal(toCoupler.choice.id, "in");
});

test("direct port-to-port connection, started from either end, runs output → input", () => {
  const plan = floorPlan();
  // output first
  const a = complete(plan, startOf(plan, "sp4", "out1"), { componentId: "f1a", ...resolvePortClick(plan, "f1a", startOf(plan, "sp4", "out1")).choice }, [], { mode: "direct" });
  assert.equal(a.problem, undefined);
  assert.deepEqual([a.cable.from, a.cable.port, a.cable.to, a.cable.toPort], ["sp4", "out1", "f1a", "ant"]);
  assert.equal(a.cable.points, undefined);
  assert.equal(a.cable.routeMode, "direct");
  // input first: the same electrical direction
  const b = complete(plan, startOf(plan, "f1a", "ant"), { componentId: "sp4", ...portChoices(plan, "sp4", startOf(plan, "f1a", "ant")).find((c) => c.id === "out3") }, [{ floorId: "f1", x: 6, z: 3 }], { mode: "manual" });
  assert.deepEqual([b.cable.from, b.cable.port, b.cable.to, b.cable.toPort], ["sp4", "out3", "f1a", "ant"]);
  assert.deepEqual(b.cable.points, [{ floorId: "f1", x: 6, z: 3 }]);
  // a radio unit port keeps its radio unit
  let p = floorPlan();
  p = { ...p, sources: p.sources.map((s) => (s.id === "btsA" ? { ...s, floorId: "f1" } : s)) };
  p = { ...p, cellular: { ...p.cellular, cables: p.cellular.cables.filter((c) => c.id !== "k8") } };
  const ru = complete(p, startOf(p, "btsA", "ruA-p2"), { componentId: "sp4", ...resolvePortClick(p, "sp4", startOf(p, "btsA", "ruA-p2")).choice }, []);
  assert.equal(ru.cable.fromUnitId, "ruA");
  assert.equal(cableEndpoints(ru.plan, ru.cable.id).from.port.radioUnitId, "ruA");
});

test("occupied, disabled and incompatible ports are refused with a reason; validation is not bypassed", () => {
  const plan = floorPlan();
  const sp = portChoices(plan, "sp", null);
  assert.equal(sp.find((c) => c.id === "out1").status, "occupied");
  assert.match(sp.find((c) => c.id === "out1").reason, /A1/);
  // the occupied port cannot be connected even if asked directly
  assert.match(buildConnection(plan, ep("sp", "out1"), ep("f1a", "ant"), "x").problem, /already used/);
  // two outputs
  const outs = portChoices(plan, "cp", startOf(plan, "sp4", "out1"));
  assert.equal(outs.find((c) => c.id === "tap").status, "incompatible");
  assert.match(outs.find((c) => c.id === "tap").reason, /outputs/);
  assert.match(orientedEnds(startOf(plan, "sp4", "out1"), { componentId: "cp", port: "tap", dir: "out" }).problem, /Both ends are outputs/);
  // the same part
  assert.equal(resolvePortClick(plan, "sp4", startOf(plan, "sp4", "out1")).kind, "none");
  // a loop: the splitter SP-01 output back into the combiner feeding it
  const loop = portChoices(plan, "r0", startOf(plan, "sp4", "out2"));
  assert.ok(loop.every((c) => c.status !== "compatible"));
  // a BTS with radio units: its legacy output is not offered
  const bts = portChoices(plan, "btsA", null);
  assert.ok(bts.filter((c) => !c.radioUnitId).every((c) => c.status !== "compatible"));
  // a switched-off radio unit
  const off = { ...plan, sources: plan.sources.map((s) => (s.id === "btsB" ? { ...s, radioUnits: s.radioUnits.map((u) => ({ ...u, enabled: false })) } : s)) };
  const offPorts = portChoices(off, "btsB", null);
  assert.ok(offPorts.some((c) => c.status === "occupied" || c.status === "disabled"));
  // nothing free: why
  const none = resolvePortClick(plan, "a1", startOf(plan, "sp4", "out1"));
  assert.equal(none.kind, "none");
  assert.match(none.reason, /no free compatible input/);
});

test("orthogonal routes: 90° corners, horizontal- or vertical-first, cleaned of zero-length runs", () => {
  const a = { floorId: "f1", x: 0, z: 0 };
  const b = { floorId: "f1", x: 6, z: 4 };
  assert.deepEqual(orthogonalElbow(a, b, "horizontal"), [{ x: 6, z: 0 }]);
  assert.deepEqual(orthogonalElbow(a, b, "vertical"), [{ x: 0, z: 4 }]);
  assert.deepEqual(orthogonalElbow(a, { x: 0, z: 9 }), []);
  assert.deepEqual(routeBends("orthogonal", a, [], b), [{ floorId: "f1", x: 6, z: 0 }]);
  assert.deepEqual(routeBends("orthogonal", a, [], b, { first: "vertical" }), [{ floorId: "f1", x: 0, z: 4 }]);
  // through a clicked bend: every leg is orthogonal, every run horizontal or vertical
  const route = routeBends("orthogonal", a, [{ floorId: "f1", x: 3, z: 2 }], b);
  const full = [a, ...route, b];
  for (let i = 1; i < full.length; i++) assert.ok(full[i].x === full[i - 1].x || full[i].z === full[i - 1].z);
  // a click in orthogonal mode adds the corner and the point
  assert.deepEqual(clickBends("orthogonal", a, { floorId: "f1", x: 2, z: 5 }), [{ floorId: "f1", x: 2, z: 0 }, { floorId: "f1", x: 2, z: 5 }]);
  // preview: the last leg to the pointer turns too
  assert.deepEqual(previewPath({ mode: "orthogonal", start: a, points: [], cursor: { x: 4, z: 3 }, floorId: "f1" }), [{ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 3 }]);
});

test("manual bends are kept as clicked; direct keeps only the route between floors", () => {
  const a = { floorId: "f1", x: 0, z: 0 };
  const b = { floorId: "f1", x: 6, z: 4 };
  const pts = [{ floorId: "f1", x: 1, z: 3 }, { floorId: "f1", x: 5, z: 3.5 }];
  assert.deepEqual(routeBends("manual", a, pts, b), pts);
  assert.deepEqual(routeBends("direct", a, pts, b), []);
  assert.deepEqual(clickBends("manual", a, pts[0]), [pts[0]]);
  assert.deepEqual(clickBends("direct", a, pts[0], { startFloorId: "f1" }), []);
  // direct across floors: the clicked route stays the user's
  const cross = [{ floorId: "f1", x: 30, z: 10 }, { floorId: "f0", x: 30, z: 10 }];
  assert.deepEqual(routeBends("direct", a, cross, { floorId: "f0", x: 12, z: 12 }), cross);
  // Shift: straight from the last point
  const flat = constrainPoint({ x: 0, z: 0 }, { x: 5, z: 0.4 });
  assert.equal(flat.z, 0);
  assert.ok(Math.abs(flat.x - 5) < 1e-9);
  const diag = constrainPoint({ x: 0, z: 0 }, { x: 3, z: 2.8 });
  assert.ok(Math.abs(diag.x - diag.z) < 1e-9);
  assert.equal(routingMode("bogus"), "manual");
});

test("the draft: start, bends, undo, pick, cancel; nothing is saved until completion", () => {
  let d = EMPTY_DRAFT;
  assert.equal(draftActive(d), false);
  // a bend without a start is ignored
  assert.equal(cableDraftReducer(d, { type: "bend", point: { floorId: "f1", x: 1, z: 1 } }), d);
  d = cableDraftReducer(d, { type: "pick", id: "sp4" });
  assert.equal(draftActive(d), true);
  d = cableDraftReducer(d, { type: "start", end: { id: "sp4", port: "out1", dir: "out", floorId: "f1" } });
  assert.equal(d.pick, null);
  d = cableDraftReducer(d, { type: "bend", point: [{ floorId: "f1", x: 2, z: 0 }, { floorId: "f1", x: 2, z: 5 }] });
  d = cableDraftReducer(d, { type: "bend", point: { floorId: "f0", x: 3, z: 3 } });
  assert.equal(d.points.length, 3);
  d = cableDraftReducer(d, { type: "undoBend" });
  assert.deepEqual(d.points.map((p) => p.z), [0, 5]);
  const cancelled = cableDraftReducer(d, { type: "cancel" });
  assert.deepEqual(cancelled, EMPTY_DRAFT);
  assert.equal(cableDraftReducer(EMPTY_DRAFT, { type: "cancel" }), EMPTY_DRAFT);
  // the plan is untouched by any of it (the draft is separate state)
  const plan = floorPlan();
  const before = JSON.stringify(plan);
  resolvePortClick(plan, "sp4", null);
  portChoices(plan, "cp", d.start);
  assert.equal(JSON.stringify(plan), before);
});

test("continuous drawing: after a cable the draft is empty and the next splitter output is suggested, never connected", () => {
  let plan = floorPlan();
  let d = cableDraftReducer(EMPTY_DRAFT, { type: "start", end: startOf(plan, "sp4", "out1") });
  const done = complete(plan, d.start, { componentId: "f1a", ...resolvePortClick(plan, "f1a", d.start).choice }, d.points);
  plan = done.plan;
  d = cableDraftReducer(d, { type: "complete", last: { id: done.cable.from, port: done.cable.port } });
  assert.equal(d.start, null);
  assert.equal(d.points.length, 0);
  const next = nextOutputSuggestion(plan, d.last);
  assert.deepEqual([next.componentId, next.port, next.name], ["sp4", "out2", "SP-04 Out 2"]);
  // a suggestion adds nothing
  assert.equal(plan.cellular.cables.length, floorPlan().cellular.cables.length + 1);
  // the next cable from the suggestion
  d = cableDraftReducer(d, { type: "start", end: startOf(plan, next.componentId, next.port) });
  const second = complete(plan, d.start, { componentId: "f2a", ...resolvePortClick(plan, "f2a", d.start).choice }, []);
  assert.equal(second.cable.port, "out2");
  // wraps round to a free output, none when all are used; not for antennas
  assert.equal(nextOutputSuggestion(second.plan, { id: "sp4", port: "out4" }).port, "out3");
  assert.equal(nextOutputSuggestion(plan, { id: "f1a", port: "ant" }), null);
  assert.equal(nextOutputSuggestion(plan, null), null);
});

test("keyboard shortcuts: V, C, Escape, Backspace; no clash with Ctrl shortcuts, text fields or 3D navigation", async () => {
  // components load after the JSX hooks are registered
  const { navKeyHandler } = await import("../src/components/planner/Nav3D.jsx");
  const key = (k, extra = {}) => ({ key: k, target: { tagName: "DIV" }, ...extra });
  assert.equal(drawingShortcut(key("v"), {}), "select");
  assert.equal(drawingShortcut(key("V", { shiftKey: false }), {}), "select");
  assert.equal(drawingShortcut(key("c"), { cellular: true }), "dascable");
  assert.equal(drawingShortcut(key("c"), { cellular: false }), null);
  assert.equal(drawingShortcut(key("Escape"), {}), "cancel");
  // Backspace removes a bend only while a cable has bends; otherwise it stays Delete's
  assert.equal(drawingShortcut(key("Backspace"), { cableBends: 2 }), "undoBend");
  assert.equal(drawingShortcut(key("Backspace"), { cableBends: 0 }), null);
  // Ctrl+C / Ctrl+V / Ctrl+Z are copy, paste, undo
  for (const k of ["c", "v", "z"]) {
    assert.equal(drawingShortcut(key(k, { ctrlKey: true }), { cellular: true }), null);
    assert.equal(drawingShortcut(key(k, { metaKey: true }), { cellular: true }), null);
  }
  assert.equal(drawingShortcut(key("v", { altKey: true }), {}), null);
  assert.equal(drawingShortcut(key("v", { repeat: true }), {}), null);
  // typing
  for (const target of [{ tagName: "INPUT", type: "text" }, { tagName: "INPUT", type: "number" }, { tagName: "TEXTAREA" }, { tagName: "SELECT" }, { tagName: "DIV", isContentEditable: true }, { tagName: "BUTTON", closest: (sel) => (sel.includes("dialog") ? {} : null) }]) {
    assert.equal(isTypingTarget(target), true);
    assert.equal(drawingShortcut({ key: "v", target }, {}), null);
    assert.equal(drawingShortcut({ key: "Backspace", target }, { cableBends: 3 }), null);
  }
  assert.equal(isTypingTarget({ tagName: "INPUT", type: "checkbox" }), false);
  // every documented key is unique
  const keys = DRAWING_SHORTCUTS.map((s) => s.key);
  assert.equal(new Set(keys).size, keys.length);
  // the 3D view's keys (N, F, +, -, arrows) do not include V or C
  const calls = [];
  const api = { current: new Proxy({}, { get: (_, name) => () => calls.push(name) }) };
  const handle = navKeyHandler(api);
  for (const k of ["v", "c", "V", "C"]) handle({ key: k, target: {}, preventDefault() {}, shiftKey: false });
  assert.deepEqual(calls, []);
});

test("cross-floor cable: start port and bends kept across the floor change, vertical run counted, route flagged", () => {
  const plan = floorPlan();
  let d = cableDraftReducer(EMPTY_DRAFT, { type: "start", end: startOf(plan, "sp4", "out1") });
  d = cableDraftReducer(d, { type: "bend", point: clickBends("manual", null, { floorId: "f1", x: 30, z: 10 }) });
  // the user changes floor; the draft is independent of the floor shown
  d = cableDraftReducer(d, { type: "bend", point: clickBends("manual", null, { floorId: "f0", x: 30, z: 10 }) });
  assert.equal(d.start.floorId, "f1");
  const choice = { componentId: "b1", ...resolvePortClick(plan, "b1", d.start).choice };
  const r = complete(plan, d.start, choice, d.points, { mode: "orthogonal" });
  assert.equal(r.problem, undefined);
  assert.equal(r.cable.cableId, "7/8"); // auto: the riser feeder between floors
  const route = cableRoute(r.plan, r.cable);
  // SP-04 → the shaft point on First → the same point on Ground → a 90° corner → B1
  assert.deepEqual(route.map((p) => p.floorId), ["f1", "f1", "f0", "f0", "f0"]);
  const len = cableLengthM(r.plan, r.cable);
  // 20 m plan run on First, the 4 m floor-to-floor rise, 18 + 2 m on Ground
  assert.ok(len >= 20 + 4 + 20 - 1e-9, `length ${len}`);
  assert.equal(draftLengthM(r.plan, { from: r.cable.from, to: r.cable.to, points: r.cable.points, cableId: r.cable.cableId }), len);
  // without a route between floors: flagged, never invented
  const flags = routeFlags(plan, { from: "sp4", to: "b1", points: [], mode: "direct" });
  assert.ok(flags.some((f) => /no riser, shaft or route/.test(f.text)));
  assert.ok(flags.some((f) => /not a verified installation pathway/.test(f.text)));
  // the wall on First is crossed by a straight run from SP-04 to F1
  assert.ok(routeFlags(plan, { from: "sp4", to: "f1a", points: [], mode: "direct" }).some((f) => /crosses 1 wall/.test(f.text)));
});

test("editing a drawn route keeps the cable, its ports and radio unit; length and RF follow", () => {
  let plan = floorPlan();
  plan = { ...plan, sources: plan.sources.map((s) => (s.id === "btsA" ? { ...s, floorId: "f1" } : s)) };
  plan = { ...plan, cellular: { ...plan.cellular, cables: plan.cellular.cables.filter((c) => c.id !== "k8") } };
  const made = complete(plan, startOf(plan, "btsA", "ruA-p2"), { componentId: "f3a", ...resolvePortClick(plan, "f3a", startOf(plan, "btsA", "ruA-p2")).choice }, [], { mode: "orthogonal" });
  plan = made.plan;
  const cable = made.cable;
  const ends = (p) => {
    const c = p.cellular.cables.find((x) => x.id === cable.id);
    return [c.id, c.from, c.fromUnitId, c.port, c.to, c.toPort, c.cableId].join("|");
  };
  const before = stampOf(plan);
  const len0 = cableLengthM(plan, cable);
  // move the first (horizontal) run 3 m away from the antenna: the route gets longer
  const route = cableRoute(plan, cable);
  const moved = moveRouteSegment(route, 0, { x: 0, z: route[0].z - 3 });
  const full = [route[0], ...moved, route[route.length - 1]];
  for (let i = 1; i < full.length; i++) assert.ok(Math.abs(full[i].x - full[i - 1].x) < 1e-9 || Math.abs(full[i].z - full[i - 1].z) < 1e-9);
  const edited = { ...plan, cellular: { ...plan.cellular, cables: plan.cellular.cables.map((c) => (c.id === cable.id ? { ...c, points: moved } : c)) } };
  assert.equal(ends(edited), ends(plan));
  assert.ok(cableLengthM(edited, edited.cellular.cables.find((c) => c.id === cable.id)) > len0 + 5);
  // a physical route change makes the prediction stale
  assert.equal(cellularStampMatches(before, stampOf(edited)), false);
  // reset to the orthogonal proposal; to a direct line
  const reset = resetRouteBends(edited, edited.cellular.cables.find((c) => c.id === cable.id), "orthogonal");
  assert.deepEqual(reset, routeBends("orthogonal", at(plan, "btsA"), [], at(plan, "f3a")));
  assert.deepEqual(resetRouteBends(edited, cable, "direct"), []);
  // how the route was drawn is not an RF input: changing only the mode keeps the stamp
  const relabelled = { ...plan, cellular: { ...plan.cellular, cables: plan.cellular.cables.map((c) => (c.id === cable.id ? { ...c, routeMode: "manual" } : c)) } };
  assert.equal(cellularStampMatches(before, stampOf(relabelled)), true);
  assert.ok(rfCables(plan).every((c) => !("routeMode" in c)));
});

test("Design Plan: every completed floor-plan cable appears once, one line per physical cable", () => {
  let plan = floorPlan();
  const r = complete(plan, startOf(plan, "sp4", "out1"), { componentId: "f1a", ...resolvePortClick(plan, "f1a", startOf(plan, "sp4", "out1")).choice }, []);
  plan = r.plan;
  const shown = designPlanIds(plan);
  const cables = designPlanCableIds(plan, shown);
  assert.ok(cables.has(r.cable.id));
  const layout = designPlanLayout(plan, shown, cables);
  // the combiner output carries two carriers (Airtel and VI) on ONE cable: one edge
  assert.equal(layout.edges.filter((e) => (e.cable?.id || e.id) === "k3").length, 1);
  assert.equal(layout.edges.length, cables.size);
  // the port it used is occupied for both views
  assert.equal(portChoices(plan, "sp4").find((c) => c.id === "out1").status, "occupied");
  assert.equal(portChoices(plan, "f1a").find((c) => c.id === "ant").status, "occupied");
});

test("undo and redo of a completed cable are one step each", () => {
  const plan = floorPlan();
  const r = complete(plan, startOf(plan, "sp4", "out1"), { componentId: "f1a", ...resolvePortClick(plan, "f1a", startOf(plan, "sp4", "out1")).choice }, []);
  const h = createHistory();
  recordEdit(h, plan, { now: 1000 });
  const undone = stepHistory(h, "past", r.plan);
  assert.equal(undone, plan);
  assert.equal(stepHistory(h, "future", undone), r.plan);
});

test("legacy cables (no ports, no routing mode) still draw, choose ports and keep their RF", () => {
  const plan = migratePlan(legacyPlan()).plan;
  const stamp = cellularStamp(plan, dasDesignInput(plan, plan.cellular.carriers[0].id, null));
  for (const c of plan.cellular.cables) {
    assert.equal(c.routeMode, undefined);
    assert.equal(routingMode(c.routeMode), "manual");
    assert.ok(cableRoute(plan, c).length >= 2);
  }
  // their ports are resolved and shown occupied; the plan is unchanged by asking
  const before = JSON.stringify(plan);
  for (const s of plan.sources.filter((x) => x.kind === "das" || x.kind === "cellular")) portChoices(plan, s.id, null);
  assert.equal(JSON.stringify(plan), before);
  assert.equal(cellularStamp(plan, dasDesignInput(plan, plan.cellular.carriers[0].id, null)), stamp);
});

test("connectors are laid out as drawn and snapped in screen space", () => {
  const plan = floorPlan();
  const item = plan.sources.find((s) => s.id === "sp4");
  const choices = portChoices(plan, "sp4", startOf(plan, "f1a", "ant"));
  const small = connectorLayout(item, choices, { apR: 0.5, endSize: 0.25 });
  assert.equal(small.bar, null);
  assert.equal(small.spots.length, 5);
  assert.ok(small.spots.filter((s) => s.side === "left").every((s) => s.choice.dir === "in"));
  const bar = connectorLayout(item, choices, { apR: 0.5, endSize: 0.4, k: 1.5, bar: true });
  assert.ok(bar.bar);
  assert.deepEqual(bar.spots.map((s) => s.side).sort(), ["above", "above", "below", "below", "left"]);
  // a coupler's through output at the right end, its tap below
  const cp = connectorLayout(plan.sources.find((s) => s.id === "cp"), portChoices(plan, "cp"), { apR: 0.5, endSize: 0.4, bar: true });
  assert.equal(cp.spots.find((s) => s.choice.id === "through").side, "right");
  assert.equal(cp.spots.find((s) => s.choice.id === "tap").side, "below");
  // snapping: compatible ports only, within the tolerance (pixels x metres per pixel)
  const spots = bar.spots.map((s) => ({ ...s, componentId: "sp4" }));
  const target = spots.find((s) => s.choice.id === "out2");
  const near = { x: target.x + 0.1, z: target.z };
  assert.equal(nearestPort(spots, near, 18 * 0.02).choice.id, "out2");
  assert.equal(nearestPort(spots, near, 0.05), null); // zoomed in: 18 px is less than 10 cm
  const inSpot = spots.find((s) => s.choice.id === "in");
  assert.equal(nearestPort(spots, inSpot, 1), null); // incompatible: never snapped to
});

test("footer Cursor and the ribbon Select show the same tool; the Design Plan has its own Cursor", async () => {
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  const Footer = (await import("../src/components/planner/WorkspaceFooter.jsx")).default;
  const { CURSOR_TITLE } = await import("../src/components/planner/WorkspaceFooter.jsx");
  const Ribbon = (await import("../src/components/planner/Ribbon.jsx")).default;
  assert.equal(CURSOR_TITLE, "Select / Cursor — exit drawing mode (V)");
  const footer = (tool) =>
    renderToString(React.createElement(Footer, { tool, onCursor() {}, zoom: 1, onZoom() {}, rooms: 0, area: 0, sources: 0, saveState: "Saved", view: "2d", onViewChange() {} }));
  const ribbonSelectOn = (tool) => {
    const html = renderToString(React.createElement(Ribbon, { workspace: "cellular", tool, setTool() {}, overlays: [], hiddenLayers: [], legendSections: {}, openPanel() {} }));
    const button = html.match(/<button[^>]*title="Select \/ Cursor[^"]*"[^>]*>/)[0];
    return /aria-pressed="true"/.test(button);
  };
  for (const tool of ["select", "dascable", "wall", "polygon", "boundary", "splitter", "cellular", "measure"]) {
    const html = footer(tool);
    const cursor = html.match(/<button[^>]*aria-label="Select \/ Cursor"[^>]*>/)[0];
    assert.match(cursor, new RegExp(`aria-pressed="${tool === "select"}"`));
    assert.ok(html.includes(CURSOR_TITLE));
    assert.equal(ribbonSelectOn(tool), tool === "select", tool);
  }
  // the footer stays one line: the Cursor is a small text button among the others
  assert.ok(footer("select").indexOf('aria-label="Select / Cursor"') < footer("select").indexOf('aria-label="Plan view"'));
  // the Design Plan toolbar: Cursor pressed unless Connect is on
  const DasSchematic = (await import("../src/components/planner/DasSchematic.jsx")).default;
  const plan = floorPlan();
  const html = renderToString(React.createElement(DasSchematic, { plan, mutate() {}, uid: () => "x", carrier: c18, budget: null, onOpenFloor() {}, setMessage() {} }));
  assert.match(html.match(/<button[^>]*aria-label="Select \/ Cursor"[^>]*>/)[0], /aria-pressed="true"/);
});

test("a cable carrying several carriers is still one physical cable", () => {
  let plan = floorPlan();
  plan = connect(plan, ep("sp4", "out4"), ep("f3a", "ant"), "extra");
  const k3 = plan.cellular.cables.filter((c) => c.from === "com" && c.to === "r0");
  assert.equal(k3.length, 1);
});
