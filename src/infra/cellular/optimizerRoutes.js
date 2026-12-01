import { floorRoutingInput } from "../core/planGeometry.js";
import { pointInPolygon } from "../core/pathway.js";
import { pointsOf } from "../../utils/geometry.js";

const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const EPS = 0.001;
const keyOf = (p) => `${Math.round(p.x / EPS)},${Math.round(p.z / EPS)}`;
const finitePoint = (p) => Number.isFinite(p?.x) && Number.isFinite(p?.z);

export const dasObstructedRoom = (room) => room.installationAccess === "forbidden" ||
  /^(?:lift|elevator)(?:\s+shaft)?(?:\s+\d+)?$|^open\s+to\s+sky$/i.test(String(room.name || "").trim());

function along(p, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  return ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz);
}

function touches(a, b, c, d) {
  const cross = (p, q, r) => (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
  const side = (p, q, r) => Math.sign(cross(p, q, r));
  const overlaps = (p, q, r, s) => Math.max(Math.min(p, q), Math.min(r, s)) <= Math.min(Math.max(p, q), Math.max(r, s));
  return overlaps(a.x, b.x, c.x, d.x) && overlaps(a.z, b.z, c.z, d.z) &&
    side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0;
}

// A pathway record includes its approved access drops. Only explicit junctions
// connect pathways, so a visual crossing cannot join two trays at different heights.
export function confirmedFloorRoutes(plan, floorId) {
  const pathways = [
    ...(plan.infrastructure?.pathways || []),
    ...(plan.cabling?.pathway?.trays || []),
  ].filter((p) => p.floorId === floorId && p.status === "confirmed" &&
    p.points?.length > 1 && p.points.every(finitePoint));
  if (!pathways.length) return { count: 0, route: () => null };
  const geometry = floorRoutingInput(plan, floorId, plan.cabling?.pathway);
  if (!geometry) return { count: 0, route: () => null };
  const zones = [
    ...geometry.noGo,
    ...(plan.rooms || []).filter((room) => room.floorId === floorId && dasObstructedRoom(room)).map(pointsOf),
    ...(plan.infrastructure?.restrictedAreas || []).filter((area) => area.floorId === floorId).map((area) => area.polygon),
    ...geometry.columns.map(({ x0, z0, x1, z1 }) =>
      [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }]),
  ].filter((polygon) => polygon?.length >= 3);
  const blocked = geometry.walls.filter((wall) => wall.policy === "blocked");
  const segments = pathways.flatMap(({ points }) => points.slice(1).map((point, i) => [points[i], point]))
    .filter(([a, b]) => distance(a, b) > EPS &&
      !blocked.some((wall) => touches(a, b, wall.a, wall.b)) &&
      !zones.some((polygon) => pointInPolygon(a.x, a.z, polygon) || pointInPolygon(b.x, b.z, polygon) ||
        polygon.some((p, i) => touches(a, b, p, polygon[(i + 1) % polygon.length]))));

  function route(start, end) {
    if (!finitePoint(start) || !finitePoint(end) || start.floorId !== floorId || end.floorId !== floorId) return null;
    const startId = keyOf(start), endId = keyOf(end);
    const nodes = new Map();
    const adjacency = new Map();
    for (const [a, b] of segments) {
      const points = [{ t: 0, p: a }, { t: 1, p: b }];
      for (const p of [start, end]) {
        const t = along(p, a, b);
        if (t > 0 && t < 1 && distance(p, { x: a.x + t * (b.x - a.x), z: a.z + t * (b.z - a.z) }) <= EPS)
          points.push({ t, p });
      }
      points.sort((l, r) => l.t - r.t);
      for (const { p } of points) {
        const id = keyOf(p);
        nodes.set(id, { floorId, x: p.x, z: p.z });
        if (!adjacency.has(id)) adjacency.set(id, []);
      }
      for (let i = 1; i < points.length; i++) {
        const left = keyOf(points[i - 1].p), right = keyOf(points[i].p);
        if (left === right) continue;
        const metres = distance(points[i - 1].p, points[i].p);
        adjacency.get(left).push([right, metres]);
        adjacency.get(right).push([left, metres]);
      }
    }
    if (!nodes.has(startId) || !nodes.has(endId)) return null;
    const pending = new Set([startId]);
    const best = new Map([[startId, 0]]);
    const previous = new Map();
    const visited = new Set();
    while (pending.size) {
      let next = null;
      for (const id of pending) if (next === null || best.get(id) < best.get(next)) next = id;
      if (next === endId) {
        const points = [];
        for (let id = next; id !== startId; id = previous.get(id)) points.push(nodes.get(id));
        return points.reverse().slice(0, -1);
      }
      pending.delete(next);
      visited.add(next);
      for (const [id, metres] of adjacency.get(next)) {
        const length = best.get(next) + metres;
        if (visited.has(id) || length >= (best.get(id) ?? Infinity)) continue;
        best.set(id, length);
        previous.set(id, next);
        pending.add(id);
      }
    }
    return null;
  }
  return { count: pathways.length, route };
}
