// The Fix EIRP search as it ran in JavaScript before it moved to the Rust RF
// engine (rfcore/src/eirp.rs): kept as the reference the Rust search must match
// (docs/ARCHITECTURE.md, migration rule). Every candidate is a changed plan
// evaluated with the design's own calculation (eirpRows → dasPowers).
import { applyEirpChanges, eirpCandidates, eirpRows } from "../../src/infra/cellular/eirpOptimizer.js";
import { cellularOf } from "../../src/infra/cellular/model.js";
import { bandsFromBts } from "../../src/infra/cellular/radioUnitCarrierLink.js";

const EPS = 1e-6;
const round = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
const outside = (eirp, { min, max }) => (eirp == null ? 0 : Math.max(0, min - eirp, eirp - max));

export function referenceSearch(plan, { min, max, limits: own = {}, floorIds = null, allow: allowed = {}, maxChanges = 20, beamWidth = 6 }) {
  const allow = { ports: true, coupler: true, splitter: true, combiner: true, cable: true, attenuator: true, ...allowed };
  const target = { min, max };
  const bts = bandsFromBts(plan);
  const carriers = cellularOf(plan).carriers.filter((c) => !bts.hasRadioUnits || bts.senders.has(c.id));
  const limits = Object.fromEntries(carriers.map((c) => [c.id, own[c.id] || target]));
  const off = (row) => outside(row.eirpDbm, limits[row.carrierId] || target);
  const inScope = (row) => !floorIds || floorIds.includes(row.floorId);
  const all = eirpRows(plan, { carriers });
  const before = all.rows;
  const baseByKey = new Map(before.map((r) => [r.key, r]));
  const evaluate = (candidate) => {
    const got = eirpRows(candidate, { carriers });
    if (got.errors.length) return null;
    const byKey = new Map(got.rows.map((r) => [r.key, r]));
    let unmet = 0, error = 0, moved = 0;
    for (const [key, old] of baseByKey) {
      const now = byKey.get(key);
      if (!now) return null;
      const e = off(now);
      if (!inScope(old) && Math.abs((now.eirpDbm ?? 0) - (old.eirpDbm ?? 0)) > 0.01) return null;
      if (e > off(old) + EPS) return null;
      if (inScope(old)) {
        if (e > EPS) unmet += 1;
        error += e;
      }
      moved += Math.abs((now.eirpDbm ?? 0) - (old.eirpDbm ?? 0));
    }
    for (const [id, w] of got.inputW) {
      const rating = got.ratings.get(id);
      if (rating != null && w > rating + EPS && w > (all.inputW.get(id) || 0) + EPS) return null;
    }
    return { rows: got.rows, score: [unmet, round(error, 3), 0, 0, round(moved, 3)] };
  };
  const outKeys = before.filter((r) => inScope(r) && off(r) > EPS);
  if (!outKeys.length) return { status: "in-range", changes: [], rows: before, evaluated: 0 };
  const bands = carriers.map((c) => ({ ...c, freqMHz: Number(c.freqMHz) }));
  const { offered } = eirpCandidates(plan, { outKeys, limits, target, floorIds, allow, policy: cellularOf(plan).optimizationParts, bands });
  const better = (a, b) => {
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > EPS) return a[i] < b[i];
    return false;
  };
  const scored = (s) => [s.score[0], s.score[1], s.changes.length, s.changes.reduce((n, c) => n + c.cost, 0), s.score[4]];
  let best = { changes: [], rows: before, score: evaluate(plan).score };
  let beam = [best];
  let done = 0;
  for (let depth = 1; depth <= maxChanges; depth++) {
    const next = new Map();
    for (const state of beam) {
      const used = new Set(state.changes.map((c) => c.key));
      for (const v of offered) {
        if (used.has(v.key)) continue;
        const changes = [...state.changes, v].sort((a, b) => (a.key + a.text < b.key + b.text ? -1 : 1));
        const signature = changes.map((c) => `${c.key}=${c.text}`).join("|");
        if (next.has(signature)) continue;
        const result = evaluate(applyEirpChanges(plan, changes));
        done += 1;
        if (!result) continue;
        if (result.score[0] > state.score[0] || (result.score[0] === state.score[0] && result.score[1] >= state.score[1] - EPS)) continue;
        next.set(signature, { changes, rows: result.rows, score: result.score });
      }
    }
    if (!next.size) break;
    beam = [...next.values()].sort((a, b) => (better(scored(a), scored(b)) ? -1 : better(scored(b), scored(a)) ? 1 : 0)).slice(0, beamWidth);
    if (better(scored(beam[0]), scored(best))) best = beam[0];
    if (best.score[0] === 0) break;
  }
  return { status: "done", changes: best.changes, rows: best.rows, evaluated: done };
}
