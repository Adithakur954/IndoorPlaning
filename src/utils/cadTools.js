// CAD editing tools on walls: offset, mirror, extend, trim, align and curved
// (arc) walls. Each tool is one topology transaction through the engine in
// geometryTopology.js (crossings split, rooms found / split / merged, openings
// kept), so undo restores walls, rooms and openings together.
//
// Every function returns { plan, error?, warnings: [], ids: [] } and never
// changes the plan when it returns an error.

import {
  MIN_WALL_LENGTH,
  TOPOLOGY_TOLERANCE,
  addWalls,
  applyTopology,
  deleteWalls,
  moveWallEnds,
} from "./geometryTopology.js";
import { snapTargets } from "./cadSnap.js";

const num = (v) => Number(v) || 0;
const ends = (w) => ({
  a: { x: num(w.x1), z: num(w.z1) },
  b: { x: num(w.x2), z: num(w.z2) },
});
const lengthOf = (w) => Math.hypot(num(w.x2) - num(w.x1), num(w.z2) - num(w.z1));
const fail = (plan, error) => ({ plan, error, warnings: [], ids: [] });
// a copy of a wall's engineering properties (never its id or openings)
const properties = (w) => {
  const { id: _id, x1: _x1, z1: _z1, x2: _x2, z2: _z2, curve: _c, ...rest } = w;
  return rest;
};

/** The wall nearest to p on a floor within `tolerance` metres, or null. */
export function wallAt(plan, floorId, p, tolerance = 0.3) {
  let best = null;
  for (const w of plan.interiorWalls || []) {
    if (w.floorId !== floorId) continue;
    const { a, b } = ends(w);
    const dx = b.x - a.x,
      dz = b.z - a.z,
      len2 = dx * dx + dz * dz;
    if (!len2) continue;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2));
    const d = Math.hypot(a.x + dx * t - p.x, a.z + dz * t - p.z);
    if (d <= tolerance && (!best || d < best.d)) best = { wall: w, d, t };
  }
  return best;
}

// ---- offset -------------------------------------------------------------------

/**
 * Parallel copies of walls at `distance` metres (positive: to the left of each
 * wall's direction; or towards `toward` when given), same material, height and
 * thickness.
 */
export function offsetWalls(plan, ids, distance, makeId, { toward = null } = {}) {
  const d = Number(distance);
  if (!Number.isFinite(d) || Math.abs(d) < MIN_WALL_LENGTH)
    return fail(plan, "Give an offset distance of at least 1.5 cm.");
  const source = (plan.interiorWalls || []).filter((w) => ids.includes(w.id));
  if (!source.length) return fail(plan, "Select a wall to offset.");
  const copies = source.map((w) => {
    const { a, b } = ends(w);
    const len = lengthOf(w) || 1;
    const n = { x: -(b.z - a.z) / len, z: (b.x - a.x) / len };
    let side = Math.sign(d);
    if (toward) {
      const s = (toward.x - a.x) * n.x + (toward.z - a.z) * n.z;
      side = s >= 0 ? 1 : -1;
    }
    const o = Math.abs(d) * side;
    return {
      ...properties(w),
      id: makeId(),
      name: w.name ? `${w.name} (offset)` : undefined,
      x1: a.x + n.x * o,
      z1: a.z + n.z * o,
      x2: b.x + n.x * o,
      z2: b.z + n.z * o,
    };
  });
  const result = addWalls(plan, copies, makeId);
  if (!result.added) return fail(plan, result.error);
  return { plan: result.plan, warnings: result.warnings || [], ids: result.wallIds };
}

// ---- mirror -----------------------------------------------------------------------

const reflect = (p, axis) => {
  const dx = axis.b.x - axis.a.x,
    dz = axis.b.z - axis.a.z,
    len2 = dx * dx + dz * dz;
  const t = ((p.x - axis.a.x) * dx + (p.z - axis.a.z) * dz) / len2;
  const fx = axis.a.x + dx * t,
    fz = axis.a.z + dz * t;
  return { x: 2 * fx - p.x, z: 2 * fz - p.z };
};

