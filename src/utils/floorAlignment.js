// Lining an imported floor up with a reference floor before it is committed.
//
// The move is rigid: a shift across (x) and down (z) and a turn, never a change
// of size, so the calibrated scale stays as it was. When the reference points
// say the two drawings are not at the same scale, that is reported and left to
// a separate recalibration. The turn is about the centre of the floor picture,
// as the 2D view turns a picture (rotationDeg), so picture and geometry stay
// together. Only the draft geometry of the drawing being imported moves:
// existing floors and equipment are never touched here.

import { pointsOf } from "./geometry.js";

const RAD = Math.PI / 180;
const SIDES = ["north", "east", "south", "west"];
const round = (v) => Math.round(v * 1e6) / 1e6;
export const IDENTITY = Object.freeze({ dx: 0, dz: 0, rotationDeg: 0 });

export const isIdentity = (t) => !t || (Math.abs(t.dx || 0) < 1e-9 && Math.abs(t.dz || 0) < 1e-9 && Math.abs(t.rotationDeg || 0) < 1e-9);

/** The point p after the move: turned by rotationDeg about centre, then shifted by (dx, dz). */
export function movePoint(p, { dx = 0, dz = 0, rotationDeg = 0 } = {}, centre = { x: 0, z: 0 }) {
  const a = rotationDeg * RAD, c = Math.cos(a), s = Math.sin(a);
  const x = p.x - centre.x, z = p.z - centre.z;
  return { x: round(centre.x + x * c - z * s + dx), z: round(centre.z + x * s + z * c + dz) };
}

/**
 * The rigid move that best lays `from` points onto `to` points (least squares,
 * no scaling): pairs [{ from: {x,z}, to: {x,z} }]. One pair gives a shift only.
 * Returns { dx, dz, rotationDeg, scaleRatio, residualM } with the turn about `centre`;
 * scaleRatio (to / from spread) far from 1 means the drawings differ in scale.
 */
export function fitRigid(pairs, centre = { x: 0, z: 0 }, { rotate = true } = {}) {
  const ok = (pairs || []).filter((p) => [p?.from?.x, p?.from?.z, p?.to?.x, p?.to?.z].every(Number.isFinite));
  if (!ok.length) throw new Error("Place at least one pair of reference points.");
  const mean = (list, k) => list.reduce((s, p) => s + p[k], 0) / list.length;
  const fromC = { x: mean(ok.map((p) => p.from), "x"), z: mean(ok.map((p) => p.from), "z") };
  const toC = { x: mean(ok.map((p) => p.to), "x"), z: mean(ok.map((p) => p.to), "z") };
  let angle = 0, spreadFrom = 0, spreadTo = 0;
  if (ok.length > 1) {
    let sxx = 0, sxz = 0;
    // (rotate: false fits a shift only; the spread is still compared to report a scale difference)
    for (const { from, to } of ok) {
      const ax = from.x - fromC.x, az = from.z - fromC.z, bx = to.x - toC.x, bz = to.z - toC.z;
      sxx += ax * bx + az * bz;
      sxz += ax * bz - az * bx;
      spreadFrom += Math.hypot(ax, az);
      spreadTo += Math.hypot(bx, bz);
    }
    if (rotate) angle = Math.atan2(sxz, sxx);
  }
  const rotationDeg = angle / RAD;
  // p' = R (p - centre) + centre + d, with fromC landing on toC
  const turned = movePoint(fromC, { rotationDeg }, centre);
  const t = { dx: toC.x - turned.x, dz: toC.z - turned.z, rotationDeg };
  const residualM = Math.sqrt(ok.reduce((s, { from, to }) => {
    const q = movePoint(from, t, centre);
    return s + (q.x - to.x) ** 2 + (q.z - to.z) ** 2;
  }, 0) / ok.length);
  return {
    dx: round(t.dx), dz: round(t.dz), rotationDeg: round(rotationDeg),
    scaleRatio: spreadFrom > 1e-9 ? round(spreadTo / spreadFrom) : null,
    residualM: round(residualM),
  };
}

/** Where a picture's centre is (the turn is about it). */
export const imageCentre = (image) => ({
  x: (image?.offsetX || 0) + (image?.widthM || 0) / 2,
  z: (image?.offsetZ || 0) + (image?.heightM || 0) / 2,
});

const box = (item, points) => {
  const xs = points.map((p) => p.x), zs = points.map((p) => p.z);
  const x = Math.min(...xs), z = Math.min(...zs);
  return { ...item, x, z, width: round(Math.max(...xs) - x), depth: round(Math.max(...zs) - z) };
};

