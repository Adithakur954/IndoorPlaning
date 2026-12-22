// Groups: objects of one floor that are selected, moved, turned, copied and
// deleted together. plan.groups = [{ id, floorId, name, members: [{ type, id }] }].
// Member types: wall, room, furniture, source. An object belongs to at most
// one group (grouping groups merges them). Walls move through the topology
// engine (moveWalls; the caller commits with applyTopology / endDrag), so
// shared walls stay shared and doors and windows ride on their walls.

import { applyTopology, deleteWalls, isWallBound, moveWalls } from "./geometryTopology.js";
import { bbox, pointsOf } from "./geometry.js";
import { rotateParts } from "./rotate.js";

const LISTS = { wall: "interiorWalls", room: "rooms", furniture: "furniture", source: "sources" };
const same = (a, b) => a.type === b.type && a.id === b.id;
const exists = (plan, m) => (plan[LISTS[m.type]] || []).some((x) => x.id === m.id);

/** The group an object belongs to, or null. */
export const groupOf = (plan, item) =>
  item ? (plan.groups || []).find((g) => g.members.some((m) => same(m, item))) || null : null;

/** The members of a group that still exist in the plan. */
export const liveMembers = (plan, group) => (group?.members || []).filter((m) => exists(plan, m));

/** Groups without the members that no longer exist; groups left with fewer than two go. */
export function pruneGroups(plan) {
  if (!plan.groups?.length) return plan;
  let changed = false;
  const groups = [];
  for (const g of plan.groups) {
    const members = liveMembers(plan, g);
    if (members.length !== g.members.length) changed = true;
    if (members.length >= 2) groups.push(members.length === g.members.length ? g : { ...g, members });
    else changed = true;
  }
  return changed ? { ...plan, groups } : plan;
}

/** A selection with every group it touches expanded to all its members. */
export function expandSelection(plan, items) {
  const out = [];
  const include = (m) => {
    if (!out.some((x) => same(x, m)) && exists(plan, m)) out.push(m);
  };
  const add = (m) => {
    const wall = m.type === "wall" && plan.interiorWalls.find((item) => item.id === m.id);
    if (!wall?.curve?.id) { include(m); return; }
    for (const peer of plan.interiorWalls) {
      if (peer.floorId === wall.floorId && peer.curve?.id === wall.curve.id) include({ type: "wall", id: peer.id });
    }
  };
  for (const it of items || []) {
    if (it.type === "group") {
      const g = (plan.groups || []).find((x) => x.id === it.id);
      liveMembers(plan, g).forEach(add);
      continue;
    }
    const g = groupOf(plan, it);
    if (g) liveMembers(plan, g).forEach(add);
    else add(it);
  }
  return out;
}

/** Group the selected objects (one floor, at least two). Returns { plan, group?, error? }. */
export function groupItems(plan, items, makeId, name) {
  const members = expandSelection(plan, items).filter((m) => LISTS[m.type]);
  if (members.length < 2) return { plan, error: "Select at least two objects to group (Shift+click or Shift+drag a box)." };
  const floorOf = (m) => (plan[LISTS[m.type]] || []).find((x) => x.id === m.id)?.floorId;
  const floorId = floorOf(members[0]);
  if (members.some((m) => floorOf(m) !== floorId)) return { plan, error: "A group holds objects of one floor." };
  // groups the selection touched are merged into the new one
  const touched = new Set(members.map((m) => groupOf(plan, m)?.id).filter(Boolean));
  const group = {
    id: makeId(),
    floorId,
    name: name || `Group ${(plan.groups || []).length + 1}`,
    members,
  };
  return { plan: { ...plan, groups: [...(plan.groups || []).filter((g) => !touched.has(g.id)), group] }, group };
}

/** Dissolve a group (its objects stay where they are). */
export const ungroup = (plan, groupId) => ({ ...plan, groups: (plan.groups || []).filter((g) => g.id !== groupId) });

// the walls standing for a selection: selected walls and the walls of selected rooms found from walls
function wallsOf(plan, items) {
  const ids = new Set();
  for (const m of items) {
    if (m.type === "wall") ids.add(m.id);
    if (m.type === "room") {
      const r = plan.rooms.find((x) => x.id === m.id);
      if (isWallBound(r)) for (const id of r.wallIds || []) if (plan.interiorWalls.some((w) => w.id === id)) ids.add(id);
    }
  }
  return [...ids];
}

/**
 * Move a selection by (dx, dz). Walls (and rooms found from walls) move
 * through moveWalls, so their junctions and openings stay correct; the
 * caller commits the topology at the end of a drag (or with applyTopology).
 */
export function moveItems(plan, items, dx, dz) {
  const list = expandSelection(plan, items);
  const wallIds = wallsOf(plan, list);
  let next = wallIds.length ? moveWalls(plan, wallIds, dx, dz) : plan;
  const ids = (type) => new Set(list.filter((m) => m.type === type).map((m) => m.id));
  const rooms = ids("room"),
    furniture = ids("furniture"),
    sources = ids("source");
  const shift = (p) => ({ ...p, x: Number(p.x) + dx, z: Number(p.z) + dz });
  next = {
    ...next,
    rooms: next.rooms.map((r) =>
      !rooms.has(r.id) || isWallBound(r)
        ? r
        : {
            ...r,
            x: Number(r.x) + dx,
            z: Number(r.z) + dz,
            ...(Array.isArray(r.polygonPoints) ? { polygonPoints: r.polygonPoints.map(shift) } : {}),
          },
    ),
    furniture: next.furniture.map((f) => (furniture.has(f.id) ? shift(f) : f)),
    sources: next.sources.map((s) => (sources.has(s.id) ? shift(s) : s)),
  };
  // DAS cable bends between two moved parts move with them
  const cables = next.cellular?.cables;
  if (cables?.some((c) => sources.has(c.from) && sources.has(c.to) && c.points?.length))
    next = {
      ...next,
      cellular: {
        ...next.cellular,
        cables: cables.map((c) => (sources.has(c.from) && sources.has(c.to) && c.points ? { ...c, points: c.points.map(shift) } : c)),
      },
    };
  return next;
}

