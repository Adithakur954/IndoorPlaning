import { withoutLooseCables } from "../infra/cellular/das.js";

// Move what is drawn on one floor to another floor, or swap the two floors' contents.
// The floors themselves (name, elevation, place in the building) stay where they are:
// only what is on them changes floor. Nothing is copied or deleted: whatever the
// target already had of the chosen parts goes to the source floor (a swap), so moving
// onto an empty floor is a move and moving onto a used floor never loses anything.
//
// Every object that names a floor (any field called floorId or ...FloorId, at any
// depth) and every map keyed by floor id is handled, so parts added later follow
// without a change here. Each top-level part of the plan belongs to one group:

export const MOVE_PARTS = [
  // [option, what it moves]
  ["building", "Rooms, walls, doors, windows, furniture, building outline, dimensions, groups, capacity zones and measured logs"],
  ["picture", "The floor picture (with its scale, position and rotation)"],
  ["equipment", "Antennas, access points, DAS parts and radio units with their cables and Design Plan places; cable trays, racks and no-go areas"],
];

const GROUP_OF = {
  images: "picture",
  sources: "equipment",
  cellular: "equipment",
  designPlan: "equipment",
  cabling: "equipment",
};
// a record of what was, not of the building: never rewritten
const KEEP = new Set(["floors", "selectedFloorId", "predictionHistory", "savedResults", "alignment"]);
const groupOf = (key) => GROUP_OF[key] || "building";

const isFloorField = (key) => key === "floorId" || /FloorId$/.test(key);

/** The same value with floor a and floor b exchanged wherever an object names them. */
function swapIn(value, a, b) {
  const other = (id) => (id === a ? b : id === b ? a : id);
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((v) => {
      const n = swapIn(v, a, b);
      if (n !== v) changed = true;
      return n;
    });
    return changed ? out : value;
  }
  if (!value || typeof value !== "object") return value;
  let changed = false;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const key = other(k); // a map keyed by floor id (the floor pictures)
    const n = isFloorField(k) && typeof v === "string" ? other(v) : swapIn(v, a, b);
    if (key !== k || n !== v) changed = true;
    out[key] = n;
  }
  return changed ? out : value;
}

const PART_KEYS = {
  building: ["rooms", "interiorWalls", "doors", "windows", "furniture", "boundaries", "dimensions", "logs"],
  equipment: ["sources"],
};

/** What a floor holds, per part: { building, picture, equipment } as counts. */
export function floorContents(plan, floorId) {
  const count = (keys) => keys.reduce((n, k) => n + (Array.isArray(plan[k]) ? plan[k].filter((x) => x.floorId === floorId).length : 0), 0);
  return {
    building: count(PART_KEYS.building),
    picture: plan.images?.[floorId] ? 1 : 0,
    equipment: count(PART_KEYS.equipment),
  };
}

/** "move" when the target holds none of the chosen parts, else "swap" (nothing is lost either way). */
export function moveKind(plan, fromId, toId, parts) {
  const target = floorContents(plan, toId);
  return Object.keys(target).some((p) => parts[p] && target[p] > 0) ? "swap" : "move";
}

/**
 * Move the chosen parts of floor `fromId` to floor `toId`; whatever `toId` had of those
 * parts goes to `fromId`. parts = { building, picture, equipment } (booleans).
 * Returns the new plan; the shown floor becomes `toId`.
 */
export function moveFloorContents(plan, fromId, toId, parts) {
  const ids = new Set(plan.floors.map((f) => f.id));
  if (!ids.has(fromId) || !ids.has(toId)) throw new Error("Both floors must be in the project.");
  if (fromId === toId) throw new Error("Choose a different floor to move to.");
  if (!Object.values(parts || {}).some(Boolean)) throw new Error("Choose what to move.");

  let next = { ...plan };
  for (const key of Object.keys(plan)) {
    if (KEEP.has(key) || !parts[groupOf(key)]) continue;
    next[key] = swapIn(plan[key], fromId, toId);
  }

  // links that now cross floors are dropped (an antenna moved without the building
  // loses the wall or room it was mounted on; doors and windows move with their walls)
  const floorOf = new Map();
  for (const key of ["rooms", "interiorWalls"]) for (const x of next[key] || []) floorOf.set(x.id, x.floorId);
  const unlink = (x) => {
    let out = x;
    for (const k of ["roomId", "wallId"])
      if (out[k] && floorOf.has(out[k]) && floorOf.get(out[k]) !== out.floorId) {
        if (out === x) out = { ...x };
        delete out[k];
      }
    return out;
  };
  for (const key of ["doors", "windows", "furniture", "sources"])
    if (Array.isArray(next[key])) next[key] = next[key].map(unlink);
  // a group holds objects of one floor: members that went elsewhere leave it
  if (Array.isArray(next.groups)) {
    const lists = { wall: "interiorWalls", room: "rooms", furniture: "furniture", source: "sources" };
    next.groups = next.groups
      .map((g) => ({
        ...g,
        members: (g.members || []).filter((m) => (next[lists[m.type]] || []).find((x) => x.id === m.id)?.floorId === g.floorId),
      }))
      .filter((g) => g.members.length > 1);
  }

  next.selectedFloorId = toId;
  return withoutLooseCables(next);
}

/** The floors in building order (lowest first); floors at the same elevation keep their order. */
export const floorsInOrder = (floors) =>
  floors
    .map((f, i) => [f, i])
    .sort((x, y) => (Number(x[0].elevation) || 0) - (Number(y[0].elevation) || 0) || x[1] - y[1])
    .map(([f]) => f);
