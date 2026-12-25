// Wall solids: the thickness of every wall and its footprint with proper
// junctions (mitred corners, T-junctions trimmed to the host's face), shared by
// the 2D drawing, the 3D view, the report model and the RF export so they all
// agree on how thick each wall is.
//
// Thickness of a wall, first match wins:
//   1. the wall's own `thickness` (metres, set per wall),
//   2. the material's thickness override (Materials editor, `thicknessM`),
//   3. the plan's default wall thickness (`plan.wallThickness`), else 0.2 m.

import { looseWallPieces as cutLooseWall } from "./wallPieces.js";

export const DEFAULT_WALL_THICKNESS = 0.2;
export const MIN_WALL_THICKNESS = 0.01;
export const MAX_WALL_THICKNESS = 2;

const positive = (v) => {
  if (v === "" || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

export const planWallThickness = (plan) =>
  positive(plan?.wallThickness) ?? DEFAULT_WALL_THICKNESS;

/** A wall's own thickness if it has a valid one, else null. */
export function ownThickness(wall) {
  const t = positive(wall?.thickness);
  return t != null && t >= MIN_WALL_THICKNESS && t <= MAX_WALL_THICKNESS
    ? t
    : null;
}

/** The thickness a material gets when the wall has none of its own. */
export function materialThickness(
  material,
  plan,
  overrides = plan?.materialOverrides,
) {
  return (
    positive(overrides?.[material]?.thicknessM) ?? planWallThickness(plan)
  );
}

/** Thickness of one wall (loose wall record or a merged wall from buildWalls). */
export function wallThicknessOf(wall, plan, overrides = plan?.materialOverrides) {
  return (
    ownThickness(wall) ??
    materialThickness(wall?.material || "drywall", plan, overrides)
  );
}

/** The wall with a thickness typed by the user: marked "manual" (a later "use the drawing's thickness" never
 *  changes it); null clears it, the wall then takes its material's thickness. */
export function withManualThickness(wall, value) {
  const {
    thickness: _t,
    thicknessSource: _s,
    thicknessConfidence: _c,
    thicknessStatus: _st,
    ...rest
  } = wall;
  return value == null ? rest : { ...rest, thickness: value, thicknessSource: "manual", thicknessStatus: "manual" };
}

/** Parse a typed thickness: "" clears it (null), out of range is an error. */
export function parseThickness(value) {
  if (value === "" || value == null) return { value: null };
  const n = Number(value);
  if (!Number.isFinite(n))
    return { error: "Wall thickness must be a number." };
  if (n < MIN_WALL_THICKNESS || n > MAX_WALL_THICKNESS)
    return {
      error: `Wall thickness must be between ${MIN_WALL_THICKNESS} and ${MAX_WALL_THICKNESS} m.`,
    };
  return { value: Math.round(n * 1e4) / 1e4 };
}

// ---- footprints -------------------------------------------------------------

const cross = (a, b) => a.x * b.z - a.z * b.x;
const dot = (a, b) => a.x * b.x + a.z * b.z;

// intersection of p + s·d and q + t·e (null when parallel)
function meet(p, d, q, e) {
  const den = cross(d, e);
  if (Math.abs(den) < 1e-9) return null;
  const s = cross({ x: q.x - p.x, z: q.z - p.z }, e) / den;
  return { x: p.x + d.x * s, z: p.z + d.z * s };
}

/**
 * Footprints of a set of wall segments with joined corners.
 *
 * segments: [{ id, a: {x,z}, b: {x,z}, thickness }]
 * Returns Map id -> {
 *   polygon: [rightStart, rightEnd, leftEnd, leftStart]   (plan x/z),
 *   local:   the same four points as { u, v } along / across the wall
 *            (u from a towards b, v to the left), for cutting pieces,
 *   length, ux, uz,
 * }
 * Ends meeting at a point are mitred against their angular neighbours; an end
 * that stops on another wall's side (an unsplit T) is trimmed to that wall's
 * face; a free end is square. Very sharp corners fall back to a square end
 * (no long spikes).
 */
export function wallFootprints(
  segments,
  { tolerance = 0.03, mitreLimit = 4 } = {},
) {
  const segs = [];
  for (const s of segments) {
    const dx = s.b.x - s.a.x,
      dz = s.b.z - s.a.z,
      length = Math.hypot(dx, dz);
    if (!(length > 1e-6) || !(s.thickness > 0)) continue;
    const u = { x: dx / length, z: dz / length };
    segs.push({ ...s, length, u, n: { x: -u.z, z: u.x }, h: s.thickness / 2 });
  }
  // cluster the ends into nodes
  const cell = Math.max(tolerance, 1e-6);
  const grid = new Map();
  const nodes = [];
  const nodeAt = (p) => {
    const gx = Math.floor(p.x / cell),
      gz = Math.floor(p.z / cell);
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (const k of grid.get(`${gx + i},${gz + j}`) || [])
          if (Math.hypot(nodes[k].x - p.x, nodes[k].z - p.z) <= tolerance)
            return k;
    nodes.push({ x: p.x, z: p.z, ends: [] });
    const key = `${gx},${gz}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(nodes.length - 1);
    return nodes.length - 1;
  };
  for (const s of segs) {
    for (const end of [0, 1]) {
      const p = end ? s.b : s.a;
      const d = end ? { x: -s.u.x, z: -s.u.z } : s.u; // pointing into the wall
      const k = nodeAt(p);
      nodes[k].ends.push({
        s,
        end,
        p,
        d,
        n: { x: -d.z, z: d.x },
        angle: Math.atan2(d.z, d.x),
      });
    }
  }
  // corners per end: "left" / "right" relative to the direction into the wall
  const corners = new Map(); // `${id}:${end}` -> {left, right}
  const square = (e) => ({
    left: { x: e.p.x + e.n.x * e.s.h, z: e.p.z + e.n.z * e.s.h },
    right: { x: e.p.x - e.n.x * e.s.h, z: e.p.z - e.n.z * e.s.h },
  });
  const limit = (e, q, h) =>
    q && Math.hypot(q.x - e.p.x, q.z - e.p.z) <= mitreLimit * Math.max(h, e.s.h)
      ? q
      : null;
  // a wall nearly along the one it stops at: a corner far from its end stays square (no long spike)
  const trimmed = (e, l, r, sq, h) => ({ left: limit(e, l, h) || sq.left, right: limit(e, r, h) || sq.right });
  // a spatial index of segments for free ends that stop on another wall
  const segGrid = new Map(),
    sc = 4;
  segs.forEach((s, i) => {
    const x0 = Math.floor(Math.min(s.a.x, s.b.x) / sc),
      x1 = Math.floor(Math.max(s.a.x, s.b.x) / sc),
      z0 = Math.floor(Math.min(s.a.z, s.b.z) / sc),
      z1 = Math.floor(Math.max(s.a.z, s.b.z) / sc);
    for (let x = x0; x <= x1; x++)
      for (let z = z0; z <= z1; z++) {
        const key = `${x},${z}`;
        if (!segGrid.has(key)) segGrid.set(key, []);
        segGrid.get(key).push(i);
      }
  });
  const hostOf = (e) => {
    const key = `${Math.floor(e.p.x / sc)},${Math.floor(e.p.z / sc)}`;
    for (const i of segGrid.get(key) || []) {
      const h = segs[i];
      if (h === e.s) continue;
      const rel = { x: e.p.x - h.a.x, z: e.p.z - h.a.z };
      const t = dot(rel, h.u),
        off = cross(h.u, rel);
      if (t > tolerance && t < h.length - tolerance && Math.abs(off) <= tolerance + h.h)
        if (Math.abs(cross(h.u, e.d)) > 0.05) return h;
    }
    return null;
  };
  for (const node of nodes) {
    const ends = node.ends.sort((p, q) => p.angle - q.angle);
    if (ends.length === 1) {
      const e = ends[0];
      const host = hostOf(e);
      let c = square(e);
      if (host) {
        // trim to the face of the host wall on this wall's side
        const side = dot(e.d, host.n) >= 0 ? 1 : -1;
        const fp = {
          x: host.a.x + host.n.x * host.h * side,
          z: host.a.z + host.n.z * host.h * side,
        };
        const l = meet(c.left, e.d, fp, host.u),
          r = meet(c.right, e.d, fp, host.u);
        if (l && r) c = trimmed(e, l, r, c, host.h);
      }
      corners.set(`${e.s.id}:${e.end}`, c);
      continue;
    }
    // two walls continuing in line (a split T, a cross): that pair runs
    // straight through, squared at the node; every other wall stops at its
    // face (the thickest pair when there are two)
    let through = null;
    for (let i = 0; i < ends.length; i++)
      for (let j = i + 1; j < ends.length; j++)
        if (dot(ends[i].d, ends[j].d) < -0.9999) {
          const t = ends[i].s.h + ends[j].s.h;
          if (!through || t > through.t) through = { i: ends[i], j: ends[j], t };
        }
    if (through) {
      const base = through.i;
      const half = Math.max(through.i.s.h, through.j.s.h);
      for (const e of ends) {
        if (e === through.i || e === through.j) {
          corners.set(`${e.s.id}:${e.end}`, square(e));
          continue;
        }
        const side = dot(e.d, base.n) >= 0 ? 1 : -1;
        const fp = {
          x: base.p.x + base.n.x * half * side,
          z: base.p.z + base.n.z * half * side,
        };
        const sq = square(e);
        const l = meet(sq.left, e.d, fp, base.d),
          r = meet(sq.right, e.d, fp, base.d);
        corners.set(`${e.s.id}:${e.end}`, l && r ? trimmed(e, l, r, sq, half) : sq);
      }
      continue;
    }
    for (let i = 0; i < ends.length; i++) {
      const e = ends[i],
        next = ends[(i + 1) % ends.length],
        prev = ends[(i - 1 + ends.length) % ends.length];
      const sq = square(e);
      // left side meets the next wall (counter-clockwise)'s right side
      const lp = { x: e.p.x + e.n.x * e.s.h, z: e.p.z + e.n.z * e.s.h };
      const np = { x: next.p.x - next.n.x * next.s.h, z: next.p.z - next.n.z * next.s.h };
      let left = limit(e, meet(lp, e.d, np, next.d), next.s.h);
      // right side meets the previous wall's left side
      const rp = { x: e.p.x - e.n.x * e.s.h, z: e.p.z - e.n.z * e.s.h };
      const pp = { x: prev.p.x + prev.n.x * prev.s.h, z: prev.p.z + prev.n.z * prev.s.h };
      let right = limit(e, meet(rp, e.d, pp, prev.d), prev.s.h);
      // a corner behind the wall's end (two walls folding back) stays square
      const behind = (q) => q && dot({ x: q.x - e.p.x, z: q.z - e.p.z }, e.d) < -mitreLimit * e.s.h;
      if (!left || behind(left)) left = sq.left;
      if (!right || behind(right)) right = sq.right;
      corners.set(`${e.s.id}:${e.end}`, { left, right });
    }
  }
  const out = new Map();
  for (const s of segs) {
    const c0 = corners.get(`${s.id}:0`),
      c1 = corners.get(`${s.id}:1`);
    // at the far end "left" (into the wall) is the wall's right side
    const polygon = [c0.right, c1.left, c1.right, c0.left];
    const local = polygon.map((p) => {
      const rel = { x: p.x - s.a.x, z: p.z - s.a.z };
      return { u: dot(rel, s.u), v: cross(s.u, rel) };
    });
    out.set(s.id, {
      polygon,
      local,
      length: s.length,
      thickness: s.thickness,
      ux: s.u.x,
      uz: s.u.z,
      a: s.a,
    });
  }
  return out;
}

// clip a polygon in (u, v) to u in [from, to]
function clipU(poly, from, to) {
  const clip = (pts, keep, at) => {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i],
        q = pts[(i + 1) % pts.length];
      const pin = keep(p),
        qin = keep(q);
      if (pin) out.push(p);
      if (pin !== qin) {
        const t = (at - p.u) / (q.u - p.u);
        out.push({ u: at, v: p.v + (q.v - p.v) * t });
      }
    }
    return out;
  };
  let pts = poly;
  if (from > -Infinity) pts = clip(pts, (p) => p.u >= from - 1e-9, from);
  if (pts.length && to < Infinity) pts = clip(pts, (p) => p.u <= to + 1e-9, to);
  return pts;
}

/**
 * Triangles (flat positions, plan space x/y/z) of one wall piece: the wall's
 * footprint between `from` and `to` along it (open ends at the wall's first /
 * last piece keep their mitred corners), extruded from `bottom` to `top`.
 * Pieces next to an opening are cut square at the opening.
 */
export function pieceTriangles(fp, piece, y0 = 0) {
  const first = piece.from <= 1e-6,
    last = piece.to >= fp.length - 1e-6;
  let ring = clipU(fp.local, first ? -Infinity : piece.from, last ? Infinity : piece.to);
  if (ring.length < 3) return [];
  // the u/v -> x/z map is a rotation, so orientation carries over. A ring with
  // negative signed area (x·z' − x'·z) has fan triangles facing +y and side
  // quads facing outwards in three.js' right-handed, y-up frame.
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i],
      q = ring[(i + 1) % ring.length];
    area += p.u * q.v - q.u * p.v;
  }
  if (area > 0) ring = [...ring].reverse();
  const world = ring.map((p) => ({
    x: fp.a.x + fp.ux * p.u - fp.uz * p.v,
    z: fp.a.z + fp.uz * p.u + fp.ux * p.v,
  }));
  const y1 = y0 + piece.bottom,
    y2 = y0 + piece.top;
  const out = [];
  const tri = (p, q, r) => out.push(...p, ...q, ...r);
  const n = world.length;
  // top (normal +y) and bottom (normal -y)
  for (let i = 1; i < n - 1; i++) {
    tri([world[0].x, y2, world[0].z], [world[i].x, y2, world[i].z], [world[i + 1].x, y2, world[i + 1].z]);
    tri([world[0].x, y1, world[0].z], [world[i + 1].x, y1, world[i + 1].z], [world[i].x, y1, world[i].z]);
  }
  for (let i = 0; i < n; i++) {
    const p = world[i],
      q = world[(i + 1) % n];
    tri([p.x, y1, p.z], [q.x, y1, q.z], [q.x, y2, q.z]);
    tri([p.x, y1, p.z], [q.x, y2, q.z], [p.x, y2, p.z]);
  }
  return out;
}

/**
 * The wall segments of a floor for footprints: merged room/boundary walls
 * (from buildWalls) and loose walls, each with its thickness. Ids: loose walls
 * keep their own id, merged walls get `m:<index>`.
 */
export function floorWallSegments(plan, floorId, merged = []) {
  const out = merged.map((w, i) => ({
    id: `m:${i}`,
    a: w.a,
    b: w.b,
    thickness: wallThicknessOf(w, plan),
    material: w.material,
  }));
  for (const w of plan.interiorWalls || []) {
    if (w.floorId !== floorId) continue;
    const pts = [w.x1, w.z1, w.x2, w.z2].map(Number);
    if (!pts.every(Number.isFinite)) continue;
    out.push({
      id: w.id,
      a: { x: pts[0], z: pts[1] },
      b: { x: pts[2], z: pts[3] },
      thickness: wallThicknessOf(w, plan),
      material: w.material || "drywall",
    });
  }
  return out;
}

/** Area of a footprint polygon (m²). */
export const footprintArea = (fp) => {
  let a = 0;
  for (let i = 0; i < fp.polygon.length; i++) {
    const p = fp.polygon[i],
      q = fp.polygon[(i + 1) % fp.polygon.length];
    a += p.x * q.z - q.x * p.z;
  }
  return Math.abs(a) / 2;
};

/**
 * A closed ring moved inward by a per-edge distance (edge i runs from point i
 * to point i+1). Used for a room's net floor area inside its walls' faces.
 * Returns null when the inset collapses.
 */
export function insetRing(points, offsets) {
  const n = points.length;
  if (n < 3) return null;
  let area = 0;
  for (let i = 0; i < n; i++)
    area += points[i].x * points[(i + 1) % n].z - points[(i + 1) % n].x * points[i].z;
  const sign = area > 0 ? 1 : -1; // inward normal side
  const lines = points.map((p, i) => {
    const q = points[(i + 1) % n];
    const len = Math.hypot(q.x - p.x, q.z - p.z) || 1;
    const d = { x: (q.x - p.x) / len, z: (q.z - p.z) / len };
    const inward = { x: -d.z * sign, z: d.x * sign };
    const o = offsets[i] || 0;
    return { p: { x: p.x + inward.x * o, z: p.z + inward.z * o }, d };
  });
  const out = [];
  for (let i = 0; i < n; i++) {
    const prev = lines[(i - 1 + n) % n],
      cur = lines[i];
    const q = meet(prev.p, prev.d, cur.p, cur.d) || cur.p;
    out.push(q);
  }
  let after = 0;
  for (let i = 0; i < n; i++)
    after += out[i].x * out[(i + 1) % n].z - out[(i + 1) % n].x * out[i].z;
  if (Math.sign(after) !== Math.sign(area) || Math.abs(after) < 1e-9) return null;
  return out;
}

/**
 * Every wall of a floor as solid triangles with joined corners, grouped by
 * material (one draw call per material). Merged room/boundary walls come from
 * `merged` (buildWalls output), loose walls from the plan; both are cut around
 * their doors and windows.
 *
 * Returns [{ material, positions: Float32Array, ranges: [{ start, end,
 * owner: {type, id}, key }] }] where start/end are triangle indices, so a hit
 * face can be traced back to its wall.
 */
export function floorWallSolids(
  plan,
  floorId,
  { merged = [], looseWallPieces = cutLooseWall, minThickness = 0, y0 = 0, omitLoose = null } = {},
) {
  const segs = floorWallSegments(plan, floorId, merged).map((s) => ({
    ...s,
    thickness: Math.max(s.thickness, minThickness),
  }));
  const fps = wallFootprints(segs);
  const groups = new Map();
  const add = (material, key, owner, pieces) => {
    const fp = fps.get(key);
    if (!fp) return;
    const mat = material || "drywall";
    if (!groups.has(mat)) groups.set(mat, { material: mat, chunks: [], ranges: [], tris: 0 });
    const g = groups.get(mat);
    const start = g.tris;
    for (const piece of pieces) {
      const t = pieceTriangles(fp, piece, y0);
      g.chunks.push(t);
      g.tris += t.length / 9;
    }
    if (g.tris > start) g.ranges.push({ start, end: g.tris, owner, key });
  };
  merged.forEach((w, i) => {
    const owner = w.owners?.[0] || null;
    add(
      w.material,
      `m:${i}`,
      owner && { type: owner.type, id: owner.id },
      w.pieces?.length
        ? w.pieces
        : [{ from: 0, to: w.length, bottom: 0, top: Number(w.height) || 3 }],
    );
  });
  for (const w of plan.interiorWalls || []) {
    if (w.floorId !== floorId || !fps.has(w.id) || omitLoose?.has(w.id)) continue;
    const pieces = looseWallPieces
      ? looseWallPieces(w, plan.doors || [], plan.windows || []).pieces
      : [{ from: 0, to: fps.get(w.id).length, bottom: 0, top: Number(w.height) || 3 }];
    add(w.material, w.id, { type: "wall", id: w.id }, pieces);
  }
  return [...groups.values()].map((g) => {
    const positions = new Float32Array(g.tris * 9);
    let o = 0;
    for (const c of g.chunks) {
      positions.set(c, o);
      o += c.length;
    }
    return { material: g.material, positions, ranges: g.ranges };
  });
}

/** The wall owning triangle `face` of a group from floorWallSolids. */
export function ownerOfFace(group, face) {
  const r = group.ranges;
  let lo = 0,
    hi = r.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (face < r[mid].start) hi = mid - 1;
    else if (face >= r[mid].end) lo = mid + 1;
    else return r[mid];
  }
  return null;
}
