// Authoritative wall topology for one floor.
//
// Walls (`plan.interiorWalls`) are the engineering source of truth: each keeps
// its own material, height, thickness, RF properties and hosted doors/windows.
// A room found from walls is a *face* of the planar wall graph: it is stored as
// a polygon room with `wallBound: true` and the ids of the walls around it
// (`wallIds`). Such a room emits no walls of its own (see wallGraph.js), so the
// 2D view, the 3D view, the ray-tracing export, the router and the reports all
// keep reading the very same wall records before and after a room is created.
//
// Every edit runs as one transaction over the floor:
//   1. planarize: split walls where they cross or where an end lands on another
//      wall (T, L, X junctions), snap near-miss ends onto the wall they touch,
//      drop pieces that duplicate an existing wall (collinear overlaps), and
//      move hosted openings onto the piece they now sit on;
//   2. faces: walk the half-edge graph after removing bridges (dangling walls
//      and walls joining two separate loops never bound a face), attach the
//      outer loops of separate components as holes of the face around them;
//   3. reconcile: match the new faces against the existing wall-bound rooms by
//      overlapping area, deterministically keeping ids, names and metadata on a
//      split, a merge or a reshape.
// Building boundaries and rooms drawn with the room tools ("legacy" rooms,
// whose edges are their walls) take part in the graph as read-only edges. A
// legacy room is converted to walls ("adopted") only when an edit creates a
// face inside it, so that a partition can split it.

import { pointsOf } from "./geometry.js";
import {
  mergeTwoWalls,
  openingsOntoRoom,
  openingsOntoWalls,
  wallsFromRoom,
} from "./wallRoom.js";
import { insetRing, ownThickness, wallThicknessOf } from "./wallSolids.js";

export const TOPOLOGY_TOLERANCE = 0.03; // metres: ends closer than this meet
export const MIN_WALL_LENGTH = 0.015;
export const MIN_ROOM_AREA = 0.25;

const num = (v) => Number(v) || 0;
const finite = (...values) => values.every((v) => Number.isFinite(Number(v)));
const wallLength = (w) =>
  Math.hypot(num(w.x2) - num(w.x1), num(w.z2) - num(w.z1));
const cross = (ax, az, bx, bz) => ax * bz - az * bx;
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
export const isWallBound = (room) => Boolean(room?.wallBound);
const onFloor = (floorId) => (item) => item.floorId === floorId;

// ---- small polygon helpers ---------------------------------------------------

export function signedArea(points) {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i],
      q = points[(i + 1) % points.length];
    sum += p.x * q.z - q.x * p.z;
  }
  return sum / 2;
}

function ringContains(ring, x, z) {
  let yes = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
    if (
      ring[i].z > z !== ring[j].z > z &&
      x <
        ((ring[j].x - ring[i].x) * (z - ring[i].z)) / (ring[j].z - ring[i].z) +
          ring[i].x
    )
      yes = !yes;
  return yes;
}

/** Is (x, z) inside the outer ring and outside every hole? */
export function faceContains(face, x, z) {
  return (
    ringContains(face.points, x, z) &&
    !(face.holes || []).some((h) => ringContains(h, x, z))
  );
}

const roomRings = (room) => ({
  points: pointsOf(room),
  holes: room.holes || [],
});

function removeCollinear(points) {
  let result = points;
  let changed = true;
  while (changed && result.length > 3) {
    changed = false;
    result = result.filter((p, i) => {
      const a = result[(i - 1 + result.length) % result.length];
      const b = result[(i + 1) % result.length];
      const c = cross(p.x - a.x, p.z - a.z, b.x - p.x, b.z - p.z);
      const dot = (p.x - a.x) * (b.x - p.x) + (p.z - a.z) * (b.z - p.z);
      const straight =
        Math.abs(c) <= 1e-9 * Math.max(1, dist(a, b) ** 2) && dot >= 0;
      if (straight && !changed) {
        changed = true;
        return false;
      }
      return true;
    });
  }
  return result;
}

/** A point guaranteed inside the face (and outside its holes), or null. */
export function interiorPoint(face) {
  const rings = [face.points, ...(face.holes || [])];
  const zs = face.points.map((p) => p.z);
  const minZ = Math.min(...zs),
    maxZ = Math.max(...zs);
  let best = null;
  for (const f of [0.5, 0.31, 0.69, 0.17, 0.83, 0.42, 0.58, 0.08, 0.92]) {
    const z = minZ + (maxZ - minZ) * f;
    const xs = [];
    for (const ring of rings)
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i],
          b = ring[(i + 1) % ring.length];
        if (a.z > z !== b.z > z)
          xs.push(a.x + ((z - a.z) * (b.x - a.x)) / (b.z - a.z));
      }
    xs.sort((p, q) => p - q);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const width = xs[i + 1] - xs[i];
      if (!best || width > best.width)
        best = { width, x: (xs[i] + xs[i + 1]) / 2, z };
    }
  }
  return best && best.width > 1e-6 ? { x: best.x, z: best.z } : null;
}

// Sample points spread over a face (grid + one interior point); each sample
// stands for an equal share of the face's area.
function faceSamples(face, target = 160) {
  const xs = face.points.map((p) => p.x),
    zs = face.points.map((p) => p.z);
  const minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minZ = Math.min(...zs),
    maxZ = Math.max(...zs);
  const step = Math.max(
    1e-3,
    Math.sqrt(((maxX - minX) * (maxZ - minZ)) / target),
  );
  const out = [];
  for (let x = minX + step / 2; x < maxX; x += step)
    for (let z = minZ + step / 2; z < maxZ; z += step)
      if (faceContains(face, x, z)) out.push({ x, z });
  const inner = interiorPoint(face);
  if (inner) out.push(inner);
  return out;
}

// ---- vertex clustering -----------------------------------------------------------

function vertexRegistry(tolerance) {
  const vertices = [];
  const buckets = new Map();
  const cell = Math.max(tolerance, 1e-6);
  const key = (cx, cz) => `${cx},${cz}`;
  return {
    vertices,
    get(point) {
      const x = Number(point.x),
        z = Number(point.z);
      const cx = Math.floor(x / cell),
        cz = Math.floor(z / cell);
      let nearest = null;
      for (let ix = cx - 1; ix <= cx + 1; ix++)
        for (let iz = cz - 1; iz <= cz + 1; iz++)
          for (const index of buckets.get(key(ix, iz)) || []) {
            const d = Math.hypot(vertices[index].x - x, vertices[index].z - z);
            if (d <= tolerance && (!nearest || d < nearest.d))
              nearest = { index, d };
          }
      if (nearest) return nearest.index;
      const index = vertices.push({ x, z }) - 1;
      const k = key(cx, cz);
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(index);
      return index;
    },
  };
}

// ---- planarization ------------------------------------------------------------------

const segOf = (w, virtual, active) => ({
  id: w.id,
  a: { x: num(w.x1), z: num(w.z1) },
  b: { x: num(w.x2), z: num(w.z2) },
  virtual,
  active,
});

// Split parameters and end snaps of every segment against every other one. A
// split or snap is "active" when one of the two segments is active (part of the
// edit); only active ones change wall records, all of them shape the graph.
function relateSegments(segs, tol) {
  const splits = segs.map(() => []); // [{ t, active }]
  const snaps = segs.map(() => ({})); // { a?: point, b?: point } (active only)
  const order = segs
    .map((s, i) => ({
      i,
      lo: Math.min(s.a.x, s.b.x) - tol,
      hi: Math.max(s.a.x, s.b.x) + tol,
    }))
    .sort((p, q) => p.lo - q.lo);
  const len = segs.map((s) => dist(s.a, s.b));
  const at = (s, t) => ({
    x: s.a.x + (s.b.x - s.a.x) * t,
    z: s.a.z + (s.b.z - s.a.z) * t,
  });
  const touch = (i, t, point, active) => {
    if (t * len[i] <= tol) {
      if (active && !segs[i].virtual && !snaps[i].a) snaps[i].a = point;
    } else if ((1 - t) * len[i] <= tol) {
      if (active && !segs[i].virtual && !snaps[i].b) snaps[i].b = point;
    } else splits[i].push({ t, active });
  };
  for (let m = 0; m < order.length; m++) {
    const i = order[m].i,
      P = segs[i];
    const pMinZ = Math.min(P.a.z, P.b.z) - tol,
      pMaxZ = Math.max(P.a.z, P.b.z) + tol;
    for (let n = m + 1; n < order.length && order[n].lo <= order[m].hi; n++) {
      const j = order[n].i,
        Q = segs[j];
      if (P.virtual && Q.virtual) continue; // read-only edges only matter against walls
      if (Math.max(Q.a.z, Q.b.z) < pMinZ || Math.min(Q.a.z, Q.b.z) > pMaxZ)
        continue;
      const active = P.active || Q.active;
      const rx = P.b.x - P.a.x,
        rz = P.b.z - P.a.z,
        sx = Q.b.x - Q.a.x,
        sz = Q.b.z - Q.a.z;
      const denom = cross(rx, rz, sx, sz);
      const qpx = Q.a.x - P.a.x,
        qpz = Q.a.z - P.a.z;
      if (Math.abs(denom) / (len[i] * len[j]) > 1e-4) {
        const t = cross(qpx, qpz, sx, sz) / denom,
          u = cross(qpx, qpz, rx, rz) / denom;
        if (
          t * len[i] < -tol ||
          (t - 1) * len[i] > tol ||
          u * len[j] < -tol ||
          (u - 1) * len[j] > tol
        )
          continue;
        const tc = Math.max(0, Math.min(1, t)),
          uc = Math.max(0, Math.min(1, u));
        // the junction is where the two lines meet: a near-miss end snaps onto it
        const X = at(P, t);
        touch(i, tc, X, active);
        touch(j, uc, X, active);
        continue;
      }
      // parallel: only collinear segments (within tolerance) interact
      const off = (p) =>
        Math.abs(cross(rx, rz, p.x - P.a.x, p.z - P.a.z)) / len[i];
      if (off(Q.a) > tol || off(Q.b) > tol) continue;
      const tOn = (s, l, p) =>
        ((p.x - s.a.x) * (s.b.x - s.a.x) + (p.z - s.a.z) * (s.b.z - s.a.z)) /
        (l * l);
      for (const p of [Q.a, Q.b]) {
        const t = tOn(P, len[i], p);
        if (t * len[i] > tol && (1 - t) * len[i] > tol)
          splits[i].push({ t, active });
      }
      for (const p of [P.a, P.b]) {
        const u = tOn(Q, len[j], p);
        if (u * len[j] > tol && (1 - u) * len[j] > tol)
          splits[j].push({ t: u, active });
      }
    }
  }
  return { splits, snaps, len };
}

