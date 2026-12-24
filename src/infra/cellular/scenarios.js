// Design scenarios: named, saved copies of the DAS network of a cellular plan.
//
// A real project goes through stages: the optimised design, the as-built
// network after the site survey (the client moves antennas, picks omni or
// panel per room), then a re-optimised network (EIRP optimisation, a 2-way
// splitter changed to a 3-way, ...). Each stage is saved as a scenario and is
// never overwritten: one is live (the plan shows it), the others can be
// compared with it and made live again.
//
// A scenario keeps the DAS network only (antennas, DAS parts, their cables)
// plus the figures of that network (counts, cable metres, EIRP per floor) and
// the prediction runs that were made for exactly that network, so its heat map
// can be shown or compared later. Walls, rooms, settings and the BTS bands are
// the plan's and are shared by every scenario.

import { designBase } from "./autoDesign.js";
import { restartDasNumbers } from "./equipmentNames.js";
import { cableLengthM, dasCatalogue } from "./das.js";
import { dasDesignInput } from "./designInput.js";
import { eirpRows } from "./eirpOptimizer.js";
import { cellularOf } from "./model.js";
import { cellularRunProblems } from "./rfSignals.js";
import { cellularStamp } from "../../utils/savedResults.js";

export const SCENARIO_KINDS = {
  optimised: "Optimised design",
  asBuilt: "As-built (site changes)",
  reoptimised: "Re-optimised",
  other: "Other",
};
// an antenna that moved less than this stands where it stood
export const MOVED_M = 0.3;

