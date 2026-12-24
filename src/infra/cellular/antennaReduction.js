// Fewer antennas, checked on the real prediction. The prediction of a design
// keeps each antenna's own map on its floor (antennaRsrpDbm, asked with
// perAntennaMaps). Taking one antenna out:
//   1. the floor's cabling is designed again without it (the others get new EIRPs),
//   2. the floor's map is rebuilt from the antennas' own maps at their new EIRPs
//      (Rust op coverageCheck: each antenna's propagation is unchanged, only its power),
//   3. the change is kept only when the coverage, every room's minimum and the
//      EIRP limits on every band still pass.
// One antenna at a time, the least needed first, until none can go. A new full
// prediction of the result then confirms it (the design's heat map runs again).

import { autoDesign } from "./autoDesign.js";
import { eirpRows } from "./eirpOptimizer.js";
import { cellularAntennas, cellularOf } from "./model.js";
import { cellularFloorArea } from "./mapStatistics.js";
import { cellularPredictionCells } from "./mapCells.js";
import { dasObstructedRoom } from "./optimizerRoutes.js";
import { rfCall } from "./rfEngine.js";
import { pointsOf } from "../../utils/geometry.js";
import { pointInPolygon } from "../core/pathway.js";

const TOL = 0.05;
const TRIES = 3; // candidates tried before a round gives up

/** The maps of a prediction carry each antenna's own map (needed to take antennas out). */
export const hasAntennaMaps = (maps, floorIds) => floorIds.every((id) => maps?.[id]?.antennaRsrpDbm && Object.keys(maps[id].antennaRsrpDbm).length);

const watts = (dbm) => (Number.isFinite(dbm) && dbm > -200 ? 10 ** (dbm / 10) : 0);
const dbmOf = (w) => (w > 0 ? 10 * Math.log10(w) : null);

/** The cells of the floor area (exactly those the RF verification counts) and the room of each. */
function floorCells(plan, floorId, map) {
  const ix = new Map(map.xCentersM.map((x, i) => [x, i]));
  const iy = new Map(map.zCentersM.map((z, i) => [z, i]));
  const rooms = (plan.rooms || []).filter((r) => r.floorId === floorId && !dasObstructedRoom(r)).map((r) => pointsOf(r)).filter((p) => p?.length >= 3);
  return cellularPredictionCells(map, cellularFloorArea(plan, floorId), { metric: "rsrp", threshold: -200 })
    .map((c) => ({ iy: iy.get(c.z), ix: ix.get(c.x), room: rooms.findIndex((p) => pointInPolygon(c.x, c.z, p)) }))
    .filter((c) => c.iy != null && c.ix != null);
}

/** EIRP of each antenna of the floor on one band: { antennaId: dBm }. */
function eirpsOf(plan, carrier, floorId) {
  const out = {};
  for (const r of eirpRows(plan, { carriers: [carrier], floorIds: [floorId] }).rows) if (Number.isFinite(r.eirpDbm)) out[r.antennaId] = r.eirpDbm;
  return out;
}

/** EIRP limits on every band of the floor: null when met, else the reason. */
function eirpProblem(plan, floorId, values) {
  const rows = eirpRows(plan, { floorIds: [floorId] }).rows;
  const fed = new Set(rows.filter((r) => Number.isFinite(r.eirpDbm)).map((r) => r.antennaId));
  if (cellularAntennas(plan, floorId).some((a) => !fed.has(a.id))) return "an antenna gets no signal";
  const low = rows.filter((r) => Number.isFinite(r.eirpDbm) && r.eirpDbm < values.minEirpDbm - TOL);
  if (low.length) return `${low[0].name} below ${values.minEirpDbm} dBm EIRP`;
  const high = values.maxEirpDbm != null ? rows.filter((r) => r.eirpDbm > values.maxEirpDbm + TOL) : [];
  return high.length ? `${high[0].name} above ${values.maxEirpDbm} dBm EIRP` : null;
}

/**
 * The request for the engine: the floor's map rebuilt with the antennas of `plan`
 * at their EIRPs (the prediction was made with the EIRPs `predicted`).
 */
