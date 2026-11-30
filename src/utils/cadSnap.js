// Centralized CAD snapping for the plan editors.
//
// snapTargets(plan, floorId) collects what can be snapped to on a floor (wall
// ends, midpoints, crossings, edges of walls / rooms / the boundary). It only
// depends on the geometry, so callers memoise it per plan change.
// snapPoint(raw, targets, options) returns the snapped point and what it
// snapped to, so the editor can draw an indicator. Coordinates are never
// rounded except by the grid; everything else keeps full precision.

import { pointsOf } from "./geometry.js";

export const SNAP_KINDS = [
  "endpoint",
  "equipment",
  "intersection",
  "midpoint",
  "perpendicular",
  "nearest",
  "extension",
  "parallel",
  "angle",
  "grid",
];
export const GRID_STEPS = [0.01, 0.05, 0.1, 0.25, 0.5, 1];

export const DEFAULT_SNAP = Object.freeze({
  enabled: true,
  grid: 0.5, // metres
  endpoint: true,
  equipment: true, // access points, antennas and DAS parts (when collected)
  midpoint: true,
  intersection: true,
  nearest: true,
  perpendicular: true,
  extension: true, // on the line of a wall, past its end
  parallel: true, // drawing parallel to a nearby wall
  parallelToleranceDeg: 2,
  angle: true,
  angleStep: 15, // degrees
  tolerancePx: 10, // screen pixels
});

/** Snap settings from plan preferences (`snap` on/off, `snapGrid`, `snapOptions`). */
export function snapSettings(preferences = {}, overrides = {}) {
  const grid = Number(preferences.snapGrid);
  return {
    ...DEFAULT_SNAP,
    ...(preferences.snapOptions || {}),
    enabled: preferences.snap !== false,
    grid: grid > 0 ? grid : DEFAULT_SNAP.grid,
    ...overrides,
  };
}

const num = (v) => Number(v) || 0;

/**
 * Snap targets of one floor: { points: [{ x, z, kind, id? }], segments: [{ a, b, id, kind }] }.
 * `equipment`: also the access points, antennas and DAS parts (for cable
 * bends and equipment moves; `excludeId` leaves the item being moved out).
 */
export function snapTargets(plan, floorId, { equipment = false, excludeId = null } = {}) {
  const segments = [];
  for (const w of (plan.interiorWalls || []).filter(
    (x) => x.floorId === floorId,
  )) {
    const a = { x: num(w.x1), z: num(w.z1) },
      b = { x: num(w.x2), z: num(w.z2) };
    if (Math.hypot(b.x - a.x, b.z - a.z) > 1e-6)
      segments.push({ a, b, id: w.id, kind: "wall" });
  }
  const ring = (pts, id, kind) =>
    pts.forEach((a, i) => {
      const b = pts[(i + 1) % pts.length];
      if (Math.hypot(b.x - a.x, b.z - a.z) > 1e-6)
        segments.push({ a, b, id, kind });
    });
  for (const r of (plan.rooms || []).filter(
    (x) =>
      x.floorId === floorId &&
      !x.wallBound &&
      x.walls !== false &&
      x.shape !== "circle",
  ))
    ring(pointsOf(r), r.id, "room");
  for (const b of (plan.boundaries || []).filter(
    (x) => x.floorId === floorId && x.points?.length >= 3,
  ))
    ring(
      pointsOf({ shape: "polygon", polygonPoints: b.points }),
      b.id,
      "boundary",
    );

  const points = [];
  const seen = new Set();
  const add = (p, kind) => {
    const key = `${kind}:${p.x.toFixed(4)},${p.z.toFixed(4)}`;
    if (seen.has(key)) return;
    seen.add(key);
    points.push({ x: p.x, z: p.z, kind });
  };
  if (equipment)
    for (const s of plan.sources || [])
      if (s.floorId === floorId && s.id !== excludeId && Number.isFinite(Number(s.x)) && Number.isFinite(Number(s.z)))
        points.push({ x: Number(s.x), z: Number(s.z), kind: "equipment", id: s.id });
  for (const s of segments) {
    add(s.a, "endpoint");
    add(s.b, "endpoint");
    add({ x: (s.a.x + s.b.x) / 2, z: (s.a.z + s.b.z) / 2 }, "midpoint");
  }
  // crossings (sweep on x so large floors stay fast)
  const order = segments
    .map((s) => ({ s, lo: Math.min(s.a.x, s.b.x), hi: Math.max(s.a.x, s.b.x) }))
    .sort((p, q) => p.lo - q.lo);
  for (let i = 0; i < order.length; i++)
    for (let j = i + 1; j < order.length && order[j].lo <= order[i].hi; j++) {
      const p = order[i].s,
        q = order[j].s;
      const rx = p.b.x - p.a.x,
        rz = p.b.z - p.a.z,
        sx = q.b.x - q.a.x,
        sz = q.b.z - q.a.z;
      const d = rx * sz - rz * sx;
      if (Math.abs(d) < 1e-12) continue;
      const t = ((q.a.x - p.a.x) * sz - (q.a.z - p.a.z) * sx) / d,
        u = ((q.a.x - p.a.x) * rz - (q.a.z - p.a.z) * rx) / d;
      if (t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6)
        add({ x: p.a.x + rx * t, z: p.a.z + rz * t }, "intersection");
    }
  return { points, segments };
}