/**
 * Mirror walls about the line axis.a -> axis.b. copy: true adds mirrored copies
 * (with copies of their doors and windows); false moves the walls themselves
 * (openings stay on their walls).
 */
export function mirrorWalls(plan, ids, axis, makeId, { copy = true } = {}) {
  if (!axis?.a || !axis?.b || Math.hypot(axis.b.x - axis.a.x, axis.b.z - axis.a.z) < 1e-6)
    return fail(plan, "Pick two different points for the mirror line.");
  const source = (plan.interiorWalls || []).filter((w) => ids.includes(w.id));
  if (!source.length) return fail(plan, "Select the walls to mirror.");
  const floorId = source[0].floorId;
  if (source.some((w) => w.floorId !== floorId))
    return fail(plan, "Mirror walls of one floor at a time.");
  const mirrored = (w, id) => {
    const { a, b } = ends(w);
    // a reflection reverses the turn sense: swap the ends so a wall's left
    // side stays its left side (its openings keep their offset from end 1)
    const p = reflect(b, axis),
      q = reflect(a, axis);
    return { ...w, id, x1: p.x, z1: p.z, x2: q.x, z2: q.z };
  };
  // an opening measured from end 1 lands at length - offset - width once the ends swap
  const flipOpening = (o, wall, id) => ({
    ...o,
    wallId: id,
    offset: Math.max(0, lengthOf(wall) - num(o.offset) - num(o.width)),
  });
  if (copy) {
    const idMap = new Map(source.map((w) => [w.id, makeId()]));
    const walls = source.map((w) => ({ ...mirrored(w, idMap.get(w.id)), name: w.name ? `${w.name} (mirror)` : w.name }));
    const byId = new Map(source.map((w) => [w.id, w]));
    const copyOpenings = (list) =>
      list
        .filter((o) => idMap.has(o.wallId))
        .map((o) => ({ ...flipOpening(o, byId.get(o.wallId), idMap.get(o.wallId)), id: makeId() }));
    const withOpenings = {
      ...plan,
      doors: [...(plan.doors || []), ...copyOpenings(plan.doors || [])],
      windows: [...(plan.windows || []), ...copyOpenings(plan.windows || [])],
    };
    const result = addWalls(withOpenings, walls, makeId);
    if (!result.added) return fail(plan, result.error);
    return { plan: result.plan, warnings: result.warnings || [], ids: result.wallIds };
  }
  const moving = new Map(source.map((w) => [w.id, w]));
  const next = {
    ...plan,
    interiorWalls: plan.interiorWalls.map((w) => (moving.has(w.id) ? mirrored(w, w.id) : w)),
    doors: (plan.doors || []).map((o) => (moving.has(o.wallId) ? flipOpening(o, moving.get(o.wallId), o.wallId) : o)),
    windows: (plan.windows || []).map((o) => (moving.has(o.wallId) ? flipOpening(o, moving.get(o.wallId), o.wallId) : o)),
  };
  const result = applyTopology(next, floorId, { makeId, changedIds: [...moving.keys()] });
  return { plan: result.plan, warnings: result.warnings, ids: [...moving.keys()] };
}

// ---- extend -------------------------------------------------------------------------

/**
 * Extend one end of a wall along its own line to the first wall, room side or
 * boundary it meets. `end`: "start" | "end", or a point (the nearer end).
 */
export function extendWall(plan, wallId, end, makeId, { maxDistance = 100 } = {}) {
  const w = (plan.interiorWalls || []).find((x) => x.id === wallId);
  if (!w) return fail(plan, "Select a wall to extend.");
  const { a, b } = ends(w);
  const len = lengthOf(w);
  const atEnd =
    end === "start" || end === "end"
      ? end
      : Math.hypot(end.x - a.x, end.z - a.z) < Math.hypot(end.x - b.x, end.z - b.z)
        ? "start"
        : "end";
  const from = atEnd === "end" ? b : a;
  const dir =
    atEnd === "end"
      ? { x: (b.x - a.x) / len, z: (b.z - a.z) / len }
      : { x: (a.x - b.x) / len, z: (a.z - b.z) / len };
  let best = null;
  for (const s of snapTargets(plan, w.floorId).segments) {
    if (s.id === w.id) continue;
    const sx = s.b.x - s.a.x,
      sz = s.b.z - s.a.z;
    const den = dir.x * sz - dir.z * sx;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((s.a.x - from.x) * sz - (s.a.z - from.z) * sx) / den,
      u = ((s.a.x - from.x) * dir.z - (s.a.z - from.z) * dir.x) / den;
    if (t <= TOPOLOGY_TOLERANCE || t > maxDistance || u < -1e-9 || u > 1 + 1e-9) continue;
    if (!best || t < best) best = t;
  }
  if (best == null)
    return fail(plan, "Nothing to extend to: no wall, room side or boundary lies ahead of that end.");
  const to = { x: from.x + dir.x * best, z: from.z + dir.z * best };
  return { ...extendWallToPoint(plan, w, atEnd, to, makeId), ids: [wallId], length: best };
}

