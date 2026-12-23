// Moving one DAS item (BTS, part or antenna) to another installation floor.
// The single implementation behind dragging between Design Plan floor bands
// and the floor fields of the property panels.
//
// Rules:
//   - the item keeps its id, model, radio units, port ids, settings and cables;
//   - its plan x / z (shared by every floor: the building frame) and its
//     mounting height above its floor are kept; schematic pixels are never
//     turned into metres;
//   - its cables keep their ids, endpoints, cable type and route points; their
//     lengths, losses and the RF results follow from the new floor level;
//   - nothing is invented: a position outside the destination floor's
//     geometry, or a cable that now changes floor without a riser or a route,
//     is reported for review (placementStatus / cableRouteReview), never
//     moved or rerouted silently.

import { inside, boundaryAreas, pointsOf } from "../../utils/geometry.js";
import { floorStack } from "../../utils/buildingCoords.js";
import { cellularOf } from "./model.js";
import { isDasItem, withSchematicPosition } from "./designPlanView.js";
import { isRiser, physicalShafts, shaftEntryLocked } from "./physicalShafts.js";

// Equipment is mounted on walls and in shafts: a part on a room's wall line, or this
// close to it, is on the floor. Further out it needs placing.
export const PLACEMENT_TOLERANCE_M = 0.3;

const segmentDistance = (x, z, a, b) => {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len2 = dx * dx + dz * dz;
  const t = len2 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / len2)) : 0;
  return Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t));
};
// inside the area, or within the tolerance of its outline
const onArea = (x, z, r) => {
  if (inside(x, z, r)) return true;
  const pts = pointsOf(r);
  return pts.some((a, i) => segmentDistance(x, z, a, pts[(i + 1) % pts.length]) <= PLACEMENT_TOLERANCE_M);
};

const num = (v) => (v === "" || v == null ? NaN : Number(v));
const floorName = (plan, id) => plan.floors?.find((f) => f.id === id)?.name || "that floor";

/**
 * Whether an item's plan position lies on its floor's geometry:
 *   { status: "inside" | "outside" | "unverified", text }
 * Rooms and building outlines decide; a floor with only a drawing uses the
 * drawing's extent; a floor with neither cannot be checked ("unverified").
 */
export function placementStatus(plan, item, floorId = item?.floorId) {
  const x = num(item?.x);
  const z = num(item?.z);
  const name = floorName(plan, floorId);
  if (!Number.isFinite(x) || !Number.isFinite(z)) return { status: "outside", text: `${item?.name || "It"} has no valid position on ${name}: place it on the floor plan` };
  const areas = [...(plan.rooms || []).filter((r) => r.floorId === floorId), ...boundaryAreas(plan, floorId)];
  if (areas.length) {
    const ok = areas.some((r) => {
      try {
        return onArea(x, z, r);
      } catch {
        return false;
      }
    });
    return ok
      ? { status: "inside", text: "" }
      : { status: "outside", text: `${item.name || "It"} is outside every room and outline of ${name} (${x.toFixed(1)}, ${z.toFixed(1)} m): place it on the floor plan` };
  }
  const image = plan.images?.[floorId];
  const w = num(image?.widthM);
  const h = num(image?.heightM);
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
    const ox = num(image.offsetX) || 0;
    const oz = num(image.offsetZ) || 0;
    const ok = x >= ox && x <= ox + w && z >= oz && z <= oz + h;
    return ok ? { status: "inside", text: "" } : { status: "outside", text: `${item.name || "It"} is outside the drawing of ${name}: place it on the floor plan` };
  }
  return { status: "unverified", text: `${name} has no rooms, outline or drawing: the position of ${item.name || "it"} cannot be checked` };
}

/** Route problems of one cable that a person must look at: [text]. */
export function cableRouteReview(plan, cable) {
  const byId = new Map((plan.sources || []).map((s) => [s.id, s]));
  const a = byId.get(cable.from);
  const b = byId.get(cable.to);
  if (!a || !b) return [];
  const out = [];
  const floors = new Set((plan.floors || []).map((f) => f.id));
  const points = cable.points || [];
  const bad = points.filter((p) => !floors.has(p.floorId ?? a.floorId));
  if (bad.length) out.push(`${bad.length} route point${bad.length === 1 ? " is" : "s are"} on a floor that no longer exists`);
  if (a.floorId !== b.floorId) {
    const riser = a.dasType === "riser" || b.dasType === "riser";
    if (!riser && !points.length)
      out.push(`it now runs from ${floorName(plan, a.floorId)} to ${floorName(plan, b.floorId)} with no riser, shaft or route: its vertical run is estimated straight up at its start`);
  } else if (points.some((p) => (p.floorId ?? a.floorId) !== a.floorId)) {
    out.push(`both ends are on ${floorName(plan, a.floorId)} but its route still passes another floor`);
  }
  return out;
}

