// Repair the existing passive DAS of one floor, the ticked floors or the whole
// building as a controlled engineering change, in levels; a level runs only
// when the one before cannot meet the requirements:
//   1. part swaps only, nothing re-cabled: the existing Fix EIRP optimiser
//      (eirpOptimizer.js), called as it is (coupler tap/through and value,
//      splitter or combiner size, cable type, attenuator when a maximum is set);
//   2. local changes on one floor: take out a part that only costs loss,
//      2-way splitter ↔ coupler, a bigger splitter with a nearby branch moved to
//      its new output, an unfed antenna connected to a nearby free output;
//   3. a branch moved to a nearby part on the same floor.
// A repair never re-cables across floors, and a new cable is never longer than
// the one it replaces plus LOCAL_EXTRA_M, nor than the longest run asked.
// Within a level: every requirement first, then the fewest changes, then their
// cost. Outputs left unused get a 50 Ω termination. Every change lists its
// physical work (cable laid and removed, lengths, ports). The search of levels
// 2 and 3 runs in the Rust RF engine (rfcore/src/repair.rs); the answer is
// checked with the plan's own link budget. A full redesign (Automatic DAS
// Design) is only offered when level 3 cannot pass.

import { RAISE_MAX, applyEirpChanges, eirpCandidates, eirpRows, optimizeEirp } from "./eirpOptimizer.js";
import { carrierLabel } from "./bands.js";
import { installerRoute } from "./cableTidy.js";
import { cableLengthM, dasCatalogue } from "./das.js";
import { networkVerification, uplinkCheck } from "./dasVerify.js";
import { cellularAntennas, cellularOf } from "./model.js";
import { allowedDasPart, dasPassiveIssue } from "./optimizerParts.js";
import { componentPorts, rfReadiness } from "./physicalPorts.js";
import { bandsFromBts } from "./radioUnitCarrierLink.js";
import { rfSignalContract } from "./rfSignals.js";
import { runRfJob } from "./rfWorkerClient.js";

// cost of each kind of change (part swaps keep Fix EIRP's own costs)
export const REPAIR_COSTS = { remove: 2, swap: 3, move: 6, upsize: 9, connect: 6 };
/** The level of each kind of change (Fix EIRP's kinds are level 1). */
export const REPAIR_LEVELS = { remove: 2, toCoupler: 2, toSplitter: 2, upsize: 2, connect: 2, move: 3, terminate: 0 };
export const LEVEL_NAMES = { 1: "Part swaps (Fix EIRP)", 2: "Local changes on one floor", 3: "Branch moved on one floor", 4: "Full redesign (needs your approval)" };
const levelOf = (kind) => REPAIR_LEVELS[kind] ?? 1;
// a new cable may be this much longer than the one it replaces
export const LOCAL_EXTRA_M = 10;
// an unfed antenna is connected only to an output this near (cable length)
export const LOCAL_CONNECT_M = 30;
const NO_MAX = 999;
const TOL = 1e-6;

const sentCarriers = (plan) => {
  const bts = bandsFromBts(plan);
  return cellularOf(plan).carriers.filter((c) => !bts.hasRadioUnits || bts.senders.has(c.id));
};

/** The plan with the changes made: Fix EIRP's patches, then the parts and cables taken out. */
export function applyRepair(plan, changes) {
  const out = new Set();
  const kept = changes.map((ch) => ({
    ...ch,
    patches: ch.patches.filter((p) => (p.target === "remove-source" || p.target === "remove-cable" ? (out.add(p.id), false) : true)),
  }));
  const next = applyEirpChanges(plan, kept);
  if (!out.size) return next;
  return {
    ...next,
    sources: next.sources.filter((s) => !out.has(s.id)),
    cellular: { ...next.cellular, cables: cellularOf(next).cables.filter((c) => !out.has(c.id)) },
  };
}

// field-level edits from one contract to the next, items taken out listed apart
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function diff(before, after) {
  const was = new Map(before.map((x) => [x.id, x]));
  const now = new Set(after.map((x) => x.id));
  const edits = [];
  for (const y of after) {
    const x = was.get(y.id);
    if (!x) {
      edits.push({ add: y });
      continue;
    }
    const set = {};
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) if (!sameJson(x[k], y[k])) set[k] = y[k] === undefined ? null : y[k];
    if (Object.keys(set).length) edits.push({ id: y.id, set });
  }
  return { edits, removed: before.filter((x) => !now.has(x.id)).map((x) => x.id) };
}
export function contractChange(base, next) {
  if (!sameJson(base.sources, next.sources) || !sameJson(base.carriers, next.carriers)) return null;
  const c = diff(base.components, next.components);
  const k = diff(base.cables, next.cables);
  return { edit: { components: c.edits, cables: k.edits }, remove: { components: c.removed, cables: k.removed } };
}

