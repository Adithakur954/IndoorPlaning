// Checks that a floor of the plan is a coherent building before it is used for
// ray tracing: valid room outlines, no duplicates, openings that fit their wall,
// rooms that lie on the drawing. Returns plain sentences, and for every error
// that can be undone safely a fix (errorFixes[i] for errors[i], else null):
//   { label, remove: { rooms?, doors?, windows?, interiorWalls? }, rehome? }
// applyGeometryFixes() applies them.
import { areaOf, bbox, pointsOf } from "./geometry.js";

const cross = (a, b, c) => (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
const crosses = (a, b, c, d) =>
  cross(a, b, c) * cross(a, b, d) < -1e-9 && cross(c, d, a) * cross(c, d, b) < -1e-9;

function selfIntersects(points) {
  const n = points.length;
  for (let i = 0; i < n; i += 1)
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      if (crosses(points[i], points[(i + 1) % n], points[j], points[(j + 1) % n]))
        return true;
    }
  return false;
}

export function validateBuilding(plan, floorId) {
  const errors = [];
  const errorFixes = [];
  const warnings = [];
  const err = (text, fix = null) => {
    errors.push(text);
    errorFixes.push(fix);
  };
  const rooms = plan.rooms.filter((r) => r.floorId === floorId);
  const doors = plan.doors.filter((d) => d.floorId === floorId);
  const windows = plan.windows.filter((w) => w.floorId === floorId);

  // each room's box and area once; "drawn twice" needs the same box, so only
  // rooms whose left edges are within 1 cm are compared (sorted by that edge)
  const boxes = rooms.map(bbox);
  const areas = rooms.map(areaOf);
  const byLeft = rooms.map((_, i) => i).sort((p, q) => boxes[p].minX - boxes[q].minX);
  const twins = new Map();
  for (let k = 0; k < byLeft.length; k++)
    for (let m = k + 1; m < byLeft.length; m++) {
      const i = byLeft[k],
        j = byLeft[m];
      if (boxes[j].minX - boxes[i].minX >= 0.01) break;
      const a = boxes[i],
        b = boxes[j];
      const same =
        Math.abs(a.maxX - b.maxX) < 0.01 &&
        Math.abs(a.minZ - b.minZ) < 0.01 &&
        Math.abs(a.maxZ - b.maxZ) < 0.01 &&
        Math.abs(areas[i] - areas[j]) < 0.05;
      if (same) {
        const lo = Math.min(i, j);
        twins.set(lo, [...(twins.get(lo) || []), Math.max(i, j)].sort((x, y) => x - y));
      }
    }
  rooms.forEach((room, i) => {
    const pts = pointsOf(room);
    if (pts.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.z)))
      err(`${room.name}: has a corner without a valid position.`);
    else if (selfIntersects(pts))
      err(`${room.name}: its outline crosses itself.`);
    if (areas[i] < 0.5) warnings.push(`${room.name}: is smaller than 0.5 m².`);
    if (!(Number(room.height) > 0)) err(`${room.name}: has no height.`);
    for (const j of twins.get(i) || []) {
      // the copy to delete: one not bound to walls, nothing on it (openings,
      // equipment, furniture) and no other room built from it
      const [keep, drop] = !rooms[j].wallBound || room.wallBound ? [room, rooms[j]] : [rooms[j], room];
      const used = [plan.doors, plan.windows, plan.sources, plan.furniture || []].some((list) => (list || []).some((x) => x.roomId === drop.id));
      err(`${room.name} and ${rooms[j].name} are the same room drawn twice.`,
        used || drop.wallBound ? null : { label: `Delete ${drop.name} (keep ${keep.name})`, remove: { rooms: [drop.id] } });
    }
  });

  const edgeLength = (room, openingItem) => {
    const pts = pointsOf(room);
    if (room.shape === "rectangle") {
      const b = bbox(room);
      return openingItem.wallSide === "north" || openingItem.wallSide === "south"
        ? b.maxX - b.minX
        : b.maxZ - b.minZ;
    }
    const i = Number(openingItem.edgeIndex);
    if (!Number.isInteger(i)) return null;
    const a = pts[i % pts.length],
      c = pts[(i + 1) % pts.length];
    return Math.hypot(c.x - a.x, c.z - a.z);
  };
  const seen = new Map();
  for (const [kind, list] of [["door", doors], ["window", windows]])
    for (const item of list) {
      if (item.wallId) {
        // on a loose wall: it must exist and the opening must fit on it
        const w = plan.interiorWalls.find((x) => x.id === item.wallId);
        if (!w) {
          err(`A ${kind} belongs to a wall that no longer exists.`, { label: `Delete the ${kind}`, remove: { [`${kind}s`]: [item.id] } });
          continue;
        }
        const length = Math.hypot(w.x2 - w.x1, w.z2 - w.z1);
        const start = Number(item.offset || 0),
          width = Number(item.width || 0);
        if (start < -0.01 || start + width > length + 0.01)
          err(`A ${kind} on ${w.name || "a wall"} runs past the end of the wall.`);
        const key = `wall|${w.id}`;
        const others = seen.get(key) || [];
        for (const o of others)
          if (start < o.start + o.width && o.start < start + width)
            err(`Two openings overlap on ${w.name || "a wall"}.`);
        seen.set(key, [...others, { start, width }]);
        continue;
      }
      const room = rooms.find((r) => r.id === item.roomId);
      if (!room) {
        err(`A ${kind} belongs to a room that no longer exists.`, { label: `Delete the ${kind}`, remove: { [`${kind}s`]: [item.id] } });
        continue;
      }
      const length = edgeLength(room, item);
      const start = Number(item.offset || 0),
        width = Number(item.width || 0);
      if (length == null) {
        err(`A ${kind} in ${room.name} is not on any wall.`);
        continue;
      }
      if (!(width > 0.2)) warnings.push(`A ${kind} in ${room.name} is narrower than 0.2 m.`);
      if (start < -0.01 || start + width > length + 0.01)
        err(`A ${kind} in ${room.name} runs past the end of its wall.`);
      if (Number(item.height) > Number(room.height))
        warnings.push(`A ${kind} in ${room.name} is taller than the room.`);
      const key = `${room.id}|${item.wallSide ?? item.edgeIndex}`;
      const others = seen.get(key) || [];
      for (const o of others)
        if (start < o.start + o.width && o.start < start + width)
          err(`Two openings overlap on a wall of ${room.name}.`);
      seen.set(key, [...others, { start, width }]);
    }

  const walls = plan.interiorWalls.filter((w) => w.floorId === floorId);
  // a wall drawn twice has the same ends: only walls whose left ends are within
  // 2 cm are compared
  const left = (w) => Math.min(Number(w.x1), Number(w.x2));
  const wallOrder = walls.map((_, i) => i).sort((p, q) => left(walls[p]) - left(walls[q]));
  const near = walls.map(() => []);
  for (let k = 0; k < wallOrder.length; k++)
    for (let m = k + 1; m < wallOrder.length; m++) {
      const i = wallOrder[k],
        j = wallOrder[m];
      if (left(walls[j]) - left(walls[i]) >= 0.02) break;
      near[Math.min(i, j)].push(Math.max(i, j));
    }
  walls.forEach((w, i) => {
    if (Math.hypot(w.x2 - w.x1, w.z2 - w.z1) < 0.05)
      err(`${w.name || "A wall"} has almost no length.`, { label: `Delete ${w.name || "the wall"}`, remove: { interiorWalls: [w.id] } });
    for (const j of near[i].sort((x, y) => x - y)) {
      const o = walls[j];
      const same =
        (Math.hypot(w.x1 - o.x1, w.z1 - o.z1) < 0.02 && Math.hypot(w.x2 - o.x2, w.z2 - o.z2) < 0.02) ||
        (Math.hypot(w.x1 - o.x2, w.z1 - o.z2) < 0.02 && Math.hypot(w.x2 - o.x1, w.z2 - o.z1) < 0.02);
      // the copy goes; openings on it and rooms built from it move to the wall kept
      if (same) err(`${w.name || "A wall"} is drawn twice.`,
        { label: `Delete the copy of ${w.name || "the wall"}`, remove: { interiorWalls: [o.id] }, rehome: { [o.id]: w.id } });
    }
  });

  const image = plan.images?.[floorId];
  if (image && rooms.length) {
    const margin = 1;
    const halfWidth = image.widthM / 2;
    const halfHeight = image.heightM / 2;
    const centerX = (Number(image.offsetX) || 0) + halfWidth;
    const centerZ = (Number(image.offsetZ) || 0) + halfHeight;
    const angle = ((Number(image.rotationDeg) || 0) * Math.PI) / 180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const outside = rooms.filter((room) => pointsOf(room).some((point) => {
      const dx = point.x - centerX, dz = point.z - centerZ;
      return Math.abs(dx * cos + dz * sin) > halfWidth + margin ||
        Math.abs(dz * cos - dx * sin) > halfHeight + margin;
    }));
    if (outside.length)
      warnings.push(
        `${outside.length} room(s) lie outside the floor image: the drawing and the rooms may be misaligned.`,
      );
  }
  return { errors, warnings, errorFixes };
}