/**
 * Move an item to another floor. Returns { plan, changed, problem?, warnings: [text], placement, cableIds }.
 * placement is placementStatus of the moved item; its text is also in warnings unless it is inside.
 *   options.schematic: { x, dy } its place in the destination Design Plan band
 *                      (absent: the band arranges it automatically)
 */
export function reassignFloor(plan, itemId, floorId, { schematic } = {}) {
  const item = (plan.sources || []).find((s) => s.id === itemId);
  if (!item || !isDasItem(item)) return { plan, changed: false, problem: "That equipment is not in the project.", warnings: [], cableIds: [] };
  if (!(plan.floors || []).some((f) => f.id === floorId)) return { plan, changed: false, problem: "Choose an existing floor.", warnings: [], cableIds: [] };
  if (item.floorId === floorId) {
    const next = schematic ? withSchematicPosition(plan, itemId, { floorId, ...schematic }) : plan;
    return { plan: next, changed: false, warnings: [], cableIds: [] };
  }
  if (shaftEntryLocked(plan, item) ||
      (isRiser(item) && physicalShafts(plan).some((shaft) => shaft.id === item.shaftId && shaft.channels)))
    return { plan, changed: false, problem: "Use shaft settings to change this riser entry's installation floor.", warnings: [], cableIds: [] };
  const moved = { ...item, floorId };
  let next = { ...plan, sources: plan.sources.map((s) => (s.id === itemId ? moved : s)) };
  next = withSchematicPosition(next, itemId, schematic ? { floorId, ...schematic } : null);
  const cables = cellularOf(next).cables.filter((c) => c.from === itemId || c.to === itemId);
  const warnings = [];
  const placement = placementStatus(next, moved);
  if (placement.status !== "inside") warnings.push(placement.text);
  const height = num(moved.heightM);
  const clear = floorStack(next).find((f) => f.id === floorId)?.clearHeightM;
  if (Number.isFinite(height) && Number.isFinite(clear) && height > clear + 1e-9)
    warnings.push(`${moved.name || "It"} is mounted at ${height} m, above the ${clear} m clear height of ${floorName(next, floorId)}: check its height`);
  for (const c of cables)
    for (const text of cableRouteReview(next, c)) warnings.push(`Cable ${cableName(next, c)}: ${text}`);
  return { plan: next, changed: true, warnings, placement, cableIds: cables.map((c) => c.id) };
}

const cableName = (plan, c) => {
  const name = (id) => plan.sources.find((s) => s.id === id)?.name || "?";
  return `${name(c.from)} → ${name(c.to)}`;
};

/** The DAS items placed outside their floor's rooms and outline: Map id -> name. */
export function misplacedItems(plan) {
  const out = new Map();
  for (const s of plan?.sources || [])
    if ((s.kind === "das" || s.kind === "cellular") && placementStatus(plan, s).status === "outside") out.set(s.id, s.name || "It");
  return out;
}

/**
 * What to tell the person when items that needed placing are now on their floor:
 * the note that replaces `message`, or `message` unchanged. A message about
 * something else stays; one that still names a fixed item as outside, or none,
 * becomes the "resolved" note. before / after are misplacedItems of the two plans.
 */
export function placementResolvedMessage(plan, before, after, message) {
  const ids = new Set((plan?.sources || []).map((s) => s.id));
  const fixed = [...before].filter(([id]) => ids.has(id) && !after.has(id));
  if (!fixed.length) return message;
  const stale = !message || fixed.some(([, name]) => message.includes(`${name} is outside`));
  if (!stale) return message;
  const names = fixed.map(([, name]) => name);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const item = plan.sources.find((s) => s.id === fixed[0][0]);
  const floor = fixed.every(([id]) => plan.sources.find((s) => s.id === id)?.floorId === item.floorId) ? ` of ${floorName(plan, item.floorId)}` : "";
  return `Resolved: ${list} ${names.length === 1 ? "is" : "are"} now inside the floor plan${floor}.${after.size ? ` ${after.size} item${after.size === 1 ? "" : "s"} still need${after.size === 1 ? "s" : ""} placing.` : ""}`;
}