/** The topology changes on the floors in scope (one id or a list; see the top of this file): { key, kind, cost, text, uses, patches }. */
export function topologyChanges(plan, floors, { policy, bands = [] } = {}) {
  const scope = new Set([floors].flat());
  const catalogue = dasCatalogue(plan);
  const byId = new Map(plan.sources.map((s) => [s.id, s]));
  const name = (id) => byId.get(id)?.name || id;
  const onFloor = (id) => scope.has(byId.get(id)?.floorId);
  const cables = cellularOf(plan).cables;
  const outs = (id) => cables.filter((c) => c.from === id);
  const ins = (id) => cables.filter((c) => c.to === id);
  const free = (c) => !c.locked && !c.continuousFeederId;
  const passive = (s) => s && s.kind === "das" && !s.locked && ["splitter", "coupler", "combiner"].includes(s.dasType) && s.role !== "attenuator";
  const parts = plan.sources.filter((s) => scope.has(s.floorId) && passive(s));
  const below = (id) => {
    const seen = new Set([id]);
    const stack = [id];
    while (stack.length) for (const c of outs(stack.pop())) if (!seen.has(c.to)) seen.add(c.to), stack.push(c.to);
    return seen;
  };
  const freeOuts = (id) => componentPorts(plan, id).filter((p) => p.direction !== "in" && !p.radioUnitId && p.enabled !== false && !p.cableIds?.length);
  const moved = () => ({ points: undefined, specifiedLengthM: undefined, routeMode: "orthogonal" });
  const list = [];

  // a part with one input and one output in use only costs loss
  for (const s of parts) {
    const [i, o] = [ins(s.id), outs(s.id)];
    if (i.length !== 1 || o.length !== 1 || !free(i[0]) || !free(o[0])) continue;
    const loss = s.dasType === "combiner" ? "a combiner with one input" : s.dasType === "splitter" ? "a splitter with one output used" : "a coupler with one output used";
    const len = [i[0], o[0]].every((c) => Number.isFinite(c.specifiedLengthM)) ? i[0].specifiedLengthM + o[0].specifiedLengthM : undefined;
    // the joined cable is one type end to end: either of the two (the search keeps the better)
    const types = [...new Set([i[0].cableId, o[0].cableId])].filter((t) => !catalogue.cables[t]?.fixedLengthM);
    for (const type of types.length ? types : [i[0].cableId])
      list.push({
        key: `remove:${s.id}:${type}`, kind: "remove", cost: REPAIR_COSTS.remove, on: s.id,
        text: `Take out ${name(s.id)} (${loss}): join ${name(i[0].from)} straight to ${name(o[0].to)}${types.length > 1 ? ` with ${catalogue.cables[type]?.name || type}` : ""}`,
        uses: [`part:${s.id}`, `ports:${s.id}`, `cable:${i[0].id}`, `cable:${o[0].id}`, `feed:${o[0].to}`],
        patches: [
          {
            target: "cable", id: i[0].id,
            set: { to: o[0].to, toPort: o[0].toPort, cableId: type, points: [...(i[0].points || []), { floorId: s.floorId, x: +s.x, z: +s.z }, ...(o[0].points || [])], specifiedLengthM: len,
              // the two cables joined by a barrel connector: three connectors in the run
              connectors: 3, extraM: (Number(i[0].extraM) || 0) + (Number(o[0].extraM) || 0) },
          },
          { target: "remove-cable", id: o[0].id },
          { target: "remove-source", id: s.id },
        ],
      });
  }

  // a part that feeds nothing: it and the cable to it go
  for (const s of parts) {
    const [i, o] = [ins(s.id), outs(s.id)];
    if (o.length || i.length !== 1 || !free(i[0])) continue;
    list.push({
      key: `dead:${s.id}`, kind: "remove", cost: REPAIR_COSTS.remove, on: null,
      text: `Take out ${name(s.id)} (feeds nothing) and the cable from ${name(i[0].from)} to it`,
      uses: [`part:${s.id}`, `ports:${s.id}`, `cable:${i[0].id}`],
      patches: [{ target: "remove-cable", id: i[0].id }, { target: "remove-source", id: s.id }],
    });
  }

  // branches on this floor that may be fed from elsewhere
  // (a repair never re-cables across floors: the branch and its new feed share one floor)
  const floorOf = (id) => byId.get(id)?.floorId;
  const branches = cables.filter((c) => free(c) && onFloor(c.to) && floorOf(c.from) === floorOf(c.to) && passive(byId.get(c.from)) && (byId.get(c.to)?.kind === "cellular" || passive(byId.get(c.to))));
  for (const c of branches) {
    const under = below(c.to);
    for (const q of parts) {
      if (q.id === c.from || under.has(q.id) || q.floorId !== floorOf(c.to)) continue;
      for (const port of freeOuts(q.id))
        list.push({
          key: `move:${c.id}:${q.id}:${port.id}`, kind: "move", cost: REPAIR_COSTS.move, on: c.to,
          text: `Feed ${name(c.to)} from ${name(q.id)} (${port.name || port.id}) instead of ${name(c.from)}`,
          uses: [`cable:${c.id}`, `feed:${c.to}`, `port:${q.id}:${port.id}`],
          patches: [{ target: "cable", id: c.id, set: { from: q.id, port: port.id, ...moved() } }],
        });
    }
  }

  // a 2-way splitter in a chain becomes a coupler (a small tap to the near
  // branch, most power through to the rest), and a coupler a 2-way splitter
  const swapTo = (q, dasType, m, group) => {
    const probe = { ...plan, sources: plan.sources.map((s) => (s.id === q.id ? { ...s, dasType, partId: m.id } : s)) };
    const ports = componentPorts(probe, q.id);
    return { input: ports.find((p) => p.direction === "in")?.id, outputs: ports.filter((p) => p.direction === "out").map((p) => p.id), group };
  };
  for (const q of parts.filter((s) => s.dasType === "splitter" || s.dasType === "coupler")) {
    const [i, o] = [ins(q.id), outs(q.id)];
    if (i.length !== 1 || o.length !== 2 || ![...i, ...o].every(free)) continue;
    const toCoupler = q.dasType === "splitter";
    const group = toCoupler ? "couplers" : "splitters";
    const was = (q.dasType === "splitter" ? catalogue.splitters : catalogue.couplers)[q.partId]?.name || q.partId;
    for (const m of Object.values(catalogue[group])) {
      if (!allowedDasPart(policy, group, m.id) || dasPassiveIssue(m, bands) || (!toCoupler && (m.ways ?? 2) !== 2)) continue;
      const { input, outputs } = swapTo(q, toCoupler ? "coupler" : "splitter", m, group);
      if (!input || outputs.length < 2) continue;
      // a coupler: either branch on the tap; a splitter: the order kept
      const orders = toCoupler ? [[o[0], o[1]], [o[1], o[0]]] : [[o[0], o[1]]];
      for (const [tap, through] of orders) {
        const ports = toCoupler ? [outputs.includes("tap") ? "tap" : outputs[1], outputs.includes("through") ? "through" : outputs[0]] : outputs;
        list.push({
          key: `swap:${q.id}:${m.id}:${tap.id}`, kind: toCoupler ? "toCoupler" : "toSplitter", cost: REPAIR_COSTS.swap, on: q.id,
          text: toCoupler
            ? `${name(q.id)}: ${was} → ${m.name} (tap to ${name(tap.to)}, through to ${name(through.to)})`
            : `${name(q.id)}: ${was} → ${m.name}`,
          uses: [`part:${q.id}`, `ports:${q.id}`, `cable:${i[0].id}`, `cable:${o[0].id}`, `cable:${o[1].id}`],
          patches: [
            { target: "source", id: q.id, set: { dasType: toCoupler ? "coupler" : "splitter", partId: m.id } },
            { target: "cable", id: i[0].id, set: { toPort: input } },
            { target: "cable", id: tap.id, set: { port: ports[0] } },
            { target: "cable", id: through.id, set: { port: ports[1] } },
          ],
        });
      }
    }
  }

  // a bigger splitter, and a branch fed from its new output
  for (const q of parts.filter((s) => s.dasType === "splitter")) {
    const used = outs(q.id);
    if (used.some((c) => !free(c))) continue;
    const ways = catalogue.splitters[q.partId]?.ways ?? 2;
    for (const m of Object.values(catalogue.splitters)) {
      if ((m.ways ?? 2) <= ways || !allowedDasPart(policy, "splitters", m.id) || dasPassiveIssue(m, bands)) continue;
      const probe = { ...plan, sources: plan.sources.map((s) => (s.id === q.id ? { ...s, partId: m.id } : s)) };
      const ids = componentPorts(probe, q.id).filter((p) => p.direction === "out").map((p) => p.id);
      if (ids.length <= used.length) continue;
      const remap = used.map((c, i) => ({ target: "cable", id: c.id, set: { port: ids[i] } }));
      const fresh = ids[used.length];
      for (const c of branches) {
        if (c.from === q.id || below(c.to).has(q.id) || q.floorId !== floorOf(c.to)) continue;
        list.push({
          key: `upsize:${q.id}:${m.id}:${c.id}`, kind: "upsize", cost: REPAIR_COSTS.upsize, on: c.to,
          text: `${name(q.id)}: ${catalogue.splitters[q.partId]?.name || q.partId} → ${m.name}, and feed ${name(c.to)} from its new output instead of ${name(c.from)}`,
          uses: [`part:${q.id}`, `ports:${q.id}`, `cable:${c.id}`, `feed:${c.to}`, ...used.map((u) => `cable:${u.id}`), `port:${q.id}:${fresh}`],
          patches: [{ target: "source", id: q.id, set: { partId: m.id } }, ...remap, { target: "cable", id: c.id, set: { from: q.id, port: fresh, ...moved() } }],
        });
      }
    }
  }

  // an antenna with no cable, connected to a free output
  const cableType = (() => {
    const n = {};
    for (const c of cables) if (onFloor(c.to) && !catalogue.cables[c.cableId]?.fixedLengthM) n[c.cableId] = (n[c.cableId] || 0) + 1;
    return Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0] || Object.keys(catalogue.cables).find((id) => !catalogue.cables[id].fixedLengthM);
  })();
  for (const a of cellularAntennas(plan).filter((x) => scope.has(x.floorId) && !x.locked && !ins(x.id).length)) {
    const input = componentPorts(plan, a.id).find((p) => p.direction !== "out");
    if (!input || !cableType) continue;
    for (const q of parts.filter((x) => x.floorId === a.floorId))
      for (const port of freeOuts(q.id))
        list.push({
          key: `connect:${a.id}:${q.id}:${port.id}`, kind: "connect", cost: REPAIR_COSTS.connect, on: null,
          text: `Connect ${name(a.id)} (no cable) to ${name(q.id)} (${port.name || port.id})`,
          uses: [`feed:${a.id}`, `port:${q.id}:${port.id}`],
          patches: [{ target: "add-cable", item: { id: `repair-${a.id}`, from: q.id, port: port.id, to: a.id, toPort: input.id, cableId: cableType, routeMode: "orthogonal", extraM: 0, connectors: 2 } }],
        });
  }
  return list;
}

