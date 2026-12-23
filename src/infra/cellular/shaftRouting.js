// Routing a floor-changing DAS cable through a shaft (riser parts).
//
// A cable whose two ends are on different floors and that does not touch a
// shaft is drawn and measured on a guessed vertical route. Routing it through a
// shaft replaces it by
//     start part → shaft entry (start floor) → shaft entry (end floor) → end part
// with the two entries stacked at the same position and recorded as one
// physical shaft (shaftId), so the plan, the design plan, the 3D route and the
// cable lengths all follow the real shaft. Every change is listed for the user.
import { componentPorts } from "./physicalPorts.js";
import { newDasPart } from "./das.js";
import { assignShaft } from "../core/shaftIdentity.js";

const cablesOf = (plan) => plan?.cellular?.cables || [];
const isRiser = (s) => s?.kind === "das" && s.dasType === "riser";
const floorName = (plan, id) => plan.floors?.find((f) => f.id === id)?.name || "another floor";
const freePort = (plan, part, direction) =>
  componentPorts(plan, part).find((p) => p.direction === direction && p.enabled !== false && !p.cableIds.length) || null;
// a shaft entry can carry one more feeder when its In and Out are both free
const usable = (plan, s) => isRiser(s) && !s.locked && freePort(plan, s, "in") && freePort(plan, s, "out");
const unused = (plan, s) => isRiser(s) && !s.locked && !cablesOf(plan).some((c) => c.from === s.id || c.to === s.id);

/** True when the cable changes floor without passing through a shaft entry. */
export function needsShaft(plan, cable) {
  const a = plan.sources.find((s) => s.id === cable?.from);
  const b = plan.sources.find((s) => s.id === cable?.to);
  return !!(a && b && a.floorId !== b.floorId && !(isRiser(a) && isRiser(b)));
}

/**
 * The shafts this cable can go through: shaft entries on either of its two
 * floors that still have a free In and Out (or that are an end of the cable).
 * [{ id, label }], the nearest to the cable's start first.
 */
export function shaftChoices(plan, cable) {
  const a = plan.sources.find((s) => s.id === cable?.from);
  const b = plan.sources.find((s) => s.id === cable?.to);
  if (!a || !b) return [];
  const own = [a, b].filter(isRiser);
  const list = own.length
    ? own
    : plan.sources.filter((s) => (s.floorId === a.floorId || s.floorId === b.floorId) && usable(plan, s));
  return list
    .map((s) => ({ s, d: s.floorId === a.floorId ? Math.hypot(s.x - a.x, s.z - a.z) : 1e6 + Math.hypot(s.x - b.x, s.z - b.z) }))
    .sort((p, q) => p.d - q.d)
    .map(({ s }) => ({ id: s.id, label: `${s.name} (${floorName(plan, s.floorId)})${s.shaftName ? ` · ${s.shaftName}` : ""}` }));
}

/**
 * Route one cable through a shaft.
 * riserId: the shaft entry to use (see shaftChoices); "new" or none with no
 * choice: a new shaft is placed 1 m beside the start part.
 * newId: id factory (tests).
 * Returns { plan, changes: [text] } or { problem }.
 */
