// Automatic repairs of drawing faults that turn Run prediction off. Each fix says
// in words what it does (label, done), never edits the plan itself, and is
// applied by applyGeometryFixes (buildingValidation.js). Pure functions.
import { inside, pointsOf } from "./geometry.js";
import { facesFromEdges, interiorPoint, isWallBound, planarizeWalls } from "./geometryTopology.js";

const cross = (a, b, c) => (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
const crosses = (a, b, c, d) =>
  cross(a, b, c) * cross(a, b, d) < -1e-9 && cross(c, d, a) * cross(c, d, b) < -1e-9;

export function selfIntersects(points) {
  const n = points.length;
  for (let i = 0; i < n; i += 1)
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      if (crosses(points[i], points[(i + 1) % n], points[j], points[(j + 1) % n])) return true;
    }
  return false;
}

const near = (a, b) => Math.hypot(a.x - b.x, a.z - b.z) < 0.002;
// a line that goes out and comes straight back encloses nothing
function withoutSpikes(points) {
  let out = points;
  for (let changed = true; changed && out.length > 3; ) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      const before = out[(i - 1 + out.length) % out.length], after = out[(i + 1) % out.length];
      if (near(out[i], after) || near(before, after)) {
        out = out.filter((_, k) => k !== i);
        changed = true;
        break;
      }
    }
  }
  return out;
}

const metres2 = (v) => `${v.toFixed(v < 10 ? 1 : 0)} m²`;

/**
 * A crossed room outline as its largest clean loop. Loops that belong to other
 * rooms are theirs already; area that no other room covers is named in the
 * label. A room derived from walls is detached from them (walls: false: the walls
 * stay as they are and the room adds none), or the next edit would cross it again.
 * Returns a fix, or null when no clean outline exists.
 */
export function outlineFix(room, plan) {
  const points = pointsOf(room);
  const edges = points.map((a, i) => {
    const b = points[(i + 1) % points.length];
    return { id: `e${i}`, floorId: room.floorId, x1: a.x, z1: a.z, x2: b.x, z2: b.z };
  });
  const graph = planarizeWalls(edges, [], { apply: false });
  const loops = facesFromEdges(graph.edges, graph.vertices)
    .map((face) => ({ ...face, probe: interiorPoint(face) }))
    .filter((face) => face.probe && inside(face.probe.x, face.probe.z, { shape: "polygon", polygonPoints: points }))
    .sort((a, b) => b.area - a.area);
  if (!loops.length) return null;
  const outline = withoutSpikes(loops[0].points);
  if (outline.length < 3 || selfIntersects(outline)) return null;
  const others = (plan.rooms || []).filter((r) => r.floorId === room.floorId && r.id !== room.id);
  const lost = loops.slice(1)
    .filter((face) => !others.some((r) => inside(face.probe.x, face.probe.z, r)))
    .reduce((sum, face) => sum + face.area, 0);
  const xs = outline.map((p) => p.x), zs = outline.map((p) => p.z);
  const x = Math.min(...xs), z = Math.min(...zs);
  const patch = {
    shape: "polygon", polygonPoints: outline, x, z, width: Math.max(...xs) - x, depth: Math.max(...zs) - z,
    ...(isWallBound(room) && { wallBound: undefined, wallIds: undefined, walls: false }),
  };
  // doors and windows placed by side number follow their side of the new outline
  const set = { rooms: { [room.id]: patch }, doors: {}, windows: {} }, remove = { doors: [], windows: [] };
  for (const list of ["doors", "windows"])
    for (const item of (plan[list] || []).filter((o) => o.roomId === room.id && !o.wallId)) {
      const a = points[Number(item.edgeIndex)], b = points[(Number(item.edgeIndex) + 1) % points.length];
      const spot = a && b && onOutline(outline, a, b, Number(item.offset) || 0, Number(item.width) || 0);
      if (spot) set[list][item.id] = spot;
      else remove[list].push(item.id);
    }
  return {
    label: lost > 0.5 ? `Repair the outline (removes a ${metres2(lost)} loop)` : "Repair the outline",
    done: `${room.name}: outline repaired${lost > 0.5 ? `, ${metres2(lost)} loop removed` : ""}`,
    item: { type: "room", id: room.id }, set, remove,
  };
}