// the network check of every floor in scope, as one
function networkOf(plan, floorIds, values, carriers) {
  // a floor without antennas has nothing to check
  const all = floorIds.map((f) => networkVerification(plan, f, values, carriers));
  const each = all.filter((n) => n.antennas > 0).length ? all.filter((n) => n.antennas > 0) : all;
  return { verified: each.every((n) => n.verified), problems: [...new Set(each.flatMap((n) => n.problems))], bands: carriers.length, antennas: each.reduce((n, x) => n + x.antennas, 0) };
}

/** Repair one floor (see repairFloors). */
export const repairFloor = (plan, floorId, values, options) => repairFloors(plan, [floorId], values, options);

const short = (x) => [x.unmet?.length ?? Infinity, (x.unmet || []).reduce((n, u) => n + (u.unfed ? 99 : u.gapDb), 0)];

/**
 * Antennas in scope that get no signal (no cable, or a broken path): Fix EIRP
 * does not see them, so they are added to unmet here and the result cannot be
 * in range or fixed while one is left.
 */
function withUnfed(r, plan, floorIds) {
  if (r.status === "blocked" || r.status === "empty") return r;
  const final = r.plan || plan;
  const scope = new Set(floorIds);
  const fed = new Set(eirpRows(final, { carriers: r.carriers }).rows.map((x) => x.antennaId));
  const unfed = cellularAntennas(final).filter((a) => scope.has(a.floorId) && !fed.has(a.id));
  if (!unfed.length) return r;
  const rows = unfed.map((a) => ({ key: `unfed:${a.id}`, antennaId: a.id, name: a.name || a.id, floorId: a.floorId, band: "every band", unfed: true, low: true, gapDb: null }));
  const problems = unfed.map((a) => `${a.name || a.id} has no signal: no cable reaches it.`);
  return {
    ...r, status: "partial", unmet: [...(r.unmet || []), ...rows],
    network: r.network ? { ...r.network, verified: false, problems: [...new Set([...problems, ...r.network.problems])] } : r.network,
  };
}
const betterThan = (a, b) => {
  const [x, y] = [short(a), short(b)];
  return x[0] < y[0] || (x[0] === y[0] && x[1] < y[1] - 0.05);
};

