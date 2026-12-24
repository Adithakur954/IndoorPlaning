// Installation rules a DAS design keeps, checked on a plan. The automatic
// design follows them (autoDesign.js, rfcore/src/autodesign.rs) and its result
// shows this check, so the user sees that a design can be installed as drawn,
// not only that its link budget works. Read only.
//
// The rules are planning practice for passive DAS, not values from one project:
//   - a cable changes floor only between two riser / shaft entries (the shaft);
//   - a thin (1/2" class) cable is a drop or jumper: at most DROP_MAX_M, when a
//     thick feeder is available for the long runs;
//   - a run has at most MAX_BENDS bends;
//   - splitters and couplers stand at least PART_APART_M apart, unless one feeds
//     the other beside it (mounted together at one branch point);
//   - every antenna has a cable and the network has no wiring error.
import { cableLengthM, dasCatalogue, isThickCable } from "./das.js";
import { cellularAntennas, cellularOf } from "./model.js";
import { rfReadiness } from "./physicalPorts.js";
import { isRiser } from "./physicalShafts.js";
import { allowedDasPart } from "./optimizerParts.js";

export const DROP_MAX_M = 20;
export const TURN_M = 3; // a bend costs as much as this many metres of cable (design engine)
export const MAX_BENDS = 6;
export const PART_APART_M = 3;
const SLACK_M = 1.5; // drawn lengths: a little over the rule is the route, not a breach

/**
 * { ok, problems: [text], counts } for the DAS on these floors (all floors when none given).
 * only: cable / part ids to judge (a design's new items); others are left alone.
 */
export function installationAudit(plan, floorIds = null, { only = null, partApartM = PART_APART_M } = {}) {
  const apart = Number.isFinite(Number(partApartM)) ? Number(partApartM) : PART_APART_M;
  const floors = new Set(floorIds || plan.floors.map((f) => f.id));
  const items = new Map(plan.sources.map((s) => [s.id, s]));
  const config = cellularOf(plan);
  const catalogue = dasCatalogue(plan);
  const judged = (id) => !only || only.has(id);
  const name = (id) => items.get(id)?.name || "?";
  const problems = [];
  const counts = { crossFloor: 0, longThin: 0, bends: 0, crowded: 0, unfed: 0, wiring: 0 };
  const thickThere = Object.values(catalogue.cables).some((c) => isThickCable(c) && !c.fixedLengthM && allowedDasPart(config.optimizationParts, "cables", c.id));

  for (const c of config.cables) {
    const a = items.get(c.from);
    const b = items.get(c.to);
    if (!a || !b || (!floors.has(a.floorId) && !floors.has(b.floorId)) || !judged(c.id)) continue;
    if (a.floorId !== b.floorId && !(isRiser(a) && isRiser(b))) {
      counts.crossFloor++;
      problems.push(`Cable ${a.name} → ${b.name} changes floor outside a shaft.`);
    }
    const type = catalogue.cables[c.cableId];
    if (thickThere && type && !isThickCable(type) && !type.fixedLengthM && a.floorId === b.floorId) {
      const m = cableLengthM(plan, c);
      if (m > DROP_MAX_M + SLACK_M) {
        counts.longThin++;
        problems.push(`Cable ${a.name} → ${b.name} is ${m.toFixed(1)} m of thin cable (drops at most ${DROP_MAX_M} m).`);
      }
    }
    const bends = (c.points || []).filter((p) => p.floorId == null || p.floorId === a.floorId).length;
    if (a.floorId === b.floorId && bends > MAX_BENDS) {
      counts.bends++;
      problems.push(`Cable ${a.name} → ${b.name} has ${bends} bends (at most ${MAX_BENDS}).`);
    }
  }

  const joined = (x, y) => config.cables.some((c) => (c.from === x.id && c.to === y.id) || (c.from === y.id && c.to === x.id));
  const parts = plan.sources.filter((s) => s.kind === "das" && floors.has(s.floorId) && ["splitter", "coupler"].includes(s.dasType));
  // parts cabled one to the next within PART_APART_M are one group mounted together (as at a junction)
  // (a riser counts too: what is chained at one riser stands together in the shaft room)
  const mounted = [...parts, ...plan.sources.filter((s) => floors.has(s.floorId) && isRiser(s))];
  const group = new Map(mounted.map((p) => [p.id, p.id]));
  const root = (id) => (group.get(id) === id ? id : root(group.get(id)));
  for (const x of mounted)
    for (const y of mounted)
      if (x !== y && x.floorId === y.floorId && joined(x, y) && Math.hypot(x.x - y.x, x.z - y.z) < apart) group.set(root(x.id), root(y.id));
  // parts at a riser stand in the shaft room, where the floor's feed leaves the shaft: not crowding
  const shaftRoom = new Set(mounted.filter((s) => isRiser(s)).map((s) => root(s.id)));
  for (let i = 0; i < parts.length; i++)
    for (let j = i + 1; j < parts.length; j++) {
      const [x, y] = [parts[i], parts[j]];
      if (x.floorId !== y.floorId || (!judged(x.id) && !judged(y.id)) || root(x.id) === root(y.id) || shaftRoom.has(root(x.id)) || shaftRoom.has(root(y.id))) continue;
      if (Math.hypot(x.x - y.x, x.z - y.z) < apart - 0.05) {
        counts.crowded++;
        problems.push(`${x.name} and ${y.name} stand ${Math.hypot(x.x - y.x, x.z - y.z).toFixed(1)} m apart (at least ${apart} m).`);
      }
    }

  const fed = new Set(config.cables.map((c) => c.to));
  for (const f of floors)
    for (const a of cellularAntennas(plan, f))
      if (!fed.has(a.id) && judged(a.id)) {
        counts.unfed++;
        problems.push(`${name(a.id)} has no cable.`);
      }
  const wiring = rfReadiness(plan).problems;
  counts.wiring = wiring.length;
  problems.push(...wiring);
  return { ok: problems.length === 0, problems, counts };
}