function cutsOf(list, len, tol) {
  const ts = list.map((s) => s.t).sort((p, q) => p - q);
  const cuts = [];
  for (const t of ts) {
    const prev = cuts.length ? cuts[cuts.length - 1] : 0;
    if ((t - prev) * len > tol && (1 - t) * len > tol) cuts.push(t);
  }
  return cuts;
}

// Where an opening of the original wall lands: the piece holding its centre.
// targets: [{ id, from, to, map(offsetOnOriginal) -> offset on target, length }]
function rehostOpening(o, targets, warnings) {
  const width = num(o.width);
  const centre = num(o.offset) + width / 2;
  let t = targets.find((p) => centre >= p.from - 1e-9 && centre <= p.to + 1e-9);
  if (!t)
    t = targets.reduce((best, p) => {
      const d = Math.min(Math.abs(centre - p.from), Math.abs(centre - p.to));
      return !best || d < best.d ? { ...p, d } : best;
    }, null);
  if (!t) return o;
  // a new wall through the opening: it stays on the side holding its centre,
  // flagged for review (never silently moved or cut)
  const start = num(o.offset),
    end = start + width;
  const crossed = targets.some(
    (p) =>
      (p.from > start + 1e-6 && p.from < end - 1e-6) ||
      (p.to > start + 1e-6 && p.to < end - 1e-6),
  );
  const notes = [];
  let fitWidth = width;
  if (width > t.length + 1e-6) {
    // wider than what is left of its wall: it would hang past the corner
    fitWidth = Math.round(t.length * 1e4) / 1e4;
    notes.push(
      `A wall now crosses this ${o.kind || "opening"}; it was narrowed from ${width} m to ${fitWidth} m to fit its wall. Check it.`,
    );
    warnings.push(
      `Opening ${o.id} was narrowed from ${width} m to ${fitWidth} m: a wall now crosses it.`,
    );
  } else if (crossed) {
    notes.push(
      "A wall now crosses this opening; it was kept on the side holding its centre. Check it.",
    );
    warnings.push(`A wall now crosses opening ${o.id}; it was kept on one side and marked for review.`);
  }
  const offset = Math.max(
    0,
    Math.min(Math.max(0, t.length - fitWidth), t.map(num(o.offset), width)),
  );
  if (!notes.length && t.id === o.wallId && Math.abs(offset - num(o.offset)) < 1e-9)
    return o;
  return {
    ...o,
    wallId: t.id,
    offset,
    ...(notes.length
      ? {
          width: fitWidth,
          ...(fitWidth !== width ? { originalWidth: o.originalWidth ?? width } : {}),
          needsReview: true,
          reviewNotes: [...(o.reviewNotes || []), ...notes],
        }
      : {}),
  };
}

// Openings whose wall was dropped this transaction as a duplicate of a legacy
// room's side move onto that side (as room openings); one lying on the
// building boundary (which carries no openings) stays as it was, flagged.
function rescueOrphanOpenings(plan, floorId, beforeWalls, warnings) {
  const wallIds = new Set((plan.interiorWalls || []).map((w) => w.id));
  const oldWalls = new Map(beforeWalls.map((w) => [w.id, w]));
  const legacy = (plan.rooms || []).filter(
    (r) => r.floorId === floorId && !isWallBound(r) && r.walls !== false && r.shape !== "circle",
  );
  const fix = (o) => {
    if (!o.wallId || wallIds.has(o.wallId) || !oldWalls.has(o.wallId)) return o;
    const w = oldWalls.get(o.wallId);
    const len = wallLength(w) || 1;
    const at = (d) => ({
      x: num(w.x1) + ((num(w.x2) - num(w.x1)) * d) / len,
      z: num(w.z1) + ((num(w.z2) - num(w.z1)) * d) / len,
    });
    const s = at(num(o.offset)),
      e = at(num(o.offset) + num(o.width));
    const onEdge = (r) => {
      const pts = pointsOf(r);
      return pts.some((a, i) => {
        const b = pts[(i + 1) % pts.length];
        const l = dist(a, b) || 1;
        const off = (p) =>
          Math.abs((b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x)) / l;
        return off(s) <= TOPOLOGY_TOLERANCE && off(e) <= TOPOLOGY_TOLERANCE;
      });
    };
    const room = legacy.find(onEdge);
    if (room) {
      warnings.push(
        `Opening ${o.id} moved onto ${room.name || "a room"}'s side: its wall was merged into that side.`,
      );
      return openingsOntoRoom(room, [w], [o])[0];
    }
    warnings.push(
      `Opening ${o.id}'s wall was merged into the building boundary, which carries no openings; it is kept and marked for review.`,
    );
    return {
      ...o,
      needsReview: true,
      reviewNotes: [
        ...(o.reviewNotes || []),
        "Its wall was merged into the building boundary. Place it on a wall again.",
      ],
    };
  };
  return {
    ...plan,
    doors: (plan.doors || []).map(fix),
    windows: (plan.windows || []).map(fix),
  };
}

/**
 * Planarize the walls of one floor against each other and against read-only
 * edges (building boundary, legacy room sides).
 *
 * walls: wall records; on a duplicate the earlier wall wins, and a wall
 *   duplicating a read-only edge is dropped (that edge already is a wall).
 * virtual: read-only edges [{ id, x1, z1, x2, z2 }].
 * active: Set of ids of walls taking part in the edit (default: all). Wall
 *   records are only split, snapped or dropped where an active wall is
 *   involved, so an edit never renumbers unrelated walls. The graph is always
 *   fully split.
 * apply: false leaves every wall record untouched (pointer drags).
 *
 * Returns { walls, edges: [{ a, b, va, vb, ids, virtual }], vertices,
 *   splits: { [oldId]: [pieceIds] }, removed: [ids], doors, windows, warnings }.
 */