/**
 * Repair the floors in scope (one floor, the ticked floors or the whole
 * building) in levels (see the top of this file); a level runs only when the
 * ones before cannot meet the requirements, and starts again from the design
 * as it is, so a simple part swap always wins over re-cabling.
 * values: { minEirpDbm, maxEirpDbm (null: none), balanceDb (null: none), maxRunM (null: none) }.
 * options: { maxLevel (default 3), onProgress, maxChanges, beamWidth }.
 * Resolves to { status, level, levels, problems, changes, before, after, unmet, plan, network, uplink, evaluated, floorIds, values, carriers }:
 *   status "blocked" (cannot be evaluated: problems) | "in-range" (nothing to change) |
 *          "fixed" (every requirement met) | "partial" (best found; unmet says what is short;
 *          a full redesign may then be offered, never made without approval)
 *   level: the level of the answer; levels: [{ level, name, status, unmet, changes }] of every level tried
 */
export async function repairFloors(plan, floorIds, values, options = {}) {
  const maxLevel = Math.max(1, Math.min(3, options.maxLevel ?? 3));
  const scope = new Set(floorIds);
  // nothing designed here: there is nothing to repair
  if (!cellularAntennas(plan).some((a) => scope.has(a.floorId))) {
    const names = floorIds.map((id) => plan.floors.find((f) => f.id === id)?.name || id).join(", ");
    return { floorId: floorIds.length === 1 ? floorIds[0] : null, floorIds, values, carriers: sentCarriers(plan), status: "empty", level: 0, levels: [], changes: [],
      problems: [`No antennas on ${names}: there is no network to repair. Use Automatic DAS Design to make one.`] };
  }
  if (!sentCarriers(plan).length)
    return { floorId: floorIds.length === 1 ? floorIds[0] : null, floorIds, values, carriers: [], status: "blocked", level: 0, levels: [], changes: [],
      problems: ["No band is sent: give the BTS radio units an operator, 4G/5G and a band."] };
  // most antennas with no signal: that is a missing design, not a fault to repair
  const inScope = cellularAntennas(plan).filter((a) => scope.has(a.floorId));
  const fed = new Set(eirpRows(plan, { carriers: sentCarriers(plan) }).rows.map((x) => x.antennaId));
  const dark = inScope.filter((a) => !fed.has(a.id));
  if (dark.length > inScope.length * REDESIGN_SHARE) {
    return { floorId: floorIds.length === 1 ? floorIds[0] : null, floorIds, values, carriers: sentCarriers(plan), status: "needs-design", level: 4, levels: [], changes: [],
      unmet: [], problems: [`${dark.length} of ${inScope.length} antennas have no signal (no cable reaches them): this needs a design of the cabling, not a repair.`] };
  }
  const levels = [];
  const note = (level, r) => levels.push({ level, name: LEVEL_NAMES[level], status: r.status, unmet: r.unmet?.length ?? 0, changes: r.changes?.length ?? 0, problems: r.problems || [] });
  let best = withUnfed(await levelOne(plan, floorIds, values, options), plan, floorIds);
  note(1, best);
  let level = 1;
  if (best.status === "partial")
    for (let n = 2; n <= maxLevel; n++) {
      // a level with no change of its own would only repeat the one before
      if (!repairOptions(plan, floorIds, values, { maxLevel: n }).offered.some((o) => o.level === n)) {
        levels.push({ level: n, name: LEVEL_NAMES[n], status: "nothing to try", unmet: null, changes: 0, problems: [] });
        continue;
      }
      const r = withUnfed(await localLevel(plan, floorIds, values, { ...options, maxLevel: n }), plan, floorIds);
      note(n, r);
      if (r.status === "blocked") break;
      if (r.status === "fixed" || betterThan(r, best)) [best, level] = [r, n];
      if (best.status === "fixed") break;
    }
  return finish(plan, best, level, levels, floorIds, values);
}

// level 1: the existing Fix EIRP optimiser, unchanged ("raise" without a
// maximum: only weak antennas are fixed; "range" with one)
async function levelOne(plan, floorIds, values, { onProgress } = {}) {
  const carriers = sentCarriers(plan);
  const head = { floorId: floorIds.length === 1 ? floorIds[0] : null, floorIds, values, carriers };
  const raise = values.maxEirpDbm == null;
  let r;
  try {
    r = await optimizeEirp(plan, { min: values.minEirpDbm, max: raise ? RAISE_MAX : values.maxEirpDbm, goal: raise ? "raise" : "range", floorIds, onProgress });
  } catch (e) {
    return { ...head, status: "blocked", problems: [e.message] };
  }
  if (r.status === "blocked") return { ...head, status: "blocked", problems: r.problems };
  const scope = new Set(floorIds);
  const byId = new Map(plan.sources.map((s) => [s.id, s]));
  const label = (rows) =>
    rows.map((x) => ({ ...x, name: byId.get(x.antennaId)?.name || x.antennaId, band: carrierLabel(carriers.find((c) => c.id === x.carrierId) || {}) }))
      .filter((x) => scope.has(x.floorId ?? byId.get(x.antennaId)?.floorId));
  const after = label(r.after || []);
  const spread = spreadOf(after, carriers);
  const balanced = values.balanceDb == null || spread <= values.balanceDb + 0.05;
  const changes = (r.changes || []).map((c) => ({ ...c, key: `1:${c.key}` }));
  const status = r.status === "in-range" && balanced ? "in-range" : r.status === "in-range" ? "partial" : r.status === "fixed" && !balanced ? "partial" : r.status;
  const fixed = r.plan || plan;
  return {
    ...head, status, problems: [], changes, before: label(r.before || []), after, unmet: label(r.unmet || []), spreadDb: spread,
    plan: fixed, network: networkOf(fixed, floorIds, values, carriers), uplink: uplinkCheck(fixed, floorIds, values, carriers),
    evaluated: r.evaluated || 0, engine: r.engine,
  };
}

