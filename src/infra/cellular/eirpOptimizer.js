// Fix EIRP: bring every antenna's EIRP inside a range with the fewest equipment
// changes on the existing design. The UI is EirpOptimizer.jsx.
//
// What it may change (each can be switched off), cheapest first:
//   tap/through of a coupler (the same part, cable moved) · coupler value ·
//   splitter size · combiner size · cable type · an attenuator before an
//   antenna that is too strong.
// What it never does: touch a locked part or cable, change the BTS power, move
// antennas, leave any antenna (any band, any floor) further outside the range
// than it was, or load a part above its power rating.
//
// Who does what (docs/ARCHITECTURE.md):
// - here (JavaScript): the design as the RF contract (rfSignals.js), the
//   changes the catalogue and the options allow, each as an edit of that
//   contract, and the explanation of the answer;
// - the Rust RF engine (rfcore/src/eirp.rs, WebAssembly in a Web Worker): the
//   search. It evaluates every candidate design with the port-aware signal-flow
//   engine for every band the BTS sends, single changes first and then
//   combinations (a beam search), and ranks designs by antennas out of range,
//   total dB outside the range, number of changes, cost of the changes.
// The engine must reproduce the design's own antenna powers before its answer
// is used, and the design it returns is confirmed with the design's own
// calculation (dasPowers) before it is shown.
import { carrierLabel } from "./bands.js";
import { dasCatalogue, dasPowers } from "./das.js";
import { antennaModels, cellularAntennas, cellularOf } from "./model.js";
import { allowedDasPart, dasPassiveIssue } from "./optimizerParts.js";
import { componentPorts, rfReadiness } from "./physicalPorts.js";
import { antennaGainAt, rfSignalContract } from "./rfSignals.js";
import { runRfJob } from "./rfWorkerClient.js";
import { bandsFromBts } from "./radioUnitCarrierLink.js";

const EPS = 1e-6;
export const EIRP_CHANGE_KINDS = {
  ports: { label: "Coupler tap / through", cost: 1 },
  coupler: { label: "Coupler value", cost: 2 },
  splitter: { label: "Splitter size", cost: 3 },
  combiner: { label: "Combiner size", cost: 3 },
  cable: { label: "Cable type", cost: 4 },
  attenuator: { label: "Add an attenuator before an antenna that is too strong", cost: 5 },
};
const round = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
const dbmToW = (dbm) => 10 ** ((dbm - 30) / 10);

/**
 * The changes applied to a plan: sources and cables patched by id, and parts
 * and cables added (an attenuator and its jumper). Added attenuators are named
 * AT1, AT2... after the ones already in the plan.
 */
export function applyEirpChanges(plan, changes) {
  const sourcePatch = new Map();
  const cablePatch = new Map();
  const addSources = [];
  const addCables = [];
  for (const change of changes)
    for (const p of change.patches) {
      if (p.target === "add-source") addSources.push(p.item);
      else if (p.target === "add-cable") addCables.push(p.item);
      else {
        const map = p.target === "source" ? sourcePatch : cablePatch;
        map.set(p.id, { ...(map.get(p.id) || {}), ...p.set });
      }
    }
  const cellular = cellularOf(plan);
  const names = new Set(plan.sources.map((s) => String(s.name || "").toUpperCase()));
  let n = 0;
  const named = addSources.map((item) => {
    let name;
    do name = `AT${++n}`; while (names.has(name));
    names.add(name);
    return { ...item, name };
  });
  return {
    ...plan,
    sources: [...plan.sources.map((s) => (sourcePatch.has(s.id) ? { ...s, ...sourcePatch.get(s.id) } : s)), ...named],
    cellular: {
      ...(plan.cellular || {}),
      cables: [...cellular.cables.map((c) => (cablePatch.has(c.id) ? { ...c, ...cablePatch.get(c.id) } : c)), ...addCables],
    },
  };
}

// the bands the design sends: with a BTS, those its radio units send
function sentCarriers(plan) {
  const bts = bandsFromBts(plan);
  return cellularOf(plan).carriers.filter((c) => !bts.hasRadioUnits || bts.senders.has(c.id));
}