/**
 * The draft of one drawing after the move: { rooms, interiorWalls, doors,
 * windows, furniture, boundaries } and its picture. Doors and windows keep
 * their place along their wall (a rigid move does not change it). Turned
 * rectangles become polygons, their openings move from sides to edges and
 * their per-side materials are dropped; furniture keeps an upright box around it.
 */
export function moveDraft(draft, image, t) {
  if (isIdentity(t)) return { draft, image };
  const centre = imageCentre(image);
  const mv = (p) => movePoint(p, t, centre);
  const turned = Math.abs(t.rotationDeg || 0) > 1e-9;
  const madePolygon = new Map(); // rectangles that a turn makes polygons: their openings move to edges
  const rooms = (draft.rooms || []).map((room) => {
    const points = pointsOf(room).map(mv);
    if (room.shape === "circle") {
      const c = mv({ x: room.x + room.width / 2, z: room.z + room.depth / 2 });
      return { ...room, x: round(c.x - room.width / 2), z: round(c.z - room.depth / 2) };
    }
    const placed = box(room, points);
    if (turned && room.shape !== "polygon") madePolygon.set(room.id, room);
    return turned || room.shape === "polygon" ? { ...placed, shape: "polygon", polygonPoints: points } : placed;
  });
  // A rectangle measures north / south openings from its left end and east / west ones from its
  // top end; a polygon edge runs from one corner to the next (south and west the other way).
  const onEdges = (list) => (list || []).map((o) => {
    const room = madePolygon.get(o.roomId);
    const i = room ? SIDES.indexOf(o.wallSide) : -1;
    if (i < 0) return o;
    const length = i % 2 === 0 ? Number(room.width) : Number(room.depth);
    const offset = Number(o.offset || 0);
    const { wallSide, ...rest } = o; // eslint-disable-line no-unused-vars
    return { ...rest, edgeIndex: i, offset: round(i >= 2 ? Math.max(0, length - offset - Number(o.width || 0)) : offset) };
  });
  // materials kept per rectangle side cannot follow a turned rectangle (as when a room is rotated)
  const wallTypes = madePolygon.size
    ? Object.fromEntries(Object.entries(draft.wallTypes || {}).filter(([k]) => !madePolygon.has(k.split(":")[0])))
    : draft.wallTypes;
  return {
    draft: {
      ...draft,
      rooms,
      interiorWalls: (draft.interiorWalls || []).map((w) => {
        const a = mv({ x: w.x1, z: w.z1 }), b = mv({ x: w.x2, z: w.z2 });
        return { ...w, x1: a.x, z1: a.z, x2: b.x, z2: b.z };
      }),
      furniture: (draft.furniture || []).map((f) => box(f, pointsOf(f).map(mv))),
      boundaries: (draft.boundaries || []).map((b) => ({ ...b, points: (b.points || []).map(mv) })),
      doors: onEdges(draft.doors),
      windows: onEdges(draft.windows),
      ...(draft.wallTypes ? { wallTypes } : {}),
    },
    image: image && {
      ...image,
      offsetX: round((image.offsetX || 0) + t.dx),
      offsetZ: round((image.offsetZ || 0) + t.dz),
      rotationDeg: round(((image.rotationDeg || 0) + (t.rotationDeg || 0) + 540) % 360 - 180),
    },
  };
}

/** Upright extent { x, z, width, depth } of the geometry of a floor or a draft, or null when it has none. */
export function geometryExtent({ rooms = [], interiorWalls = [], boundaries = [] }) {
  const points = [
    ...rooms.flatMap((r) => pointsOf(r)),
    ...interiorWalls.flatMap((w) => [{ x: w.x1, z: w.z1 }, { x: w.x2, z: w.z2 }]),
    ...boundaries.flatMap((b) => b.points || []),
  ].filter((p) => Number.isFinite(p.x) && Number.isFinite(p.z));
  if (!points.length) return null;
  const xs = points.map((p) => p.x), zs = points.map((p) => p.z);
  const x = Math.min(...xs), z = Math.min(...zs);
  return { x, z, width: Math.max(...xs) - x, depth: Math.max(...zs) - z };
}

/**
 * How much of the smaller of two extents lies inside the other (0..1), or null.
 * Floors of one building stacked on each other overlap a lot; a floor drawn
 * from another origin does not.
 */
export function extentOverlap(a, b) {
  if (!a || !b) return null;
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const d = Math.min(a.z + a.depth, b.z + b.depth) - Math.max(a.z, b.z);
  const small = Math.min(a.width * a.depth, b.width * b.depth);
  return small > 0 ? Math.max(0, w) * Math.max(0, d) / small : null;
}