// levels 2 and 3: the part swaps and the local changes of the level, in rounds
// (the first changes give the network a new shape, which offers new changes)
async function localLevel(plan, floorIds, values, options) {
  let r = await repairRound(plan, floorIds, values, options, 0);
  const first = r;
  let changes = r.changes || [];
  let evaluated = r.evaluated || 0;
  // a later round never makes another structural change to a part an earlier round
  // re-shaped (no coupler → splitter → coupler back and forth); a value may still be tuned
  const structural = (c) => levelOf(c.kind) >= 2;
  const done = new Set(changes.filter(structural).flatMap((c) => c.items || []));
  for (let round = 1; round < 4 && r.status === "partial" && r.changes.length; round++) {
    const next = await repairRound(r.plan, floorIds, values, { ...options, exclude: done }, round);
    if (next.status === "blocked" || !next.changes?.length) break;
    if (!betterThan(next, r) && next.status !== "fixed") break;
    changes = [...changes, ...next.changes];
    for (const c of next.changes.filter(structural)) for (const u of c.items || []) done.add(u);
    evaluated += next.evaluated;
    r = next;
  }
  r = r === first ? r : { ...r, before: first.before, changes, evaluated };
  return withoutDeadParts(r, floorIds, values);
}

const spreadOf = (rows, carriers) =>
  Math.max(0, ...carriers.map((c) => {
    const e = rows.filter((r) => r.carrierId === c.id && r.eirpDbm != null).map((r) => r.eirpDbm);
    return e.length ? Math.max(...e) - Math.min(...e) : 0;
  }));

// outputs a repair left open: they are closed with a 50 Ω load
const PASSIVE = ["splitter", "coupler", "combiner"];
const openOutputs = (plan, id) =>
  componentPorts(plan, id).filter((p) => p.direction === "out" && p.enabled !== false && !p.cableIds?.length);
/** Open outputs a change left behind, as 50 Ω termination changes. */
export function terminations(before, after, floorIds, level) {
  const scope = new Set(floorIds);
  const was = new Map(before.sources.map((s) => [s.id, s]));
  const list = [];
  for (const s of after.sources) {
    if (s.kind !== "das" || !PASSIVE.includes(s.dasType) || !scope.has(s.floorId) || s.terminateUnusedOutputs) continue;
    const old = was.get(s.id);
    const same = old && old.dasType === s.dasType && old.partId === s.partId;
    const openBefore = new Set(same ? openOutputs(before, s.id).map((p) => p.id) : []);
    const fresh = openOutputs(after, s.id).filter((p) => !openBefore.has(p.id));
    if (!fresh.length) continue;
    list.push({
      key: `term:${s.id}`, kind: "terminate", level, cost: 0,
      text: `Terminate ${s.name || s.id} ${fresh.map((p) => p.name || p.id).join(", ")} with a 50 Ω load (output left unused)`,
      patches: [{ target: "source", id: s.id, set: { terminateUnusedOutputs: true } }],
    });
  }
  return list;
}

// the answer: every change tagged with its level, open outputs terminated
function finish(original, r, level, levels, floorIds, values) {
  const done = { ...r, level, levels, levelName: LEVEL_NAMES[level] };
  if (!r.plan || !r.changes?.length || r.status === "blocked") return done;
  const changes = mergeValueChanges(withCableWork(original, r.changes.map((c) => ({ ...c, level: c.level ?? (level === 1 ? 1 : levelOf(c.kind)) }))));
  const ends = terminations(original, r.plan, floorIds, level);
  if (!ends.length) return { ...done, changes };
  const plan = applyRepair(r.plan, ends);
  return { ...done, plan, changes: [...changes, ...ends], network: networkOf(plan, floorIds, values, r.carriers) };
}

// the part or cable a change is about, without the round prefixes of its key
const itemOf = (c) => String(c.key).replace(/^(\d+:)+/, "").replace(/^end:/, "").split(":").slice(0, 2).join(":");
const VALUE_KINDS = new Set(["coupler", "splitter", "combiner", "cable"]);

// a part's value tuned twice (e.g. 10 dB → 5 dB, later 5 dB → 7 dB) is one change: 10 dB → 7 dB
function mergeValueChanges(changes) {
  const out = [];
  for (const c of changes) {
    const prev = [...out].reverse().find((x) => itemOf(x) === itemOf(c));
    const split = (t) => { const i = t.indexOf(" → "); return i < 0 ? null : [t.slice(0, i), t.slice(i + 3)]; };
    if (prev && VALUE_KINDS.has(c.kind) && (VALUE_KINDS.has(prev.kind) || prev.kind === "toCoupler" || prev.kind === "toSplitter") && split(prev.text) && split(c.text)) {
      const [from, rest] = split(prev.text);
      const note = (rest.match(/ \(tap to [^)]*\)/) || [""])[0];
      const work = (rest.match(/; work: .*$/) || [""])[0];
      const to = split(c.text)[1].replace(/; work: .*$/, "");
      Object.assign(prev, { text: `${from} → ${to}${note && !to.includes("(tap") ? note : ""}${work}`, patches: [...prev.patches, ...c.patches], cost: (prev.cost || 0) + (c.cost || 0) });
      continue;
    }
    out.push({ ...c, patches: [...(c.patches || [])] });
  }
  return out;
}