/** Extend a straight wall to a known point on the same line. */
export function extendWallToPoint(plan, wall, atEnd, to, makeId) {
  const { a, b } = ends(wall);
  const extra = Math.hypot(to.x - (atEnd === "start" ? a.x : b.x), to.z - (atEnd === "start" ? a.z : b.z));
  const wallId = wall.id;
  const next = {
    ...plan,
    interiorWalls: plan.interiorWalls.map((x) =>
      x.id !== wallId
        ? x
        : atEnd === "end"
          ? { ...x, x2: to.x, z2: to.z }
          : { ...x, x1: to.x, z1: to.z },
    ),
    // an opening measured from end 1 stays in place when end 1 moves back
    ...(atEnd === "start"
      ? {
          doors: (plan.doors || []).map((o) => (o.wallId === wallId ? { ...o, offset: num(o.offset) + extra } : o)),
          windows: (plan.windows || []).map((o) => (o.wallId === wallId ? { ...o, offset: num(o.offset) + extra } : o)),
        }
      : {}),
  };
  const result = applyTopology(next, wall.floorId, { makeId, changedIds: [wallId] });
  return { plan: result.plan, warnings: result.warnings, ids: result.splits[wallId] || [wallId], length: extra };
}

// ---- trim ---------------------------------------------------------------------------------

/**
 * Trim a wall: remove the stretch between the crossings (with other walls,
 * room sides or the boundary) around the picked point. A wall that crosses
 * nothing cannot be trimmed (delete it instead). A door or window in the
 * stretch stops the trim, so nothing is removed silently.
 */
