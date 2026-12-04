// Drawing a DAS cable on the floor plan: which port a click means, the cable
// being drawn (its draft), the route a routing mode proposes, what the preview
// shows, and the edits of a drawn route. Pure functions: the floor plan
// (Plan2D), the 3D view and the tests share them.
//
// The cable itself is the canonical record of physicalPorts.js
// (buildConnection / withCable): nothing here creates another cable model.
// A draft is never saved; only a completed cable is.
//
// Draft: { start: { id, port, dir: "in" | "out", radioUnitId, floorId } | null,
//          points: [{ floorId, x, z }]  confirmed bends, in drawing order,
//          pick: componentId | null     equipment whose port is being chosen,
//          last: { id, port } | null    the end of the cable just completed (auto-advance) }

import { componentPorts, connectionCheck, findPort, usesRadioUnitPorts } from "./physicalPorts.js";
import { cableLengthM, cableRoute3D, sourceById } from "./das.js";
import { cableRouteReview } from "./floorReassignment.js";

export const ROUTING_MODES = [
  ["direct", "Direct", "A straight cable between the two ports"],
  ["orthogonal", "Orthogonal", "Horizontal and vertical runs with 90° bends (a suggestion: adjust it after)"],
  ["manual", "Manual", "Click every bend of the route yourself"],
];
export const ROUTING_MODE_IDS = ROUTING_MODES.map(([id]) => id);
export const routingMode = (mode) => (ROUTING_MODE_IDS.includes(mode) ? mode : "manual");

/** Screen pixels within which the pointer is pulled onto a compatible port. */
export const PORT_SNAP_PX = 18;

export const EMPTY_DRAFT = Object.freeze({ start: null, points: [], pick: null, last: null });

const isIn = (p) => p.direction === "in" || p.direction === "bidirectional";
const isOut = (p) => p.direction === "out" || p.direction === "bidirectional";
const portLabel = (p) => [p.unitName, p.name].filter(Boolean).join(" ");

// ---------------------------------------------------------------- the draft

/**
 * The cable being drawn, changed by one action:
 *   start  { end }       the first port (clears bends and a pending pick)
 *   pick   { id }        a component whose port must be chosen; unpick
 *   bend   { point }     a confirmed bend; undoBend removes the last one
 *   complete { last }    the cable was saved: an empty draft, ready for the next
 *   cancel               an empty draft (also when the tool changes)
 */
export function cableDraftReducer(state, action) {
  switch (action.type) {
    case "start":
      return { start: action.end, points: [], pick: null, last: state.last };
    case "pick":
      return { ...state, pick: action.id };
    case "unpick":
      return state.pick ? { ...state, pick: null } : state;
    case "bend":
      return state.start ? { ...state, points: [...state.points, ...[].concat(action.point)] } : state;
    case "undoBend":
      return state.points.length ? { ...state, points: state.points.slice(0, -1) } : state;
    case "complete":
      return { ...EMPTY_DRAFT, last: action.last || null };
    case "cancel":
      return state.start || state.pick || state.points.length || state.last ? EMPTY_DRAFT : state;
    default:
      return state;
  }
}

/** True while something unfinished is on screen (a start port, a bend or a pending port pick). */
export const draftActive = (draft) => Boolean(draft?.start || draft?.pick || draft?.points?.length);

// ---------------------------------------------------------------- ports

/**
 * Every port of a component, with what a click on it would do given the draft's
 * start port:
 *   status  "start"        the port the cable starts at
 *           "compatible"   free, enabled, and (with a start) a valid connection
 *           "occupied"     a cable already uses it
 *           "disabled"     the port or its radio unit is switched off
 *           "incompatible" valid on its own but not for this cable (reason says why)
 *   reason  readable text for the hover and the picker; warnings: engineering notes
 * Validation is physicalPorts.connectionCheck: nothing is bypassed.
 */