// a cable type change lists the length replaced; a cable just laid by an
// earlier change is laid in the new type at once (one change, not two)
function withCableWork(plan, changes) {
  const out = [];
  const laidBy = new Map();
  let current = plan;
  for (const c of changes) {
    const typed = c.kind === "cable" && c.patches?.length === 1 && c.patches[0].target === "cable" && c.patches[0].set?.cableId;
    if (typed) {
      const id = c.patches[0].id;
      const name = cableName(current, c.patches[0].set.cableId);
      const earlier = laidBy.get(id);
      if (earlier) {
        earlier.patches = [...earlier.patches, ...c.patches];
        earlier.text = `${earlier.text} (laid as ${name})`;
        current = applyRepair(current, [c]);
        continue;
      }
      const cable = cellularOf(current).cables.find((x) => x.id === id);
      const next = { ...c, text: cable ? `${c.text}; work: replace ${m1(cableLengthM(current, cable))} of cable` : c.text };
      out.push(next);
      current = applyRepair(current, [c]);
      continue;
    }
    const next = { ...c, patches: [...c.patches] };
    for (const p of c.patches) if ((p.target === "cable" && p.set && ("from" in p.set || "to" in p.set)) || p.target === "add-cable") laidBy.set(p.id ?? p.item.id, next);
    out.push(next);
    current = applyRepair(current, [c]);
  }
  return out;
}

// parts the changes left feeding nothing are taken out too (the antennas' power does not change)
function withoutDeadParts(r, floorIds, values) {
  if (!r.plan || !r.changes?.length) return r;
  let plan = r.plan;
  const extra = [];
  for (let guard = 0; guard < 20; guard++) {
    const dead = topologyChanges(plan, floorIds).filter((c) => c.key.startsWith("dead:"));
    if (!dead.length) break;
    const next = applyRepair(plan, dead);
    extra.push(...dead.map((c) => ({ ...c, key: `end:${c.key}`, text: `${c.text}${removedWork(plan, c)}` })));
    plan = next;
  }
  if (!extra.length) return r;
  const same = eirpRows(plan, { carriers: r.carriers });
  const was = new Map(eirpRows(r.plan, { carriers: r.carriers }).rows.map((x) => [x.key, x.eirpDbm]));
  if (same.errors.length || same.rows.some((x) => Math.abs(x.eirpDbm - was.get(x.key)) > 1e-6)) return r;
  return { ...r, plan, changes: [...r.changes, ...extra], network: networkOf(plan, floorIds, values, r.carriers), uplink: uplinkCheck(plan, floorIds, values, r.carriers) };
}

const m1 = (x) => `${Math.round(x * 10) / 10} m`;
const cableName = (plan, type) => dasCatalogue(plan).cables[type]?.name || type;
const removedWork = (plan, change) => {
  const cables = cellularOf(plan).cables;
  const gone = change.patches.filter((p) => p.target === "remove-cable").map((p) => cables.find((c) => c.id === p.id)).filter(Boolean);
  return gone.length ? `; work: remove ${gone.map((c) => `${m1(cableLengthM(plan, c))} ${cableName(plan, c.cableId)} cable`).join(", ")}` : "";
};

// what a change touches: its part or cable, and the ports and feeds it uses
const itemsOf = (c) => new Set([String(c.key).split(":").slice(0, 2).join(":"), ...(c.uses || [])]);

// more than this share of the antennas in scope with no signal: a design is needed, not a repair
export const REDESIGN_SHARE = 0.5;

// the most changes one repair search may make
export const MAX_REPAIR_CHANGES = 16;

// a cable a repair lays may pass at most this many walls away from a door (each is drilled: more work)
export const MAX_WALLS = 2;
const WALL_COST = 3;

// at most this many bends in a cable a repair lays
export const MAX_BENDS = 6;
/** The fixed rules of a repair, written into its record. */
export const REPAIR_ASSUMPTIONS = { localExtraM: LOCAL_EXTRA_M, localConnectM: LOCAL_CONNECT_M, maxBends: MAX_BENDS, crossFloorCables: "never laid by a repair", walls: `through doors; at most ${MAX_WALLS} drilled walls per cable, each listed`, join: "barrel connector, 3 connectors in the joined run" };

/**
 * The change with every cable it lays given the installer's route on its floor
 * (along the corridor, through doors: installerRoute in cableTidy.js), so its
 * length and loss are those of a cable that can be run. change.routes holds
 * what was found per cable. A join (a part taken out) keeps the cables' own route.
 */
export function routeChange(plan, change) {
  if (change.kind === "remove") return change;
  const was = new Map(cellularOf(plan).cables.map((c) => [c.id, c]));
  const routes = {};
  const patches = change.patches.map((p) => {
    const laid = p.target === "add-cable" ? p.item : p.target === "cable" && p.set && ("from" in p.set || "to" in p.set) ? { ...was.get(p.id), ...p.set } : null;
    if (!laid) return p;
    const r = installerRoute(plan, laid.from, laid.to);
    if (!r) return p;
    routes[laid.id] = r;
    return p.target === "add-cable"
      ? { ...p, item: { ...p.item, points: r.points, routeMode: "orthogonal" } }
      : { ...p, set: { ...p.set, points: r.points, routeMode: "orthogonal", specifiedLengthM: undefined } };
  });
  return { ...change, patches, routes };
}

/**
 * The physical work of a topology change, and whether it can be built locally:
 * { ok, why, text }. A cable laid or re-run must stay on one floor, follow a
 * route that passes walls only at doors, stays inside the rooms and has at most
 * MAX_BENDS bends; be no longer than the one it replaces plus LOCAL_EXTRA_M (a new
 * antenna cable: LOCAL_CONNECT_M) and no longer than the longest run asked (values.maxRunM).
 */
