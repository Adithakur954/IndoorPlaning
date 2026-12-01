import { boundaryAreas } from "../../utils/geometry.js";
import { cellStats, cellularCells } from "./mapCells.js";
import { dasLayoutAlternatives } from "./optimizerLayout.js";

export function dasCoverageScore(plan, floorId, map, layout) {
  const rooms = plan.rooms.filter((room) => room.floorId === floorId);
  const excluded = rooms.filter((room) => room.receiverGrid === "excluded");
  const included = rooms.filter((room) => room.receiverGrid !== "excluded");
  const floorAreas = [...rooms, ...boundaryAreas(plan, floorId)];
  const coverage = (areas, metric, threshold) =>
    cellStats(cellularCells(map, areas, excluded, { metric, threshold }))?.coveredPct ?? null;
  const rsrp = coverage(floorAreas, "rsrp", layout.rsrpThreshold) ?? 0;
  const sinr = coverage(floorAreas, "sinr", layout.sinrThreshold) ?? 0;
  const roomCoverage = included.map((room) => ({
    id: room.id, name: room.name, target: room.dasCoveragePct,
    rsrp: coverage([room], "rsrp", layout.rsrpThreshold),
  }));
  const shortfall = Math.max(0, layout.coveragePct - rsrp, (layout.sinrCoveragePct ?? 0) - sinr) +
    roomCoverage.reduce((sum, room) => sum +
      (Number.isFinite(room.target) ? Math.max(0, room.target - (room.rsrp ?? 0)) : 0), 0);
  return { rsrp, sinr, rooms: roomCoverage, shortfall };
}

function shortlist(candidates, limit) {
  const byMount = new Map();
  for (const candidate of candidates) if (!byMount.has(candidate.mount)) {
    const antennas = candidate.antennaIds
      ? candidate.plan.sources.filter((item) => candidate.antennaIds.includes(item.id))
      : candidate.plan.sources.filter((item) => item.id === candidate.mount || candidate.mount.startsWith(`${item.id}@`));
    const center = antennas.length ? {
      x: antennas.reduce((sum, item) => sum + item.x, 0) / antennas.length,
      z: antennas.reduce((sum, item) => sum + item.z, 0) / antennas.length,
    } : null;
    byMount.set(candidate.mount, { candidate, center, grouped: antennas.length > 1 });
  }
  const remaining = [...byMount.values()];
  const selected = remaining.splice(0, 1);
  while (remaining.length && selected.length < limit) {
    const separation = ({ center: a }) => a ? Math.min(...selected.map(({ center: b }) =>
      b ? Math.hypot(a.x - b.x, a.z - b.z) : Infinity)) : 0;
    const grouped = !selected.at(-1).grouped;
    const useGroups = remaining.some((entry) => entry.grouped === grouped);
    let index = -1;
    for (const [i, item] of remaining.entries()) {
      if (useGroups && item.grouped !== grouped) continue;
      if (index < 0 || separation(item) > separation(remaining[index])) index = i;
    }
    selected.push(remaining.splice(index, 1)[0]);
  }
  return selected.map(({ candidate }) => candidate);
}

// The same bounded search drives the UI and the engineering validation runs.
// Feasible topologies enter the propagation shortlist before any RF map scoring.
export async function searchDasFloor({ plan, floorId, carrierId, layout, initial, predict, signal, trialBudget = 64 }) {
  let design = plan;
  let prediction = initial;
  const score = (result) => dasCoverageScore(design, floorId, result.map, layout);
  let best = prediction ? score(prediction) : { rsrp: 0, sinr: 0, shortfall: Infinity, rooms: [] };
  const changes = [];
  let trials = 0;
  for (const refinementOnly of [false, true]) {
    for (let round = 0; round < layout.mounts.length && best.shortfall > 1e-6 && trials < trialBudget; round++) {
      const variants = dasLayoutAlternatives(design, { ...layout, floorId, carrierId, refinementOnly });
      const options = shortlist(variants, Math.min(8, trialBudget - trials));
      let winner = null;
      for (const option of options) {
        if (signal?.aborted) throw Error("Cancelled");
        const label = refinementOnly ? `refinement ${++trials} (round ${round + 1})` : `candidate ${++trials} (round ${round + 1})`;
        const result = await predict(label, option.plan);
        const candidate = score(result);
        if (candidate.shortfall > best.shortfall + 1e-6 ||
          (Math.abs(candidate.shortfall - best.shortfall) <= 1e-6 &&
            candidate.rsrp <= best.rsrp + 1e-6 && candidate.sinr <= best.sinr + 1e-6)) continue;
        best = candidate;
        winner = { option, result };
      }
      if (!winner) break;
      prediction = winner.result;
      design = winner.option.plan;
      changes.push(winner.option.label);
    }
  }
  return {
    plan: design, prediction, score: best, trials, changes,
    outcome: best.shortfall <= 1e-6 ? "target-met" : trials >= trialBudget ? "trial-limit" : "target-unmet",
  };
}