export function planarizeWalls(
  walls,
  virtual = [],
  {
    tolerance = TOPOLOGY_TOLERANCE,
    makeId,
    apply = true,
    active = null,
    doors = [],
    windows = [],
  } = {},
) {
  const tol = Math.max(1e-6, Number(tolerance) || TOPOLOGY_TOLERANCE);
  const warnings = [];
  const usable = (w) =>
    w?.id && finite(w.x1, w.z1, w.x2, w.z2) && wallLength(w) >= MIN_WALL_LENGTH;
  const isActive = (id) => apply && (!active || active.has(id));
  const segs = [
    ...virtual.filter(usable).map((e) => segOf(e, true, false)),
    ...walls.filter(usable).map((w) => segOf(w, false, isActive(w.id))),
  ];
  const { splits, snaps, len } = relateSegments(segs, tol);
  const registry = vertexRegistry(tol);
  const along = (s, t) => ({
    x: s.a.x + (s.b.x - s.a.x) * t,
    z: s.a.z + (s.b.z - s.a.z) * t,
  });

  // data pieces: active cuts and snaps only
  const dataPieces = segs.map((s, i) => {
    if (s.virtual || !apply) return [];
    const start = snaps[i].a || s.a,
      end = snaps[i].b || s.b;
    const stops = [
      0,
      ...cutsOf(
        splits[i].filter((c) => c.active),
        len[i],
        tol,
      ),
      1,
    ];
    const point = (t) => (t === 0 ? start : t === 1 ? end : along(s, t));
    const out = [];
    for (let k = 0; k + 1 < stops.length; k++) {
      const a = point(stops[k]),
        b = point(stops[k + 1]);
      if (dist(a, b) < MIN_WALL_LENGTH) continue;
      out.push({
        seg: i,
        t0: stops[k],
        t1: stops[k + 1],
        a,
        b,
        id: null,
        dropped: false,
        host: null,
      });
    }
    return out;
  });
  // graph pieces: every cut; each maps to the data piece that contains it
  const edgeByKey = new Map();
  const graphPieces = [];
  segs.forEach((s, i) => {
    const start = (apply && snaps[i].a) || s.a,
      end = (apply && snaps[i].b) || s.b;
    const stops = [0, ...cutsOf(splits[i], len[i], tol), 1];
    const point = (t) => (t === 0 ? start : t === 1 ? end : along(s, t));
    for (let k = 0; k + 1 < stops.length; k++) {
      const a = point(stops[k]),
        b = point(stops[k + 1]);
      if (dist(a, b) < MIN_WALL_LENGTH) continue;
      const va = registry.get(a),
        vb = registry.get(b);
      if (va === vb) continue;
      const mid = (stops[k] + stops[k + 1]) / 2;
      const data =
        dataPieces[i].find((d) => mid >= d.t0 && mid <= d.t1) || null;
      const key = va < vb ? `${va}:${vb}` : `${vb}:${va}`;
      const piece = { seg: i, va, vb, data, edge: null, duplicate: false };
      const edge = edgeByKey.get(key);
      if (edge) {
        piece.edge = edge;
        piece.duplicate = true;
        edge.pieces.push(piece);
      } else {
        const created = {
          va,
          vb,
          owner: piece,
          pieces: [piece],
          virtual: s.virtual,
        };
        edgeByKey.set(key, created);
        piece.edge = created;
      }
      graphPieces.push(piece);
    }
  });

  let outWalls = walls,
    outDoors = doors,
    outWindows = windows;
  const splitMap = {};
  const removed = [];
  if (apply) {
    // a stretch already owned by an earlier wall or a read-only edge is dropped
    // from the later wall, when the later wall is part of the edit
    for (const piece of graphPieces)
      if (piece.duplicate && piece.data && segs[piece.seg].active) {
        piece.data.dropped = true;
        piece.data.host = piece.edge.owner;
      }
    const segIndex = new Map(
      segs.map((s, i) => [s.virtual ? `v:${s.id}` : s.id, i]),
    );
    outWalls = [];
    for (const w of walls) {
      const i = segIndex.get(w.id);
      if (i === undefined) {
        outWalls.push(w);
        continue;
      }
      const list = dataPieces[i];
      const unchanged =
        list.length === 1 &&
        !list[0].dropped &&
        list[0].t0 === 0 &&
        list[0].t1 === 1 &&
        !snaps[i].a &&
        !snaps[i].b;
      if (unchanged) {
        list[0].id = w.id;
        outWalls.push(w);
        continue;
      }
      let first = true;
      for (const d of list) {
        if (d.dropped) continue;
        d.id = first ? w.id : makeId ? makeId() : `${w.id}~${d.t0.toFixed(6)}`;
        first = false;
        outWalls.push({
          ...w,
          id: d.id,
          x1: d.a.x,
          z1: d.a.z,
          x2: d.b.x,
          z2: d.b.z,
        });
      }
      splitMap[w.id] = list.filter((d) => !d.dropped).map((d) => d.id);
      if (!splitMap[w.id].length) removed.push(w.id);
    }
    // openings follow their stretch, now that every piece has its final id
    for (const w of walls) {
      const i = segIndex.get(w.id);
      if (i === undefined || !splitMap[w.id]) continue;
      if (
        !outDoors.some((o) => o.wallId === w.id) &&
        !outWindows.some((o) => o.wallId === w.id)
      )
        continue;
      const s = segs[i];
      const targets = [];
      for (const d of dataPieces[i]) {
        const from = d.t0 * len[i],
          to = d.t1 * len[i];
        if (!d.dropped) {
          targets.push({
            id: d.id,
            from,
            to,
            length: dist(d.a, d.b),
            map: (offset) => offset - from,
          });
          continue;
        }
        const host = d.host?.data;
        if (!host?.id) continue; // the stretch is a boundary / legacy room side
        const hs = segs[host.seg];
        const hostLen = dist(host.a, host.b);
        const ux = (host.b.x - host.a.x) / (hostLen || 1),
          uz = (host.b.z - host.a.z) / (hostLen || 1);
        const sameWay =
          (hs.b.x - hs.a.x) * (s.b.x - s.a.x) +
            (hs.b.z - hs.a.z) * (s.b.z - s.a.z) >
          0;
        targets.push({
          id: host.id,
          from,
          to,
          length: hostLen,
          map: (offset, width) => {
            // the opening's start point on the original wall, measured along the host
            const p = along(s, offset / len[i]);
            const q = along(s, (offset + width) / len[i]);
            const ta = (p.x - host.a.x) * ux + (p.z - host.a.z) * uz,
              tb = (q.x - host.a.x) * ux + (q.z - host.a.z) * uz;
            return sameWay ? ta : Math.min(ta, tb);
          },
        });
      }
      if (targets.length) {
        outDoors = outDoors.map((o) =>
          o.wallId === w.id ? rehostOpening(o, targets, warnings) : o,
        );
        outWindows = outWindows.map((o) =>
          o.wallId === w.id ? rehostOpening(o, targets, warnings) : o,
        );
      }
      // else: the whole wall lay on a room side or the boundary; its openings
      // are moved there after the transaction (rescueOrphanOpenings)
    }
  }
  const edges = [...edgeByKey.values()].map((e) => {
    const ids = [];
    for (const p of e.pieces) {
      const s = segs[p.seg];
      if (s.virtual || !apply) ids.push(s.id);
      else if (p.data && !p.data.dropped && p.data.id) ids.push(p.data.id);
    }
    return {
      a: registry.vertices[e.va],
      b: registry.vertices[e.vb],
      va: e.va,
      vb: e.vb,
      ids: [...new Set(ids)],
      virtual: e.virtual,
    };
  });
  // a dropped duplicate stretch whose wall differs from the one that stays
  // (material, height, thickness): reported, never lost silently
  const conflicts = [];
  if (apply) {
    const byId = new Map(walls.map((w) => [w.id, w]));
    for (const d of dataPieces.flat()) {
      if (!d.dropped || !d.host) continue;
      const lost = byId.get(segs[d.seg].id);
      const hs = segs[d.host.seg];
      if (!lost || !hs) continue;
      const kept = hs.virtual
        ? { type: "edge", id: hs.id }
        : { type: "wall", id: d.host.data?.id || hs.id, record: byId.get(hs.id) };
      conflicts.push({
        a: d.a,
        b: d.b,
        lost: {
          wallId: lost.id,
          material: lost.material || "drywall",
          height: num(lost.height) || 3,
          thickness: ownThickness(lost),
        },
        kept,
      });
    }
  }
  // ends of dropped duplicate stretches: the wall that stays may have been cut
  // there only because of the duplicate, and can join up again
  const dropPoints = apply
    ? dataPieces
        .flat()
        .filter((d) => d.dropped)
        .flatMap((d) => [d.a, d.b])
    : [];
  return {
    walls: outWalls,
    edges,
    vertices: registry.vertices,
    splits: splitMap,
    removed,
    dropPoints,
    doors: outDoors,
    windows: outWindows,
    conflicts,
    warnings,
  };
}

// ---- faces -------------------------------------------------------------------------

// Bridges (edges on no cycle: dangling walls, walls joining separate loops).
function bridgeEdges(vertexCount, edges) {
  const adj = Array.from({ length: vertexCount }, () => []);
  edges.forEach((e, i) => {
    adj[e.va].push([e.vb, i]);
    adj[e.vb].push([e.va, i]);
  });
  const disc = new Array(vertexCount).fill(-1),
    low = new Array(vertexCount).fill(0);
  const bridges = new Set();
  let time = 0;
  for (let root = 0; root < vertexCount; root++) {
    if (disc[root] >= 0 || !adj[root].length) continue;
    const stack = [[root, -1, 0]];
    disc[root] = low[root] = time++;
    while (stack.length) {
      const top = stack[stack.length - 1];
      const [v, parentEdge] = top;
      if (top[2] < adj[v].length) {
        const [w, ei] = adj[v][top[2]++];
        if (ei === parentEdge) continue;
        if (disc[w] < 0) {
          disc[w] = low[w] = time++;
          stack.push([w, ei, 0]);
        } else low[v] = Math.min(low[v], disc[w]);
      } else {
        stack.pop();
        if (stack.length) {
          const u = stack[stack.length - 1][0];
          low[u] = Math.min(low[u], low[v]);
          if (low[v] > disc[u]) bridges.add(parentEdge);
        }
      }
    }
  }
  return bridges;
}

/**
 * Bounded faces of a planar edge set (as returned by planarizeWalls).
 * Each face: { points, holes: [points], area, ids: [source ids on its outer
 * loop and holes], edges: [{ a, b, ids }], key }.
 */
export function facesFromEdges(
  edges,
  vertices,
  { minArea = MIN_ROOM_AREA } = {},
) {
  const bridges = bridgeEdges(vertices.length, edges);
  const live = edges.filter((_, i) => !bridges.has(i));
  if (live.length < 3) return [];
  // components (union-find) so that a separate loop can become a hole
  const parent = vertices.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (const e of live) parent[find(e.va)] = find(e.vb);

  const half = [];
  const outgoing = vertices.map(() => []);
  for (const e of live) {
    const f = half.length;
    half.push({ from: e.va, to: e.vb, twin: f + 1, edge: e });
    half.push({ from: e.vb, to: e.va, twin: f, edge: e });
    outgoing[e.va].push(f);
    outgoing[e.vb].push(f + 1);
  }
  outgoing.forEach((list, v) => {
    const o = vertices[v];
    const angle = (h) =>
      Math.atan2(vertices[half[h].to].z - o.z, vertices[half[h].to].x - o.x);
    list.sort((p, q) => angle(p) - angle(q));
  });
  const visited = new Uint8Array(half.length);
  const cycles = [];
  for (let start = 0; start < half.length; start++) {
    if (visited[start]) continue;
    const loop = [];
    let current = start;
    let closed = false;
    for (let steps = 0; steps <= half.length; steps++) {
      if (visited[current]) {
        closed = current === start;
        break;
      }
      visited[current] = 1;
      loop.push(current);
      const h = half[current];
      const around = outgoing[h.to];
      const at = around.indexOf(h.twin);
      current = around[(at - 1 + around.length) % around.length];
    }
    if (!closed || loop.length < 3) continue;
    const pts = loop.map((h) => vertices[half[h].from]);
    cycles.push({
      points: pts,
      signed: signedArea(pts),
      component: find(half[loop[0]].from),
      edges: loop.map((h) => half[h].edge),
    });
  }
  const faces = cycles
    .filter((c) => c.signed > 1e-9)
    .map((c) => ({
      points: removeCollinear(c.points),
      outerArea: c.signed,
      component: c.component,
      holes: [],
      holeEdges: [],
      edges: c.edges,
    }));
  // outer loops of components (negative winding) are holes of the smallest face
  // of another component that contains them
  for (const c of cycles) {
    if (c.signed >= -1e-9 || -c.signed < minArea) continue;
    const probe = interiorPoint({ points: c.points }) || c.points[0];
    let host = null;
    for (const f of faces)
      if (
        f.component !== c.component &&
        f.outerArea > -c.signed &&
        ringContains(f.points, probe.x, probe.z)
      )
        if (!host || f.outerArea < host.outerArea) host = f;
    if (host) {
      host.holes.push(removeCollinear([...c.points].reverse()));
      host.holeEdges.push(...c.edges);
    }
  }
  return faces
    .map((f) => {
      const holeArea = f.holes.reduce((s, h) => s + Math.abs(signedArea(h)), 0);
      const all = [...f.edges, ...f.holeEdges];
      const ids = [...new Set(all.flatMap((e) => e.ids))];
      const min = f.points.reduce((m, p) =>
        p.x < m.x - 1e-9 || (Math.abs(p.x - m.x) <= 1e-9 && p.z < m.z) ? p : m,
      );
      return {
        points: f.points.map((p) => ({ x: p.x, z: p.z })),
        holes: f.holes.map((h) => h.map((p) => ({ x: p.x, z: p.z }))),
        area: f.outerArea - holeArea,
        outerArea: f.outerArea,
        ids,
        edges: all.map((e) => ({
          a: e.a,
          b: e.b,
          ids: e.ids,
          virtual: e.virtual,
        })),
        key: `${min.x.toFixed(4)},${min.z.toFixed(4)}:${f.outerArea.toFixed(4)}`,
      };
    })
    .filter((f) => f.area >= minArea)
    .sort((p, q) => (p.key < q.key ? -1 : p.key > q.key ? 1 : 0));
}

