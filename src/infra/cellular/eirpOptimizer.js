// Fix EIRP: bring every antenna's EIRP inside a range with the fewest equipment
// changes on the existing design. Pure functions; the UI is EirpOptimizer.jsx.
//
// What it may change (each can be switched off), cheapest first:
//   tap/through of a coupler (the same part, cable moved) · coupler value ·
//   splitter size · combiner size · cable type.
// What it never does: touch a locked part or cable, change the BTS power, add
// or remove parts, move antennas, leave any antenna (any band, any floor)
// further outside the range than it was, or load a part above its power rating.
//
// Every candidate is checked with the same link-budget engine as the design
// (dasPowers: the tree engine, or the port-aware engine for radio-unit networks),
// for every band the BTS sends. The search only looks at the parts and cables
// on the path from the BTS to an antenna that is out of range, tries single
// changes first and then combinations (a small beam search), and ranks designs
// by: antennas out of range, total dB outside the range, number of changes,
// cost of the changes.
import { bandEntry, patternFileFor } from "./antennaPattern.js";
import { carrierLabel } from "./bands.js";
import { dasCatalogue, dasPowers } from "./das.js";
import { antennaModels, cellularAntennas, cellularOf } from "./model.js";
import { allowedDasPart, dasPassiveIssue } from "./optimizerParts.js";
import { componentPorts, rfReadiness } from "./physicalPorts.js";
import { bandsFromBts } from "./radioUnitCarrierLink.js";

const EPS = 1e-6;
export const EIRP_CHANGE_KINDS = {
  ports: { label: "Coupler tap / through", cost: 1 },
  coupler: { label: "Coupler value", cost: 2 },
  splitter: { label: "Splitter size", cost: 3 },
  combiner: { label: "Combiner size", cost: 3 },
  cable: { label: "Cable type", cost: 4 },
};
const round = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
const dbmToW = (dbm) => 10 ** ((dbm - 30) / 10);

/** The changes applied to a plan (sources and cables patched by id). */
export function applyEirpChanges(plan, changes) {
  const sourcePatch = new Map();
  const cablePatch = new Map();
  for (const change of changes)
    for (const p of change.patches) {
      const map = p.target === "source" ? sourcePatch : cablePatch;
      map.set(p.id, { ...(map.get(p.id) || {}), ...p.set });
    }
  const cellular = cellularOf(plan);
  return {
    ...plan,
    sources: plan.sources.map((s) => (sourcePatch.has(s.id) ? { ...s, ...sourcePatch.get(s.id) } : s)),
    cellular: { ...(plan.cellular || {}), cables: cellular.cables.map((c) => (cablePatch.has(c.id) ? { ...c, ...cablePatch.get(c.id) } : c)) },
  };
}

// the bands the design sends: with a BTS, those its radio units send
function sentCarriers(plan) {
  const bts = bandsFromBts(plan);
  return cellularOf(plan).carriers.filter((c) => !bts.hasRadioUnits || bts.senders.has(c.id));
}

function gainDbi(models, antenna, freqMHz) {
  const model = models[antenna.antennaModelId];
  const g = patternFileFor(model, freqMHz)?.gainDbi ?? bandEntry(model, freqMHz)?.gainDbi ?? model?.gainDbi;
  return Number.isFinite(g) ? g : null;
}

/**
 * EIRP of every antenna in scope for every band: rows of
 * { key, antennaId, name, floorId, carrierId, band, portDbm, eirpDbm }, plus the
 * engine errors and the composite input power (W) of every rated part.
 */
