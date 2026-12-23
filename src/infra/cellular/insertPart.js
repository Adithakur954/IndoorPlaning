// Insert a part in front of another one (a splitter before the first coupler of
// a floor, a coupler before a splitter ...), as one change:
//   - the new part goes on the same floor, 1 m before the part on the floor plan
//   - the cable that fed the part now feeds the new part (same id, type, route)
//   - a new cable runs from the new part's main output (a coupler's Through, a
//     splitter's Out 1) to the part's input
//   - on the Design plan the new part takes the part's place and the part, with
//     everything after it, moves one step on (it is laid out from the new part)
import { newDasPart } from "./das.js";
import { buildConnection, componentPorts, withCable } from "./physicalPorts.js";
import { cellularOf } from "./model.js";
import { currentDesignPlan, withSchematicPosition } from "./designPlanView.js";

const isIn = (p) => p.enabled && (p.direction === "in" || p.direction === "bidirectional");
const isOut = (p) => p.enabled && (p.direction === "out" || p.direction === "bidirectional");

/** The part types that can be inserted before a part (a BTS cannot: it has no input). */
export const canInsertBefore = (item) => Boolean(item) && !(item.kind === "das" && item.dasType === "source") &&
  (item.kind === "das" || item.kind === "cellular");

/**
 * plan, the id of the part to feed, the new part ({ dasType, partId }), ids
 * ({ part, cable }) → { plan, part, cable } or { problem }.
 */
export function insertBefore(plan, targetId, { dasType, partId } = {}, ids = {}) {
  const target = (plan.sources || []).find((s) => s.id === targetId);
  if (!canInsertBefore(target)) return { problem: "A part can only be inserted before a part or antenna with an input." };
  if (!["splitter", "coupler", "combiner"].includes(dasType)) return { problem: "Choose a splitter, coupler or combiner to insert." };
  const ins = componentPorts(plan, targetId).filter(isIn);
  const input = ins.find((p) => p.cableIds.length) || ins[0];
  if (!input) return { problem: `${target.name} has no input port.` };
  const feedId = input.cableIds[0] || null;
  const feed = cellularOf(plan).cables.find((cable) => cable.id === feedId);
  if (feed?.locked || (feed?.continuousFeederId && feed.feederSegment < feed.feederSegmentCount))
    return { problem: "Choose an unlocked equipment endpoint outside the continuous feeder's shaft entries." };

  const part = newDasPart(plan, dasType, target.floorId, { x: Number(target.x) - 1, z: Number(target.z) }, ids.part || `part-${Date.now().toString(36)}`, { partId });
  let next = { ...plan, sources: [...plan.sources, part] };
  const partIn = componentPorts(next, part.id).find(isIn);
  const outs = componentPorts(next, part.id).filter(isOut);
  const main = outs.find((p) => p.role === "through") || outs[0];
  if (!partIn || !main) return { problem: `The new ${dasType} has no free input or output.` };

  // the feed now ends at the new part
  if (feedId) {
    const cur = cellularOf(next);
    next = {
      ...next,
      cellular: { ...(next.cellular || {}), ...cur, cables: cur.cables.map((c) => (c.id === feedId ? { ...c, to: part.id, toPort: partIn.id } : c)) },
    };
  }
  const built = buildConnection(next, { componentId: part.id, portId: main.id }, { componentId: target.id, portId: input.id }, ids.cable, { routeMode: "manual" });
  if (built.problem) return { problem: built.problem };
  next = withCable(next, built.cable);

  // the new part takes the target's place on the Design plan; the target is laid
  // out from it again, so the chain after it moves on
  const place = currentDesignPlan(plan).pos?.[target.id];
  next = withSchematicPosition(next, target.id, null);
  if (place?.floorId === target.floorId) next = withSchematicPosition(next, part.id, place);
  return { plan: next, part, cable: built.cable, feedId };
}