export function portChoices(plan, componentId, start = null) {
  const item = sourceById(plan, componentId);
  if (!item) return [];
  const ports = componentPorts(plan, item);
  return ports.map((p) => {
    const base = { port: p, id: p.id, label: portLabel(p), dir: p.direction === "in" ? "in" : "out", radioUnitId: p.radioUnitId || null, warnings: [] };
    if (start && start.id === item.id && start.port === p.id) return { ...base, status: "start", reason: "The cable starts here" };
    if (!p.enabled) return { ...base, status: "disabled", reason: p.unitEnabled === false ? "Its radio unit is switched off" : "Disabled" };
    if (p.cableIds.length >= p.maxCables)
      return { ...base, status: "occupied", reason: p.connected ? `Used: ${p.direction === "in" ? "from" : "to"} ${p.connected.componentName}${p.connected.portName ? ` ${p.connected.portName}` : ""}` : "Used by another cable" };
    if (!start) {
      if (usesRadioUnitPorts(item) && !p.radioUnitId)
        return { ...base, status: "incompatible", reason: "Use a radio unit port: this BTS records radio units" };
      return { ...base, status: "compatible", reason: isOut(p) ? "Free output" : "Free input" };
    }
    if (start.id === item.id) return { ...base, status: "incompatible", reason: "Choose a port on another part or antenna" };
    const out = start.dir === "out";
    if (out ? !isIn(p) : !isOut(p))
      return { ...base, status: "incompatible", reason: out ? "Both are outputs: an output joins an input" : "Both are inputs: an input is fed from an output" };
    const startEnd = { componentId: start.id, portId: start.port, radioUnitId: start.radioUnitId || null };
    const here = { componentId: item.id, portId: p.id, radioUnitId: p.radioUnitId || null };
    const check = connectionCheck(plan, out ? startEnd : here, out ? here : startEnd);
    if (check.errors.length) return { ...base, status: "incompatible", reason: check.errors[0] };
    return { ...base, status: "compatible", reason: out ? "Free input" : "Free output", warnings: check.warnings };
  });
}

/**
 * What a click on a component means:
 *   { kind: "port", choice }     exactly one compatible port: it is used directly
 *   { kind: "pick", choices }    several: the port picker opens (never guessed)
 *   { kind: "none", reason }     no compatible port
 */
export function resolvePortClick(plan, componentId, start = null) {
  const choices = portChoices(plan, componentId, start);
  const ok = choices.filter((c) => c.status === "compatible");
  if (ok.length === 1) return { kind: "port", choice: ok[0], choices };
  if (ok.length > 1) return { kind: "pick", choices };
  const item = sourceById(plan, componentId);
  const name = item?.name || "That part";
  if (!choices.length) return { kind: "none", reason: `${name} has no RF ports.`, choices };
  if (start && start.id === componentId) return { kind: "none", reason: "Choose a port on another part or antenna.", choices };
  const why = choices.find((c) => c.status === "incompatible")?.reason || choices.find((c) => c.status === "occupied")?.reason;
  const wanted = !start ? "port" : start.dir === "out" ? "input" : "output";
  return { kind: "none", reason: `${name} has no free compatible ${wanted}${why ? ` (${why.replace(/\.$/, "")})` : ""}.`, choices };
}

/**
 * The connection the draft would make with a chosen port, oriented output →
 * input whichever end was clicked first: { from, to, reversed } or { problem }.
 */
export function orientedEnds(start, choice) {
  if (!start || !choice) return { problem: "Choose both ends." };
  if (start.id === choice.componentId) return { problem: "Choose an end on another antenna or part." };
  if (start.dir === choice.dir) return { problem: choice.dir === "out" ? "Both ends are outputs: an output joins an input (In or Ant)." : "Both ends are inputs: an input (In or Ant) is fed from an output (Out, Through, Tap)." };
  const a = { componentId: start.id, portId: start.port, radioUnitId: start.radioUnitId || null };
  const b = { componentId: choice.componentId, portId: choice.port, radioUnitId: choice.radioUnitId || null };
  return start.dir === "out" ? { from: a, to: b, reversed: false } : { from: b, to: a, reversed: true };
}

/**
 * The next free output of a splitter (or coupler, combiner) after the one just
 * used, to offer as the start of the next cable: { componentId, port, name } or null.
 * Only a suggestion: nothing is connected until the user clicks.
 */
export function nextOutputSuggestion(plan, last) {
  if (!last) return null;
  const item = sourceById(plan, last.id);
  if (!item || item.kind !== "das" || !["splitter", "coupler", "combiner"].includes(item.dasType)) return null;
  const outs = componentPorts(plan, item).filter((p) => isOut(p) && p.enabled);
  const at = outs.findIndex((p) => p.id === last.port);
  const order = [...outs.slice(at + 1), ...outs.slice(0, Math.max(0, at))];
  const next = order.find((p) => p.cableIds.length < p.maxCables);
  return next ? { componentId: item.id, port: next.id, radioUnitId: next.radioUnitId || null, portName: portLabel(next), name: `${item.name} ${portLabel(next)}` } : null;
}

// ---------------------------------------------------------------- routes

const same = (a, b) => Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.z - b.z) < 1e-9;

/**
 * The corner between two points for an orthogonal run: horizontal first goes
 * along x then z. Returns [] when they are already in line.
 */
export function orthogonalElbow(a, b, first = "horizontal") {
  if (Math.abs(a.x - b.x) < 1e-9 || Math.abs(a.z - b.z) < 1e-9) return [];
  return [first === "vertical" ? { x: a.x, z: b.z } : { x: b.x, z: a.z }];
}