export function changeWork(plan, changed, change, values = {}) {
  const was = new Map(cellularOf(plan).cables.map((c) => [c.id, c]));
  const now = new Map(cellularOf(changed).cables.map((c) => [c.id, c]));
  const byId = new Map(changed.sources.map((s) => [s.id, s]));
  const name = (id) => byId.get(id)?.name || plan.sources.find((s) => s.id === id)?.name || id;
  const laid = [];
  for (const p of change.patches) {
    if (p.target === "add-cable") laid.push({ cable: now.get(p.item.id), old: null });
    else if (p.target === "cable" && p.set && ("from" in p.set || "to" in p.set)) laid.push({ cable: now.get(p.id), old: was.get(p.id) });
  }
  const removed = change.patches.filter((p) => p.target === "remove-cable").map((p) => was.get(p.id)).filter(Boolean);
  if (!laid.length && !removed.length) return { ok: true, text: "" };
  const maxRun = Number(values.maxRunM) > 0 ? Number(values.maxRunM) : null;
  const parts = [];
  const notes = [];
  let walls = 0;
  let oldM = removed.reduce((n, c) => n + cableLengthM(plan, c), 0);
  let newM = 0;
  for (const { cable, old } of laid) {
    if (!cable) return { ok: false, why: "cable missing" };
    if (byId.get(cable.from)?.floorId !== byId.get(cable.to)?.floorId) return { ok: false, why: "crosses floors" };
    const len = cableLengthM(changed, cable);
    if (maxRun && len > maxRun + 1e-6) return { ok: false, why: `longer than ${maxRun} m` };
    newM += len;
    if (old) oldM += cableLengthM(plan, old);
    const port = (id, p) => (p ? `${name(id)} ${p}` : name(id));
    if (change.kind === "remove") {
      // the two cables stay where they are, joined where the part was
      const pieces = [old, ...removed].filter(Boolean).map((c) => m1(cableLengthM(plan, c)));
      parts.push(`join the ${pieces.join(" and ")} cables with a barrel connector where ${name(old?.to)} was: one ${m1(len)} ${cableName(changed, cable.cableId)} run to ${port(cable.to, cable.toPort)}, no cable laid`);
      continue;
    }
    const r = change.routes?.[cable.id];
    if (r) {
      if (r.outside) return { ok: false, why: "route leaves the building" };
      if (r.walls > MAX_WALLS) return { ok: false, why: "route goes through too many walls" };
      if (r.bends > MAX_BENDS) return { ok: false, why: "too many bends" };
      if (r.walls) {
        walls += r.walls;
        notes.push(r.doorsKnown ? `core-drill ${r.walls} wall${r.walls === 1 ? "" : "s"} (no door on the route)` : `route crosses ${r.walls} wall line${r.walls === 1 ? "" : "s"} (no doors drawn): confirm on site`);
      }
    }
    parts.push(`lay ${m1(len)} ${cableName(changed, cable.cableId)} from ${port(cable.from, cable.port)} to ${port(cable.to, cable.toPort)}${r ? ` (${r.bends} bend${r.bends === 1 ? "" : "s"}, along the corridor/through doors)` : ""}`);
    if (old) parts.push(`remove the old ${m1(cableLengthM(plan, old))} cable from ${name(old.from)}`);
  }
  if (change.kind !== "remove") for (const c of removed) parts.push(`remove ${m1(cableLengthM(plan, c))} cable ${name(c.from)} → ${name(c.to)}`);
  if (change.kind !== "remove" && (change.kind === "connect" ? newM > LOCAL_CONNECT_M + 1e-6 : newM > oldM + LOCAL_EXTRA_M + 1e-6)) return { ok: false, why: "not local" };
  return { ok: true, text: `; work: ${parts.join(", ")}${notes.length ? `; ${notes.join("; ")}` : ""}`, newM, oldM, walls };
}

/**
 * Every change a repair of this level may make on the floors in scope, each
 * routed and checked as buildable: Fix EIRP's part swaps (level 1) and the local
 * changes up to maxLevel. Returns { network, offered, candidates, limits }
 * (offered: the changes; candidates: the same as edits of the RF contract).
 */
export function repairOptions(plan, floorIds, values, { maxLevel = 3, carriers = sentCarriers(plan), rows = eirpRows(plan, { carriers }).rows, exclude = new Set() } = {}) {
  const scope = new Set(floorIds);
  const max = values.maxEirpDbm ?? NO_MAX;
  const target = { min: values.minEirpDbm, max };
  const limits = Object.fromEntries(carriers.map((c) => [c.id, target]));
  const policy = cellularOf(plan).optimizationParts;
  const bands = carriers.map((c) => ({ ...c, freqMHz: Number(c.freqMHz) }));
  const inScope = rows.filter((r) => scope.has(r.floorId));
  // only the paths to antennas out of range are worth changing (all of them when a balance is asked)
  const out = inScope.filter((r) => r.eirpDbm < target.min - TOL || r.eirpDbm > max + TOL);
  const floorRows = values.balanceDb != null || !out.length ? inScope : out;
  const cables = cellularOf(plan).cables;
  // those antennas and every part upstream of them
  const feeders = new Map();
  for (const c of cables) feeders.set(c.to, [...(feeders.get(c.to) || []), c.from]);
  const relevant = new Set(floorRows.map((r) => r.antennaId));
  const stack = [...relevant];
  while (stack.length) for (const f of feeders.get(stack.pop()) || []) if (!relevant.has(f)) relevant.add(f), stack.push(f);
  // structural changes to parts already re-shaped are not offered again
  const skip = (c) => [...itemsOf(c)].some((u) => exclude.has(u));

  // the part swaps of Fix EIRP on every path of this floor, then the topology changes
  const swaps = floorRows.length
    ? eirpCandidates(plan, {
        outKeys: floorRows, limits, target, floorIds, policy, bands,
        allow: { ports: true, coupler: true, splitter: true, combiner: true, cable: true, attenuator: values.maxEirpDbm != null },
      })
    : { network: rfSignalContract(plan).input, offered: [], candidates: [] };
  const network = swaps.network;
  const offered = [];
  const candidates = [];
  swaps.offered.forEach((o, i) => {
    offered.push({ ...o, level: 1 });
    candidates.push({ ...swaps.candidates[i], uses: [], kind: o.kind });
  });
  // the local changes of this level only, each kept on one floor and near
  const byId = new Map(plan.sources.map((x) => [x.id, x]));
  const cableById = new Map(cables.map((c) => [c.id, c]));
  const maxRun = Number(values.maxRunM) > 0 ? Number(values.maxRunM) : Infinity;
  // a cable can be no shorter than the straight-line (plan view, along x then z) distance
  const tooFar = (t) => t.patches.some((p) => {
    const old = p.target === "cable" && p.set?.from ? cableById.get(p.id) : null;
    const laid = p.target === "add-cable" ? p.item : old ? { ...old, ...p.set } : null;
    if (!laid || t.kind === "remove") return false;
    const a = byId.get(laid.from), b = byId.get(laid.to);
    if (!a || !b) return false;
    const d = Math.abs(a.x - b.x) + Math.abs(a.z - b.z);
    return d > maxRun || d > (old ? cableLengthM(plan, old) + LOCAL_EXTRA_M : LOCAL_CONNECT_M) + 1e-6;
  });
  const mismatches = (ready) => (ready.warnings || []).filter((w) => /Connectors differ|connector/i.test(w)).length;
  const baseMismatches = mismatches(rfReadiness(plan));
  for (const t of topologyChanges(plan, floorIds, { policy, bands })) {
    if (levelOf(t.kind) > maxLevel || (t.on && !relevant.has(t.on)) || skip(t) || tooFar(t)) continue;
    const routed = routeChange(plan, t);
    const changed = applyRepair(plan, [routed]);
    const ready = rfReadiness(changed);
    // never a new connector mismatch (e.g. 4.3-10 to N) or other compatibility warning
    if (!ready.ready || mismatches(ready) > baseMismatches) continue;
    const work = changeWork(plan, changed, routed, values);
    if (!work.ok) continue;
    const change = contractChange(network, rfSignalContract(changed).input);
    if (!change) continue;
    // a wall drilled is more work: a route through doors wins when both pass
    const v = { ...routed, text: t.text + work.text, level: levelOf(t.kind), cost: t.cost + WALL_COST * (work.walls || 0) };
    offered.push(v);
    candidates.push({ key: v.key, text: v.text, cost: v.cost, uses: v.uses, ...change });
  }
  return { network, offered, candidates, limits };
}

