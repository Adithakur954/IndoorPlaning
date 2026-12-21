// Cable tool: what the cable being drawn could go to on this floor, the best
// first, with the cable it needs and the EIRP an antenna would get. Only a
// suggestion: nothing is connected until the user clicks.
// The cable is built with physicalPorts.js and the power comes from the plan's
// own link budget; the order is the RF engine's (rfcore/src/autodesign.rs rankConnections).
import { portChoices, orientedEnds, routeBends, routingMode } from "./cableDrawing.js";
import { designRequirements } from "./autoDesign.js";
import { cableLengthM, cableLossAt, dasPowers, sourceById } from "./das.js";
import { antennaModels, cellularOf } from "./model.js";
import { buildConnection, withCable } from "./physicalPorts.js";
import { bandsFromBts } from "./radioUnitCarrierLink.js";
import { rfCall } from "./rfEngine.js";
import { antennaGainAt } from "./rfSignals.js";

const EVALUATED = 6;
/** A suggestion taken without any clicked bend runs squarely, also in Manual. */
export const suggestedMode = (mode) => (routingMode(mode) === "manual" ? "orthogonal" : mode);

/**
 * start: the draft's start port ({ id, port, dir, radioUnitId, floorId }).
 * options: the Cable tool's { routeMode, routeFirst, cable, cableConnectors, cableExtraM }.
 * [{ id, port, radioUnitId, name, x, z, lengthM, lossDb, eirpDbm | null, meets }], at most `limit`.
 */
export function nearestConnections(plan, start, { routeMode, routeFirst, cable: cableId = "auto", cableConnectors = 2, cableExtraM = 0, limit = 3 } = {}) {
  const item = start && sourceById(plan, start.id);
  if (!item) return [];
  const at = (s) => ({ floorId: s.floorId, x: +s.x, z: +s.z });
  const near = [];
  for (const s of plan.sources) {
    if (s.id === item.id || s.floorId !== item.floorId || !["das", "cellular"].includes(s.kind)) continue;
    near.push({ s, d: Math.hypot(s.x - item.x, s.z - item.z) });
  }
  // the BTS only when there is no splitter, coupler, riser or antenna to join
  const last = (s) => (s.dasType === "source" ? 1 : 0);
  near.sort((a, b) => last(a.s) - last(b.s) || a.d - b.d);
  const bts = bandsFromBts(plan);
  const carriers = cellularOf(plan).carriers.filter((c) => !bts.hasRadioUnits || bts.senders.has(c.id));
  const models = antennaModels(plan);
  const found = [];
  for (const { s } of near) {
    if (found.length >= EVALUATED || (found.length && last(s))) break;
    // a coupler's outputs differ (tap, through); a splitter's are alike: the first free one
    const free = portChoices(plan, s.id, start).filter((c) => c.status === "compatible");
    for (const choice of s.dasType === "coupler" ? free : free.slice(0, 1)) {
      const ends = orientedEnds(start, { componentId: s.id, port: choice.id, dir: choice.dir, radioUnitId: choice.radioUnitId });
      if (ends.problem) continue;
      const bends = routeBends(suggestedMode(routeMode), at(item), [], at(s), { first: routeFirst });
      const { cable, problem } = buildConnection(plan, ends.from, ends.to, "__near", {
        cableId, connectors: cableConnectors, extraM: cableExtraM, points: ends.reversed ? [...bends].reverse() : bends,
      });
      if (problem) continue;
      const probe = withCable(plan, cable);
      const antenna = [item, s].find((x) => x.kind === "cellular");
      let eirpDbm = null;
      let lossDb = null;
      for (const c of carriers) {
        const loss = cableLossAt(probe, cable, c.freqMHz).totalDb;
        if (Number.isFinite(loss)) lossDb = Math.max(lossDb ?? 0, loss);
        const power = antenna && dasPowers(probe, c).antennas?.[antenna.id]?.powerDbm;
        const gain = antenna && antennaGainAt(models[antenna.antennaModelId], Number(c.freqMHz));
        if (Number.isFinite(power) && gain != null) eirpDbm = Math.min(eirpDbm ?? Infinity, power + gain);
      }
      found.push({
        key: `${s.id}|${choice.id}`, id: s.id, port: choice.id, radioUnitId: choice.radioUnitId, x: +s.x, z: +s.z,
        name: `${s.name}${free.length > 1 || s.kind === "das" ? ` ${choice.label}` : ""}`, lengthM: cableLengthM(probe, cable), lossDb, eirpDbm,
      });
    }
  }
  if (!found.length) return [];
  const { options = [] } = rfCall({
    op: "rankConnections", minEirpDbm: Number(designRequirements(plan).minEirpDbm),
    options: found.map(({ key, lengthM, eirpDbm }) => ({ key, lengthM, eirpDbm })),
  });
  return options.slice(0, limit).map((o) => ({ ...found.find((f) => f.key === o.key), meets: o.meets }));
}