export function eirpRows(plan, { carriers = sentCarriers(plan), floorIds = null } = {}) {
  const models = antennaModels(plan);
  const antennas = cellularAntennas(plan).filter((a) => !floorIds || floorIds.includes(a.floorId));
  const catalogue = dasCatalogue(plan);
  const rows = [];
  const errors = [];
  const inputW = new Map();
  const inputDbm = {}; // carrierId -> { nodeId: dBm at its input }
  for (const carrier of carriers) {
    const budget = dasPowers(plan, carrier);
    errors.push(...(budget.errors || []));
    inputDbm[carrier.id] = budget.nodeInputDbm || {};
    for (const [id, dbm] of Object.entries(budget.nodeInputDbm || {}))
      if (Number.isFinite(dbm)) inputW.set(id, (inputW.get(id) || 0) + dbmToW(dbm));
    for (const a of antennas) {
      const feed = budget.antennas?.[a.id];
      if (!feed || !Number.isFinite(feed.powerDbm)) continue;
      const g = gainDbi(models, a, Number(carrier.freqMHz));
      rows.push({
        key: `${a.id}|${carrier.id}`, antennaId: a.id, name: a.name || a.id, floorId: a.floorId,
        carrierId: carrier.id, band: carrierLabel(carrier), portDbm: feed.powerDbm,
        eirpDbm: g == null ? null : feed.powerDbm + g,
      });
    }
  }
  const ratings = new Map();
  for (const s of plan.sources) {
    const group = { splitter: "splitters", coupler: "couplers", combiner: "inline", riser: "risers" }[s.dasType];
    const w = group && catalogue[group]?.[s.partId]?.maxPowerW;
    if (Number.isFinite(w)) ratings.set(s.id, w);
  }
  return { rows, errors: [...new Set(errors)], inputW, ratings, inputDbm };
}

const outside = (eirp, { min, max }) => (eirp == null ? 0 : Math.max(0, min - eirp, eirp - max));

/**
 * Wiring that should be fixed by hand before optimising: open outputs and parts
 * that feed nothing. [{ level, id, text }]
 */
export function connectionChecks(plan, { floorIds = null } = {}) {
  const out = [];
  for (const part of plan.sources.filter((s) => s.kind === "das" && ["splitter", "coupler", "combiner"].includes(s.dasType) &&
    (!floorIds || floorIds.includes(s.floorId)))) {
    const ports = componentPorts(plan, part).filter((p) => p.direction === "out" && p.enabled !== false);
    const used = ports.filter((p) => p.cableIds.length);
    const name = part.name || part.id;
    if (!used.length) out.push({ level: "error", id: part.id, text: `${name} feeds nothing: connect its output or remove it` });
    else if (used.length < ports.length && !part.terminateUnusedOutputs)
      out.push({
        level: "warning", id: part.id,
        text: `${name}: ${ports.filter((p) => !p.cableIds.length).map((p) => p.name || p.id).join(", ")} open — terminate with a 50 Ω load${part.dasType === "splitter" ? " or use a smaller splitter" : ""}`,
      });
  }
  return out;
}

// The parts and cables on the paths from the BTS to these antennas. With
// floorIds, only what is on those floors: the walk stops where the feed enters
// the floor (from the riser, the BTS or another floor), and that feed is
// returned as fixed: { parts, cables, feeds: [{ nodeId, fromId }] }.
function pathItems(plan, antennaIds, floorIds = null) {
  const byId = new Map(plan.sources.map((s) => [s.id, s]));
  const onFloor = (id) => {
    const n = byId.get(id);
    return Boolean(n) && (!floorIds || floorIds.includes(n.floorId));
  };
  // a riser and the BTS are the floor's feed, never changed by a floor run
  const fixedFeed = (id) => floorIds && ["riser", "source"].includes(byId.get(id)?.dasType);
  const incoming = new Map();
  for (const c of cellularOf(plan).cables) incoming.set(c.to, [...(incoming.get(c.to) || []), c]);
  const parts = new Set();
  const cables = new Set();
  const feeds = [];
  const stack = [...antennaIds];
  const seen = new Set();
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const c of incoming.get(id) || []) {
      if (floorIds && (!onFloor(c.from) || fixedFeed(c.from))) {
        feeds.push({ nodeId: id, fromId: c.from });
        continue;
      }
      cables.add(c.id);
      parts.add(c.from);
      stack.push(c.from);
    }
  }
  return { parts, cables, feeds };
}