/**
 * Bounded faces of a set of wall-like segments ({ id, x1, z1, x2, z2 }), after
 * planarizing them (crossings and T-junctions become graph vertices).
 * Each face lists `wallIds`: the ids of the segments around it.
 */
export function detectEnclosedFaces(
  walls,
  { tolerance = TOPOLOGY_TOLERANCE, minArea = MIN_ROOM_AREA } = {},
) {
  if (!Array.isArray(walls) || walls.length < 3) return [];
  const { edges, vertices } = planarizeWalls(walls, [], {
    tolerance,
    apply: false,
  });
  return facesFromEdges(edges, vertices, { minArea }).map((f) => ({
    ...f,
    wallIds: f.ids,
  }));
}

// ---- read-only edges -----------------------------------------------------------------

const ROOM_EDGE = "__room:";
const BOUNDARY_EDGE = "__boundary:";
export const isVirtualId = (id) =>
  typeof id === "string" &&
  (id.startsWith(ROOM_EDGE) || id.startsWith(BOUNDARY_EDGE));
const ringEdges = (prefix, id, floorId, points) =>
  points.map((a, i) => {
    const b = points[(i + 1) % points.length];
    return {
      id: `${prefix}${id}:${i}`,
      floorId,
      x1: a.x,
      z1: a.z,
      x2: b.x,
      z2: b.z,
      owner: id,
    };
  });

function virtualEdges(plan, floorId) {
  const out = [];
  for (const b of (plan.boundaries || []).filter(onFloor(floorId)))
    if (b.points?.length >= 3)
      out.push(
        ...ringEdges(
          BOUNDARY_EDGE,
          b.id,
          floorId,
          pointsOf({ shape: "polygon", polygonPoints: b.points }),
        ),
      );
  // a room whose sides are its walls; an open area (walls: false, e.g. a
  // courtyard receiver mask) has no walls and takes no part
  for (const r of (plan.rooms || []).filter(onFloor(floorId)))
    if (!isWallBound(r) && r.walls !== false)
      out.push(...ringEdges(ROOM_EDGE, r.id, floorId, pointsOf(r)));
  return out;
}

// ---- legacy room adoption --------------------------------------------------------------

/** Convert a legacy room (whose sides are its walls) into walls + a wall-bound room. */
export function adoptRoom(plan, roomId, makeId) {
  const room = (plan.rooms || []).find((r) => r.id === roomId);
  if (!room || isWallBound(room)) return { plan, walls: [] };
  const walls = wallsFromRoom(room, plan.wallTypes || {}, makeId);
  if (walls.error) return { plan, walls: [], error: walls.error };
  return {
    walls,
    plan: {
      ...plan,
      rooms: plan.rooms.map((r) =>
        r.id === roomId
          ? {
              ...r,
              shape: "polygon",
              polygonPoints: pointsOf(r),
              wallBound: true,
              wallIds: walls.map((w) => w.id),
            }
          : r,
      ),
      interiorWalls: [...(plan.interiorWalls || []), ...walls],
      doors: openingsOntoWalls(room, walls, plan.doors || []),
      windows: openingsOntoWalls(room, walls, plan.windows || []),
      wallTypes: Object.fromEntries(
        Object.entries(plan.wallTypes || {}).filter(
          ([k]) => !k.startsWith(`${roomId}:`),
        ),
      ),
    },
  };
}

// ---- reconciliation ----------------------------------------------------------------

// Start the outline at the corner nearest the room's previous first corner, so
// corner numbers (vertex handles, edge indices) stay put while walls move.
function alignTo(points, previous) {
  const first = previous?.[0];
  if (!first || points.length < 3) return points;
  let best = 0;
  points.forEach((p, i) => {
    if (dist(p, first) < dist(points[best], first)) best = i;
  });
  return best ? [...points.slice(best), ...points.slice(0, best)] : points;
}

function roomFromFace(faceIn, base, realIds) {
  const face = {
    ...faceIn,
    points: alignTo(faceIn.points, base.wallBound ? base.polygonPoints : null),
  };
  const xs = face.points.map((p) => p.x),
    zs = face.points.map((p) => p.z);
  const room = {
    ...base,
    shape: "polygon",
    polygonPoints: face.points.map((p) => ({ x: p.x, z: p.z })),
    x: Math.min(...xs),
    z: Math.min(...zs),
    width: Math.max(...xs) - Math.min(...xs),
    depth: Math.max(...zs) - Math.min(...zs),
    wallBound: true,
    wallIds: face.ids.filter((id) => realIds.has(id)),
  };
  if (face.holes.length) room.holes = face.holes;
  else delete room.holes;
  return room;
}

const uniqueName = (taken, base) => {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++)
    if (!taken.has(`${base} (${n})`)) return `${base} (${n})`;
};

function samePolygon(room, next) {
  const a = room.polygonPoints || [],
    b = next.polygonPoints;
  if (
    a.length !== b.length ||
    JSON.stringify(room.holes || []) !== JSON.stringify(next.holes || [])
  )
    return false;
  return a.every(
    (p, i) => Math.abs(p.x - b[i].x) < 1e-9 && Math.abs(p.z - b[i].z) < 1e-9,
  );
}

/**
 * Match faces to the floor's wall-bound rooms. Deterministic:
 *  - pairs are ranked by overlapping area, then by the room's order in the plan;
 *  - each room keeps at most one face (the largest overlap) and each face at
 *    most one room id; a split's other faces become new rooms copying the
 *    metadata of the room they came from; a merge keeps the id of the room
 *    with the largest share and removes the others;
 *  - a face that overlaps no room becomes a room only when it is bounded by a
 *    wall changed in this transaction.
 */
function reconcile(
  plan,
  floorId,
  faces,
  { makeId, changed, realIds, preview },
) {
  const rooms = plan.rooms || [];
  const bound = rooms
    .map((r, index) => ({ r, index }))
    .filter(({ r }) => r.floorId === floorId && isWallBound(r));
  const candidates = faces.filter((f) => f.ids.some((id) => realIds.has(id)));
  const pairs = [];
  // fast path: a face bounded by exactly a room's walls is that room (a
  // reshape keeps the wall set; a split or a merge always changes it)
  const signature = (list) => [...list].sort().join("|");
  const bySignature = new Map();
  const byWall = new Map();
  const boxes = new Map();
  for (const entry of bound) {
    const sig = signature(entry.r.wallIds || []);
    if (!bySignature.has(sig)) bySignature.set(sig, []);
    bySignature.get(sig).push(entry);
    for (const id of entry.r.wallIds || []) {
      if (!byWall.has(id)) byWall.set(id, []);
      byWall.get(id).push(entry);
    }
    const pts = pointsOf(entry.r);
    boxes.set(entry.r.id, {
      minX: Math.min(...pts.map((p) => p.x)),
      maxX: Math.max(...pts.map((p) => p.x)),
      minZ: Math.min(...pts.map((p) => p.z)),
      maxZ: Math.max(...pts.map((p) => p.z)),
    });
  }
  const direct = new Set();
  candidates.forEach((face, fi) => {
    const same =
      bySignature.get(signature(face.ids.filter((id) => realIds.has(id)))) ||
      [];
    if (same.length === 1 && !direct.has(same[0].r.id)) {
      direct.add(same[0].r.id);
      pairs.push({
        fi,
        roomId: same[0].r.id,
        index: same[0].index,
        overlap: 1e12 + face.area,
        direct: true,
      });
      face.direct = true;
    }
  });
  candidates.forEach((face, fi) => {
    if (face.direct) return;
    const xs = face.points.map((p) => p.x),
      zs = face.points.map((p) => p.z);
    const fb = {
      minX: Math.min(...xs),
      maxX: Math.max(...xs),
      minZ: Math.min(...zs),
      maxZ: Math.max(...zs),
    };
    const near = bound.filter(({ r }) => {
      if (direct.has(r.id)) return false;
      const b = boxes.get(r.id);
      return (
        b.maxX > fb.minX &&
        b.minX < fb.maxX &&
        b.maxZ > fb.minZ &&
        b.minZ < fb.maxZ
      );
    });
    const sharing = new Set(
      face.ids
        .flatMap((id) => byWall.get(id) || [])
        .filter(({ r }) => !direct.has(r.id)),
    );
    if (!near.length && !sharing.size) return;
    const samples = near.length ? faceSamples(face) : [];
    const share = face.area / Math.max(1, samples.length);
    const hitRooms = new Set();
    for (const { r, index } of near) {
      const rings = roomRings(r);
      let hits = 0;
      for (const s of samples) if (faceContains(rings, s.x, s.z)) hits++;
      if (hits) {
        pairs.push({ fi, roomId: r.id, index, overlap: hits * share });
        hitRooms.add(r.id);
      }
    }
    // no common area (the walls were moved far, e.g. by a whole-floor
    // transform): the walls they share still tie the face to the room
    for (const { r, index } of sharing) {
      if (hitRooms.has(r.id)) continue;
      const own = new Set(r.wallIds || []);
      const common = face.ids.filter((id) => own.has(id)).length;
      if (common && common * 2 >= Math.min(own.size, face.ids.length))
        pairs.push({
          fi,
          roomId: r.id,
          index,
          overlap: common * 1e-9,
          byWalls: true,
        });
    }
  });
  pairs.sort(
    (p, q) => q.overlap - p.overlap || p.index - q.index || p.fi - q.fi,
  );
  const faceRoom = new Map(),
    roomFace = new Map();
  for (const p of pairs) {
    if (faceRoom.has(p.fi) || roomFace.has(p.roomId)) continue;
    faceRoom.set(p.fi, p.roomId);
    roomFace.set(p.roomId, p.fi);
  }
  const byId = new Map(rooms.map((r) => [r.id, r]));
  const taken = new Set(rooms.map((r) => r.name));
  const updated = new Map();
  const created = [];
  const mergedInto = {};
  const splitFrom = {};
  candidates.forEach((face, fi) => {
    const keep = faceRoom.get(fi);
    if (keep) {
      const old = byId.get(keep);
      const next = roomFromFace(face, old, realIds);
      updated.set(
        keep,
        samePolygon(old, next) &&
          JSON.stringify(old.wallIds) === JSON.stringify(next.wallIds)
          ? old
          : next,
      );
      return;
    }
    const parentPair = pairs.find((p) => p.fi === fi && !p.byWalls);
    if (!parentPair && !face.ids.some((id) => changed.has(id))) return;
    if (preview) return; // a drag only reshapes existing rooms
    const parent = parentPair && byId.get(parentPair.roomId);
    const heights = face.ids
      .map((id) => plan.interiorWalls.find((w) => w.id === id))
      .map((w) => Number(w?.height))
      .filter((h) => h > 0);
    const base = parent
      ? {
          ...parent,
          id: makeId(),
          name: uniqueName(taken, parent.name || "Room"),
        }
      : {
          id: makeId(),
          floorId,
          name: uniqueName(taken, `Room ${rooms.length + created.length + 1}`),
          material: "drywall",
          height: heights.length ? Math.max(...heights) : 3,
        };
    taken.add(base.name);
    const room = roomFromFace(face, base, realIds);
    if (parent) splitFrom[room.id] = parent.id;
    created.push(room);
  });
  const removed = [];
  for (const { r } of bound) {
    if (updated.has(r.id)) continue;
    if (preview) continue; // keep the room while dragging; the final commit decides
    removed.push(r.id);
    const into = pairs.find(
      (p) => p.roomId === r.id && !p.byWalls && faceRoom.has(p.fi),
    );
    if (into) mergedInto[r.id] = faceRoom.get(into.fi);
  }
  const gone = new Set(removed);
  const nextRooms = [];
  for (const r of rooms) {
    if (gone.has(r.id)) continue;
    nextRooms.push(updated.get(r.id) || r);
  }
  nextRooms.push(...created);
  return {
    rooms: nextRooms,
    created,
    updated: [...updated.entries()]
      .filter(([id, r]) => r !== byId.get(id))
      .map(([id]) => id),
    removed,
    mergedInto,
    splitFrom,
  };
}