export function routeThroughShaft(plan, cableId, { riserId = null, newId = () => crypto.randomUUID() } = {}) {
  const c = cablesOf(plan).find((x) => x.id === cableId);
  if (!c) return { problem: "Cable not found." };
  if (c.locked) return { problem: "This cable is locked: unlock it first." };
  let a = plan.sources.find((s) => s.id === c.from);
  let b = plan.sources.find((s) => s.id === c.to);
  if (!a || !b) return { problem: "The cable is missing one of its ends." };
  if (a.floorId === b.floorId) return { problem: "This cable stays on one floor: it does not need a shaft." };
  if (isRiser(a) && isRiser(b)) return { problem: "This cable already runs from one shaft entry to another." };

  const changes = [];
  // the cable is taken out first, so its ports count as free below
  let next = { ...plan, cellular: { ...plan.cellular, cables: cablesOf(plan).filter((x) => x.id !== c.id) } };
  const find = (id) => next.sources.find((s) => s.id === id);
  const addPart = (floorId, at) => {
    const part = newDasPart(next, "riser", floorId, at, newId());
    next = { ...next, sources: [...next.sources, part] };
    return part;
  };

  // the shaft entry that fixes the position of the shaft
  let anchor = isRiser(a) ? a : isRiser(b) ? b : riserId && riserId !== "new" ? find(riserId) : null;
  if (riserId && riserId !== "new" && !isRiser(a) && !isRiser(b)) {
    if (!isRiser(anchor)) return { problem: "Choose a shaft (riser) part." };
    if (anchor.floorId !== a.floorId && anchor.floorId !== b.floorId)
      return { problem: `${anchor.name} is on ${floorName(plan, anchor.floorId)}: choose a shaft on one of this cable's floors.` };
    if (!usable(next, anchor)) return { problem: `${anchor.name} already carries a feeder: choose another shaft or a new one.` };
  }
  if (!anchor) {
    anchor = addPart(a.floorId, { x: +a.x + 1, z: +a.z });
    changes.push(`Placed new shaft ${anchor.name} on ${floorName(next, a.floorId)}, 1 m beside ${a.name}: drag it to the real shaft position.`);
  }
  const group = anchor.shaftId ? next.sources.filter((s) => isRiser(s) && s.shaftId === anchor.shaftId) : [anchor];

  // the shaft entry on a floor: the end itself, the shaft's own entry there,
  // an unused shaft part on that floor (kept in place), or a new one at the same x/z
  const entryOn = (floorId, end) => {
    if (isRiser(end)) return end;
    if (anchor.floorId === floorId) return anchor;
    const own = group.filter((s) => s.floorId === floorId);
    if (own.length === 1) return own[0];
    const spare = next.sources
      .filter((s) => s.floorId === floorId && !s.shaftId && unused(next, s))
      .sort((p, q) => Math.hypot(p.x - anchor.x, p.z - anchor.z) - Math.hypot(q.x - anchor.x, q.z - anchor.z))[0];
    // an entry the user placed stays where it is: floor drawings are not
    // always aligned, so the same shaft may have other x/z on another floor
    if (spare) {
      changes.push(`Linked ${spare.name} on ${floorName(next, floorId)} as the same shaft as ${anchor.name} (kept where you placed it).`);
      return spare;
    }
    const part = addPart(floorId, { x: anchor.x, z: anchor.z });
    changes.push(`Placed shaft entry ${part.name} on ${floorName(next, floorId)} at the same position as ${anchor.name}.`);
    return part;
  };
  const byElevation = [...(next.floors || [])].sort((p, q) => (+p.elevation || 0) - (+q.elevation || 0));
  const floorIndex = new Map(byElevation.map((f, i) => [f.id, i]));
  const ai = floorIndex.get(a.floorId), bi = floorIndex.get(b.floorId);
  const spanFloors = byElevation.slice(Math.min(ai, bi), Math.max(ai, bi) + 1);
  if (ai > bi) spanFloors.reverse();
  const entries = spanFloors.map((f) => entryOn(f.id, f.id === a.floorId ? a : f.id === b.floorId ? b : null));
  for (const e of entries)
    if (e !== a && e !== b && e.id !== a.id && e.id !== b.id && !usable(next, e))
      return { problem: `${e.name} already carries a feeder: choose another shaft or a new one.` };

  // the bends drawn on each floor stay with the run on that floor
  const pts = (floorId) => (c.points || []).filter((p) => (p.floorId ?? a.floorId) === floorId);
  const keep = { cableId: c.cableId, connectors: c.connectors ?? 2 };
  const chain = [a, ...entries, b].filter((s, i, all) => all.findIndex((x) => x.id === s.id) === i);
  const runs = chain.slice(0, -1).map((from, i) => {
    const to = chain[i + 1];
    const floorId = from.floorId;
    return {
      ...keep,
      id: i === 0 ? c.id : newId(),
      from: from.id,
      ...(i === 0 && c.fromUnitId ? { fromUnitId: c.fromUnitId } : {}),
      port: isRiser(from) ? "out" : c.port,
      to: to.id,
      toPort: isRiser(to) ? "in" : c.toPort,
      extraM: i === 0 ? Number(c.extraM) || 0 : 0,
      ...(pts(floorId).length ? { points: pts(floorId) } : {}),
      ...(c.routeMode ? { routeMode: c.routeMode } : {}),
    };
  });
  next = { ...next, cellular: { ...next.cellular, cables: [...cablesOf(next), ...runs] } };

  // one physical shaft: every entry used gets the same shaft identity
  const shaftId = anchor.shaftId || newId();
  const shaftName = anchor.shaftName || `Shaft ${anchor.name}`;
  next = assignShaft(next, [...new Set([...group, ...entries].map((s) => s.id))], shaftId, shaftName);

  const names = chain.map((s) => s.name);
  changes.unshift(`Cable ${a.name} → ${b.name} now runs ${names.join(" → ")} (${runs.length} cable${runs.length === 1 ? "" : "s"}, type ${c.cableId || "unchanged"}).`);
  if (Number.isFinite(c.specifiedLengthM)) changes.push(`Its specified length (${c.specifiedLengthM} m) was removed: each run is now measured along the shaft.`);
  if ((c.points || []).some((p) => ![a.floorId, b.floorId].includes(p.floorId ?? a.floorId)))
    changes.push("Bends drawn on floors in between were removed: the shaft carries the cable there.");
  changes.push(`${entries.length} floor entries are recorded as one shaft, "${shaftName}".`);
  return { plan: next, changes };
}