export function trimWall(plan, wallId, pick, makeId) {
  const w = (plan.interiorWalls || []).find((x) => x.id === wallId);
  if (!w) return fail(plan, "Pick the part of a wall to trim.");
  const { a, b } = ends(w);
  const len = lengthOf(w);
  const ux = (b.x - a.x) / len,
    uz = (b.z - a.z) / len;
  const cuts = [];
  for (const s of snapTargets(plan, w.floorId).segments) {
    if (s.id === w.id) continue;
    const sx = s.b.x - s.a.x,
      sz = s.b.z - s.a.z;
    const den = ux * sz - uz * sx;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((s.a.x - a.x) * sz - (s.a.z - a.z) * sx) / den,
      u = ((s.a.x - a.x) * uz - (s.a.z - a.z) * ux) / den;
    if (u < -1e-9 || u > 1 + 1e-9) continue;
    if (t > TOPOLOGY_TOLERANCE && t < len - TOPOLOGY_TOLERANCE) cuts.push(t);
  }
  if (!cuts.length) {
    // a wall already split at its crossings: the stretch is the whole piece,
    // trimmed when at least one end meets something (else: delete it instead)
    const touches = (p) =>
      snapTargets(plan, w.floorId).segments.some((s) => {
        if (s.id === w.id) return false;
        const dx = s.b.x - s.a.x,
          dz = s.b.z - s.a.z,
          l2 = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((p.x - s.a.x) * dx + (p.z - s.a.z) * dz) / l2));
        return Math.hypot(s.a.x + dx * t - p.x, s.a.z + dz * t - p.z) <= TOPOLOGY_TOLERANCE;
      });
    if (!touches(a) && !touches(b))
      return fail(plan, "This wall crosses nothing to trim back to. Delete it instead.");
    const hosted = [...(plan.doors || []), ...(plan.windows || [])].filter((o) => o.wallId === wallId);
    if (hosted.length)
      return fail(plan, `A door or window (${hosted.map((o) => o.id).join(", ")}) is in that stretch. Move or delete it first.`);
    const result = deleteWalls(plan, [wallId], makeId);
    return { plan: result.plan, warnings: result.warnings || [], ids: [], removedLength: len };
  }
  const at = (pick.x - a.x) * ux + (pick.z - a.z) * uz;
  const stops = [0, ...cuts.sort((p, q) => p - q), len];
  let k = 0;
  while (k + 1 < stops.length - 1 && at > stops[k + 1]) k++;
  const lo = stops[k],
    hi = stops[k + 1];
  const inStretch = [...(plan.doors || []), ...(plan.windows || [])].filter(
    (o) => o.wallId === wallId && num(o.offset) < hi - 1e-6 && num(o.offset) + num(o.width) > lo + 1e-6,
  );
  if (inStretch.length)
    return fail(plan, `A door or window (${inStretch.map((o) => o.id).join(", ")}) is in that stretch. Move or delete it first.`);
  const pieces = [];
  if (lo >= MIN_WALL_LENGTH) pieces.push({ from: 0, to: lo });
  if (len - hi >= MIN_WALL_LENGTH) pieces.push({ from: hi, to: len });
  const ids = pieces.map((_, i) => (i === 0 ? wallId : makeId()));
  const walls = pieces.map((p, i) => ({
    ...w,
    id: ids[i],
    x1: a.x + ux * p.from,
    z1: a.z + uz * p.from,
    x2: a.x + ux * p.to,
    z2: a.z + uz * p.to,
  }));
  const moveOpening = (o) => {
    if (o.wallId !== wallId) return o;
    const i = pieces.findIndex((p) => num(o.offset) >= p.from - 1e-6 && num(o.offset) + num(o.width) <= p.to + 1e-6);
    return i < 0 ? o : { ...o, wallId: ids[i], offset: num(o.offset) - pieces[i].from };
  };
  const next = {
    ...plan,
    interiorWalls: plan.interiorWalls.flatMap((x) => (x.id === wallId ? walls : [x])),
    doors: (plan.doors || []).map(moveOpening),
    windows: (plan.windows || []).map(moveOpening),
  };
  // the freed ends may let rooms merge; nothing else joins up (the cut is deliberate)
  const result = applyTopology(next, w.floorId, { makeId, changedIds: ids });
  return { plan: result.plan, warnings: result.warnings, ids, removedLength: hi - lo };
}

// ---- align -----------------------------------------------------------------------------------

/**
 * Align walls to a reference wall: each wall turns about its middle to run
 * parallel to the reference; with `collinear`, a wall already parallel also
 * moves onto the reference's line. Joined walls follow the moved ends (the
 * junctions move with them).
 */