// every single change of one part or cable that the options allow
function variants(plan, { parts, cables }, allow, policy, bands) {
  const catalogue = dasCatalogue(plan);
  const byId = new Map(plan.sources.map((s) => [s.id, s]));
  const allCables = cellularOf(plan).cables;
  const out = [];
  const name = (id) => byId.get(id)?.name || id;
  const outgoing = (id) => allCables.filter((c) => c.from === id);
  const incoming = (id) => allCables.filter((c) => c.to === id);
  // port ids of a part once its model changes, used cables mapped in order
  const remap = (part, partId, dirOut) => {
    const swapped = { ...plan, sources: plan.sources.map((s) => (s.id === part.id ? { ...s, partId } : s)) };
    const ports = componentPorts(swapped, part.id).filter((p) => (dirOut ? p.direction === "out" : p.direction === "in"));
    return ports.map((p) => p.id);
  };
  for (const id of parts) {
    const part = byId.get(id);
    if (!part || part.kind !== "das" || part.locked) continue;
    const outs = outgoing(id);
    if (part.dasType === "coupler") {
      if (allow.ports) {
        const through = outs.find((c) => c.port === "through");
        const tap = outs.find((c) => c.port === "tap");
        if (through || tap)
          out.push({
            key: `ports:${id}`, item: id, kind: "ports", cost: EIRP_CHANGE_KINDS.ports.cost,
            text: through && tap ? `${name(id)}: swap tap and through` : `${name(id)}: move ${name((through || tap).to)} to the ${through ? "tap" : "through"} port`,
            patches: [
              ...(through ? [{ target: "cable", id: through.id, set: { port: "tap" } }] : []),
              ...(tap ? [{ target: "cable", id: tap.id, set: { port: "through" } }] : []),
            ],
          });
      }
      if (allow.coupler)
        for (const p of Object.values(catalogue.couplers)) {
          if (p.id === part.partId || !allowedDasPart(policy, "couplers", p.id) || dasPassiveIssue(p, bands)) continue;
          out.push({
            key: `part:${id}`, item: id, kind: "coupler", cost: EIRP_CHANGE_KINDS.coupler.cost,
            text: `${name(id)}: ${catalogue.couplers[part.partId]?.name || part.partId} → ${p.name}`,
            patches: [{ target: "source", id, set: { partId: p.id } }],
          });
        }
    }
    if (part.dasType === "splitter" && allow.splitter)
      for (const p of Object.values(catalogue.splitters)) {
        if (p.id === part.partId || !allowedDasPart(policy, "splitters", p.id) || dasPassiveIssue(p, bands)) continue;
        if ((p.ways ?? 2) < outs.length) continue;
        const ids = remap(part, p.id, true);
        if (ids.length < outs.length) continue;
        out.push({
          key: `part:${id}`, item: id, kind: "splitter", cost: EIRP_CHANGE_KINDS.splitter.cost,
          text: `${name(id)}: ${catalogue.splitters[part.partId]?.name || part.partId} → ${p.name}`,
          patches: [
            { target: "source", id, set: { partId: p.id } },
            ...outs.map((c, i) => ({ target: "cable", id: c.id, set: { port: ids[i] } })),
          ],
        });
      }
    if (part.dasType === "combiner" && allow.combiner) {
      const ins = incoming(id);
      for (const p of Object.values(catalogue.inline)) {
        if (p.id === part.partId || !(Number(p.inputs) >= 1)) continue;
        const inIds = remap(part, p.id, false);
        const outIds = remap(part, p.id, true);
        if (inIds.length < ins.length || outIds.length < outs.length) continue;
        out.push({
          key: `part:${id}`, item: id, kind: "combiner", cost: EIRP_CHANGE_KINDS.combiner.cost,
          text: `${name(id)}: ${catalogue.inline[part.partId]?.name || part.partId} → ${p.name}`,
          patches: [
            { target: "source", id, set: { partId: p.id } },
            ...ins.map((c, i) => ({ target: "cable", id: c.id, set: { toPort: inIds[i] } })),
            ...outs.map((c, i) => ({ target: "cable", id: c.id, set: { port: outIds[i] } })),
          ],
        });
      }
    }
  }
  if (allow.cable)
    for (const id of cables) {
      const c = allCables.find((x) => x.id === id);
      if (!c || c.locked || catalogue.cables[c.cableId]?.fixedLengthM) continue;
      for (const p of Object.values(catalogue.cables)) {
        if (p.id === c.cableId || p.fixedLengthM || !allowedDasPart(policy, "cables", p.id)) continue;
        out.push({
          key: `cable:${id}`, item: id, kind: "cable", cost: EIRP_CHANGE_KINDS.cable.cost,
          text: `Cable ${name(c.from)} → ${name(c.to)}: ${catalogue.cables[c.cableId]?.name || c.cableId} → ${p.name}`,
          patches: [{ target: "cable", id, set: { cableId: p.id } }],
        });
      }
    }
  return out;
}

