// The same floors designed as different layouts, side by side: the engine's
// mix of splitters and couplers, coupler chains (2-way splitters only at the
// end of a chain) and a splitter tree (no couplers). Each is an ordinary
// design (same requirements, same engine) with only the parts it may use
// changed, so each is checked the same way; the user picks one.

import { autoDesign, designFloors } from "./autoDesign.js";
import { cableLengthM, dasCatalogue } from "./das.js";
import { eirpRows } from "./eirpOptimizer.js";
import { cellularAntennas, cellularOf } from "./model.js";

// the other layouts tried next to the current design (its parts as the user ticked them)
export const LAYOUTS = {
  chain: "Coupler chains (2-way splitter at the end)",
  tree: "Splitter tree (no couplers)",
};

// the parts a layout may not use, on top of the ones the user unticked
function withoutFor(plan, layout, without = {}) {
  const catalogue = dasCatalogue(plan);
  const add = (group, ids) => ({ ...without, [group]: [...new Set([...(without[group] || []), ...ids])] });
  if (layout === "chain") return add("splitters", Object.values(catalogue.splitters).filter((s) => (s.ways ?? 2) > 2).map((s) => s.id));
  if (layout === "tree") return add("couplers", Object.keys(catalogue.couplers));
  return without;
}

/** The most couplers between the feed and one antenna (signal through them in a row). */
export function longestCouplerChain(plan, floorIds) {
  const into = new Map(cellularOf(plan).cables.map((c) => [c.to, c.from]));
  const byId = new Map(plan.sources.map((s) => [s.id, s]));
  let most = 0;
  for (const a of plan.sources.filter((s) => s.kind === "cellular" && floorIds.includes(s.floorId))) {
    let n = 0;
    const seen = new Set();
    for (let id = into.get(a.id); id && !seen.has(id); id = into.get(id)) {
      seen.add(id);
      const s = byId.get(id);
      if (!s || s.floorId !== a.floorId) break; // the floor's own chain
      if (s.dasType === "coupler") n++;
    }
    most = Math.max(most, n);
  }
  return most;
}

/** What a design of these floors has: antennas, parts, new cable, EIRP, the longest chain. */
export function layoutFigures(live, designed, floorIds) {
  const had = new Set(cellularOf(live).cables.map((c) => c.id));
  const on = (s) => floorIds.includes(s.floorId);
  const parts = designed.sources.filter((s) => s.kind === "das" && on(s));
  const rows = eirpRows(designed, { floorIds }).rows.filter((r) => Number.isFinite(r.eirpDbm));
  const cableM = cellularOf(designed).cables.filter((c) => !had.has(c.id)).reduce((t, c) => {
    try {
      return t + cableLengthM(designed, c);
    } catch {
      return t;
    }
  }, 0);
  return {
    antennas: floorIds.reduce((n, f) => n + cellularAntennas(designed, f).length, 0),
    splitters: parts.filter((s) => s.dasType === "splitter").length,
    couplers: parts.filter((s) => s.dasType === "coupler").length,
    cableM,
    minEirpDbm: rows.length ? Math.min(...rows.map((r) => r.eirpDbm)) : null,
    longestChain: longestCouplerChain(designed, floorIds),
  };
}

/**
 * The floors designed as each layout, after the current design. building: several floors
 * (designFloors) or one (autoDesign). Returns [{ layout, label, result, figures, met, coveragePct, problem }].
 */
export async function compareLayouts(plan, { current, floorIds, values, start = "auto", building = false, marginDb = 0, onProgress = () => {} }) {
  const metOf = (r) => (building ? r.floors.every((f) => f.met) : ["ok", "covered"].includes(r.status));
  const coverageOf = (r) => (building ? Math.min(...r.floors.map((f) => f.coveragePct ?? 0)) : r.design?.coveragePct ?? null);
  const out = [{ layout: "current", label: "Current design", result: current, figures: layoutFigures(plan, current.plan, floorIds), met: metOf(current), coveragePct: coverageOf(current) }];
  for (const layout of Object.keys(LAYOUTS)) {
    onProgress(LAYOUTS[layout]);
    const v = { ...values, without: withoutFor(plan, layout, values.without) };
    let result;
    try {
      result = building
        ? await designFloors(plan, floorIds, { values: v, start })
        : await autoDesign(plan, { floorId: floorIds[0], values: v, marginDb });
    } catch (error) {
      if (error.name === "AbortError") throw error;
      result = { problem: error.message };
    }
    if (result?.problem || !result?.plan) {
      out.push({ layout, label: LAYOUTS[layout], problem: result?.problem || "No design." });
      continue;
    }
    // the design keeps the requirements typed (the layout only limits the parts)
    result = { ...result, values: { ...result.values, without: values.without } };
    out.push({ layout, label: LAYOUTS[layout], result, figures: layoutFigures(plan, result.plan, floorIds), met: metOf(result), coveragePct: coverageOf(result) });
  }
  return out;
}