// ---- transactions ------------------------------------------------------------------------

/** Collinear, end-to-end, otherwise identical walls meeting at a free vertex merge. */
function mergeAtVertices(
  walls,
  points,
  tol,
  doors,
  windows,
  allowed = () => true,
) {
  let list = walls,
    d = doors,
    w = windows;
  const compatible = (a, b) => {
    const strip = ({ id, name, x1, z1, x2, z2, ...rest }) =>
      JSON.stringify(Object.entries(rest).sort());
    return strip(a) === strip(b);
  };
  for (const p of points) {
    const ends = list.filter(
      (x) =>
        dist({ x: num(x.x1), z: num(x.z1) }, p) <= tol ||
        dist({ x: num(x.x2), z: num(x.z2) }, p) <= tol,
    );
    if (ends.length !== 2) continue;
    const [a, b] = ends;
    const ax = num(a.x2) - num(a.x1),
      az = num(a.z2) - num(a.z1),
      bx = num(b.x2) - num(b.x1),
      bz = num(b.z2) - num(b.z1);
    if (
      Math.abs(cross(ax, az, bx, bz)) /
        (Math.hypot(ax, az) * Math.hypot(bx, bz)) >
      1e-4
    )
      continue;
    if (!compatible(a, b) || !allowed(a, b)) continue;
    const first = list.indexOf(a) < list.indexOf(b) ? a : b,
      second = first === a ? b : a;
    const doorsMerged = mergeTwoWalls(first, second, d);
    const windowsMerged = mergeTwoWalls(first, second, w);
    d = doorsMerged.items;
    w = windowsMerged.items;
    list = list
      .filter((x) => x.id !== second.id)
      .map((x) => (x.id === first.id ? doorsMerged.wall : x));
  }
  return { walls: list, doors: d, windows: w };
}

/**
 * Run one topology transaction on a floor.
 *
 * plan: the plan *after* the caller's wall edit (walls added/moved/removed).
 * changedIds: walls created or reshaped by the edit (new faces they bound may
 *   become rooms).
 * mergeAt: points where walls were removed; compatible collinear walls meeting
 *   there are merged back into one.
 * preview: no wall splitting, no room created or removed (pointer drags).
 *
 * Returns { plan, created, updated, removed, mergedInto, splits, warnings }.
 */
export function applyTopology(
  plan,
  floorId,
  {
    makeId,
    changedIds = [],
    mergeAt = [],
    tolerance = TOPOLOGY_TOLERANCE,
    preview = false,
  } = {},
) {
  const tol = tolerance;
  let working = plan;
  const changed = new Set(changedIds);
  const warnings = [];
  let splits = {};
  if (!preview && mergeAt.length) {
    const floorWalls = working.interiorWalls.filter(onFloor(floorId));
    const merged = mergeAtVertices(
      floorWalls,
      mergeAt,
      tol,
      working.doors || [],
      working.windows || [],
    );
    working = {
      ...working,
      interiorWalls: replaceFloorWalls(
        working.interiorWalls,
        floorId,
        merged.walls,
      ),
      doors: merged.doors,
      windows: merged.windows,
    };
  }
  // conflicts of passes whose walls were committed (re-joined after a drop)
  const carried = [];
  // every wall seen on the floor in this transaction, for openings whose wall went
  const passWalls = [];
  for (let pass = 0; pass < 4; pass++) {
    const floorWalls = working.interiorWalls.filter(onFloor(floorId));
    passWalls.push(...floorWalls);
    const pl = planarizeWalls(floorWalls, virtualEdges(working, floorId), {
      tolerance: tol,
      makeId,
      apply: !preview,
      active: changed,
      doors: working.doors || [],
      windows: working.windows || [],
    });
    for (const [old, ids] of Object.entries(pl.splits))
      if (changed.has(old)) ids.forEach((id) => changed.add(id));
    const faces = facesFromEdges(pl.edges, pl.vertices);
    const realIds = new Set(pl.walls.filter(onFloor(floorId)).map((w) => w.id));
    if (!preview) {
      // a face inside a legacy room needs that room as walls first (so it can split)
      const legacy = (working.rooms || []).filter(
        (r) =>
          r.floorId === floorId &&
          !isWallBound(r) &&
          r.shape !== "circle" &&
          r.walls !== false,
      );
      const adopt = new Set();
      for (const face of faces) {
        if (!face.ids.some((id) => changed.has(id))) continue;
        const probe = interiorPoint(face);
        if (!probe) continue;
        for (const r of legacy) {
          const ownFace = face.ids.every((id) =>
            id.startsWith(`${ROOM_EDGE}${r.id}:`),
          );
          if (!ownFace && faceContains(roomRings(r), probe.x, probe.z))
            adopt.add(r.id);
        }
      }
      if (adopt.size && pass < 3) {
        for (const id of adopt) {
          const result = adoptRoom(working, id, makeId);
          if (result.error) warnings.push(result.error);
          working = result.plan;
          result.walls.forEach((w) => changed.add(w.id));
        }
        continue;
      }
    }
    splits = mergeSplits(splits, pl.splits);
    warnings.push(...pl.warnings);
    if (!preview && pl.dropPoints.length && pass < 3) {
      // only pieces of one original wall join again (a new wall continuing an
      // old one in line stays its own wall)
      const origin = new Map();
      for (const [old, pieces] of Object.entries(pl.splits))
        for (const p of pieces) origin.set(p, old);
      const sameOrigin = (a, b) =>
        (origin.get(a.id) || a.id) === (origin.get(b.id) || b.id);
      const merged = mergeAtVertices(
        pl.walls.filter(onFloor(floorId)),
        pl.dropPoints,
        tol,
        pl.doors,
        pl.windows,
        sameOrigin,
      );
      if (merged.walls.length !== pl.walls.length) {
        carried.push(...pl.conflicts);
        working = {
          ...working,
          interiorWalls: replaceFloorWalls(
            working.interiorWalls,
            floorId,
            merged.walls,
          ),
          doors: merged.doors,
          windows: merged.windows,
        };
        continue;
      }
    }
    working = {
      ...working,
      interiorWalls: preview
        ? working.interiorWalls
        : replaceFloorWalls(working.interiorWalls, floorId, pl.walls),
      doors: pl.doors,
      windows: pl.windows,
    };
    if (!preview)
      working = rescueOrphanOpenings(working, floorId, passWalls, warnings);
    const conflicts = preview
      ? []
      : recordConflicts(working, floorId, [...carried, ...pl.conflicts], makeId);
    if (conflicts.length) {
      working = {
        ...working,
        wallConflicts: [...(working.wallConflicts || []), ...conflicts],
      };
      for (const c of conflicts)
        warnings.push(
          `Wall ${c.lostWallId} (${c.lostMaterial}, ${c.lostHeight} m) lies on ${c.keptLabel} (${c.keptMaterial}, ${c.keptHeight} m) and was merged into it. ` +
            `The ${c.keptMaterial} wall is kept; choose which one is right in the room's panel.`,
        );
    }
    const rec = reconcile(working, floorId, faces, {
      makeId,
      changed,
      realIds,
      preview,
    });
    return {
      conflicts,
      plan: { ...working, rooms: rec.rooms },
      created: rec.created,
      updated: rec.updated,
      removed: rec.removed,
      mergedInto: rec.mergedInto,
      splitFrom: rec.splitFrom,
      splits,
      warnings,
    };
  }
  return {
    plan: working,
    created: [],
    updated: [],
    removed: [],
    mergedInto: {},
    splitFrom: {},
    splits,
    warnings,
  };
}

// ---- shared-wall conflicts -----------------------------------------------------------
//
// Two walls on the same stretch are one physical wall: the earlier one (or the
// building boundary / an existing room's side) stays. When the one dropped had
// a different material, height or thickness, the difference is kept as a
// record in `plan.wallConflicts` and reported, so nothing is lost silently and
// the user can pick which wall is right (resolveWallConflict).

const RECT_SIDES = ["north", "east", "south", "west"];

