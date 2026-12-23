// Copy and paste of plan objects: walls (with their doors and windows), rooms
// (a room drawn with the room tools with its openings and side materials; a
// room found from walls through its walls), furniture, access points,
// antennas and DAS parts (with the DAS cables between copied parts).
//
// Pasted walls go through the topology engine (addWalls) in the same
// transaction as everything else, so crossings are split and enclosed rooms
// are found; a room found from walls is never copied as a room of its own
// (its walls make it again), only its name and settings follow it.

import { addWalls, interiorPoint, isWallBound } from "./geometryTopology.js";
import { inside, pointsOf } from "./geometry.js";
import { remapCopiedCable, withFreshRadioUnitIds } from "../infra/cellular/radioUnits.js";
import { copyRiser, isRiser, physicalShafts } from "../infra/cellular/physicalShafts.js";

const num = (v) => Number(v) || 0;
const clone = (x) => JSON.parse(JSON.stringify(x));
// settings of a room found from walls that follow it to its copy
const ROOM_META = ["name", "height", "material", "apMounting", "receiverGrid", "walls"];

/**
 * What a selection copies. items: [{ type, id }] (types: wall, room,
 * furniture, source, group — a group copies its members). Returns a clipboard
 * object (plain data) or null when nothing can be copied.
 */
export function copySelection(plan, items) {
  const expanded = [];
  for (const it of items || []) {
    if (it.type === "group") {
      const g = (plan.groups || []).find((x) => x.id === it.id);
      if (g) expanded.push(...g.members);
    } else expanded.push(it);
  }
  const has = (type, id) => expanded.some((x) => x.type === type && x.id === id);
  const wallIds = new Set();
  const rooms = [];
  const roomMeta = [];
  for (const it of expanded) {
    if (it.type === "wall") wallIds.add(it.id);
    if (it.type !== "room") continue;
    const r = (plan.rooms || []).find((x) => x.id === it.id);
    if (!r) continue;
    if (isWallBound(r)) {
      // its walls (each once, however many copied rooms share it)
      for (const id of r.wallIds || []) if ((plan.interiorWalls || []).some((w) => w.id === id)) wallIds.add(id);
      const probe = interiorPoint({ points: pointsOf(r), holes: r.holes || [] }) || centroid(pointsOf(r));
      roomMeta.push({
        probe,
        meta: Object.fromEntries(ROOM_META.filter((k) => r[k] !== undefined).map((k) => [k, r[k]])),
      });
    } else rooms.push(clone(r));
  }
  const walls = (plan.interiorWalls || []).filter((w) => wallIds.has(w.id)).map(clone);
  const roomIds = new Set(rooms.map((r) => r.id));
  const hosted = (list) =>
    (list || []).filter((o) => (o.wallId && wallIds.has(o.wallId)) || (!o.wallId && roomIds.has(o.roomId))).map(clone);
  const furniture = (plan.furniture || []).filter((f) => has("furniture", f.id)).map(clone);
  const sources = (plan.sources || []).filter((s) => has("source", s.id)).map((item) => {
    const channels = isRiser(item) && physicalShafts(plan).find((shaft) => shaft.id === item.shaftId)?.channels;
    return clone(channels ? { ...item, riserChannels: channels } : item);
  });
  const sourceIds = new Set(sources.map((s) => s.id));
  const cables = (plan.cellular?.cables || []).filter((c) => !c.continuousFeederId && sourceIds.has(c.from) && sourceIds.has(c.to)).map(clone);
  const wallTypes = Object.fromEntries(
    Object.entries(plan.wallTypes || {}).filter(([k]) => roomIds.has(k.split(":")[0])),
  );
  const count = walls.length + rooms.length + furniture.length + sources.length;
  if (!count) return null;
  const floorId =
    walls[0]?.floorId ?? rooms[0]?.floorId ?? furniture[0]?.floorId ?? sources[0]?.floorId ?? null;
  return {
    kind: "s-tracer-plan-clipboard",
    version: 1,
    floorId,
    walls,
    rooms,
    roomMeta,
    doors: hosted(plan.doors),
    windows: hosted(plan.windows),
    wallTypes,
    furniture,
    sources,
    cables,
    // the group the copy came from, to group the pasted objects the same way
    groups: (plan.groups || [])
      .filter((g) => g.members.length && g.members.every((m) => has(m.type, m.id) || (m.type === "wall" && wallIds.has(m.id))))
      .map(clone),
  };
}