/**
 * The bends a routing mode saves for a cable from `start` to `end` (both
 * { floorId, x, z }) through the confirmed bends `points`:
 *   direct      none on the same floor (only bends on other floors are kept: the
 *               route between floors stays the user's)
 *   orthogonal  every same-floor leg becomes horizontal and vertical runs
 *   manual      the clicked bends as they are
 */
export function routeBends(mode, start, points, end, { first = "horizontal" } = {}) {
  const m = routingMode(mode);
  const pts = (points || []).map((p) => ({ floorId: p.floorId, x: +p.x, z: +p.z }));
  if (m === "manual") return pts;
  if (m === "direct") return start && end && start.floorId === end.floorId ? pts.filter((p) => p.floorId !== start.floorId) : pts;
  const chain = [start, ...pts, end].filter(Boolean);
  const out = [];
  for (let i = 1; i < chain.length; i++) {
    const a = chain[i - 1];
    const b = chain[i];
    if (a.floorId === b.floorId) for (const e of orthogonalElbow(a, b, first)) out.push({ floorId: a.floorId, ...e });
    if (i < chain.length - 1) out.push(b);
  }
  // drop a bend that sits on its neighbour (no zero-length runs)
  return out.filter((p, i) => !(i > 0 && same(p, out[i - 1]) && p.floorId === out[i - 1].floorId));
}

/**
 * The live preview on one floor: the polyline from the start (its connector if
 * known) through the confirmed bends to the cursor or the snapped port, with the
 * routing mode applied to the last leg. Points on other floors are left out.
 */
export function previewPath({ mode, first = "horizontal", start, points = [], cursor, floorId }) {
  const chain = [start, ...points].filter((p) => p && p.floorId === floorId).map((p) => ({ x: +p.x, z: +p.z }));
  if (!cursor) return chain;
  const last = chain[chain.length - 1];
  const elbow = last && routingMode(mode) === "orthogonal" ? orthogonalElbow(last, cursor, first) : [];
  return [...chain, ...elbow, { x: cursor.x, z: cursor.z }];
}

/**
 * The bends one click on the plan adds to the draft: manual, the point;
 * orthogonal, the corner from the previous point and the point; direct, none
 * on the start's floor (a direct cable is a straight line between its ports).
 */
export function clickBends(mode, last, point, { first = "horizontal", startFloorId = null } = {}) {
  const m = routingMode(mode);
  if (m === "direct" && point.floorId === startFloorId) return [];
  if (m === "orthogonal" && last && last.floorId === point.floorId)
    return [...orthogonalElbow(last, point, first).map((e) => ({ floorId: point.floorId, ...e })), point];
  return [point];
}

/** Shift held: the point on the horizontal or vertical line through `from` (or a 45° diagonal). */
export function constrainPoint(from, p) {
  if (!from) return p;
  const dx = p.x - from.x;
  const dz = p.z - from.z;
  const ang = Math.atan2(dz, dx);
  const step = Math.PI / 4;
  const snapped = Math.round(ang / step) * step;
  const len = Math.hypot(dx, dz) * Math.cos(ang - snapped);
  const q = { x: from.x + len * Math.cos(snapped), z: from.z + len * Math.sin(snapped) };
  return { x: Math.abs(q.x - from.x) < 1e-9 ? from.x : q.x, z: Math.abs(q.z - from.z) < 1e-9 ? from.z : q.z };
}

const floorElevation = (plan, id) => Number(plan.floors?.find((f) => f.id === id)?.elevation) || 0;

/**
 * Length of the draft so far. With a destination component this is the length
 * the saved cable will have (cableLengthM on the provisional cable); towards a
 * free cursor it is the plan length plus the floor-to-floor rise.
 */
export function draftLengthM(plan, { from, to, points = [], cursor = null, floorId = null, cableId = null, extraM = 0 }) {
  if (from && to) return cableLengthM(plan, { id: "__draft", from, to, points, cableId: cableId || "1/2", extraM });
  const a = sourceById(plan, from);
  if (!a) return null;
  const chain = [{ floorId: a.floorId, x: +a.x, z: +a.z }, ...points, ...(cursor ? [{ floorId, ...cursor }] : [])];
  let m = 0;
  for (let i = 1; i < chain.length; i++) {
    const p = chain[i - 1];
    const q = chain[i];
    m += Math.hypot(q.x - p.x, q.z - p.z) + Math.abs(floorElevation(plan, q.floorId) - floorElevation(plan, p.floorId));
  }
  return m + (Number(extraM) || 0);
}