/** The wall-like properties of a read-only edge (a legacy room side or boundary). */
function edgeProperties(plan, edgeId) {
  const isRoom = edgeId.startsWith(ROOM_EDGE);
  const rest = edgeId.slice((isRoom ? ROOM_EDGE : BOUNDARY_EDGE).length);
  const cut = rest.lastIndexOf(":");
  const ownerId = rest.slice(0, cut),
    index = Number(rest.slice(cut + 1));
  if (isRoom) {
    const r = (plan.rooms || []).find((x) => x.id === ownerId);
    if (!r) return null;
    const side = r.shape === "rectangle" ? RECT_SIDES[index] : "";
    return {
      type: "room",
      id: ownerId,
      edgeIndex: index,
      side,
      label: `a side of ${r.name || "a room"}`,
      material:
        (side && plan.wallTypes?.[`${r.id}:${side}`]) || r.material || "drywall",
      height: num(r.height) || 3,
      thickness: null,
    };
  }
  const b = (plan.boundaries || []).find((x) => x.id === ownerId);
  if (!b) return null;
  return {
    type: "boundary",
    id: ownerId,
    edgeIndex: index,
    label: "the building boundary",
    material: b.material || "concrete",
    height: num(b.height) || 3,
    thickness: null,
  };
}

function recordConflicts(plan, floorId, raw = [], makeId) {
  const out = [];
  for (const c of raw) {
    let kept;
    if (c.kept.type === "edge") kept = edgeProperties(plan, c.kept.id);
    else {
      const w = c.kept.record;
      if (!w) continue;
      // the kept piece may have joined up again since: name the wall there now
      const id = (plan.interiorWalls || []).some((x) => x.id === c.kept.id)
        ? c.kept.id
        : (plan.interiorWalls || []).find(
            (x) =>
              x.floorId === floorId &&
              coversStretch(x, { x1: c.a.x, z1: c.a.z, x2: c.b.x, z2: c.b.z }, TOPOLOGY_TOLERANCE),
          )?.id || c.kept.id;
      kept = {
        type: "wall",
        id,
        label: `wall ${id}`,
        material: w.material || "drywall",
        height: num(w.height) || 3,
        thickness: ownThickness(w),
      };
    }
    if (!kept) continue;
    const differs =
      kept.material !== c.lost.material ||
      Math.abs(kept.height - c.lost.height) > 1e-6 ||
      (c.lost.thickness != null &&
        Math.abs((kept.thickness ?? -1) - c.lost.thickness) > 1e-6);
    if (!differs) continue;
    // one record per (dropped wall, kept wall): consecutive stretches join
    const same = out.find(
      (o) =>
        o.lostWallId === c.lost.wallId &&
        o.keptType === kept.type &&
        o.keptId === kept.id &&
        (dist({ x: o.x2, z: o.z2 }, c.a) < 1e-6 ||
          dist({ x: o.x2, z: o.z2 }, c.b) < 1e-6),
    );
    if (same) {
      const far = dist({ x: same.x2, z: same.z2 }, c.a) < 1e-6 ? c.b : c.a;
      same.x2 = far.x;
      same.z2 = far.z;
      continue;
    }
    out.push({
      id: makeId ? makeId() : `conflict-${c.lost.wallId}-${out.length}`,
      floorId,
      x1: c.a.x,
      z1: c.a.z,
      x2: c.b.x,
      z2: c.b.z,
      keptType: kept.type,
      keptId: kept.id,
      keptLabel: kept.label,
      ...(kept.side ? { keptSide: kept.side } : {}),
      keptMaterial: kept.material,
      keptHeight: kept.height,
      ...(kept.thickness != null ? { keptThickness: kept.thickness } : {}),
      lostWallId: c.lost.wallId,
      lostMaterial: c.lost.material,
      lostHeight: c.lost.height,
      ...(c.lost.thickness != null ? { lostThickness: c.lost.thickness } : {}),
    });
  }
  return out;
}

// does wall w lie on (part of) the conflict's stretch
function coversStretch(w, c, tol) {
  const a = { x: num(w.x1), z: num(w.z1) },
    b = { x: num(w.x2), z: num(w.z2) };
  const len = dist(a, b);
  if (len < 1e-9) return false;
  const ux = (b.x - a.x) / len,
    uz = (b.z - a.z) / len;
  const off = (p) => Math.abs(ux * (p.z - a.z) - uz * (p.x - a.x));
  const t = (p) => (p.x - a.x) * ux + (p.z - a.z) * uz;
  const p = { x: c.x1, z: c.z1 },
    q = { x: c.x2, z: c.z2 };
  if (off(p) > tol || off(q) > tol) return false;
  const lo = Math.min(t(p), t(q)),
    hi = Math.max(t(p), t(q));
  return hi > tol && lo < len - tol;
}

/**
 * The shared-wall conflicts of a floor; with `room`, those lying on its
 * outline (or its holes).
 */
export function wallConflictsOf(plan, floorId, room = null) {
  const list = (plan.wallConflicts || []).filter((c) => c.floorId === floorId);
  if (!room) return list;
  const rings = [pointsOf(room), ...(room.holes || [])];
  const edges = rings.flatMap((ring) =>
    ring.map((a, i) => {
      const b = ring[(i + 1) % ring.length];
      return { x1: a.x, z1: a.z, x2: b.x, z2: b.z };
    }),
  );
  return list.filter((c) =>
    edges.some((e) => coversStretch(e, c, TOPOLOGY_TOLERANCE)),
  );
}

/**
 * Settle a shared-wall conflict.
 *   choice "kept": the wall that stayed is right; the record is removed.
 *   choice "lost": the dropped wall's material, height (the taller one) and
 *     thickness go onto the shared stretch. A longer wall is cut so only the
 *     shared stretch changes; a legacy room side is converted to walls first.
 * Returns { plan, error?, warnings } (one transaction).
 */
export function resolveWallConflict(plan, conflictId, choice, makeId) {
  const c = (plan.wallConflicts || []).find((x) => x.id === conflictId);
  if (!c) return { plan, error: "That wall conflict no longer exists.", warnings: [] };
  const without = (p) => ({
    ...p,
    wallConflicts: (p.wallConflicts || []).filter((x) => x.id !== conflictId),
  });
  if (choice === "kept") return { plan: without(plan), warnings: [] };
  if (c.keptType === "boundary")
    return {
      plan,
      error:
        "The building boundary keeps its own material; change it on the boundary.",
      warnings: [],
    };
  let working = plan;
  if (c.keptType === "room") {
    const adopted = adoptRoom(plan, c.keptId, makeId);
    if (adopted.error) return { plan, error: adopted.error, warnings: [] };
    working = applyTopology(
      adopted.plan,
      c.floorId,
      { makeId, changedIds: adopted.walls.map((w) => w.id) },
    ).plan;
  }
  // the wall(s) now on the stretch
  const on = working.interiorWalls.filter(
    (w) => w.floorId === c.floorId && coversStretch(w, c, TOPOLOGY_TOLERANCE),
  );
  if (!on.length)
    return { plan, error: "No wall lies on that stretch any more.", warnings: [] };
  const p = { x: c.x1, z: c.z1 },
    q = { x: c.x2, z: c.z2 };
  const nextWalls = [];
  const changed = [];
  let doors = working.doors || [],
    windows = working.windows || [];
  const warnings = [];
  const onIds = new Set(on.map((w) => w.id));
  for (const w of working.interiorWalls) {
    if (!onIds.has(w.id)) {
      nextWalls.push(w);
      continue;
    }
    const a = { x: num(w.x1), z: num(w.z1) },
      b = { x: num(w.x2), z: num(w.z2) };
    const len = dist(a, b);
    const ux = (b.x - a.x) / len,
      uz = (b.z - a.z) / len;
    const t = (r) =>
      Math.max(0, Math.min(len, (r.x - a.x) * ux + (r.z - a.z) * uz));
    const lo = Math.min(t(p), t(q)),
      hi = Math.max(t(p), t(q));
    const at = (s) => ({ x: a.x + ux * s, z: a.z + uz * s });
    const stops = [0];
    for (const s of [lo, hi, len])
      if (s - stops[stops.length - 1] >= MIN_WALL_LENGTH) stops.push(s);
      else if (s === len) stops[stops.length - 1] = len;
    const pieces = [];
    for (let k = 0; k + 1 < stops.length; k++) {
      const from = stops[k],
        to = stops[k + 1];
      const shared = from >= lo - 1e-6 && to <= hi + 1e-6;
      const s = at(from),
        e = at(to);
      const id = k === 0 ? w.id : makeId ? makeId() : `${w.id}~${k}`;
      const piece = { ...w, id, x1: s.x, z1: s.z, x2: e.x, z2: e.z };
      if (shared) {
        piece.material = c.lostMaterial;
        piece.height = Math.max(num(w.height) || 3, c.lostHeight || 3);
        if (c.lostThickness != null) piece.thickness = c.lostThickness;
      }
      pieces.push({ piece, from, to });
    }
    nextWalls.push(...pieces.map((x) => x.piece));
    changed.push(...pieces.map((x) => x.piece.id));
    if (pieces.length > 1) {
      const targets = pieces.map((x) => ({
        id: x.piece.id,
        from: x.from,
        to: x.to,
        length: x.to - x.from,
        map: (offset) => offset - x.from,
      }));
      doors = doors.map((o) =>
        o.wallId === w.id ? rehostOpening(o, targets, warnings) : o,
      );
      windows = windows.map((o) =>
        o.wallId === w.id ? rehostOpening(o, targets, warnings) : o,
      );
    }
  }
  const result = applyTopology(
    without({ ...working, interiorWalls: nextWalls, doors, windows }),
    c.floorId,
    { makeId, changedIds: changed },
  );
  return { plan: result.plan, warnings: [...warnings, ...result.warnings] };
}

// split maps of successive passes, composed: old id -> final piece ids
function mergeSplits(first, second) {
  const out = {};
  for (const [id, pieces] of Object.entries(first))
    out[id] = pieces.flatMap((p) => second[p] || [p]);
  for (const [id, pieces] of Object.entries(second))
    if (!(id in out)) out[id] = pieces;
  return out;
}

function replaceFloorWalls(all, floorId, floorWalls) {
  const out = [];
  let inserted = false;
  for (const w of all || []) {
    if (w.floorId !== floorId) out.push(w);
    else if (!inserted) {
      out.push(...floorWalls);
      inserted = true;
    }
  }
  if (!inserted) out.push(...floorWalls);
  return out;
}

