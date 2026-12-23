// Tidy the DAS cable routes of a floor, the way an installer runs them: along
// the corridor (on a cable tray above the ceiling) and straight down into the
// room at 90°, each cable on its own lane so parallel cables do not lie on top
// of one another. Only cables with both ends on the floor are changed; a cable
// between floors keeps its route (the riser).
//
// Route of a cable from A to B on the floor:
//   A → (A.x, line) → (B.x, line) → B   (a corridor along x; along z likewise)
// where `line` runs along the corridor: through the end that is in the corridor
// (usually the splitter), else its centre line; then one 90° turn into the
// room. A run that crosses a wall is moved onto the wall's door when one is
// near, so cables pass walls through doorways. Corridors are the rooms named circulation / corridor / passage /
// hallway, or long narrow rooms (at most 5 m wide, at least 6 × as long).
import { pointsOf } from "../../utils/geometry.js";
import { cellularOf } from "./model.js";

const CORRIDOR_NAME = /circulation|corridor|passage|hallway|\bhall\b|walkway/i;
const EPS = 1e-6;

const box = (room) => {
  const p = pointsOf(room);
  const xs = p.map((q) => q.x), zs = p.map((q) => q.z);
  return { room, x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
};

/** The corridors of a floor: [{ room, x0, x1, z0, z1, along: "x" | "z" }]. */
export function floorCorridors(plan, floorId) {
  return (plan.rooms || [])
    .filter((r) => r.floorId === floorId)
    .map(box)
    .filter((b) => {
      const w = b.x1 - b.x0, d = b.z1 - b.z0;
      return w > EPS && d > EPS && (CORRIDOR_NAME.test(b.room.name || "") || (Math.max(w, d) >= 6 * Math.min(w, d) && Math.min(w, d) <= 5));
    })
    .map((b) => ({ ...b, along: b.x1 - b.x0 >= b.z1 - b.z0 ? "x" : "z" }));
}

// distance from a point to a corridor (0 inside)
const gap = (c, p) => Math.hypot(Math.max(c.x0 - p.x, 0, p.x - c.x1), Math.max(c.z0 - p.z, 0, p.z - c.z1));

// the corridor a cable runs in: one an end is in (its start first), else the
// one nearest its start, then its end
function corridorFor(corridors, a, b, reach) {
  const inside = (p) => corridors.find((c) => gap(c, p) < EPS);
  const near = (p) => corridors.map((c) => ({ c, d: gap(c, p) })).filter((x) => x.d <= reach).sort((x, y) => x.d - y.d)[0]?.c;
  return inside(a) || inside(b) || near(a) || near(b) || null;
}

const clean = (pts) => {
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (q && Math.abs(q.x - p.x) < EPS && Math.abs(q.z - p.z) < EPS) continue;
    out.push(p);
  }
  // drop a bend in the middle of a straight run
  return out.filter((p, i) => {
    const a = out[i - 1], b = out[i + 1];
    if (!a || !b) return true;
    return !((Math.abs(a.x - p.x) < EPS && Math.abs(p.x - b.x) < EPS) || (Math.abs(a.z - p.z) < EPS && Math.abs(p.z - b.z) < EPS));
  });
};

// ------------------------------------------------------------- walls and doors

// the room walls of a floor as axis-aligned lines: { o: "h" (along x, at z) | "v", at, lo, hi }
function floorWalls(plan, floorId) {
  const out = [];
  for (const r of (plan.rooms || []).filter((x) => x.floorId === floorId)) {
    const p = pointsOf(r);
    for (let i = 0; i < p.length; i++) {
      const a = p[i], b = p[(i + 1) % p.length];
      if (Math.abs(a.z - b.z) < EPS) out.push({ o: "h", at: a.z, lo: Math.min(a.x, b.x), hi: Math.max(a.x, b.x) });
      else if (Math.abs(a.x - b.x) < EPS) out.push({ o: "v", at: a.x, lo: Math.min(a.z, b.z), hi: Math.max(a.z, b.z) });
    }
  }
  return out;
}

// the doors of a floor on those lines: { o, at, lo, hi, mid }
function floorDoors(plan, floorId) {
  const rooms = new Map((plan.rooms || []).map((r) => [r.id, r]));
  const out = [];
  for (const d of (plan.doors || []).filter((x) => x.floorId === floorId)) {
    const r = rooms.get(d.roomId);
    if (!r) continue;
    const off = Number(d.offset) || 0, w = Number(d.width) || 0.9;
    let a, b;
    if (r.shape !== "rectangle" && Number.isInteger(+d.edgeIndex)) {
      const p = pointsOf(r), s = p[+d.edgeIndex % p.length], e = p[(+d.edgeIndex + 1) % p.length];
      const len = Math.hypot(e.x - s.x, e.z - s.z) || 1, ux = (e.x - s.x) / len, uz = (e.z - s.z) / len;
      a = { x: s.x + ux * off, z: s.z + uz * off };
      b = { x: a.x + ux * w, z: a.z + uz * w };
    } else {
      const bx = box(r);
      const side = d.wallSide;
      if (side === "north" || side === "south") { const z = side === "north" ? bx.z0 : bx.z1; a = { x: bx.x0 + off, z }; b = { x: bx.x0 + off + w, z }; }
      else if (side === "west" || side === "east") { const x = side === "west" ? bx.x0 : bx.x1; a = { x, z: bx.z0 + off }; b = { x, z: bx.z0 + off + w }; }
      else continue;
    }
    if (Math.abs(a.z - b.z) < EPS) out.push({ o: "h", at: a.z, lo: Math.min(a.x, b.x), hi: Math.max(a.x, b.x), mid: (a.x + b.x) / 2 });
    else if (Math.abs(a.x - b.x) < EPS) out.push({ o: "v", at: a.x, lo: Math.min(a.z, b.z), hi: Math.max(a.z, b.z), mid: (a.z + b.z) / 2 });
  }
  return out;
}