// segments a-b and c-d cross (touching ends excluded)
function crosses(a, b, c, d) {
  const o = (p, q, r) => (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
  const d1 = o(c, d, a);
  const d2 = o(c, d, b);
  const d3 = o(a, b, c);
  const d4 = o(a, b, d);
  return ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9));
}

/**
 * What a person must check about a route (drawn or proposed): [{ level, text }].
 * A proposed (orthogonal or direct) geometry is never a verified installation
 * pathway: wall crossings, floor changes without a riser and estimated
 * heights are flagged, nothing is rerouted.
 */
export function routeFlags(plan, { from, to, points = [], mode = "manual" }) {
  const a = sourceById(plan, from);
  const b = sourceById(plan, to);
  if (!a || !b) return [];
  const flags = [];
  const route = [{ floorId: a.floorId, x: +a.x, z: +a.z }, ...points.map((p) => ({ floorId: p.floorId ?? a.floorId, x: +p.x, z: +p.z })), { floorId: b.floorId, x: +b.x, z: +b.z }];
  let walls = 0;
  for (let i = 1; i < route.length; i++) {
    const p = route[i - 1];
    const q = route[i];
    if (p.floorId !== q.floorId) continue;
    for (const w of plan.interiorWalls || [])
      if (w.floorId === p.floorId && crosses(p, q, { x: +w.x1, z: +w.z1 }, { x: +w.x2, z: +w.z2 })) walls++;
  }
  if (walls) flags.push({ level: "warning", text: `The route crosses ${walls} wall${walls === 1 ? "" : "s"}: confirm the penetration${walls === 1 ? "" : "s"} on site` });
  for (const text of cableRouteReview(plan, { from, to, points })) flags.push({ level: "warning", text: `The route ${text.replace(/^it /, "")}` });
  const issues = cableRoute3D(plan, { id: "__draft", from, to, points }).issues || [];
  for (const text of issues) flags.push({ level: "info", text });
  if (mode !== "manual" && (walls || a.floorId !== b.floorId))
    flags.push({ level: "info", text: `${mode === "orthogonal" ? "Orthogonal" : "Direct"} geometry is a suggestion, not a verified installation pathway` });
  return flags;
}

// ---------------------------------------------------------------- editing a drawn route

/**
 * Move one straight run of a route sideways (an orthogonal cable's segment):
 * a horizontal run moves up or down, a vertical one left or right. A run that
 * starts or ends at the equipment gets a new bend there, so the cable still
 * reaches its port. route: [start, ...bends, end] (each { floorId, x, z });
 * index: the run from route[index] to route[index + 1]. Returns the new bends.
 */
export function moveRouteSegment(route, index, at) {
  const a = route[index];
  const b = route[index + 1];
  const bends = route.slice(1, -1).map((p) => ({ ...p }));
  if (!a || !b || a.floorId !== b.floorId) return bends;
  const horizontal = Math.abs(a.z - b.z) <= Math.abs(a.x - b.x);
  const shift = (p) => (horizontal ? { ...p, z: at.z } : { ...p, x: at.x });
  const first = index === 0;
  const last = index + 1 === route.length - 1;
  const out = [];
  route.forEach((p, i) => {
    if (i === 0 || i === route.length - 1) return;
    out.push(i === index || i === index + 1 ? shift(p) : { ...p });
  });
  // keep the ends on their equipment: a new bend beside each moved end
  if (first) out.unshift(shift({ ...a }));
  if (last) out.push(shift({ ...b }));
  return out;
}

/** The bends of a route reset to what its routing mode proposes between the two ends. */
export function resetRouteBends(plan, cable, mode, first = "horizontal") {
  const a = sourceById(plan, cable.from);
  const b = sourceById(plan, cable.to);
  if (!a || !b) return cable.points || [];
  // bends on other floors are the route between floors: they stay
  const startPt = { floorId: a.floorId, x: +a.x, z: +a.z };
  const endPt = { floorId: b.floorId, x: +b.x, z: +b.z };
  const keep = (cable.points || []).filter((p) => (p.floorId ?? a.floorId) !== a.floorId && (p.floorId ?? a.floorId) !== b.floorId);
  return routeBends(routingMode(mode) === "manual" ? "direct" : mode, startPt, keep, endPt, { first });
}

/** Where a connector of a port sits for the preview: the drawn spot, else the component's point. */
export function connectorAnchor(plan, componentId, portId, spots) {
  const spot = spots?.[`${componentId}\u0000${portId}`];
  if (spot) return { x: spot.x, z: spot.z };
  const item = sourceById(plan, componentId);
  const off = findPort(plan, componentId, portId)?.position;
  return item ? { x: +item.x + (Number(off?.dx) || 0), z: +item.z + (Number(off?.dz) || 0) } : null;
}