const endsMeet = (wall, other, tol) => {
  const p = [
    [num(wall.x1), num(wall.z1), num(other.x1), num(other.z1)],
    [num(wall.x2), num(wall.z2), num(other.x2), num(other.z2)],
    [num(wall.x1), num(wall.z1), num(other.x2), num(other.z2)],
    [num(wall.x2), num(wall.z2), num(other.x1), num(other.z1)],
  ];
  return (
    (Math.hypot(p[0][0] - p[0][2], p[0][1] - p[0][3]) <= tol &&
      Math.hypot(p[1][0] - p[1][2], p[1][1] - p[1][3]) <= tol) ||
    (Math.hypot(p[2][0] - p[2][2], p[2][1] - p[2][3]) <= tol &&
      Math.hypot(p[3][0] - p[3][2], p[3][1] - p[3][3]) <= tol)
  );
};

/**
 * Add one or more walls (a connected chain) and update rooms.
 * Returns { plan, added, error?, rooms: created rooms, wallIds: final ids of
 * the new walls' pieces, ...applyTopology result }.
 */
export function addWalls(
  plan,
  walls,
  makeId,
  { tolerance = TOPOLOGY_TOLERANCE } = {},
) {
  const list = (Array.isArray(walls) ? walls : [walls]).filter(Boolean);
  for (const w of list)
    if (!finite(w.x1, w.z1, w.x2, w.z2) || wallLength(w) < MIN_WALL_LENGTH)
      return { plan, added: false, error: "Draw a wall at least 1.5 cm long." };
  const floorId = list[0]?.floorId;
  const existing = (plan.interiorWalls || []).filter(onFloor(floorId));
  // the very same wall again: nothing to do. A wall with other properties on
  // an existing one goes through the transaction, which records the conflict.
  const sameWall = (w, x) =>
    endsMeet(w, x, tolerance) &&
    (w.material || "drywall") === (x.material || "drywall") &&
    Math.abs((num(w.height) || 3) - (num(x.height) || 3)) < 1e-6 &&
    ownThickness(w) === ownThickness(x);
  if (list.every((w) => existing.some((x) => sameWall(w, x))))
    return {
      plan,
      added: false,
      error: "A wall already exists along that segment.",
    };
  const next = {
    ...plan,
    interiorWalls: [...(plan.interiorWalls || []), ...list],
  };
  const result = applyTopology(next, floorId, {
    makeId,
    changedIds: list.map((w) => w.id),
    tolerance,
  });
  const finalIds = list.flatMap((w) => result.splits[w.id] || [w.id]);
  const present = new Set(result.plan.interiorWalls.map((w) => w.id));
  const wallIds = finalIds.filter((id) => present.has(id));
  if (!wallIds.length) {
    // every stretch already had a wall: with different properties the
    // difference is kept as a conflict to settle (the walls are unchanged)
    if (result.conflicts?.length)
      return {
        ...result,
        added: true,
        conflictOnly: true,
        rooms: result.created,
        wallIds: [],
      };
    return {
      plan,
      added: false,
      error: "A wall already exists along that segment.",
    };
  }
  return { ...result, added: true, rooms: result.created, wallIds };
}

/** Backwards-compatible single-wall entry point. */
export function addWallAndDetectRooms(plan, wall, makeId, options) {
  return addWalls(plan, [wall], makeId, options);
}

/** Delete walls (and their openings); rooms bounded by them merge or disappear. */
export function deleteWalls(
  plan,
  ids,
  makeId,
  { tolerance = TOPOLOGY_TOLERANCE } = {},
) {
  const gone = new Set(ids);
  const removedWalls = (plan.interiorWalls || []).filter((w) => gone.has(w.id));
  if (!removedWalls.length)
    return {
      plan,
      created: [],
      updated: [],
      removed: [],
      mergedInto: {},
      warnings: [],
    };
  const floorId = removedWalls[0].floorId;
  const mergeAt = removedWalls.flatMap((w) => [
    { x: num(w.x1), z: num(w.z1) },
    { x: num(w.x2), z: num(w.z2) },
  ]);
  const next = {
    ...plan,
    interiorWalls: plan.interiorWalls.filter((w) => !gone.has(w.id)),
    doors: (plan.doors || []).filter((d) => !gone.has(d.wallId)),
    windows: (plan.windows || []).filter((w) => !gone.has(w.wallId)),
    ...(plan.constraints
      ? { constraints: plan.constraints.filter((c) => !gone.has(c.wallId) && !gone.has(c.referenceWallId)) }
      : {}),
  };
  return applyTopology(next, floorId, { makeId, mergeAt, tolerance });
}

// Openings of a wall whose ends moved stay where they were in the plan.
function keepOpeningsInPlace(items, before, after) {
  const old = new Map(before.map((w) => [w.id, w]));
  const now = new Map(after.map((w) => [w.id, w]));
  return items.map((o) => {
    const a = old.get(o.wallId),
      b = now.get(o.wallId);
    if (!a || !b || a === b) return o;
    const la = wallLength(a) || 1,
      lb = wallLength(b) || 1;
    const sx = num(a.x1) + ((num(a.x2) - num(a.x1)) * num(o.offset)) / la,
      sz = num(a.z1) + ((num(a.z2) - num(a.z1)) * num(o.offset)) / la;
    const t =
      ((sx - num(b.x1)) * (num(b.x2) - num(b.x1)) +
        (sz - num(b.z1)) * (num(b.z2) - num(b.z1))) /
      (lb * lb);
    const offset = Math.max(
      0,
      Math.min(Math.max(0, lb - num(o.width)), t * lb),
    );
    return Math.abs(offset - num(o.offset)) < 1e-12 ? o : { ...o, offset };
  });
}

/**
 * Move wall ends. `moves`: [{ x, z, dx, dz }] — every wall end of the floor at
 * (x, z) moves by (dx, dz), so walls joined at a vertex stay joined.
 * `carried`: ids of walls dragged as a whole (their openings ride along);
 * openings of other walls keep their position in the plan.
 */
export function moveWallEnds(
  plan,
  floorId,
  moves,
  { tolerance = TOPOLOGY_TOLERANCE, carried = [] } = {},
) {
  const carry = new Set(carried);
  const before = (plan.interiorWalls || []).filter(onFloor(floorId));
  const shift = (x, z) => {
    for (const m of moves)
      if (Math.hypot(x - m.x, z - m.z) <= tolerance)
        return [x + m.dx, z + m.dz];
    return null;
  };
  const after = before.map((w) => {
    const a = shift(num(w.x1), num(w.z1)),
      b = shift(num(w.x2), num(w.z2));
    if (!a && !b) return w;
    return {
      ...w,
      ...(a ? { x1: a[0], z1: a[1] } : {}),
      ...(b ? { x2: b[0], z2: b[1] } : {}),
    };
  });
  const moved = after.filter((w, i) => w !== before[i] && !carry.has(w.id));
  const keep = (items) =>
    keepOpeningsInPlace(
      items,
      before.filter((w) => !carry.has(w.id)),
      moved,
    );
  return {
    ...plan,
    interiorWalls: replaceFloorWalls(plan.interiorWalls, floorId, after),
    doors: keep(plan.doors || []),
    windows: keep(plan.windows || []),
  };
}

/**
 * Translate walls by (dx, dz). An end that sits on a straight run of two other
 * walls (a T-junction) slides along that run, so a partition moves along its
 * host walls instead of bending them; other joined ends drag their neighbours.
 */
export function moveWalls(
  plan,
  ids,
  dx,
  dz,
  { tolerance = TOPOLOGY_TOLERANCE } = {},
) {
  const set = new Set(ids);
  const selected = (plan.interiorWalls || []).filter((w) => set.has(w.id));
  if (!selected.length) return plan;
  const floorId = selected[0].floorId;
  const floorWalls = plan.interiorWalls.filter(onFloor(floorId));
  const curves = new Set(selected.map((wall) => wall.curve?.id).filter(Boolean));
  const walls = floorWalls.filter((wall) => set.has(wall.id) || curves.has(wall.curve?.id));
  for (const wall of walls) set.add(wall.id);
  const points = [];
  for (const w of walls) {
    for (const p of [
      { x: num(w.x1), z: num(w.z1) },
      { x: num(w.x2), z: num(w.z2) },
    ]) {
      const shared = points.find((q) => dist(p, q) <= tolerance);
      if (!shared) points.push({ ...p, curve: Boolean(w.curve?.id) });
      else if (w.curve?.id) shared.curve = true;
    }
  }
  const moves = points.map((p) => {
    if (p.curve) return { ...p, dx, dz };
    const others = floorWalls.filter(
      (w) =>
        !set.has(w.id) &&
        (dist({ x: num(w.x1), z: num(w.z1) }, p) <= tolerance ||
          dist({ x: num(w.x2), z: num(w.z2) }, p) <= tolerance),
    );
    if (others.length === 2) {
      const [a, b] = others;
      const ax = num(a.x2) - num(a.x1),
        az = num(a.z2) - num(a.z1),
        bx = num(b.x2) - num(b.x1),
        bz = num(b.z2) - num(b.z1);
      const la = Math.hypot(ax, az);
      if (
        la &&
        Math.abs(cross(ax, az, bx, bz)) / (la * Math.hypot(bx, bz)) < 1e-4
      ) {
        const ux = ax / la,
          uz = az / la,
          along = dx * ux + dz * uz;
        return { ...p, dx: ux * along, dz: uz * along };
      }
    }
    return { ...p, dx, dz };
  });
  const moved = moveWallEnds(plan, floorId, moves, { tolerance, carried: set });
  if (!curves.size) return moved;
  const records = new Map();
  const shift = (p) => p && ({ ...p, x: num(p.x) + dx, z: num(p.z) + dz });
  return {
    ...moved,
    interiorWalls: moved.interiorWalls.map((wall) => {
      const curve = wall.curve;
      if (wall.floorId !== floorId || !curves.has(curve?.id)) return wall;
      if (!records.has(curve.id)) records.set(curve.id, {
        ...curve, cx: num(curve.cx) + dx, cz: num(curve.cz) + dz,
        start: shift(curve.start), end: shift(curve.end), through: shift(curve.through),
      });
      return { ...wall, curve: records.get(curve.id) };
    }),
  };
}

// ---- metrics --------------------------------------------------------------------------------