/** The fixes found by validateBuilding, applied: items removed, references cleaned. */
export function applyGeometryFixes(plan, fixes) {
  const gone = { rooms: new Set(), doors: new Set(), windows: new Set(), interiorWalls: new Set() };
  const rehome = new Map();
  for (const fix of fixes || []) {
    if (!fix) continue;
    for (const [list, ids] of Object.entries(fix.remove || {})) for (const id of ids) gone[list]?.add(id);
    for (const [from, to] of Object.entries(fix.rehome || {})) rehome.set(from, to);
  }
  // a wall kept for another may itself be removed: follow to the last one kept
  const home = (id) => {
    const seen = new Set();
    while (rehome.has(id) && !seen.has(id)) {
      seen.add(id);
      id = rehome.get(id);
    }
    return gone.interiorWalls.has(id) ? null : id;
  };
  const walls = new Map((plan.interiorWalls || []).map((w) => [w.id, w]));
  const opening = (o) => {
    if (!o.wallId || !gone.interiorWalls.has(o.wallId)) return o;
    const to = home(o.wallId);
    if (!to) return null;
    // the copy may run the other way: the opening keeps its place along the wall
    const a = walls.get(o.wallId), b = walls.get(to);
    const reversed = a && b && Math.hypot(a.x1 - b.x1, a.z1 - b.z1) > Math.hypot(a.x1 - b.x2, a.z1 - b.z2);
    const length = b ? Math.hypot(b.x2 - b.x1, b.z2 - b.z1) : 0;
    return { ...o, wallId: to, ...(reversed && { offset: Math.max(0, length - Number(o.offset || 0) - Number(o.width || 0)) }) };
  };
  const openings = (list, removed) => (list || []).filter((o) => !removed.has(o.id)).map(opening).filter(Boolean);
  const removedIds = new Set(Object.values(gone).flatMap((set) => [...set]));
  return {
    ...plan,
    rooms: (plan.rooms || []).filter((r) => !gone.rooms.has(r.id)).map((r) =>
      Array.isArray(r.wallIds) && r.wallIds.some((id) => gone.interiorWalls.has(id))
        ? { ...r, wallIds: [...new Set(r.wallIds.map((id) => (gone.interiorWalls.has(id) ? home(id) : id)).filter(Boolean))] }
        : r),
    doors: openings(plan.doors, gone.doors),
    windows: openings(plan.windows, gone.windows),
    interiorWalls: (plan.interiorWalls || []).filter((w) => !gone.interiorWalls.has(w.id)),
    ...(Array.isArray(plan.groups) && {
      groups: plan.groups
        .map((g) => ({ ...g, members: (g.members || []).filter((m) => !removedIds.has(m.id)) }))
        .filter((g) => g.members.length > 1),
    }),
  };
}