/** Centre of a selection's extent (for turning it). */
export function selectionCentre(plan, items) {
  const pts = [];
  for (const m of expandSelection(plan, items)) {
    const x = (plan[LISTS[m.type]] || []).find((o) => o.id === m.id);
    if (!x) continue;
    if (m.type === "wall") pts.push({ x: +x.x1, z: +x.z1 }, { x: +x.x2, z: +x.z2 });
    else if (m.type === "room") pts.push(...pointsOf(x));
    else if (m.type === "furniture") pts.push({ x: +x.x, z: +x.z }, { x: +x.x + +x.width, z: +x.z + +x.depth });
    else pts.push({ x: +x.x, z: +x.z });
  }
  if (!pts.length) return null;
  const b = bbox({ shape: "polygon", polygonPoints: pts });
  return { x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2 };
}

/** Turn a selection about its centre (one transaction, topology committed). */
export function rotateItems(plan, items, deg, makeId) {
  const list = expandSelection(plan, items);
  const pivot = selectionCentre(plan, list);
  if (!pivot) return plan;
  const ids = (type) => list.filter((m) => m.type === type).map((m) => m.id);
  const walls = wallsOf(plan, list);
  const turned = rotateParts(plan, { rooms: ids("room"), furniture: ids("furniture"), sources: ids("source"), walls }, pivot, deg);
  if (!walls.length) return turned;
  const floorId = plan.interiorWalls.find((w) => w.id === walls[0])?.floorId;
  const old = new Map(plan.interiorWalls.map((w) => [w.id, w]));
  return applyTopology(turned, floorId, {
    makeId,
    changedIds: turned.interiorWalls.filter((w) => old.get(w.id) !== w).map((w) => w.id),
  }).plan;
}

/** Delete a selection in one transaction (walls through the topology engine). */
export function deleteItems(plan, items, makeId) {
  const list = expandSelection(plan, items);
  const wallIds = list.filter((m) => m.type === "wall").map((m) => m.id);
  let next = wallIds.length ? deleteWalls(plan, wallIds, makeId).plan : plan;
  const drop = (type) => new Set(list.filter((m) => m.type === type).map((m) => m.id));
  const rooms = drop("room"),
    furniture = drop("furniture"),
    sources = drop("source");
  next = {
    ...next,
    rooms: next.rooms.filter((r) => !rooms.has(r.id)),
    furniture: next.furniture.filter((f) => !furniture.has(f.id)),
    sources: next.sources.filter((s) => !sources.has(s.id)),
    doors: next.doors.filter((d) => !rooms.has(d.roomId)),
    windows: next.windows.filter((w) => !rooms.has(w.roomId)),
    ...(next.cellular?.cables?.some((c) => sources.has(c.from) || sources.has(c.to))
      ? { cellular: { ...next.cellular, cables: next.cellular.cables.filter((c) => !sources.has(c.from) && !sources.has(c.to)) } }
      : {}),
  };
  return pruneGroups(next);
}

/**
 * Keep groups in step with an edit: a grouped wall that the edit split keeps
 * all its pieces in the group (the new walls lying on the old wall), and
 * members that no longer exist leave it. Cheap when there are no groups.
 */
export function followGroupEdits(before, after) {
  if (!after.groups?.length || !before) return after;
  if (
    after.interiorWalls === before.interiorWalls &&
    after.rooms === before.rooms &&
    after.furniture === before.furniture &&
    after.sources === before.sources
  )
    return after;
  const old = new Map((before.interiorWalls || []).map((w) => [w.id, w]));
  const newWalls = (after.interiorWalls || []).filter((w) => !old.has(w.id));
  const onSegment = (p, w) => {
    const ax = +w.x1,
      az = +w.z1,
      bx = +w.x2,
      bz = +w.z2;
    const len = Math.hypot(bx - ax, bz - az) || 1;
    const t = ((p.x - ax) * (bx - ax) + (p.z - az) * (bz - az)) / (len * len);
    const off = Math.abs((bx - ax) * (p.z - az) - (bz - az) * (p.x - ax)) / len;
    return t >= -1e-6 && t <= 1 + 1e-6 && off <= 0.03;
  };
  let changed = false;
  const groups = after.groups.map((g) => {
    const members = [...g.members];
    if (newWalls.length)
      for (const m of g.members) {
        if (m.type !== "wall" || !old.has(m.id)) continue;
        const w = old.get(m.id);
        for (const n of newWalls)
          if (
            n.floorId === w.floorId &&
            onSegment({ x: +n.x1, z: +n.z1 }, w) &&
            onSegment({ x: +n.x2, z: +n.z2 }, w) &&
            !members.some((x) => x.type === "wall" && x.id === n.id)
          ) {
            members.push({ type: "wall", id: n.id });
            changed = true;
          }
      }
    return members.length === g.members.length ? g : { ...g, members };
  });
  return pruneGroups(changed ? { ...after, groups } : after);
}