async function repairRound(plan, floorIds, values, { onProgress, maxChanges = 8, beamWidth = 8, maxLevel = 3, exclude } = {}, round = 0) {
  const scope = new Set(floorIds);
  const floorId = floorIds.length === 1 ? floorIds[0] : null;
  const carriers = sentCarriers(plan);
  const head = { floorId, floorIds, values, carriers };
  if (!carriers.length) return { ...head, status: "blocked", problems: ["No band is sent: add a radio unit and band in the BTS settings."] };
  const ready = rfReadiness(plan);
  if (!ready.ready) return { ...head, status: "blocked", problems: ready.problems };
  const now = eirpRows(plan, { carriers });
  if (now.errors.length) return { ...head, status: "blocked", problems: now.errors };
  const { network, offered, candidates, limits } = repairOptions(plan, floorIds, values, { maxLevel, carriers, rows: now.rows, exclude });
  // more floors with antennas out of range: a few more changes may be needed (never more than MAX_REPAIR_CHANGES)
  const short = new Set(now.rows.filter((r) => scope.has(r.floorId) && (r.eirpDbm < values.minEirpDbm - TOL || r.eirpDbm > (values.maxEirpDbm ?? NO_MAX) + TOL)).map((r) => r.floorId));
  const allowed = Math.min(MAX_REPAIR_CHANGES, maxChanges + 2 * Math.max(0, short.size - 1));
  const sectors = cellularOf(plan).sectors || [];
  const antennas = cellularAntennas(plan).map((a) => ({ id: a.id, inScope: scope.has(a.floorId), sectorId: a.sectorId || sectors[0]?.id || null }));
  const result = await runRfJob(
    // more floors: more changes may be needed
    { op: "dasRepair", network, carrierIds: carriers.map((c) => c.id), antennas, limits, balanceDb: values.balanceDb ?? null, candidates, maxChanges: allowed, beamWidth },
    onProgress,
  );
  if (result.error) return { ...head, status: "blocked", problems: [result.error] };
  if (result.status === "blocked") return { ...head, status: "blocked", problems: result.problems };
  const byId = new Map(plan.sources.map((s) => [s.id, s]));
  const label = (rows) =>
    rows.map((r) => ({ ...r, name: byId.get(r.antennaId)?.name || r.antennaId, band: carrierLabel(carriers.find((c) => c.id === r.carrierId) || {}) }))
      .filter((r) => scope.has(byId.get(r.antennaId)?.floorId));
  // the engine must give the plan's own values, before and after
  const mismatch = (mine, engine) => {
    const e = new Map(engine.map((r) => [r.key, r]));
    return mine.find((r) => r.eirpDbm != null && !(Math.abs((e.get(r.key)?.eirpDbm ?? NaN) - r.eirpDbm) <= 1e-6));
  };
  if (mismatch(now.rows, result.before)) return { ...head, status: "blocked", problems: ["The RF engine cannot reproduce this floor's antenna powers. Fix the cable connections first."] };
  const changes = result.changes.map((i) => ({ ...offered[i], items: [...itemsOf(offered[i])], key: `${round}:${offered[i].key}` }));
  const fixed = changes.length ? applyRepair(plan, changes) : plan;
  const confirm = eirpRows(fixed, { carriers });
  const off = confirm.errors[0] || mismatch(confirm.rows, result.after);
  if (off) return { ...head, status: "blocked", problems: [`The repaired network could not be confirmed${typeof off === "string" ? `: ${off}` : ` (${off.name})`}.`] };
  const after = confirm.rows.filter((r) => scope.has(r.floorId));
  const spread = spreadOf(after, carriers);
  const unmet = result.unmet.map((u) => ({ ...u, ...label(after).find((r) => r.key === u.key) }));
  const balanced = values.balanceDb == null || spread <= values.balanceDb + 0.05;
  return {
    ...head,
    status: result.status === "in-range" ? "in-range" : unmet.length || !balanced ? "partial" : "fixed",
    problems: [], changes, before: label(now.rows), after: label(after), unmet, spreadDb: spread,
    plan: fixed, network: networkOf(fixed, floorIds, values, carriers), uplink: uplinkCheck(fixed, floorIds, values, carriers), evaluated: result.evaluated,
    offered: offered.length, engine: result.engine,
  };
}