const project = (p, s) => {
  const dx = s.b.x - s.a.x,
    dz = s.b.z - s.a.z,
    len2 = dx * dx + dz * dz;
  const t = len2
    ? Math.max(0, Math.min(1, ((p.x - s.a.x) * dx + (p.z - s.a.z) * dz) / len2))
    : 0;
  return { x: s.a.x + dx * t, z: s.a.z + dz * t, t };
};

const PRIORITY = {
  equipment: -1, // a cable bend or a part dropped on equipment means that equipment
  endpoint: 0,
  intersection: 1,
  midpoint: 2,
  perpendicular: 3,
  nearest: 4,
};

/**
 * Snap a plan point.
 * raw: { x, z } under the pointer.
 * options: { settings, metresPerPixel, from (the drawing start, for angle /
 *   perpendicular / ortho), ortho (constrain to 0/90 degrees), disabled
 *   (temporary override: Alt) }.
 * Returns { x, z, kind, target?, guide?: { a, b } } — kind "free" when nothing
 * snapped.
 */
export function snapPoint(
  raw,
  targets,
  {
    settings = DEFAULT_SNAP,
    metresPerPixel = 0.02,
    from = null,
    ortho = false,
    disabled = false,
  } = {},
) {
  const p = { x: Number(raw.x), z: Number(raw.z) };
  const grid = (v) =>
    settings.grid > 0 ? Math.round(v / settings.grid) * settings.grid : v;
  if (ortho && from) {
    // horizontal or vertical from the start; length on the grid unless disabled
    const dx = p.x - from.x,
      dz = p.z - from.z;
    const horizontal = Math.abs(dx) >= Math.abs(dz);
    const len = horizontal ? dx : dz;
    const l = disabled || !settings.enabled ? len : grid(len);
    const q = horizontal
      ? { x: from.x + l, z: from.z }
      : { x: from.x, z: from.z + l };
    return { ...q, kind: "ortho", guide: { a: from, b: q } };
  }
  if (disabled || !settings.enabled) return { ...p, kind: "free" };
  const tol = Math.max(1e-6, settings.tolerancePx * metresPerPixel);
  const candidates = [];
  for (const t of targets?.points || []) {
    if (!settings[t.kind]) continue;
    const d = Math.hypot(t.x - p.x, t.z - p.z);
    if (d <= tol) candidates.push({ x: t.x, z: t.z, kind: t.kind, d });
  }
  if (settings.perpendicular && from)
    for (const s of targets?.segments || []) {
      // the foot of the perpendicular from the start onto the segment
      const f = project(from, s);
      if (f.t <= 1e-6 || f.t >= 1 - 1e-6) continue;
      const d = Math.hypot(f.x - p.x, f.z - p.z);
      if (d <= tol)
        candidates.push({
          x: f.x,
          z: f.z,
          kind: "perpendicular",
          d,
          target: s,
          guide: { a: from, b: f },
        });
    }
  if (settings.nearest)
    for (const s of targets?.segments || []) {
      const f = project(p, s);
      const d = Math.hypot(f.x - p.x, f.z - p.z);
      if (d <= tol)
        candidates.push({ x: f.x, z: f.z, kind: "nearest", d, target: s });
    }
  if (candidates.length) {
    candidates.sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind] || a.d - b.d);
    const best = candidates[0];
    // on an edge, an angle step from the start lands where that ray meets it
    if (best.kind === "nearest" && settings.angle && from) {
      const ang = angleSnapped(p, from, settings.angleStep);
      const hit = ang && rayHit(from, ang.dir, best.target);
      if (hit && Math.hypot(hit.x - p.x, hit.z - p.z) <= tol)
        return {
          ...hit,
          kind: "nearest",
          target: best.target,
          guide: { a: from, b: hit },
        };
    }
    const { d, ...rest } = best;
    return rest;
  }
  if (settings.extension) {
    const ext = extensionSnap(p, targets?.segments || [], tol);
    if (ext) return ext;
  }
  if (settings.parallel && from) {
    const par = parallelSnap(p, from, targets?.segments || [], settings, grid);
    if (par) return par;
  }
  if (settings.angle && from) {
    const ang = angleSnapped(p, from, settings.angleStep);
    if (ang) {
      const off = Math.abs(
        (p.x - from.x) * -ang.dir.z + (p.z - from.z) * ang.dir.x,
      );
      if (off <= tol) {
        const l = grid(ang.length);
        const q = { x: from.x + ang.dir.x * l, z: from.z + ang.dir.z * l };
        return {
          ...q,
          kind: "angle",
          angleDeg: ang.deg,
          guide: { a: from, b: q },
        };
      }
    }
  }
  return { x: grid(p.x), z: grid(p.z), kind: "grid" };
}