// the wall lines a straight run crosses: their positions along the run (one per line)
function crossings(walls, c, from, to, o) {
  // a run at c (x for a vertical run) from `from` to `to`; it crosses walls of the other orientation
  const lo = Math.min(from, to) + 0.05, hi = Math.max(from, to) - 0.05;
  const at = new Set();
  for (const w of walls) if (w.o === o && w.at > lo && w.at < hi && c > w.lo + EPS && c < w.hi - EPS) at.add(Math.round(w.at * 100) / 100);
  return [...at];
}

// where a straight run should sit so it passes walls through doors: the
// position (x of a vertical run) through the most doors, the nearest of equals;
// null when no door is within maxShift or the run would cross more walls
function doorLine(walls, doors, c, from, to, o, maxShift) {
  const crossed = crossings(walls, c, from, to, o);
  if (!crossed.length) return null;
  const through = (x) => crossed.filter((at) => doors.some((d) => d.o === o && Math.abs(d.at - at) < 0.15 && x >= d.lo + 0.1 && x <= d.hi - 0.1)).length;
  const now = through(c);
  if (now === crossed.length) return null;
  let best = null;
  for (const d of doors) {
    if (d.o !== o || !crossed.some((at) => Math.abs(d.at - at) < 0.15) || Math.abs(d.mid - c) > maxShift) continue;
    const n = through(d.mid);
    if (n <= now || crossings(walls, d.mid, from, to, o).length > crossed.length) continue;
    if (!best || n > best.n || (n === best.n && Math.abs(d.mid - c) < Math.abs(best.x - c))) best = { x: d.mid, n };
  }
  return best ? best.x : null;
}

/**
 * The route [A, ...bends, B] with every straight run that crosses a wall moved
 * sideways onto a door of that wall (within maxShift metres). A run that starts
 * or ends at the equipment gets a bend there, so the cable still reaches its port.
 */
export function throughDoors(route, walls, doors, { maxShift = 6 } = {}) {
  let pts = route.map((p) => ({ ...p }));
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const vertical = Math.abs(a.x - b.x) < EPS && Math.abs(a.z - b.z) > EPS;
    const horizontal = Math.abs(a.z - b.z) < EPS && Math.abs(a.x - b.x) > EPS;
    if (!vertical && !horizontal) continue;
    const x = vertical
      ? doorLine(walls, doors, a.x, a.z, b.z, "h", maxShift)
      : doorLine(walls, doors, a.z, a.x, b.x, "v", maxShift);
    if (x == null) continue;
    const move = (p) => (vertical ? { ...p, x } : { ...p, z: x });
    const next = [...pts];
    const first = i === 0, last = i + 1 === pts.length - 1;
    next[i] = first ? a : move(a);
    next[i + 1] = last ? b : move(b);
    if (last) next.splice(i + 1, 0, move(b));
    if (first) next.splice(i + 1, 0, move(a));
    pts = clean(next);
  }
  return pts;
}

// the installer's route from part a to part b on one floor: [bends] and the corridor used
function floorRoute({ corridors, walls, doors }, a, b, reachM) {
  const A = { x: +a.x, z: +a.z }, B = { x: +b.x, z: +b.z };
  const cor = corridorFor(corridors, A, B, reachM);
  let points;
  const inAny = corridors.some((x) => gap(x, A) < EPS || gap(x, B) < EPS);
  if (!cor || Math.hypot(A.x - B.x, A.z - B.z) < 1.5 || (!inAny && Math.hypot(A.x - B.x, A.z - B.z) < 10)) {
    // no corridor near, the two parts side by side, or both in the equipment
    // room (BTS, combiner, riser): one 90° bend, the shortest tidy run
    points = [{ x: B.x, z: A.z }];
  } else {
    const inA = gap(cor, A) < EPS, inB = gap(cor, B) < EPS;
    const mid = cor.along === "x" ? (cor.z0 + cor.z1) / 2 : (cor.x0 + cor.x1) / 2;
    const line = inA ? (cor.along === "x" ? A.z : A.x) : inB ? (cor.along === "x" ? B.z : B.x) : mid;
    points = cor.along === "x" ? [{ x: A.x, z: line }, { x: B.x, z: line }] : [{ x: line, z: A.z }, { x: line, z: B.z }];
  }
  const full = throughDoors(clean([A, ...points, B]), walls, doors);
  return { points: full.slice(1, -1), corridor: cor };
}

