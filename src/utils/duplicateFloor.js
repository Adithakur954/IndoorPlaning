import { remapCopiedCable, withFreshRadioUnitIds } from "../infra/cellular/radioUnits.js";
import { copyRiser, isRiser, physicalShafts } from "../infra/cellular/physicalShafts.js";
import { cleanWifiDesignPlan, duplicateWifiDesignPlan } from "../infra/wifi/wifiDesignPlanView.js";

// A new floor copied from an existing one: its rooms, walls, doors, windows,
// furniture and building outline, its antennas / access points and DAS parts
// (with the cables between them) and its floor picture, as chosen. Every copy
// gets a new id and its links (a door's room or wall, a wall type's room, a
// cable's two ends) point to the copies. Measured logs are not copied.

export const DUPLICATE_PARTS = [
  // [option, what it copies]
  ["building", "Rooms, walls, doors, windows, furniture and the building outline"],
  ["components", "Antennas, access points and DAS parts (with the cables between them)"],
  ["image", "The floor picture"],
];

// dimensions (Measure tool) and shared-wall conflict records belong to the floor's building too
const BUILDING_KEYS = ["rooms", "interiorWalls", "doors", "windows", "furniture", "boundaries", "dimensions", "wallConflicts"];

export function duplicateFloor(plan, sourceFloorId, { id, name, elevation, building = true, components = true, image = true }, newId) {
  const source = plan.floors.find((f) => f.id === sourceFloorId);
  if (!source) throw new Error("The floor to copy is not in the plan.");
  const ids = new Map(); // old id -> new id
  const fresh = (oldId) => {
    if (!ids.has(oldId)) ids.set(oldId, newId());
    return ids.get(oldId);
  };
  let next = { ...plan };
  const copyList = (key) => {
    const list = Array.isArray(plan[key]) ? plan[key] : [];
    const copies = list.filter((x) => x.floorId === sourceFloorId).map((x) => ({ ...x, id: fresh(x.id), floorId: id }));
    return copies.length ? [...list, ...copies] : list;
  };

  if (building) for (const key of BUILDING_KEYS) if (Array.isArray(plan[key])) next[key] = copyList(key);
  // a copied BTS gets new radio unit and port ids; the copied cables follow them
  const unitIds = new Map();
  const portIds = new Map();
  const riserPorts = new Map();
  if (components) {
    const sources = copyList("sources");
    const copied = new Set(ids.values());
    const originalByCopy = new Map([...ids].map(([original, copy]) => [copy, original]));
    next.sources = sources.map((s) => {
      if (!copied.has(s.id) || s.floorId !== id) return s;
      const fresh_ = withFreshRadioUnitIds(s, newId);
      fresh_.unitIds.forEach((v, k) => unitIds.set(k, v));
      fresh_.portIds.forEach((v, k) => portIds.set(k, v));
      const channels = isRiser(s) && (physicalShafts(plan).find((shaft) => shaft.id === s.shaftId)?.channels ?? s.riserChannels);
      const riser = copyRiser(fresh_.part, channels, newId);
      riserPorts.set(originalByCopy.get(s.id), riser.ports);
      return riser.part;
    });
  }

  // the links of the copies point to the copies
  const relink = (x) => {
    const out = { ...x };
    for (const k of ["roomId", "wallId"]) if (out[k] && ids.has(out[k])) out[k] = ids.get(out[k]);
    return out;
  };
  if (building) {
    // a room found from walls lists the walls around it
    if (Array.isArray(next.rooms))
      next.rooms = next.rooms.map((r) =>
        r.floorId === id && Array.isArray(r.wallIds) ? { ...r, wallIds: r.wallIds.map((w) => ids.get(w) || w) } : r,
      );
    for (const key of ["doors", "windows"]) if (Array.isArray(next[key])) next[key] = next[key].map((x) => (x.floorId === id ? relink(x) : x));
    // a conflict on the copy names the copied wall / room it was kept on
    if (Array.isArray(next.wallConflicts))
      next.wallConflicts = next.wallConflicts.map((c) =>
        c.floorId === id && ids.has(c.keptId) ? { ...c, keptId: ids.get(c.keptId) } : c,
      );
    // wall types are kept per room wall: "<roomId>:<wall>"
    const extra = {};
    for (const [k, v] of Object.entries(plan.wallTypes || {})) {
      const [roomId, ...rest] = k.split(":");
      if (ids.has(roomId)) extra[[ids.get(roomId), ...rest].join(":")] = v;
    }
    if (Object.keys(extra).length) next.wallTypes = { ...(plan.wallTypes || {}), ...extra };
  }
  if (components) {
    const cables = Array.isArray(plan.cellular?.cables) ? plan.cellular.cables : [];
    const copies = cables
      .filter((c) => !c.continuousFeederId && ids.has(c.from) && ids.has(c.to))
      .map((c) => ({
        ...remapCopiedCable(c, ids, unitIds, portIds),
        ...(riserPorts.get(c.from)?.has(c.port) && { port: riserPorts.get(c.from).get(c.port) }),
        ...(riserPorts.get(c.to)?.has(c.toPort) && { toPort: riserPorts.get(c.to).get(c.toPort) }),
        id: newId(),
        ...(c.points ? { points: c.points.map((p) => (p.floorId === sourceFloorId ? { ...p, floorId: id } : p)) } : {}),
      }));
    if (copies.length) next.cellular = { ...plan.cellular, cables: [...cables, ...copies] };
  }
  // the copies keep the Design Plan places of their originals, on the new floor's band
  // (floor-relative, so the band order does not matter; a hidden original stays hidden)
  if (components && plan.designPlan?.version === 2) {
    const dp = plan.designPlan;
    const pos = { ...(dp.pos || {}) };
    for (const [oldId, p] of Object.entries(dp.pos || {}))
      if (ids.has(oldId) && p?.floorId === sourceFloorId) pos[ids.get(oldId)] = { ...p, floorId: id };
    const hidden = [...(dp.hidden || []), ...(dp.hidden || []).filter((x) => ids.has(x)).map((x) => ids.get(x))];
    next.designPlan = { ...dp, pos, hidden };
  }
  if (image && plan.images?.[sourceFloorId]) next.images = { ...plan.images, [id]: { ...plan.images[sourceFloorId] } };

  next.floors = [...plan.floors, { ...source, id, name, elevation }];
  if (components) next = duplicateWifiDesignPlan(next, ids, sourceFloorId, id);
  return cleanWifiDesignPlan(next);
}