export function coverageRequest(plan, floorId, map, values, carrier, predicted, { combining = "sum", cells = floorCells(plan, floorId, map), rank = false } = {}) {
  const own = map.antennaRsrpDbm || {};
  const at = (grid, c) => grid?.[c.iy]?.[c.ix];
  const now = eirpsOf(plan, carrier, floorId);
  const here = cellularAntennas(plan, floorId).filter((a) => own[a.id] && Number.isFinite(now[a.id]) && Number.isFinite(predicted[a.id]));
  // everything else (other floors' antennas): the map less this floor's antennas as predicted
  const base = combining === "max" ? (map.strongestAntennaRsrpDbm || map.bestDbm) : (map.sectorSumRsrpDbm || map.bestDbm);
  const ids = Object.keys(own);
  const otherDbm = cells.map((c) => {
    const total = at(base, c);
    if (combining === "max") {
      const mine = Math.max(...ids.map((id) => at(own[id], c) ?? -Infinity));
      return Number.isFinite(total) && total > mine + TOL ? total : null;
    }
    const rest = watts(total) - ids.reduce((w, id) => w + watts(at(own[id], c)), 0);
    return rest > watts(total) * 0.02 ? dbmOf(rest) : null; // within rounding of the floor's own antennas: nothing else
  });
  return {
    op: "coverageCheck", rsrpDbm: values.rsrpDbm, coveragePct: values.coveragePct, roomMinPct: values.roomMinPct ?? null, combining, rank,
    cellRoom: cells.map((c) => c.room), otherDbm,
    antennas: here.map((a) => ({ id: a.id, deltaDb: now[a.id] - predicted[a.id], dbm: cells.map((c) => at(own[a.id], c) ?? null) })),
  };
}

/**
 * Takes out the antennas the floors do not need. maps: the real prediction of
 * `plan` (with antennaRsrpDbm), floorIds: the floors to reduce, carrier: the
 * predicted band. Returns { plan, removed: [{ floorId, name }], floors: [{ floorId, before, after, coveredPct, worstRoomPct, pass }],
 * designs: { floorId: the floor's last design result } }.
 */
export async function reduceAntennas(plan, maps, { floorIds, values, carrier, combining = "sum", onProgress = () => {}, signal = null } = {}) {
  let current = plan;
  const removed = [];
  const floors = [];
  const designs = {}; // floorId -> the last design of the floor (its cabling without the antennas taken out)
  for (const floorId of floorIds) {
    const map = maps[floorId];
    if (!map?.antennaRsrpDbm) continue;
    const cells = floorCells(current, floorId, map);
    const predicted = eirpsOf(plan, carrier, floorId);
    const before = cellularAntennas(current, floorId).length;
    let last = rfCall(coverageRequest(current, floorId, map, values, carrier, predicted, { combining, cells }));
    for (;;) {
      if (signal?.aborted) throw Object.assign(new Error("Stopped"), { name: "AbortError" });
      const ranked = rfCall(coverageRequest(current, floorId, map, values, carrier, predicted, { combining, cells, rank: true }));
      const candidates = (ranked.ranking || []).filter((r) => r.pass).slice(0, TRIES);
      let taken = null;
      for (const c of candidates) {
        const name = current.sources.find((s) => s.id === c.id)?.name || c.id;
        onProgress({ floorId, trying: name, removed: removed.length });
        const without = { ...current, sources: current.sources.filter((s) => s.id !== c.id) };
        // the floor's cabling again, the antennas where they stand
        const r = await autoDesign(without, { floorId, values: { ...values, start: "rebuild" } }).catch(() => null);
        if (!r?.plan || r.problem || eirpProblem(r.plan, floorId, values)) continue;
        const check = rfCall(coverageRequest(r.plan, floorId, map, values, carrier, predicted, { combining, cells }));
        if (!check.pass) continue;
        taken = { plan: r.plan, check, name, design: r };
        break;
      }
      if (!taken) break;
      current = taken.plan;
      last = taken.check;
      designs[floorId] = taken.design;
      removed.push({ floorId, name: taken.name });
    }
    floors.push({ floorId, before, after: cellularAntennas(current, floorId).length, coveredPct: last.coveredPct, worstRoomPct: last.worstRoomPct, pass: last.pass });
  }
  return { plan: current, removed, floors, designs };
}

/** What a reduced design adds to and removes from the live plan (for the preview and Add to plan). */
export function designChanges(live, designed) {
  const had = new Set([...live.sources.map((s) => s.id), ...cellularOf(live).cables.map((c) => c.id)]);
  const now = new Set([...designed.sources.map((s) => s.id), ...cellularOf(designed).cables.map((c) => c.id)]);
  return {
    added: {
      antennas: designed.sources.filter((s) => s.kind === "cellular" && !had.has(s.id)).map((s) => s.id),
      parts: designed.sources.filter((s) => s.kind === "das" && !had.has(s.id)).map((s) => s.id),
      cables: cellularOf(designed).cables.filter((c) => !had.has(c.id)).map((c) => c.id),
    },
    removed: [...live.sources.map((s) => s.id), ...cellularOf(live).cables.map((c) => c.id)].filter((id) => !now.has(id)),
  };
}