// A point on the line of a wall past one of its ends (lining up with a wall),
// up to the wall's own length (at least 2 m) beyond the end.
function extensionSnap(p, segments, tol) {
  let best = null;
  for (const s of segments) {
    const dx = s.b.x - s.a.x,
      dz = s.b.z - s.a.z,
      len = Math.hypot(dx, dz);
    if (len < 1e-6) continue;
    const ux = dx / len,
      uz = dz / len;
    const t = (p.x - s.a.x) * ux + (p.z - s.a.z) * uz;
    const reach = Math.max(2, len);
    if (!(t < -tol && t > -reach) && !(t > len + tol && t < len + reach)) continue;
    const off = Math.abs((p.x - s.a.x) * -uz + (p.z - s.a.z) * ux);
    if (off > tol || (best && off >= best.off)) continue;
    const q = { x: s.a.x + ux * t, z: s.a.z + uz * t };
    best = {
      off,
      hit: {
        ...q,
        kind: "extension",
        target: s,
        guide: { a: t < 0 ? s.a : s.b, b: q },
      },
    };
  }
  return best?.hit || null;
}

// Drawing from `from` in the direction of a wall (within a couple of degrees):
// the point slides onto the parallel through the start; its length on the grid.
function parallelSnap(p, from, segments, settings, grid) {
  const dx = p.x - from.x,
    dz = p.z - from.z,
    length = Math.hypot(dx, dz);
  if (length < 1e-6) return null;
  const limit = Math.sin(((settings.parallelToleranceDeg || 2) * Math.PI) / 180);
  const step = ((settings.angleStep || 15) * Math.PI) / 180;
  let best = null;
  for (const s of segments) {
    const sx = s.b.x - s.a.x,
      sz = s.b.z - s.a.z,
      sl = Math.hypot(sx, sz);
    if (sl < 1e-6) continue;
    let ux = sx / sl,
      uz = sz / sl;
    if (ux * dx + uz * dz < 0) {
      ux = -ux;
      uz = -uz;
    }
    // directions on the angle steps are left to the angle snap
    const a = Math.atan2(uz, ux);
    if (settings.angle && Math.abs(a / step - Math.round(a / step)) < 1e-6) continue;
    const sin = Math.abs((dx * uz - dz * ux) / length);
    if (sin > limit || (best && sin >= best.sin)) continue;
    const l = grid(dx * ux + dz * uz);
    const q = { x: from.x + ux * l, z: from.z + uz * l };
    best = { sin, hit: { ...q, kind: "parallel", target: s, guide: { a: from, b: q } } };
  }
  return best?.hit || null;
}