const isNetworkItem = (s) => s.kind === "cellular" || s.kind === "das";
const newScenarioId = () => `sc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const one = (v) => Math.round(v * 10) / 10;

/** The DAS network of a plan: { sources, cables }. */
export function networkOf(plan) {
  return { sources: plan.sources.filter(isNetworkItem), cables: cellularOf(plan).cables };
}

const sameNetwork = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The plan with another network in place of its own (everything else kept). */
export function withNetwork(plan, network) {
  return {
    ...plan,
    sources: [...plan.sources.filter((s) => !isNetworkItem(s)), ...network.sources],
    cellular: { ...(plan.cellular || {}), cables: network.cables },
  };
}

/** The scenarios of a plan, oldest first. */
export const scenariosOf = (plan) => plan.cellular?.scenarios || [];

/** The scenario whose network is the plan's now, or null (the plan has unsaved changes). */
export function liveScenario(plan) {
  const now = networkOf(plan);
  const live = scenariosOf(plan).find((s) => s.id === plan.cellular?.liveScenarioId);
  if (live && sameNetwork(live.network, now)) return live;
  return scenariosOf(plan).find((s) => sameNetwork(s.network, now)) || null;
}

/**
 * The prediction runs made for exactly this network: { carrierId: { jobId, finishedAt } }.
 * A run counts when its stamp is the one the plan has now (nothing changed since).
 */
export function matchingRuns(plan) {
  const runs = plan.savedResults?.cellular?.runs || {};
  const out = {};
  for (const [carrierId, run] of Object.entries(runs)) {
    if (!run?.jobId || !run.stamp) continue;
    let stamp = null;
    try {
      stamp = cellularStamp(plan, cellularRunProblems(plan, carrierId).length ? null : dasDesignInput(plan, carrierId, null));
    } catch {
      continue;
    }
    if (stamp === run.stamp) out[carrierId] = { jobId: run.jobId, finishedAt: run.finishedAt || null };
  }
  return out;
}

/**
 * The figures of a network, per floor and in all: antennas, parts by type,
 * cable metres, lowest / highest EIRP (all bands), and, when a prediction of
 * this network exists, the share of each floor at or above the coverage level.
 */
export function scenarioFigures(plan, runs = matchingRuns(plan)) {
  const { sources, cables } = networkOf(plan);
  let rows = [];
  try {
    rows = eirpRows(plan).rows;
  } catch {
    rows = [];
  }
  const history = plan.predictionHistory || [];
  const floors = plan.floors.map((f) => {
    const here = sources.filter((s) => s.floorId === f.id);
    const parts = {};
    for (const s of here.filter((x) => x.kind === "das" && x.dasType !== "source")) parts[s.dasType] = (parts[s.dasType] || 0) + 1;
    const eirp = rows.filter((r) => r.floorId === f.id && Number.isFinite(r.eirpDbm)).map((r) => r.eirpDbm);
    // coverage of each band predicted for this network: the share not below the threshold
    const coverage = {};
    for (const [carrierId, run] of Object.entries(runs)) {
      const entry = history.find((h) => h.jobId === run.jobId);
      const floor = entry?.floors?.find((x) => x.floorId === f.id);
      if (floor && Number.isFinite(floor.weakFraction)) coverage[carrierId] = one(100 * (1 - floor.weakFraction));
    }
    return {
      floorId: f.id, name: f.name || f.id,
      antennas: here.filter((s) => s.kind === "cellular").length,
      parts,
      cableM: one(cables.filter((c) => sources.find((s) => s.id === c.from)?.floorId === f.id).reduce((m, c) => m + (cableLengthM(plan, c) || 0), 0)),
      minEirpDbm: eirp.length ? one(Math.min(...eirp)) : null,
      maxEirpDbm: eirp.length ? one(Math.max(...eirp)) : null,
      coverage,
    };
  });
  const sum = (k) => floors.reduce((n, f) => n + (f[k] || 0), 0);
  const all = rows.filter((r) => Number.isFinite(r.eirpDbm)).map((r) => r.eirpDbm);
  return {
    antennas: sum("antennas"),
    parts: floors.reduce((n, f) => n + Object.values(f.parts).reduce((a, b) => a + b, 0), 0),
    cableM: one(sum("cableM")),
    minEirpDbm: all.length ? one(Math.min(...all)) : null,
    maxEirpDbm: all.length ? one(Math.max(...all)) : null,
    predicted: Object.keys(runs).length > 0,
    floors: floors.filter((f) => f.antennas || Object.keys(f.parts).length),
  };
}

/**
 * The plan with its network saved as a new scenario (made live): { plan, scenario }.
 * A network already saved is not saved twice: that scenario is returned and made live.
 */
export function saveScenario(plan, { name, kind = "other", note = "", savedAt = new Date().toISOString(), makeId = newScenarioId } = {}) {
  const network = networkOf(plan);
  const same = scenariosOf(plan).find((s) => sameNetwork(s.network, network));
  if (same) {
    // the same network: its prediction may be newer now
    const runs = { ...same.runs, ...matchingRuns(plan) };
    const updated = { ...same, runs, figures: scenarioFigures(plan, runs) };
    return { plan: setScenarios(plan, scenariosOf(plan).map((s) => (s.id === same.id ? updated : s)), same.id), scenario: updated, existing: true };
  }
  const runs = matchingRuns(plan);
  const scenario = {
    id: makeId(), name: String(name || SCENARIO_KINDS[kind] || "Scenario").trim(), kind: SCENARIO_KINDS[kind] ? kind : "other", note, savedAt,
    network, runs, figures: scenarioFigures(plan, runs),
  };
  return { plan: setScenarios(plan, [...scenariosOf(plan), scenario], scenario.id), scenario, existing: false };
}

function setScenarios(plan, scenarios, liveId = plan.cellular?.liveScenarioId ?? null) {
  return { ...plan, cellular: { ...(plan.cellular || {}), scenarios, liveScenarioId: liveId } };
}

/**
 * The plan showing a saved scenario: { plan } or { problem }. When the plan's
 * own network is not saved yet, it is saved first ("Unsaved changes …"), so
 * nothing is ever lost by switching.
 */
export function makeLive(plan, id, { savedAt = new Date().toISOString(), makeId = newScenarioId } = {}) {
  const target = scenariosOf(plan).find((s) => s.id === id);
  if (!target) return { problem: "This scenario no longer exists." };
  let p = plan;
  let kept = null;
  if (!liveScenario(plan)) {
    const r = saveScenario(plan, { name: `Unsaved changes · ${savedAt.slice(0, 16).replace("T", " ")}`, kind: "other", savedAt, makeId });
    p = r.plan;
    kept = r.scenario;
  }
  return { plan: setScenarios(withNetwork(p, target.network), scenariosOf(p), id), kept };
}

/** The plan without a scenario (the live network itself stays as it is). */
export function deleteScenario(plan, id) {
  const live = plan.cellular?.liveScenarioId === id ? null : plan.cellular?.liveScenarioId ?? null;
  return setScenarios(plan, scenariosOf(plan).filter((s) => s.id !== id), live);
}

/** The plan with a scenario renamed (or its kind / note changed). */
export function updateScenario(plan, id, patch) {
  const clean = { ...(patch.name != null && { name: String(patch.name).trim() || "Scenario" }), ...(patch.kind && SCENARIO_KINDS[patch.kind] && { kind: patch.kind }), ...(patch.note != null && { note: String(patch.note) }) };
  return setScenarios(plan, scenariosOf(plan).map((s) => (s.id === id ? { ...s, ...clean } : s)));
}

/** Every prediction job a scenario refers to (their maps must be kept). */
export const scenarioJobIds = (plan) => scenariosOf(plan).flatMap((s) => Object.values(s.runs || {}).map((r) => r.jobId)).filter(Boolean);

/**
 * What changed from scenario A to scenario B, in words an engineer reads on
 * site: antennas added, removed, moved, changed model; parts added, removed,
 * changed (a 2-way splitter to a 3-way); cables added, removed, changed type.
 */
export function scenarioChanges(plan, a, b) {
  const catalogue = dasCatalogue(plan);
  const partName = (s) => (s.kind === "das"
    ? catalogue[{ splitter: "splitters", coupler: "couplers", combiner: "inline" }[s.dasType]]?.[s.partId]?.name || s.partId || s.dasType
    : catalogue.antennas?.[s.antennaModelId]?.name || s.antennaModelId);
  const floorName = (id) => plan.floors.find((f) => f.id === id)?.name || id;
  const byA = new Map(a.network.sources.map((s) => [s.id, s]));
  const byB = new Map(b.network.sources.map((s) => [s.id, s]));
  const label = (s) => `${s.name || s.id} (${floorName(s.floorId)})`;
  const out = [];
  for (const s of b.network.sources) {
    const was = byA.get(s.id);
    if (!was) { out.push({ kind: "added", text: `Added ${label(s)}: ${partName(s)}` }); continue; }
    const moved = Math.hypot(+s.x - +was.x, +s.z - +was.z);
    if (s.floorId !== was.floorId) out.push({ kind: "moved", text: `${label(s)} moved to ${floorName(s.floorId)}` });
    else if (moved >= MOVED_M) out.push({ kind: "moved", text: `${label(s)} moved ${one(moved)} m` });
    if (partName(s) !== partName(was)) out.push({ kind: "changed", text: `${label(s)}: ${partName(was)} → ${partName(s)}` });
    if (s.kind === "cellular" && (s.mount !== was.mount || (s.mount === "wall" && Math.abs((s.azimuthDeg ?? 0) - (was.azimuthDeg ?? 0)) >= 1)))
      out.push({ kind: "changed", text: `${label(s)}: ${was.mount || "ceiling"}${was.mount === "wall" ? ` ${Math.round(was.azimuthDeg ?? 0)}°` : ""} → ${s.mount || "ceiling"}${s.mount === "wall" ? ` ${Math.round(s.azimuthDeg ?? 0)}°` : ""}` });
  }
  for (const s of a.network.sources) if (!byB.has(s.id)) out.push({ kind: "removed", text: `Removed ${label(s)}` });
  const cablesA = new Map(a.network.cables.map((c) => [c.id, c]));
  const cablesB = new Map(b.network.cables.map((c) => [c.id, c]));
  const name = (c, by) => `${by.get(c.from)?.name || c.from} → ${by.get(c.to)?.name || c.to}`;
  let addedCables = 0, removedCables = 0;
  for (const c of b.network.cables) {
    const was = cablesA.get(c.id);
    if (!was) addedCables++;
    else if (was.cableId !== c.cableId) out.push({ kind: "changed", text: `Cable ${name(c, byB)}: ${catalogue.cables[was.cableId]?.name || was.cableId} → ${catalogue.cables[c.cableId]?.name || c.cableId}` });
    else if (was.from !== c.from || was.to !== c.to || was.port !== c.port || was.toPort !== c.toPort) out.push({ kind: "changed", text: `Cable now ${name(c, byB)} (was ${name(was, byA)})` });
  }
  for (const c of a.network.cables) if (!cablesB.has(c.id)) removedCables++;
  if (addedCables) out.push({ kind: "added", text: `${addedCables} cable${addedCables === 1 ? "" : "s"} added` });
  if (removedCables) out.push({ kind: "removed", text: `${removedCables} cable${removedCables === 1 ? "" : "s"} removed` });
  return out;
}

/**
 * Removes the DAS design of floors: their antennas, splitters, couplers and
 * cables. Kept: the BTS, combiners, risers, locked parts and cables, and every
 * part that also feeds another floor (the rule of a "New design"). The network
 * as it was is saved first as a scenario, so it can be made live again.
 * Returns { plan, removed: [ids], scenario }.
 */
export function clearDasDesign(plan, floorIds, { name = "Before removing the DAS design", savedAt, makeId } = {}) {
  const ids = new Set(floorIds);
  const has = plan.sources.some((s) => ids.has(s.floorId) && s.kind === "cellular");
  const saved = has ? saveScenario(plan, { name, kind: "other", ...(savedAt && { savedAt }), ...(makeId && { makeId }) }) : { plan, scenario: null };
  let next = saved.plan;
  const removed = [];
  for (const floorId of floorIds) {
    const r = designBase(next, floorId, "new");
    next = r.plan;
    removed.push(...r.removed);
  }
  return { plan: removed.length ? restartDasNumbers(next) : plan, removed, scenario: removed.length ? saved.scenario : null };
}