/** Area, perimeter, volume, wall lengths, adjacency and shared walls of a room. */
export function roomMetrics(plan, room) {
  const outer = pointsOf(room);
  const holes = room.holes || [];
  const perimeterOf = (ring) =>
    ring.reduce((s, p, i) => s + dist(p, ring[(i + 1) % ring.length]), 0);
  const area =
    Math.abs(signedArea(outer)) -
    holes.reduce((s, h) => s + Math.abs(signedArea(h)), 0);
  const height = Number(room.height) || 3;
  const walls = isWallBound(room)
    ? (room.wallIds || [])
        .map((id) => (plan.interiorWalls || []).find((w) => w.id === id))
        .filter(Boolean)
    : [];
  const wallIds = new Set(walls.map((w) => w.id));
  const adjacent = (plan.rooms || []).filter(
    (r) =>
      r.id !== room.id &&
      r.floorId === room.floorId &&
      isWallBound(r) &&
      (r.wallIds || []).some((id) => wallIds.has(id)),
  );
  const shared = [...wallIds].filter((id) =>
    adjacent.some((r) => r.wallIds.includes(id)),
  );
  // net floor area: inside the faces of the walls, each at its own thickness
  // (an edge with no wall of its own, e.g. a building boundary, uses the
  // plan's thickness for its material)
  const halfOf = (p, q) => {
    const mid = { x: (p.x + q.x) / 2, z: (p.z + q.z) / 2 };
    const ux = q.x - p.x,
      uz = q.z - p.z,
      len = Math.hypot(ux, uz) || 1;
    for (const w of walls) {
      const a = { x: +w.x1, z: +w.z1 },
        b = { x: +w.x2, z: +w.z2 };
      const wl = dist(a, b) || 1;
      const t = ((mid.x - a.x) * (b.x - a.x) + (mid.z - a.z) * (b.z - a.z)) / (wl * wl);
      const off = Math.abs((b.x - a.x) * (mid.z - a.z) - (b.z - a.z) * (mid.x - a.x)) / wl;
      const parallel = Math.abs((ux * (b.z - a.z) - uz * (b.x - a.x)) / (len * wl)) < 0.02;
      if (t > -0.01 && t < 1.01 && off < 0.05 && parallel) return wallThicknessOf(w, plan) / 2;
    }
    return wallThicknessOf({ material: room.material || "drywall", thickness: room.wallThickness }, plan) / 2;
  };
  const ringOffsets = (ring) => ring.map((p, i) => halfOf(p, ring[(i + 1) % ring.length]));
  const netOuter = insetRing(outer, ringOffsets(outer));
  const netArea = netOuter
    ? Math.max(
        0,
        Math.abs(signedArea(netOuter)) -
          holes.reduce((s, h) => {
            const grown = insetRing(h, ringOffsets(h).map((o) => -o));
            return s + Math.abs(signedArea(grown || h));
          }, 0),
      )
    : 0;
  return {
    area,
    netArea,
    perimeter:
      perimeterOf(outer) + holes.reduce((s, h) => s + perimeterOf(h), 0),
    ceilingHeight: height,
    volume: area * height,
    walls: walls.map((w) => ({
      id: w.id,
      length: wallLength(w),
      material: w.material || "drywall",
      height: Number(w.height) || 3,
      thickness: wallThicknessOf(w, plan),
    })),
    adjacentRoomIds: adjacent.map((r) => r.id),
    sharedWallIds: shared,
  };
}

/**
 * Check a floor's wall-bound rooms against the walls: every referenced wall
 * exists and the room polygon is still a face of the wall graph.
 */
export function validateTopology(
  plan,
  floorId,
  { tolerance = TOPOLOGY_TOLERANCE } = {},
) {
  const issues = [];
  const walls = new Set((plan.interiorWalls || []).map((w) => w.id));
  for (const r of (plan.rooms || []).filter(
    (x) => x.floorId === floorId && isWallBound(x),
  )) {
    const missing = (r.wallIds || []).filter(
      (id) => !walls.has(id) && !isVirtualId(id),
    );
    if (missing.length)
      issues.push({ roomId: r.id, issue: "missing-walls", ids: missing });
    if (Math.abs(signedArea(pointsOf(r))) < MIN_ROOM_AREA)
      issues.push({ roomId: r.id, issue: "degenerate" });
  }
  const pl = planarizeWalls(
    (plan.interiorWalls || []).filter(onFloor(floorId)),
    virtualEdges(plan, floorId),
    {
      tolerance,
      apply: false,
    },
  );
  const faces = facesFromEdges(pl.edges, pl.vertices);
  for (const r of (plan.rooms || []).filter(
    (x) => x.floorId === floorId && isWallBound(x),
  )) {
    const probe = interiorPoint(roomRings(r));
    const face = probe && faces.find((f) => faceContains(f, probe.x, probe.z));
    if (
      !face ||
      Math.abs(
        face.area -
          (Math.abs(signedArea(pointsOf(r))) -
            (r.holes || []).reduce((s, h) => s + Math.abs(signedArea(h)), 0)),
      ) > 0.01
    )
      issues.push({ roomId: r.id, issue: "not-a-face" });
  }
  return issues;
}

/**
 * Re-derive the outline (and holes) of wall-bound rooms from their walls on
 * every floor whose walls, rooms or boundary changed between `before` and
 * `plan`. Never creates, removes or splits anything: it keeps the derived
 * room geometry in step with walls moved by any edit (drag, rotate, move with
 * contents, floor registration ...). Commits happen through applyTopology.
 */
export function syncWallBoundRooms(plan, before = null) {
  const rooms = plan.rooms || [];
  if (!rooms.some(isWallBound)) return plan;
  if (
    before &&
    plan.interiorWalls === before.interiorWalls &&
    plan.rooms === before.rooms &&
    plan.boundaries === before.boundaries
  )
    return plan;
  const floors = [...new Set(rooms.filter(isWallBound).map((r) => r.floorId))];
  let out = plan;
  for (const floorId of floors) {
    if (before) {
      const same = (key) => {
        const a = (plan[key] || []).filter(onFloor(floorId)),
          b = (before[key] || []).filter(onFloor(floorId));
        return a.length === b.length && a.every((x, i) => x === b[i]);
      };
      if (same("interiorWalls") && same("rooms") && same("boundaries"))
        continue;
      // only walls moved (a drag frame): re-derive just the rooms around them
      if (same("rooms") && same("boundaries")) {
        const local = syncRegion(out, before, floorId);
        if (local) {
          out = local;
          continue;
        }
      }
    }
    out = applyTopology(out, floorId, { preview: true }).plan;
  }
  return out;
}

// bounding box helpers for the dirty region
const boxOfPoints = (pts) => {
  let minX = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxZ = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.x > maxX) maxX = p.x;
    if (p.z > maxZ) maxZ = p.z;
  }
  return { minX, minZ, maxX, maxZ };
};
const wallBox = (w) =>
  boxOfPoints([
    { x: num(w.x1), z: num(w.z1) },
    { x: num(w.x2), z: num(w.z2) },
  ]);
const boxesMeet = (a, b, m = 0) =>
  a.minX <= b.maxX + m && b.minX <= a.maxX + m && a.minZ <= b.maxZ + m && b.minZ <= a.maxZ + m;

/**
 * Dirty-region re-derivation for a frame in which only walls changed: the
 * wall-bound rooms that list a changed wall (or whose area a changed wall
 * enters) are reshaped from the walls around them only. Reshaping never
 * changes topology, so a room's new face is bounded by its own walls (moved or
 * not) and lies inside the region of its old outline and the moved walls.
 * Returns the new plan, or null to fall back to the whole floor.
 */
function syncRegion(plan, before, floorId, { maxChanged = 400 } = {}) {
  const now = (plan.interiorWalls || []).filter(onFloor(floorId));
  const old = new Map((before.interiorWalls || []).filter(onFloor(floorId)).map((w) => [w.id, w]));
  const changed = now.filter((w) => old.get(w.id) !== w);
  const nowIds = new Set(now.map((w) => w.id));
  const removed = [...old.keys()].filter((id) => !nowIds.has(id));
  if (removed.length || !changed.length || changed.length > maxChanged) return null;
  const changedIds = new Set(changed.map((w) => w.id));
  const boxes = changed.flatMap((w) => [wallBox(w), old.has(w.id) ? wallBox(old.get(w.id)) : null]).filter(Boolean);
  const floorRooms = (plan.rooms || []).filter(onFloor(floorId));
  const affected = floorRooms.filter(
    (r) =>
      isWallBound(r) &&
      ((r.wallIds || []).some((id) => changedIds.has(id)) ||
        boxes.some((b) => boxesMeet(boxOfPoints(pointsOf(r)), b, TOPOLOGY_TOLERANCE))),
  );
  if (!affected.length) return plan;
  const region = [...boxes, ...affected.map((r) => boxOfPoints(pointsOf(r)))].reduce((a, b) => ({
    minX: Math.min(a.minX, b.minX),
    minZ: Math.min(a.minZ, b.minZ),
    maxX: Math.max(a.maxX, b.maxX),
    maxZ: Math.max(a.maxZ, b.maxZ),
  }));
  const m = 2 * TOPOLOGY_TOLERANCE;
  const sub = {
    ...plan,
    interiorWalls: now.filter((w) => boxesMeet(wallBox(w), region, m)),
    rooms: floorRooms.filter(
      (r) => affected.includes(r) || (!isWallBound(r) && boxesMeet(boxOfPoints(pointsOf(r)), region, m)),
    ),
    boundaries: (plan.boundaries || []).filter(onFloor(floorId)),
  };
  const result = applyTopology(sub, floorId, { preview: true }).plan;
  const updated = new Map(result.rooms.filter((r) => isWallBound(r)).map((r) => [r.id, r]));
  let touched = false;
  const rooms2 = plan.rooms.map((r) => {
    const u = affected.includes(r) && updated.get(r.id);
    if (!u || u === r) return r;
    touched = true;
    return u;
  });
  return touched ? { ...plan, rooms: rooms2 } : plan;
}

/** Floors whose wall-bound rooms no longer match their walls (for load-time checks). */
export function topologyIssues(plan) {
  const floors = [
    ...new Set((plan.rooms || []).filter(isWallBound).map((r) => r.floorId)),
  ];
  return floors.flatMap((floorId) =>
    validateTopology(plan, floorId).map((issue) => ({ floorId, ...issue })),
  );
}