const centroid = (pts) => ({
  x: pts.reduce((s, p) => s + p.x, 0) / (pts.length || 1),
  z: pts.reduce((s, p) => s + p.z, 0) / (pts.length || 1),
});

/**
 * Paste a clipboard onto `floorId`, moved by (dx, dz). Every object gets a new
 * id; doors and windows, side materials, DAS cables and groups point to the
 * copies. One transaction (pasted walls split crossings and close rooms).
 * Returns { plan, items: [{ type, id }], error?, warnings }.
 */
export function pasteClipboard(plan, clip, { floorId, dx = 0, dz = 0, makeId }) {
  if (!clip || clip.kind !== "s-tracer-plan-clipboard") return { plan, items: [], error: "Nothing to paste.", warnings: [] };
  if (!(plan.floors || []).some((f) => f.id === floorId)) return { plan, items: [], error: "Choose a floor to paste on.", warnings: [] };
  const ids = new Map();
  const fresh = (old) => {
    if (!ids.has(old)) ids.set(old, makeId());
    return ids.get(old);
  };
  const at = (p) => ({ ...p, x: num(p.x) + dx, z: num(p.z) + dz });
  const walls = clip.walls.map((w) => {
    const out = { ...clone(w), id: fresh(w.id), floorId, x1: num(w.x1) + dx, z1: num(w.z1) + dz, x2: num(w.x2) + dx, z2: num(w.z2) + dz };
    // a curved wall's chords stay one curve (a new one)
    if (w.curve?.id)
      out.curve = {
        ...w.curve,
        id: fresh(`curve:${w.curve.id}`),
        cx: num(w.curve.cx) + dx,
        cz: num(w.curve.cz) + dz,
        ...(w.curve.start ? { start: at(w.curve.start) } : {}),
        ...(w.curve.end ? { end: at(w.curve.end) } : {}),
        ...(w.curve.through ? { through: at(w.curve.through) } : {}),
      };
    return out;
  });
  const rooms = clip.rooms.map((r) => {
    const out = { ...clone(r), id: fresh(r.id), floorId, x: num(r.x) + dx, z: num(r.z) + dz, name: r.name };
    if (Array.isArray(r.polygonPoints)) out.polygonPoints = r.polygonPoints.map(at);
    return out;
  });
  const relinkOpening = (o) => ({
    ...clone(o),
    id: fresh(o.id),
    floorId,
    ...(o.wallId ? { wallId: ids.get(o.wallId) } : {}),
    ...(o.roomId && !o.wallId ? { roomId: ids.get(o.roomId) } : {}),
  });
  const doors = clip.doors.map(relinkOpening);
  const windows = clip.windows.map(relinkOpening);
  const wallTypes = Object.fromEntries(
    Object.entries(clip.wallTypes || {}).map(([k, v]) => {
      const [roomId, ...rest] = k.split(":");
      return [[ids.get(roomId), ...rest].join(":"), v];
    }),
  );
  const furniture = clip.furniture.map((f) => ({ ...clone(f), id: fresh(f.id), floorId, x: num(f.x) + dx, z: num(f.z) + dz }));
  // a copied BTS gets new radio unit and port ids; its copied cables follow them
  const unitIds = new Map();
  const portIds = new Map();
  const riserPorts = new Map();
  const sources = clip.sources.map((s) => {
    const fresh_ = withFreshRadioUnitIds({ ...clone(s), id: fresh(s.id), floorId, x: num(s.x) + dx, z: num(s.z) + dz }, makeId);
    fresh_.unitIds.forEach((v, k) => unitIds.set(k, v));
    fresh_.portIds.forEach((v, k) => portIds.set(k, v));
    const riser = copyRiser(fresh_.part, s.riserChannels, makeId);
    riserPorts.set(s.id, riser.ports);
    return riser.part;
  });
  const cables = clip.cables.map((c) => ({
    ...remapCopiedCable(clone(c), ids, unitIds, portIds),
    ...(riserPorts.get(c.from)?.has(c.port) && { port: riserPorts.get(c.from).get(c.port) }),
    ...(riserPorts.get(c.to)?.has(c.toPort) && { toPort: riserPorts.get(c.to).get(c.toPort) }),
    id: fresh(c.id),
    ...(c.points ? { points: c.points.map((p) => ({ ...at(p), floorId: p.floorId === clip.floorId ? floorId : p.floorId })) } : {}),
  }));
  let next = {
    ...plan,
    rooms: [...(plan.rooms || []), ...rooms],
    doors: [...(plan.doors || []), ...doors],
    windows: [...(plan.windows || []), ...windows],
    wallTypes: { ...(plan.wallTypes || {}), ...wallTypes },
    furniture: [...(plan.furniture || []), ...furniture],
    sources: [...(plan.sources || []), ...sources],
    ...(cables.length ? { cellular: { ...(plan.cellular || {}), cables: [...(plan.cellular?.cables || []), ...cables] } } : {}),
  };
  const warnings = [];
  let wallItems = [];
  let splits = {};
  if (walls.length) {
    const result = addWalls(next, walls, makeId);
    if (!result.added) return { plan, items: [], error: result.error || "The walls cannot be pasted there.", warnings: [] };
    next = result.plan;
    splits = result.splits || {};
    warnings.push(...(result.warnings || []));
    // a pasted wall split by a crossing is several walls now
    const finalIds = walls.flatMap((w) => result.splits?.[w.id] || [w.id]);
    const present = new Set(next.interiorWalls.map((w) => w.id));
    wallItems = finalIds.filter((id) => present.has(id)).map((id) => ({ type: "wall", id }));
    // the copied rooms' names and settings go to the rooms the walls made
    const bound = next.rooms.filter((r) => r.floorId === floorId && isWallBound(r));
    const claimed = new Set();
    next = {
      ...next,
      rooms: next.rooms.map((r) => {
        if (!bound.includes(r) || claimed.has(r.id)) return r;
        const m = (clip.roomMeta || []).find((x) => inside(x.probe.x + dx, x.probe.z + dz, r));
        if (!m) return r;
        if (!(result.created || []).some((c) => c.id === r.id)) return r; // an existing room keeps its own settings
        claimed.add(r.id);
        return { ...r, ...m.meta, name: m.meta.name ? `${m.meta.name} (copy)` : r.name };
      }),
    };
  }
  const roomItems = [
    ...rooms.map((r) => ({ type: "room", id: r.id })),
    ...next.rooms.filter((r) => r.floorId === floorId && isWallBound(r) && !plan.rooms.some((o) => o.id === r.id)).map((r) => ({ type: "room", id: r.id })),
  ];
  const items = [
    ...wallItems,
    ...roomItems,
    ...furniture.map((f) => ({ type: "furniture", id: f.id })),
    ...sources.map((s) => ({ type: "source", id: s.id })),
  ];
  // groups of the copy are groups of the pasted objects
  // (a pasted wall split by a crossing: every piece is a member)
  const present = new Set((next.interiorWalls || []).map((w) => w.id));
  const mapMember = (m) => {
    const id = ids.get(m.id);
    if (!id) return [];
    if (m.type === "wall") return (splits[id] || [id]).filter((x) => present.has(x)).map((x) => ({ type: "wall", id: x }));
    return [{ type: m.type, id }];
  };
  const groups = (clip.groups || [])
    .map((g) => ({ ...g, id: makeId(), floorId, members: g.members.flatMap(mapMember) }))
    .filter((g) => g.members.length > 1);
  if (groups.length) next = { ...next, groups: [...(next.groups || []), ...groups] };
  return { plan: next, items, groups: groups.map((g) => g.id), warnings };
}