/**
 * Optimise the EIRP of the antennas in scope.
 * options: { min, max (dBm), floorIds (null: all floors), allow: { ports, coupler, splitter, combiner, cable },
 *            maxChanges (default 4), beamWidth (default 6), onProgress(done) }
 * Returns { status, problems, checks, changes, before, after, unmet, plan }:
 *   status "blocked" (the network cannot be evaluated: problems), "in-range" (nothing to do),
 *   "fixed" (every antenna in range), "partial" (best found, unmet rows explain what is short).
 */
export async function optimizeEirp(plan, options) {
  const { min, max, floorIds = null, maxChanges = 4, beamWidth = 6, onProgress } = options;
  const allow = { ports: true, coupler: true, splitter: true, combiner: true, cable: true, ...(options.allow || {}) };
  const target = { min: Number(min), max: Number(max) };
  if (!Number.isFinite(target.min) || !Number.isFinite(target.max) || target.min > target.max)
    throw new Error("Enter a minimum EIRP at or below the maximum.");
  const carriers = sentCarriers(plan);
  const checks = connectionChecks(plan, { floorIds });
  if (!carriers.length) return { status: "blocked", problems: ["No band is sent: give the BTS radio units an operator, 4G/5G and a band."], checks };
  const readiness = rfReadiness(plan);
  if (!readiness.ready) return { status: "blocked", problems: readiness.problems, checks };

  const all = eirpRows(plan, { carriers });
  if (all.errors.length) return { status: "blocked", problems: all.errors, checks };
  const inScope = (row) => !floorIds || floorIds.includes(row.floorId);
  const before = all.rows;
  const baseByKey = new Map(before.map((r) => [r.key, r]));
  const policy = cellularOf(plan).optimizationParts;
  const bands = carriers.map((c) => ({ ...c, freqMHz: Number(c.freqMHz) }));

  const evaluate = (candidate) => {
    const got = eirpRows(candidate, { carriers });
    if (got.errors.length) return null;
    const byKey = new Map(got.rows.map((r) => [r.key, r]));
    let unmet = 0, error = 0, moved = 0;
    for (const [key, old] of baseByKey) {
      const now = byKey.get(key);
      if (!now) return null; // an antenna lost its feed
      const e = outside(now.eirpDbm, target);
      // a floor run leaves every other floor exactly as it was
      if (!inScope(old) && Math.abs((now.eirpDbm ?? 0) - (old.eirpDbm ?? 0)) > 0.01) return null;
      // no antenna on any band ends further outside the range than it was: a
      // change fixes some antennas without trading others away
      if (e > outside(old.eirpDbm, target) + EPS) return null;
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
  const baseScore = evaluate(plan).score;
  const outKeys = before.filter((r) => inScope(r) && outside(r.eirpDbm, target) > EPS);
  const shown = before.filter(inScope);
  // what reaches the floor from the riser (or the BTS / another floor), per band: fixed in a floor run
  const floorFeeds = () => {
    if (!floorIds) return [];
    const scoped = new Set(shown.map((r) => r.antennaId));
    const byId = new Map(plan.sources.map((x) => [x.id, x]));
    const seen = new Set();
    return pathItems(plan, [...scoped], floorIds).feeds.filter((f) => !seen.has(f.nodeId + f.fromId) && seen.add(f.nodeId + f.fromId))
      .flatMap((f) => carriers.map((c) => ({
        into: byId.get(f.nodeId)?.name || f.nodeId, from: byId.get(f.fromId)?.name || f.fromId,
        band: carrierLabel(c), dbm: all.inputDbm[c.id]?.[f.nodeId] ?? null,
      })));
  };
  if (!outKeys.length)
    return { status: "in-range", problems: [], checks, changes: [], before: shown, after: shown, unmet: [], plan, target, feeds: floorFeeds() };

  const items = pathItems(plan, [...new Set(outKeys.map((r) => r.antennaId))], floorIds);
  const options1 = variants(plan, items, allow, policy, bands);
  const better = (a, b) => {
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > EPS) return a[i] < b[i];
    return false;
  };
  const scored = (state) => [state.score[0], state.score[1], state.changes.length, state.changes.reduce((n, c) => n + c.cost, 0), state.score[4]];

  let best = { changes: [], rows: before, score: baseScore };
  let beam = [best];
  let done = 0;
  for (let depth = 1; depth <= maxChanges; depth++) {
    const next = new Map();
    for (const state of beam) {
      const used = new Set(state.changes.map((c) => c.key));
      for (const v of options1) {
        if (used.has(v.key)) continue;
        const changes = [...state.changes, v].sort((a, b) => (a.key + a.text < b.key + b.text ? -1 : 1));
        const signature = changes.map((c) => `${c.key}=${c.text}`).join("|");
        if (next.has(signature)) continue;
        const result = evaluate(applyEirpChanges(plan, changes));
        done += 1;
        if (done % 40 === 0) {
          onProgress?.(done);
          await new Promise((r) => setTimeout(r, 0));
        }
        if (!result) continue;
        // a change must help: no worse than the state it extends on outages and dB
        if (result.score[0] > state.score[0] || (result.score[0] === state.score[0] && result.score[1] >= state.score[1] - EPS)) continue;
        next.set(signature, { changes, rows: result.rows, score: result.score });
      }
    }
    if (!next.size) break;
    beam = [...next.values()].sort((a, b) => (better(scored(a), scored(b)) ? -1 : better(scored(b), scored(a)) ? 1 : 0)).slice(0, beamWidth);
    if (better(scored(beam[0]), scored(best))) best = beam[0];
    if (best.score[0] === 0) break; // every antenna in range: more changes cannot be fewer
  }

  const after = best.rows.filter(inScope);
  const unmet = after.filter((r) => inScope(r) && outside(r.eirpDbm, target) > EPS).map((r) => {
    const low = r.eirpDbm < target.min;
    const gap = round(low ? target.min - r.eirpDbm : r.eirpDbm - target.max, 1);
    return {
      ...r, before: baseByKey.get(r.key)?.eirpDbm ?? null, gapDb: gap, low,
      advice: low
        ? floorIds
          ? `${gap} dB short with the allowed changes on this floor. The riser feed into the floor is the limit: run the optimiser for all floors, raise the radio unit power, or add a line amplifier.`
          : `${gap} dB short with the allowed changes. Options: raise the radio unit power, feed this branch earlier (nearer the BTS or riser), or add a line amplifier.`
        : `${gap} dB too strong with the allowed changes. Add an attenuator of at least ${Math.ceil(gap)} dB before ${r.name}.`,
    };
  });
  return {
    status: unmet.length ? "partial" : "fixed", problems: [], checks, changes: best.changes, before: shown, after, unmet, feeds: floorFeeds(),
    plan: applyEirpChanges(plan, best.changes), target, evaluated: done,
  };
}