function onOutline(outline, a, b, offset, width) {
  const length = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  const at = (t) => ({ x: a.x + ((b.x - a.x) * t) / length, z: a.z + ((b.z - a.z) * t) / length });
  const p = at(offset), q = at(offset + width);
  for (let i = 0; i < outline.length; i++) {
    const c = outline[i], d = outline[(i + 1) % outline.length];
    const len = Math.hypot(d.x - c.x, d.z - c.z);
    if (len < 0.05) continue;
    const along = (r) => ((r.x - c.x) * (d.x - c.x) + (r.z - c.z) * (d.z - c.z)) / len;
    const off = (r) => Math.abs(cross(c, d, r)) / len;
    const s = Math.min(along(p), along(q)), e = Math.max(along(p), along(q));
    if (off(p) < 0.05 && off(q) < 0.05 && s > -0.05 && e < len + 0.05) return { edgeIndex: i, offset: Math.max(0, s) };
  }
  return null;
}

/**
 * The fixes of the doors and windows on one wall. items: [{ kind, item }] on the
 * same wall of the given length. Returns Map item id -> fix, for every opening
 * that runs past the wall's end or lies on another one. Partly on the wall: it is
 * fitted to it. Wholly past the end, or no free room: it is deleted.
 */
export function openingFixes(items, length, where) {
  const span = ({ item }) => ({ start: Number(item.offset || 0), width: Number(item.width || 0) });
  const fits = (s) => s.start >= -0.01 && s.start + s.width <= length + 0.01;
  const free = (s, taken) => !taken.some((o) => s.start < o.start + o.width && o.start < s.start + s.width);
  const taken = [], bad = [], fixes = new Map();
  for (const entry of items) {
    const s = span(entry);
    if (fits(s) && free(s, taken)) taken.push(s);
    else bad.push(entry);
  }
  for (const entry of bad) {
    const { kind, item } = entry, s = span(entry);
    const base = { item: { type: kind, id: item.id } };
    const drop = { ...base, label: `Delete the ${kind}`, done: `${where}: ${kind} deleted`, remove: { [`${kind}s`]: [item.id] } };
    const width = Math.min(s.width, length);
    const moved = { start: Math.max(0, Math.min(s.start, length - width)), width };
    if (!(width > 0.3) || !free(moved, taken)) {
      fixes.set(item.id, drop);
      continue;
    }
    const fit = { ...base, label: `Fit the ${kind} to the wall`, done: `${where}: ${kind} fitted to its wall`,
      set: { [`${kind}s`]: { [item.id]: { offset: moved.start, width: moved.width } } } };
    if (s.start < length - 0.05 && s.start + s.width > 0.05) {
      taken.push(moved);
      fixes.set(item.id, { ...fit, alt: drop });
    } else fixes.set(item.id, { ...drop, alt: fit });
  }
  return fixes;
}

const LISTS = ["rooms", "doors", "windows", "interiorWalls", "groups"];

/** What a repair changed, item by item, so that it alone can be undone later. */
export function repairRecord(before, after) {
  return LISTS.flatMap((list) => {
    const now = new Map((after[list] || []).map((x) => [x.id, x]));
    return (before[list] || []).flatMap((item, index) => (now.get(item.id) === item ? [] : [{ list, index, item }]));
  });
}

/** The plan with the items of a repairRecord as they were; every later edit of other items stays. */
export function undoRepair(plan, record) {
  const out = { ...plan };
  for (const { list, index, item } of record || []) {
    const items = [...(out[list] || [])];
    const at = items.findIndex((x) => x.id === item.id);
    if (at >= 0) items[at] = item;
    else items.splice(Math.min(index, items.length), 0, item);
    out[list] = items;
  }
  return out;
}