export function alignWalls(plan, ids, referenceId, makeId, { collinear = true } = {}) {
  const ref = (plan.interiorWalls || []).find((w) => w.id === referenceId);
  if (!ref) return fail(plan, "Pick the reference wall first.");
  const { a: ra, b: rb } = ends(ref);
  const rl = lengthOf(ref);
  const ru = { x: (rb.x - ra.x) / rl, z: (rb.z - ra.z) / rl };
  const moves = [];
  const touched = [];
  for (const w of plan.interiorWalls || []) {
    if (!ids.includes(w.id) || w.id === referenceId || w.floorId !== ref.floorId) continue;
    const { a, b } = ends(w);
    const len = lengthOf(w);
    const mid = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
    // keep the wall's own direction sense (no flipping end 1 and end 2)
    const sense = (b.x - a.x) * ru.x + (b.z - a.z) * ru.z >= 0 ? 1 : -1;
    const u = { x: ru.x * sense, z: ru.z * sense };
    const parallel = Math.abs(((b.x - a.x) * ru.z - (b.z - a.z) * ru.x) / len) < 1e-6;
    let centre = mid;
    if (collinear && parallel) {
      // onto the reference line
      const t = (mid.x - ra.x) * ru.x + (mid.z - ra.z) * ru.z;
      centre = { x: ra.x + ru.x * t, z: ra.z + ru.z * t };
    }
    const na = { x: centre.x - (u.x * len) / 2, z: centre.z - (u.z * len) / 2 },
      nb = { x: centre.x + (u.x * len) / 2, z: centre.z + (u.z * len) / 2 };
    if (Math.hypot(na.x - a.x, na.z - a.z) + Math.hypot(nb.x - b.x, nb.z - b.z) < 1e-9) continue;
    moves.push({ x: a.x, z: a.z, dx: na.x - a.x, dz: na.z - a.z });
    moves.push({ x: b.x, z: b.z, dx: nb.x - b.x, dz: nb.z - b.z });
    touched.push(w.id);
  }
  if (!touched.length) return fail(plan, "Those walls are already aligned with the reference.");
  const moved = moveWallEnds(plan, ref.floorId, moves);
  const old = new Map(plan.interiorWalls.map((w) => [w.id, w]));
  const changed = moved.interiorWalls.filter((w) => old.get(w.id) !== w).map((w) => w.id);
  const result = applyTopology(moved, ref.floorId, { makeId, changedIds: changed });
  return { plan: result.plan, warnings: result.warnings, ids: touched };
}

// ---- curved walls --------------------------------------------------------------------------------

/**
 * The circle through three points, or null when they are (nearly) in line.
 */
export function circleThrough(p, q, r) {
  const d = 2 * (p.x * (q.z - r.z) + q.x * (r.z - p.z) + r.x * (p.z - q.z));
  if (Math.abs(d) < 1e-9) return null;
  const s = (v) => v.x * v.x + v.z * v.z;
  const cx = (s(p) * (q.z - r.z) + s(q) * (r.z - p.z) + s(r) * (p.z - q.z)) / d;
  const cz = (s(p) * (r.x - q.x) + s(q) * (p.x - r.x) + s(r) * (q.x - p.x)) / d;
  return { x: cx, z: cz, r: Math.hypot(p.x - cx, p.z - cz) };
}

/**
 * Points along the arc from `start` to `end` passing through `through`, with
 * chords no further than `maxError` metres from the true arc (at most
 * `maxSegments` chords). Returns { points, centre, radius, sweep } or null.
 */
export function arcPoints(start, end, through, { maxError = 0.01, maxSegments = 64 } = {}) {
  const c = circleThrough(start, through, end);
  if (!c || c.r > 1e4) return null;
  const ang = (p) => Math.atan2(p.z - c.z, p.x - c.x);
  const a0 = ang(start),
    a1 = ang(end),
    am = ang(through);
  const norm = (v) => ((v % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  // sweep from start to end going the way that passes the through point
  let sweep = norm(a1 - a0);
  if (norm(am - a0) > sweep) sweep -= 2 * Math.PI;
  // chord sagitta r(1 - cos(θ/2)) <= maxError
  const step = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - maxError / c.r)));
  const n = Math.max(2, Math.min(maxSegments, Math.ceil(Math.abs(sweep) / (step || 1e-3))));
  const points = [];
  for (let i = 0; i <= n; i++) {
    const t = a0 + (sweep * i) / n;
    points.push(i === 0 ? { ...start } : i === n ? { ...end } : { x: c.x + c.r * Math.cos(t), z: c.z + c.r * Math.sin(t) });
  }
  return { points, centre: { x: c.x, z: c.z }, radius: c.r, sweep };
}

/**
 * A curved wall from start to end through `through`: a chain of straight
 * walls sharing one `curve` record. The topology engine uses the chords for
 * rooms, junctions, RF and exports. `curve` keeps the full arc for rendering.
 */
export function arcWallSegments(template, start, end, through, makeId, options = {}) {
  const arc = arcPoints(start, end, through, options);
  if (!arc) return null;
  const curve = {
    id: makeId(),
    cx: arc.centre.x,
    cz: arc.centre.z,
    radius: arc.radius,
    start: { ...start },
    end: { ...end },
    through: { ...through },
    segments: arc.points.length - 1,
  };
  const walls = arc.points.slice(0, -1).map((p, i) => ({
    ...properties(template),
    id: i === 0 && options.keepId ? options.keepId : makeId(),
    name: template.name || "Curved wall",
    x1: p.x,
    z1: p.z,
    x2: arc.points[i + 1].x,
    z2: arc.points[i + 1].z,
    curve,
    curveSegmentIndex: i,
  }));
  return { walls, curve };
}