function angleSnapped(p, from, stepDeg) {
  const dx = p.x - from.x,
    dz = p.z - from.z,
    length = Math.hypot(dx, dz);
  if (length < 1e-6 || !(stepDeg > 0)) return null;
  const step = (stepDeg * Math.PI) / 180;
  const a = Math.round(Math.atan2(dz, dx) / step) * step;
  const dir = { x: Math.cos(a), z: Math.sin(a) };
  return {
    dir,
    length: dx * dir.x + dz * dir.z,
    deg: ((((a * 180) / Math.PI) % 360) + 360) % 360,
  };
}

function rayHit(from, dir, s) {
  const sx = s.b.x - s.a.x,
    sz = s.b.z - s.a.z;
  const d = dir.x * sz - dir.z * sx;
  if (Math.abs(d) < 1e-12) return null;
  const t = ((s.a.x - from.x) * sz - (s.a.z - from.z) * sx) / d,
    u = ((s.a.x - from.x) * dir.z - (s.a.z - from.z) * dir.x) / d;
  if (t <= 0 || u < 0 || u > 1) return null;
  return { x: from.x + dir.x * t, z: from.z + dir.z * t };
}

/**
 * Parse typed wall dimensions: "4.5" (length along the pointer direction),
 * "4.5<30" or "4.5,30" (length and angle in degrees, counter-clockwise from +x
 * on screen, i.e. -z up), or "@dx,dz" (relative offset). Lengths are in the
 * display unit; toMetres converts them. Returns { x, z } or null.
 */
export function typedPoint(text, from, toward, toMetres = (v) => v) {
  const t = String(text || "").trim();
  if (!t || !from) return null;
  const rel = t.match(/^@\s*(-?[\d.]+)\s*[, ]\s*(-?[\d.]+)$/);
  if (rel) {
    const dx = toMetres(Number(rel[1])),
      dz = toMetres(Number(rel[2]));
    return Number.isFinite(dx) && Number.isFinite(dz)
      ? { x: from.x + dx, z: from.z + dz }
      : null;
  }
  const m = t.match(/^(-?[\d.]+)\s*(?:[<,]\s*(-?[\d.]+))?$/);
  if (!m) return null;
  const length = toMetres(Number(m[1]));
  if (!(Number.isFinite(length) && length > 0)) return null;
  let dir;
  if (m[2] !== undefined) {
    const a = (-Number(m[2]) * Math.PI) / 180; // screen y grows downward (z)
    if (!Number.isFinite(a)) return null;
    dir = { x: Math.cos(a), z: Math.sin(a) };
  } else {
    const dx = (toward?.x ?? from.x + 1) - from.x,
      dz = (toward?.z ?? from.z) - from.z,
      l = Math.hypot(dx, dz);
    dir = l > 1e-9 ? { x: dx / l, z: dz / l } : { x: 1, z: 0 };
  }
  return { x: from.x + dir.x * length, z: from.z + dir.z * length };
}