/**
 * A new cable's installer route on one floor (along the corridor, through doors:
 * the same engine as tidyFloorCables) and what blocks it:
 * { points: [{ floorId, x, z }], bends, lengthM (plan view), walls: wall lines crossed away
 *   from a door, doorsKnown: the floor has doors, outside: route points outside every room }.
 * null when the two parts are not on one floor.
 */
export function installerRoute(plan, from, to, { reachM = 6 } = {}) {
  const byId = new Map(plan.sources.map((s) => [s.id, s]));
  const a = byId.get(from), b = byId.get(to);
  if (!a || !b || a.floorId !== b.floorId) return null;
  const floorId = a.floorId;
  const ctx = { corridors: floorCorridors(plan, floorId), walls: floorWalls(plan, floorId), doors: floorDoors(plan, floorId) };
  const { points } = floorRoute(ctx, a, b, reachM);
  const full = [{ x: +a.x, z: +a.z }, ...points, { x: +b.x, z: +b.z }];
  let lengthM = 0, walls = 0;
  for (let i = 1; i < full.length; i++) {
    const p = full[i - 1], q = full[i];
    lengthM += Math.abs(p.x - q.x) + Math.abs(p.z - q.z);
    const vertical = Math.abs(p.x - q.x) < EPS;
    const crossed = vertical ? crossings(ctx.walls, p.x, p.z, q.z, "h") : crossings(ctx.walls, p.z, p.x, q.x, "v");
    const o = vertical ? "h" : "v", c = vertical ? p.x : p.z;
    walls += crossed.filter((at) => !ctx.doors.some((d) => d.o === o && Math.abs(d.at - at) < 0.15 && c >= d.lo - 0.05 && c <= d.hi + 0.05)).length;
  }
  const rooms = (plan.rooms || []).filter((r) => r.floorId === floorId);
  const outside = rooms.length ? points.filter((p) => !rooms.some((r) => insideRoom(p, r))).length : 0;
  return { points: points.map((p) => ({ floorId, x: p.x, z: p.z })), bends: points.length, lengthM, walls, doorsKnown: ctx.doors.length > 0, outside };
}

// a point inside or on the edge of a room
function insideRoom(p, room) {
  const pts = pointsOf(room);
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const cross = (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x);
    if (Math.abs(cross) < 1e-6 && p.x >= Math.min(a.x, b.x) - EPS && p.x <= Math.max(a.x, b.x) + EPS && p.z >= Math.min(a.z, b.z) - EPS && p.z <= Math.max(a.z, b.z) + EPS) return true;
  }
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.z > p.z) !== (b.z > p.z) && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * The floor's cables re-routed. reachM: how far a part may be from a corridor
 * and still use it. Returns { plan, changed: number, skipped: number }.
 */
export function tidyFloorCables(plan, floorId, { reachM = 6 } = {}) {
  const c = cellularOf(plan);
  const byId = new Map(plan.sources.map((s) => [s.id, s]));
  const corridors = floorCorridors(plan, floorId);
  const walls = floorWalls(plan, floorId), doors = floorDoors(plan, floorId);
  const onFloor = c.cables.filter((k) => byId.get(k.from)?.floorId === floorId && byId.get(k.to)?.floorId === floorId
    && !(k.points || []).some((p) => p.floorId && p.floorId !== floorId));
  const routes = new Map();
  let skipped = 0;
  for (const k of onFloor) {
    const r = floorRoute({ corridors, walls, doors }, byId.get(k.from), byId.get(k.to), reachM);
    if (!r.corridor) skipped++;
    routes.set(k.id, r.points.map((p) => ({ floorId, x: p.x, z: p.z })));
  }
  let changed = 0;
  const cables = c.cables.map((k) => {
    if (!routes.has(k.id)) return k;
    const points = routes.get(k.id);
    if (JSON.stringify(points) !== JSON.stringify(k.points || [])) changed++;
    return { ...k, points, routeMode: "orthogonal" };
  });
  return { plan: { ...plan, cellular: { ...(plan.cellular || {}), cables } }, changed, skipped };
}

/** Proposed bends for one selected cable, using the same floor tidy engine. */
export function tidyCablePoints(plan, cableId, options = {}) {
  const cable = cellularOf(plan).cables.find((item) => item.id === cableId);
  const from = plan.sources.find((item) => item.id === cable?.from);
  const to = plan.sources.find((item) => item.id === cable?.to);
  if (!cable || !from || !to || from.floorId !== to.floorId || (cable.points || []).some((p) => p.floorId && p.floorId !== from.floorId)) return null;
  const result = tidyFloorCables(plan, from.floorId, options);
  return result.plan.cellular.cables.find((item) => item.id === cableId)?.points || null;
}