// the antenna gain at a band: the same rule as the RF engine's contract
const gainDbi = (models, antenna, freqMHz) => antennaGainAt(models[antenna.antennaModelId], freqMHz);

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
  // cables whose ends are not on a port (the RF engine cannot place them)
  const placed = new Set(rfSignalContract(plan).input.cables.map((c) => c.id));
  const byId = new Map(plan.sources.map((s) => [s.id, s]));
  for (const c of cellularOf(plan).cables) {
    if (placed.has(c.id)) continue;
    const from = byId.get(c.from);
    const to = byId.get(c.to);
    if (floorIds && !floorIds.includes(from?.floorId) && !floorIds.includes(to?.floorId)) continue;
    out.push({
      level: "error", id: c.id,
      text: `Cable ${from?.name || c.from} → ${to?.name || c.to} is not on a port of ${to?.name || c.to}: open the cable and choose the port it connects to`,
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

// An attenuator of each available value placed at the antenna end of the cable
// that feeds a too-strong antenna (the cable now ends at the attenuator, a
// jumper joins it to the antenna).
function attenuatorVariants(plan, antennaIds) {
  const catalogue = dasCatalogue(plan);
  const parts = Object.values(catalogue.inline).filter((p) => p.attenuator && Number(p.lossDb) > 0);
  if (!parts.length) return [];
  const jumper = Object.values(catalogue.cables).find((c) => c.fixedLengthM);
  const out = [];
  for (const antennaId of antennaIds) {
    const antenna = plan.sources.find((s) => s.id === antennaId);
    const feed = cellularOf(plan).cables.filter((c) => c.to === antennaId);
    if (!antenna || antenna.locked || feed.length !== 1 || feed[0].locked) continue;
    const cable = feed[0];
    for (const part of parts) {
      const id = `eirp-att-${antennaId}`;
      const node = {
        id, kind: "das", dasType: "combiner", role: "attenuator", partId: part.id, floorId: antenna.floorId,
        x: antenna.x, z: antenna.z, heightM: antenna.heightM, ...(antenna.sectorId && { sectorId: antenna.sectorId }),
      };
      const probe = { ...plan, sources: [...plan.sources, node] };
      const ports = componentPorts(probe, id);
      const input = ports.find((p) => p.direction === "in")?.id;
      const output = ports.find((p) => p.direction === "out")?.id;
      if (!input || !output) continue;
      const name = antenna.name || antennaId;
      out.push({
        key: `att:${antennaId}`, item: `att:${antennaId}`, kind: "attenuator", cost: EIRP_CHANGE_KINDS.attenuator.cost,
        text: `Add a ${part.name.replace(/^Attenuator /, "")} attenuator before ${name}`,
        patches: [
          { target: "add-source", item: node },
          { target: "cable", id: cable.id, set: { to: id, toPort: input } },
          {
            target: "add-cable",
            item: {
              id: `${id}-jumper`, from: id, port: output, to: antennaId, toPort: cable.toPort,
              cableId: jumper ? jumper.id : cable.cableId, connectors: jumper ? 0 : 2, extraM: 0,
            },
          },
        ],
      });
    }
  }
  return out;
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

// The change from one contract to another as field-level edits the RF engine
// applies (rfcore/src/contract.rs): items added, or top-level fields set (null
// removes a field). null when a change removes an item or changes the signals:
// the optimiser never does either, so such a candidate is not offered.
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function itemEdits(before, after) {
  const was = new Map(before.map((x) => [x.id, x]));
  const now = new Set(after.map((x) => x.id));
  if (before.some((x) => !now.has(x.id))) return null;
  const out = [];
  for (const y of after) {
    const x = was.get(y.id);
    if (!x) {
      out.push({ add: y });
      continue;
    }
    const set = {};
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) if (!sameJson(x[k], y[k])) set[k] = y[k] === undefined ? null : y[k];
    if (Object.keys(set).length) out.push({ id: y.id, set });
  }
  return out;
}
export function contractEdit(base, next) {
  if (!sameJson(base.sources, next.sources) || !sameJson(base.carriers, next.carriers)) return null;
  const components = itemEdits(base.components, next.components);
  const cables = itemEdits(base.cables, next.cables);
  return components && cables ? { components, cables } : null;
}

// the first row where the RF engine and the design's own calculation differ, as text
function rowMismatch(design, engine, nameOf) {
  const byKey = new Map(engine.map((r) => [r.key, r]));
  const near = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) <= 1e-6);
  for (const r of design) {
    const e = byKey.get(r.key);
    if (!e) return `${r.name} on ${r.band}: the design gives ${round(r.portDbm, 2)} dBm at the antenna, the RF engine no value`;
    if (!near(r.portDbm, e.portDbm) || !near(r.eirpDbm, e.eirpDbm))
      return `${r.name} on ${r.band}: the design gives ${round(r.portDbm, 2)} dBm at the antenna, the RF engine ${round(e.portDbm, 2)} dBm`;
  }
  const keys = new Set(design.map((r) => r.key));
  const extra = engine.find((r) => !keys.has(r.key));
  return extra ? `${nameOf(extra.antennaId)}: the RF engine feeds it, the design does not` : null;
}

/**
 * What the search may change, for the rows out of range (outKeys): the plan
 * changes offered ({ key, kind, cost, text, patches }) and, in the same order,
 * the same changes as edits of the RF contract for the engine, with the
 * network and its antennas. A change the network cannot express is not offered.
 */
export function eirpCandidates(plan, { outKeys, limits, target, floorIds = null, allow, policy, bands }) {
  const items = pathItems(plan, [...new Set(outKeys.map((r) => r.antennaId))], floorIds);
  const tooStrong = [...new Set(outKeys.filter((r) => r.eirpDbm > (limits[r.carrierId] || target).max).map((r) => r.antennaId))];
  const network = rfSignalContract(plan).input;
  const offered = [];
  const candidates = [];
  for (const v of [...variants(plan, items, allow, policy, bands), ...(allow.attenuator ? attenuatorVariants(plan, tooStrong) : [])]) {
    const changed = applyEirpChanges(plan, [v]);
    if (!rfReadiness(changed).ready) continue;
    const edit = contractEdit(network, rfSignalContract(changed).input);
    if (!edit) continue;
    offered.push(v);
    candidates.push({ key: v.key, text: v.text, cost: v.cost, edit });
  }
  const sectors = cellularOf(plan).sectors || [];
  const antennas = cellularAntennas(plan).map((a) => ({
    id: a.id, inScope: !floorIds || floorIds.includes(a.floorId), sectorId: a.sectorId || sectors[0]?.id || null,
  }));
  return { network, offered, candidates, antennas };
}

/**
 * Optimise the EIRP of the antennas in scope. The search runs in the Rust RF
 * engine (rfcore/src/eirp.rs, WebAssembly in a Web Worker); this function
 * describes the design and the allowed changes to it and explains the answer.
 * options: { min, max (dBm, every band), limits: { [carrierId]: { min, max } } (a band's own range,
 *            overriding min/max), floorIds (null: all floors), allow: { ports, coupler, splitter, combiner, cable, attenuator },
 *            maxChanges (default 20: the search stops as soon as every antenna is in range), beamWidth (default 6), onProgress(evaluated) }
 * Returns { status, problems, checks, changes, before, after, unmet, plan, evaluated }:
 *   status "blocked" (the network cannot be evaluated: problems), "in-range" (nothing to do),
 *   "fixed" (every antenna in range), "partial" (best found, unmet rows explain what is short).
 */
export async function optimizeEirp(plan, options) {
  const { min, max, floorIds = null, maxChanges = 20, beamWidth = 6, onProgress } = options;
  const allow = { ports: true, coupler: true, splitter: true, combiner: true, cable: true, attenuator: true, ...(options.allow || {}) };
  const target = { min: Number(min), max: Number(max) };
  const carriers = sentCarriers(plan);
  // each band's range: its own when given, else the common one
  const limits = {};
  for (const c of carriers) {
    const own = options.limits?.[c.id];
    limits[c.id] = own ? { min: Number(own.min), max: Number(own.max) } : target;
    const l = limits[c.id];
    if (!Number.isFinite(l.min) || !Number.isFinite(l.max) || l.min > l.max)
      throw new Error(`${carrierLabel(c)}: enter a minimum EIRP at or below the maximum.`);
  }
  const off = (row, eirp = row.eirpDbm) => outside(eirp, limits[row.carrierId] || target);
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
  const outKeys = before.filter((r) => inScope(r) && off(r) > EPS);
  const shown = before.filter(inScope);
  const byId = new Map(plan.sources.map((x) => [x.id, x]));
  const nameOf = (id) => byId.get(id)?.name || id;
  // what reaches the floor from the riser (or the BTS / another floor), per band: fixed in a floor run
  const floorFeeds = () => {
    if (!floorIds) return [];
    const scoped = new Set(shown.map((r) => r.antennaId));
    const seen = new Set();
    return pathItems(plan, [...scoped], floorIds).feeds.filter((f) => !seen.has(f.nodeId + f.fromId) && seen.add(f.nodeId + f.fromId))
      .flatMap((f) => carriers.map((c) => ({
        into: nameOf(f.nodeId), from: nameOf(f.fromId), band: carrierLabel(c), dbm: all.inputDbm[c.id]?.[f.nodeId] ?? null,
      })));
  };
  if (!outKeys.length)
    return { status: "in-range", problems: [], checks, changes: [], before: shown, after: shown, unmet: [], plan, target, limits, feeds: floorFeeds() };

  const { network, offered, candidates, antennas } = eirpCandidates(plan, { outKeys, limits, target, floorIds, allow, policy, bands });
  const result = await runRfJob(
    { op: "eirpOptimize", network, carrierIds: carriers.map((c) => c.id), antennas, limits, candidates, maxChanges, beamWidth },
    onProgress,
  );

  // the engine must give the design's own values before its answer is used
  const engineDiffers = (problem) => ({
    status: "blocked", checks,
    problems: [`The RF engine cannot reproduce this design's antenna powers (${problem}). Fix the cable connections listed below, then run again.`],
  });
  if (result.status === "blocked") return engineDiffers(result.problems.join("; "));
  const mismatch = rowMismatch(before, result.before, nameOf);
  if (mismatch) return engineDiffers(mismatch);
  if (result.status === "in-range")
    return { status: "in-range", problems: [], checks, changes: [], before: shown, after: shown, unmet: [], plan, target, limits, feeds: floorFeeds() };

  const changes = result.changes.map((i) => offered[i]);
  const fixed = applyEirpChanges(plan, changes);
  // and its answer is confirmed with the design's own calculation
  const confirm = eirpRows(fixed, { carriers });
  const afterMismatch = confirm.errors.length ? confirm.errors[0] : rowMismatch(confirm.rows, result.after, nameOf);
  if (afterMismatch) throw new Error(`The optimised design could not be confirmed: ${afterMismatch}`);

  const after = confirm.rows.filter(inScope);
  const rowByKey = new Map(after.map((r) => [r.key, r]));
  const unmet = result.unmet.map(({ key, gapDb: gap, low }) => {
    const r = rowByKey.get(key);
    return {
      ...r, before: baseByKey.get(key)?.eirpDbm ?? null, gapDb: gap, low,
      advice: low
        ? floorIds
          ? `${gap} dB short with the allowed changes on this floor. The riser feed into the floor is the limit: run the optimiser for all floors, raise the radio unit power, or add a line amplifier.`
          : `${gap} dB short with the allowed changes. Options: raise the radio unit power, feed this branch earlier (nearer the BTS or riser), or add a line amplifier.`
        : `${gap} dB too strong with the allowed changes. Add an attenuator of at least ${Math.ceil(gap)} dB before ${r.name}.`,
    };
  });
  return {
    status: unmet.length ? "partial" : "fixed", problems: [], checks, changes, before: shown, after, unmet, feeds: floorFeeds(),
    plan: fixed, target, limits, evaluated: result.evaluated, engine: result.engine,
  };
}