export function addArcWall(plan, template, start, end, through, makeId, options = {}) {
  const segments = arcWallSegments(template, start, end, through, makeId, options);
  if (!segments) return fail(plan, "The three points are in a line: draw a straight wall instead.");
  const { walls, curve } = segments;
  const result = addWalls(plan, walls, makeId);
  if (!result.added) return fail(plan, result.error);
  return { plan: result.plan, warnings: result.warnings || [], ids: result.wallIds, curve };
}

/** Radius corresponding to a dragged sagitta handle, or null on the chord. */
export function radiusFromSagitta(start, end, through, handle) {
  const dx = end.x - start.x,
    dz = end.z - start.z,
    chord = Math.hypot(dx, dz);
  if (chord < MIN_WALL_LENGTH) return null;
  const h = ((handle.x - (start.x + end.x) / 2) * -dz + (handle.z - (start.z + end.z) / 2) * dx) / chord;
  const side = Math.sign((end.x - start.x) * (through.z - start.z) - (end.z - start.z) * (through.x - start.x));
  if (!side || h * side <= 1e-4) return null;
  return chord * chord / (8 * Math.abs(h)) + Math.abs(h) / 2;
}

function throughAtRadius(start, end, through, radius) {
  const chord = Math.hypot(end.x - start.x, end.z - start.z);
  const oldArc = arcPoints(start, end, through);
  if (!oldArc || !Number.isFinite(radius) || radius < chord / 2 + 1e-4 || radius > 1e4) return null;
  const ux = (end.x - start.x) / chord,
    uz = (end.z - start.z) / chord,
    nx = -uz,
    nz = ux,
    mid = { x: (start.x + end.x) / 2, z: (start.z + end.z) / 2 },
    offset = Math.sqrt(Math.max(0, radius * radius - (chord * chord) / 4));
  const oldStartAngle = Math.atan2(start.z - oldArc.centre.z, start.x - oldArc.centre.x);
  const oldMid = {
    x: oldArc.centre.x + oldArc.radius * Math.cos(oldStartAngle + oldArc.sweep / 2),
    z: oldArc.centre.z + oldArc.radius * Math.sin(oldStartAngle + oldArc.sweep / 2),
  };
  const side = Math.sign(ux * (oldMid.z - start.z) - uz * (oldMid.x - start.x));
  const wasMajor = Math.abs(oldArc.sweep) > Math.PI + 1e-8;
  const minor = 2 * Math.asin(Math.min(1, chord / (2 * radius)));
  const sweepSize = wasMajor ? 2 * Math.PI - minor : minor;
  for (const sign of [-1, 1]) {
    const centre = { x: mid.x + nx * offset * sign, z: mid.z + nz * offset * sign };
    const a0 = Math.atan2(start.z - centre.z, start.x - centre.x);
    const a1 = Math.atan2(end.z - centre.z, end.x - centre.x);
    const ccw = ((a1 - a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    for (const sweep of [ccw, ccw - 2 * Math.PI]) {
      if ((Math.abs(sweep) > Math.PI + 1e-8) !== wasMajor || Math.abs(Math.abs(sweep) - sweepSize) > 1e-6) continue;
      const angle = a0 + sweep / 2;
      const point = { x: centre.x + radius * Math.cos(angle), z: centre.z + radius * Math.sin(angle) };
      const bulge = Math.sign(ux * (point.z - start.z) - uz * (point.x - start.x));
      if (bulge === side) return point;
    }
  }
  return null;
}

const arcProgress = (p, arc) => {
  const startAngle = Math.atan2(arc.points[0].z - arc.centre.z, arc.points[0].x - arc.centre.x);
  const angle = Math.atan2(p.z - arc.centre.z, p.x - arc.centre.x);
  const sweep = arc.sweep;
  const delta = sweep >= 0
    ? ((angle - startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI)
    : ((startAngle - angle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
  return Math.max(0, Math.min(1, delta / Math.abs(sweep)));
};

/**
 * Edit one logical curved wall. Segment ids are reused in arc order; openings
 * are remapped by their position along the arc. The entire replacement is one
 * topology transaction, so adjacent rooms and undo/redo remain atomic.
 */
export function editArcWall(plan, wallId, change, makeId, options = {}) {
  const selected = (plan.interiorWalls || []).find((w) => w.id === wallId);
  const curve = selected?.curve;
  if (!curve?.id) return fail(plan, "Select a curved wall to edit its controls.");
  const start = change.start || curve.start,
    end = change.end || curve.end;
  const through = change.radius != null && change.through == null
    ? throughAtRadius(start, end, curve.through, Number(change.radius))
    : change.through || curve.through;
  if (!through) return fail(plan, "Radius must be larger than half the chord and no greater than 10,000 m.");
  const arc = arcPoints(start, end, through, options);
  if (!arc) return fail(plan, "The curved wall controls are invalid or nearly in a straight line.");
  const ids = curveWallIds(plan, wallId);
  const oldIdSet = new Set(ids);
  const rawOld = (plan.interiorWalls || []).filter((w) => ids.includes(w.id));
  const oldArc = arcPoints(curve.start, curve.end, curve.through, options);
  const oldWalls = rawOld.sort((a, b) => {
    if (Number.isFinite(a.curveSegmentIndex) && Number.isFinite(b.curveSegmentIndex))
      return a.curveSegmentIndex - b.curveSegmentIndex;
    const middle = (w) => ({ x: (Number(w.x1) + Number(w.x2)) / 2, z: (Number(w.z1) + Number(w.z2)) / 2 });
    return arcProgress(middle(a), oldArc) - arcProgress(middle(b), oldArc);
  });
  if (!oldWalls.length || !oldArc) return fail(plan, "The curved wall segments could not be found.");
  const nextCurve = {
    ...curve,
    cx: arc.centre.x,
    cz: arc.centre.z,
    radius: arc.radius,
    start: { ...start },
    end: { ...end },
    through: { ...through },
    segments: arc.points.length - 1,
  };
  const newWalls = arc.points.slice(0, -1).map((p, i) => ({
    ...properties(oldWalls[i] || oldWalls[0]),
    id: oldWalls[i]?.id || makeId(),
    x1: p.x,
    z1: p.z,
    x2: arc.points[i + 1].x,
    z2: arc.points[i + 1].z,
    curve: nextCurve,
    curveSegmentIndex: i,
  }));
  // Moving a curve endpoint also moves every wall joined at that junction.
  // Keep this in the same plan replacement and topology transaction.
  let basePlan = plan;
  const movedEnds = [];
  if (change.start) movedEnds.push({
    ...curve.start,
    dx: start.x - curve.start.x,
    dz: start.z - curve.start.z,
  });
  if (change.end) movedEnds.push({
    ...curve.end,
    dx: end.x - curve.end.x,
    dz: end.z - curve.end.z,
  });
  if (movedEnds.some((p) => Math.abs(p.dx) > 1e-10 || Math.abs(p.dz) > 1e-10))
    basePlan = moveWallEnds(plan, selected.floorId, movedEnds);
  const hosted = [
    ...(plan.doors || []).filter((o) => oldIdSet.has(o.wallId)),
    ...(plan.windows || []).filter((o) => oldIdSet.has(o.wallId)),
  ];
  const longestSegment = Math.max(...newWalls.map(lengthOf));
  if (hosted.some((o) => num(o.width) > longestSegment + 1e-6))
    return fail(plan, "This curve has an opening wider than any new chord. Move or remove the opening before changing the curve.");
  const newIdSet = new Set(newWalls.map((w) => w.id));
  const mapOpening = (opening) => {
    if (!oldIdSet.has(opening.wallId)) return opening;
    const sourceWall = oldWalls.find((w) => w.id === opening.wallId);
    if (!sourceWall) return opening;
    const length = lengthOf(sourceWall);
    const centreAlong = Math.max(0, Math.min(length, num(opening.offset) + num(opening.width) / 2));
    const centre = {
      x: num(sourceWall.x1) + ((num(sourceWall.x2) - num(sourceWall.x1)) * centreAlong) / (length || 1),
      z: num(sourceWall.z1) + ((num(sourceWall.z2) - num(sourceWall.z1)) * centreAlong) / (length || 1),
    };
    const progress = arcProgress(centre, oldArc);
    const targetLength = progress * (arc.radius * Math.abs(arc.sweep));
    let cursor = 0;
    const candidates = newWalls.map((w) => {
      const l = lengthOf(w), from = cursor;
      cursor += l;
      return { wall: w, length: l, from, to: cursor, distance: Math.abs((from + cursor) / 2 - targetLength) };
    }).filter((x) => x.length + 1e-6 >= num(opening.width)).sort((a, b) => a.distance - b.distance);
    const target = candidates[0];
    if (!target) return opening;
    const centreOnSegment = Math.max(num(opening.width) / 2, Math.min(target.length - num(opening.width) / 2, targetLength - target.from));
    return {
      ...opening,
      wallId: target.wall.id,
      offset: centreOnSegment - num(opening.width) / 2,
      ...(target.distance > 0.02 ? { needsReview: true, reviewNote: "Opening moved to the nearest segment while its curved wall was edited." } : {}),
    };
  };
  const doors = (plan.doors || []).map(mapOpening);
  const windows = (plan.windows || []).map(mapOpening);
  const at = basePlan.interiorWalls.findIndex((w) => oldIdSet.has(w.id));
  const interiorWalls = [];
  for (let i = 0; i < basePlan.interiorWalls.length; i++) {
    const w = basePlan.interiorWalls[i];
    if (i === at) interiorWalls.push(...newWalls);
    if (!oldIdSet.has(w.id)) interiorWalls.push(w);
  }
  const next = {
    ...basePlan,
    interiorWalls,
    doors,
    windows,
  };
  const result = applyTopology(next, selected.floorId, { makeId, changedIds: [...oldIdSet, ...newIdSet] });
  const warnings = [...(result.warnings || [])];
  return {
    plan: result.plan,
    warnings,
    ids: result.plan.interiorWalls.filter((w) => w.curve?.id === curve.id).map((w) => w.id),
    curve: nextCurve,
  };
}

/** Ids of every wall of the curve a wall belongs to (or just the wall). */
export function curveWallIds(plan, wallId) {
  const w = (plan.interiorWalls || []).find((x) => x.id === wallId);
  if (!w?.curve?.id) return w ? [w.id] : [];
  return plan.interiorWalls.filter((x) => x.curve?.id === w.curve.id).map((x) => x.id);
}

/** Unique editable vertices in the connected loose-wall chain containing wallId. */
export function wallChainVertices(plan, wallId, tolerance = TOPOLOGY_TOLERANCE) {
  const selected = (plan.interiorWalls || []).find((w) => w.id === wallId);
  if (!selected || selected.curve) return [];
  const candidates = (plan.interiorWalls || []).filter((w) => w.floorId === selected.floorId && !w.curve);
  const connected = new Set([wallId]);
  const endpoints = (w) => [
    { x: num(w.x1), z: num(w.z1), index: 0 },
    { x: num(w.x2), z: num(w.z2), index: 1 },
  ];
  let grew = true;
  while (grew) {
    grew = false;
    const reached = candidates.filter((w) => connected.has(w.id)).flatMap(endpoints);
    for (const w of candidates) {
      if (connected.has(w.id)) continue;
      if (endpoints(w).some((p) => reached.some((q) => Math.hypot(p.x - q.x, p.z - q.z) <= tolerance))) {
        connected.add(w.id);
        grew = true;
      }
    }
  }
  const vertices = [];
  for (const w of candidates) {
    if (!connected.has(w.id)) continue;
    for (const p of endpoints(w)) {
      if (!vertices.some((q) => Math.hypot(p.x - q.point.x, p.z - q.point.z) <= tolerance))
        vertices.push({ point: { x: p.x, z: p.z }, wallId: w.id, index: p.index });
    }
  }
  return vertices;
}
