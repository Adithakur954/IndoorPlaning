// Port-aware RF signal propagation over a directed port graph. Pure function
// over the canonical contract (contracts/rf-signal-flow/README.md); no plan,
// catalogue or UI knowledge. worker/cellular_worker/signal_flow.py is the same
// algorithm in Python and both are checked against the shared golden fixtures
// in contracts/rf-signal-flow/fixtures.
//
// Input (all equipment behaviour already resolved into loss matrices by
// src/infra/cellular/rfSignals.js):
//   { contract: "rf-signal-flow", version: 1,
//     carriers:   [{ id, operator, technology, band, dlFreqMHz, ulFreqMHz, bandwidthMHz, predictionSupported }],
//     sources:    [{ signalId, carrierId, sectorId, branch, btsId, radioUnitId, portId, origin,
//                    configuredPowerDbm, allocatedPowerDbm, status: "ok" | "unevaluated" | "inactive" | "invalid",
//                    reasons: [text], sameCellCombining?: "incoherent" }],
//     components: [{ id, type: "bts" | "splitter" | "coupler" | "combiner" | "inline" | "riser" | "antenna",
//                    maxPowerW, ports: [{ id, direction, enabled, fromMHz, toMHz, maxPowerW }],
//                    transfer: { kind: "matrix", multiInput, fromMHz, toMHz, provenance,
//                                paths: [{ input, output, loss: dB | [{ freqMHz, loss }], fromMHz, toMHz, basis }] }
//                             | { kind: "unsupported", reason },
//                    gainDbi?: { [carrierId]: dBi | null } }],
//     cables:     [{ id, from: { componentId, portId }, to: { componentId, portId }, lengthM, estimated,
//                    lossDbPer100m: [{ freqMHz, loss }], connectors, connectorLossDb, extraLossDb, maxPowerW }] }
//
// Units: dBm, dB, dBi, MHz, m, W. Powers are never added in dB: composite
// power is the linear (mW) sum of independent signals.

export const RF_ENGINE = Object.freeze({ name: "port-rf-signal-flow", version: "1.0.0", contract: 1 });
/** Cross-engine and fixture tolerance on every power and loss, in dB. */
export const TOLERANCE_DB = 1e-6;

export const dbmToMilliwatts = (dbm) => 10 ** (dbm / 10);
export const milliwattsToDbm = (mw) => 10 * Math.log10(mw);
export const dbmToWatts = (dbm) => 10 ** ((dbm - 30) / 10);
export const wattsToDbm = (watts) => 10 * Math.log10(watts) + 30;

/** Composite power of independent signals: Σ 10^(Pi/10) mW. null when nothing is known. */
export function compositeDbm(powers) {
  let mw = 0;
  let any = false;
  for (const p of powers)
    if (Number.isFinite(p)) {
      mw += dbmToMilliwatts(p);
      any = true;
    }
  return any ? milliwattsToDbm(mw) : null;
}

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const key = (componentId, portId) => `${componentId}|${portId}`;
const isIn = (p) => p.direction === "in" || p.direction === "bidirectional";
const isOut = (p) => p.direction === "out" || p.direction === "bidirectional";
const inRange = (f, lo, hi) => (!finite(lo) || f >= lo) && (!finite(hi) || f <= hi);
const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Loss from a datasheet table, linear in log(frequency). Refuses to
 * extrapolate. Returns { loss } or { error }.
 */
export function tableLoss(table, freqMHz) {
  if (finite(table)) return { loss: table };
  if (!Array.isArray(table) || !table.length) return { error: "no loss data" };
  const rows = [...table].sort((a, b) => a.freqMHz - b.freqMHz);
  const lo = rows[0].freqMHz;
  const hi = rows[rows.length - 1].freqMHz;
  if (!(freqMHz >= lo && freqMHz <= hi)) return { error: `no loss data at ${freqMHz} MHz (table covers ${lo}-${hi} MHz)` };
  for (let i = 0; i < rows.length - 1; i++) {
    const a = rows[i];
    const b = rows[i + 1];
    if (freqMHz >= a.freqMHz && freqMHz <= b.freqMHz) {
      if (b.freqMHz === a.freqMHz) return { loss: a.loss };
      const t = (Math.log(freqMHz) - Math.log(a.freqMHz)) / (Math.log(b.freqMHz) - Math.log(a.freqMHz));
      return { loss: a.loss + t * (b.loss - a.loss) };
    }
  }
  return { loss: rows[rows.length - 1].loss };
}

/** Walk a state's linked steps back to the source: the ordered loss chain. */
export function chainOf(state) {
  const out = [];
  for (let s = state?.step; s; s = s.prev) {
    // eslint-disable-next-line no-unused-vars
    const { prev, ...plain } = s;
    out.push(plain);
  }
  return out.reverse();
}

const STATUS_RANK = { evaluated: 0, inactive: 1, unevaluated: 2, unsupported: 3, invalid: 4 };

/**
 * Propagate every signal through the port graph.
 * options.carrierIds: evaluate only these carriers (single-carrier calculation).
 */
export function evaluateSignalFlow(input, { carrierIds = null } = {}) {
  const issues = [];
  const issue = (level, code, text, extra = {}) => issues.push({ level, code, text, ...extra });
  const want = carrierIds ? new Set(carrierIds) : null;
  const carriers = new Map((input.carriers || []).map((c) => [c.id, c]));

  // ---------- components and ports
  const components = new Map();
  for (const c of input.components || []) {
    const ports = new Map((c.ports || []).map((p) => [p.id, p]));
    components.set(c.id, { ...c, portMap: ports });
  }
  const port = (componentId, portId) => components.get(componentId)?.portMap.get(portId) || null;

  // ---------- cables
  const cablesFrom = new Map(); // "comp|port" -> [cable]
  const succ = new Map(); // component -> Set(component)
  const indeg = new Map([...components.keys()].map((id) => [id, 0]));
  const cables = [];
  for (const cable of [...(input.cables || [])].sort((a, b) => byId(a.id, b.id))) {
    const a = port(cable.from?.componentId, cable.from?.portId);
    const b = port(cable.to?.componentId, cable.to?.portId);
    if (!a || !b || !isOut(a) || !isIn(b) || cable.from.componentId === cable.to.componentId) {
      issue("error", "invalid-cable", `cable ${cable.id}: its endpoints are not an output port and an input port of two components`, { cableId: cable.id });
      continue;
    }
    cables.push(cable);
    const k = key(cable.from.componentId, cable.from.portId);
    (cablesFrom.get(k) || cablesFrom.set(k, []).get(k)).push(cable);
    const next = succ.get(cable.from.componentId) || succ.set(cable.from.componentId, new Set()).get(cable.from.componentId);
    if (!next.has(cable.to.componentId)) {
      next.add(cable.to.componentId);
      indeg.set(cable.to.componentId, indeg.get(cable.to.componentId) + 1);
    }
  }

  // ---------- deterministic topological order (Kahn, ties by id); the rest is a loop
  const order = [];
  const ready = [...indeg].filter(([, n]) => n === 0).map(([id]) => id).sort(byId);
  const remaining = new Map(indeg);
  while (ready.length) {
    const id = ready.shift();
    order.push(id);
    const next = [...(succ.get(id) || [])].sort(byId);
    for (const to of next) {
      remaining.set(to, remaining.get(to) - 1);
      if (remaining.get(to) === 0) {
        // keep the queue sorted so the order never depends on insertion
        const at = ready.findIndex((x) => byId(x, to) > 0);
        if (at < 0) ready.push(to);
        else ready.splice(at, 0, to);
      }
    }
  }
  const ordered = new Set(order);
  const looped = new Set([...components.keys()].filter((id) => !ordered.has(id)));
  if (looped.size)
    issue("error", "loop", `the cables form a directed loop through ${[...looped].sort(byId).join(", ")}: those components are not evaluated`, { componentIds: [...looped].sort(byId) });

  // ---------- results
  const portStates = new Map(); // "comp|port" -> Map(signalId -> state)
  const poisoned = new Map(); // "comp|port" -> Set(signalId): same signal arrived twice
  const signals = new Map();
  const componentResults = {};
  const cableResults = {};
  const antennaResults = {};
  const portResults = {};

  const signalOf = (id) => signals.get(id);
  // the worst state wins; a disabled branch ("inactive") is resolved at the end,
  // because the same signal may still reach antennas through other branches
  const escalate = (sig, status, reason, extra = {}) => {
    if (!sig) return;
    if (status !== "inactive" && STATUS_RANK[status] > STATUS_RANK[sig.status]) sig.status = status;
    if (reason && !sig.reasons.includes(reason)) sig.reasons.push(reason);
    if (extra.block) sig.blocked.push(extra.block);
  };
  const compResult = (id) =>
    (componentResults[id] ||= { componentId: id, type: components.get(id)?.type, transfers: [], blocked: [], inactive: [], compositeInDbm: null, compositeOutDbm: null, ratingWarnings: [] });

  const deliver = (componentId, portId, state) => {
    const k = key(componentId, portId);
    if (poisoned.get(k)?.has(state.signalId)) return;
    const map = portStates.get(k) || portStates.set(k, new Map()).get(k);
    if (map.has(state.signalId)) {
      // the same signal through two paths: coherent recombination needs phase data
      map.delete(state.signalId);
      (poisoned.get(k) || poisoned.set(k, new Set()).get(k)).add(state.signalId);
      const reason = `reaches ${componentId} ${portId} through more than one path; coherent recombination of one signal is not calculated`;
      escalate(signalOf(state.signalId), "unsupported", reason, { block: { componentId, portId, code: "coherent-recombination", reason } });
      issue("error", "coherent-recombination", `signal ${state.signalId} ${reason}`, { signalId: state.signalId, carrierId: state.carrierId, componentId });
      return;
    }
    map.set(state.signalId, state);
  };

  const block = (state, componentId, portId, code, reason, level = "error") => {
    const status = code === "inactive" ? "inactive" : code === "out-of-band" || code === "no-loss-data" ? "invalid" : "unsupported";
    escalate(signalOf(state.signalId), status, reason, { block: { componentId, portId, code, reason } });
    const r = compResult(componentId);
    (code === "inactive" ? r.inactive : r.blocked).push({ signalId: state.signalId, portId, code, reason });
    if (code !== "inactive")
      issue(level, code, `signal ${state.signalId} at ${componentId} ${portId}: ${reason}`, { signalId: state.signalId, carrierId: state.carrierId, componentId });
  };

  // ---------- inject the sources. One signal may enter at several ports (a
  // legacy BTS sends the same cell on every output): those copies are one
  // signal, so their reconvergence is detected as coherent recombination.
  const sourceOrder = (a, b) => byId(a.signalId, b.signalId) || byId(a.btsId, b.btsId) || byId(a.portId, b.portId);
  for (const src of [...(input.sources || [])].sort(sourceOrder)) {
    if (want && !want.has(src.carrierId)) continue;
    const carrier = carriers.get(src.carrierId);
    const existing = signals.get(src.signalId);
    if (existing) {
      if (!carrier || !finite(carrier.dlFreqMHz) || carrier.dlFreqMHz <= 0) continue;
      existing.portIds.push(src.portId);
      inject(existing, src, carrier);
      continue;
    }
    const sig = {
      signalId: src.signalId,
      carrierId: src.carrierId,
      operator: carrier?.operator ?? null,
      technology: carrier?.technology ?? null,
      band: carrier?.band ?? null,
      dlFreqMHz: carrier?.dlFreqMHz ?? null,
      ulFreqMHz: carrier?.ulFreqMHz ?? null,
      bandwidthMHz: carrier?.bandwidthMHz ?? null,
      predictionSupported: Boolean(carrier?.predictionSupported),
      sectorId: src.sectorId ?? null,
      branch: src.branch ?? null,
      btsId: src.btsId,
      radioUnitId: src.radioUnitId ?? null,
      portId: src.portId,
      portIds: [src.portId],
      origin: src.origin,
      configuredPowerDbm: finite(src.configuredPowerDbm) ? src.configuredPowerDbm : null,
      allocatedPowerDbm: finite(src.allocatedPowerDbm) ? src.allocatedPowerDbm : null,
      sameCellCombining: src.sameCellCombining ?? null,
      status: src.status === "ok" ? "evaluated" : src.status || "invalid",
      reasons: [...(src.reasons || [])],
      blocked: [],
      antennaPorts: 0,
    };
    signals.set(sig.signalId, sig);
    if (!carrier) {
      escalate(sig, "invalid", `carrier ${src.carrierId} is not defined`);
      continue;
    }
    if (!finite(carrier.dlFreqMHz) || carrier.dlFreqMHz <= 0) {
      escalate(sig, "invalid", "the carrier has no valid downlink frequency");
      continue;
    }
    inject(sig, src, carrier);
  }

  function inject(sig, src, carrier) {
    if (sig.status === "inactive" || sig.status === "invalid") return;
    const p = port(src.btsId, src.portId);
    if (!p || !isOut(p)) {
      escalate(sig, "invalid", `source port ${src.portId} does not exist on ${src.btsId}`);
      return;
    }
    if (!p.enabled) {
      const reason = `source port ${src.portId} is disabled`;
      escalate(sig, "inactive", reason, { block: { componentId: src.btsId, portId: src.portId, code: "inactive", reason } });
      return;
    }
    if (!inRange(carrier.dlFreqMHz, p.fromMHz, p.toMHz)) {
      escalate(sig, "invalid", `${carrier.dlFreqMHz} MHz is outside source port ${src.portId} (${p.fromMHz}-${p.toMHz} MHz)`);
      return;
    }
    const evaluated = sig.status === "evaluated" && finite(sig.allocatedPowerDbm);
    if (!evaluated && sig.status === "evaluated") escalate(sig, "unevaluated", "no allocated output power");
    const power = evaluated ? sig.allocatedPowerDbm : null;
    deliver(src.btsId, src.portId, {
      signalId: sig.signalId,
      carrierId: sig.carrierId,
      freqMHz: carrier.dlFreqMHz,
      powerDbm: power,
      lossDb: 0,
      step: { kind: "source", componentId: src.btsId, radioUnitId: sig.radioUnitId, portId: src.portId, lossDb: 0, powerAfterDbm: power },
    });
  }

  const next = (state, step) => ({
    ...state,
    powerDbm: finite(state.powerDbm) ? state.powerDbm - step.lossDb : null,
    lossDb: state.lossDb + step.lossDb,
    step: { ...step, powerAfterDbm: finite(state.powerDbm) ? state.powerDbm - step.lossDb : null, prev: state.step },
  });

  const recordPort = (componentId, p, states) => {
    const list = [...states.values()].sort((a, b) => byId(a.signalId, b.signalId));
    const composite = compositeDbm(list.map((s) => s.powerDbm));
    portResults[key(componentId, p.id)] = {
      componentId,
      portId: p.id,
      direction: p.direction,
      signals: list.map((s) => ({ signalId: s.signalId, carrierId: s.carrierId, powerDbm: s.powerDbm })),
      compositeDbm: composite,
      incomplete: list.some((s) => !finite(s.powerDbm)),
    };
    if (finite(p.maxPowerW) && p.maxPowerW > 0 && finite(composite) && composite > wattsToDbm(p.maxPowerW) + TOLERANCE_DB) {
      const text = `${componentId} ${p.id}: composite ${composite.toFixed(2)} dBm is above the port rating of ${p.maxPowerW} W`;
      compResult(componentId).ratingWarnings.push(text);
      issue("warning", "power-rating", text, { componentId, portId: p.id });
    }
    return list;
  };

  // ---------- evaluate in topological order
  for (const id of order) {
    const c = components.get(id);
    const ins = [...c.portMap.values()].filter(isIn);
    const outs = [...c.portMap.values()].filter(isOut);
    const fed = ins
      .map((p) => ({ p, states: portStates.get(key(id, p.id)) }))
      .filter((x) => x.states && x.states.size);
    const inLists = fed.map(({ p, states }) => ({ p, list: recordPort(id, p, states) }));
    const r = compResult(id);
    const allIn = inLists.flatMap((x) => x.list);
    r.compositeInDbm = compositeDbm(allIn.map((s) => s.powerDbm));
    if (finite(c.maxPowerW) && c.maxPowerW > 0 && finite(r.compositeInDbm) && r.compositeInDbm > wattsToDbm(c.maxPowerW) + TOLERANCE_DB) {
      const text = `${id}: composite input ${r.compositeInDbm.toFixed(2)} dBm is above the rating of ${c.maxPowerW} W`;
      r.ratingWarnings.push(text);
      issue("warning", "power-rating", text, { componentId: id });
    }

    if (c.type === "antenna") {
      const ports = {};
      for (const { p, list } of inLists) {
        ports[p.id] = list.map((s) => {
          const sig = signalOf(s.signalId);
          if (!p.enabled) {
            block(s, id, p.id, "inactive", `antenna port ${p.id} is disabled`);
            return null;
          }
          if (!inRange(s.freqMHz, p.fromMHz, p.toMHz)) {
            block(s, id, p.id, "out-of-band", `${s.freqMHz} MHz is outside antenna port ${p.id} (${p.fromMHz}-${p.toMHz} MHz)`);
            return null;
          }
          const gain = c.gainDbi?.[s.carrierId];
          const known = finite(gain);
          if (!known) issue("warning", "missing-gain", `${id}: no antenna gain at ${s.freqMHz} MHz: EIRP not calculated`, { componentId: id, carrierId: s.carrierId });
          if (sig) sig.antennaPorts += 1;
          return {
            signalId: s.signalId,
            carrierId: s.carrierId,
            operator: sig?.operator ?? null,
            sectorId: sig?.sectorId ?? null,
            branch: sig?.branch ?? null,
            freqMHz: s.freqMHz,
            btsId: sig?.btsId ?? null,
            radioUnitId: sig?.radioUnitId ?? null,
            sourcePortId: sig?.portId ?? null,
            origin: sig?.origin ?? null,
            sourcePowerDbm: sig?.allocatedPowerDbm ?? null,
            inputDbm: s.powerDbm,
            pathLossDb: s.lossDb,
            gainDbi: known ? gain : null,
            eirpDbm: known && finite(s.powerDbm) ? s.powerDbm + gain : null,
            evaluated: finite(s.powerDbm),
            chain: chainOf(s),
          };
        }).filter(Boolean);
      }
      antennaResults[id] = { componentId: id, ports };
      continue;
    }

    // output states of this component
    const outStates = new Map(outs.map((p) => [p.id, new Map()]));
    if (c.type === "bts") {
      for (const p of outs) {
        const states = portStates.get(key(id, p.id));
        if (states) for (const [sid, s] of states) outStates.get(p.id).set(sid, s);
      }
    } else if (fed.length) {
      const t = c.transfer || { kind: "unsupported", reason: "no transfer data" };
      const activeFed = [];
      for (const { p, list } of inLists) {
        if (!p.enabled) list.forEach((s) => block(s, id, p.id, "inactive", `input port ${p.id} is disabled`));
        else activeFed.push({ p, list });
      }
      if (t.kind !== "matrix") {
        for (const { p, list } of activeFed) list.forEach((s) => block(s, id, p.id, "unsupported-equipment", t.reason || "the equipment has no supported transfer model"));
      } else if (activeFed.length > 1 && !t.multiInput) {
        const reason = `${activeFed.length} inputs carry signals and the equipment has no multi-input transfer data`;
        for (const { p, list } of activeFed) list.forEach((s) => block(s, id, p.id, "unsupported-multi-input", reason));
      } else {
        for (const { p, list } of activeFed) {
          const paths = (t.paths || []).filter((x) => x.input === p.id);
          for (const s of list) {
            if (!inRange(s.freqMHz, p.fromMHz, p.toMHz) || !inRange(s.freqMHz, t.fromMHz, t.toMHz)) {
              const lo = finite(p.fromMHz) ? p.fromMHz : t.fromMHz;
              const hi = finite(p.toMHz) ? p.toMHz : t.toMHz;
              block(s, id, p.id, "out-of-band", `${s.freqMHz} MHz is outside the passband (${lo}-${hi} MHz)`);
              continue;
            }
            if (!paths.length) {
              block(s, id, p.id, "no-transfer-path", `no transfer data from port ${p.id}`);
              continue;
            }
            const usable = paths.filter((x) => inRange(s.freqMHz, x.fromMHz, x.toMHz));
            if (!usable.length) {
              block(s, id, p.id, "out-of-band", `${s.freqMHz} MHz is outside every passband of port ${p.id}`);
              continue;
            }
            for (const path of [...usable].sort((a, b) => byId(a.output, b.output))) {
              const { loss, error } = tableLoss(path.loss, s.freqMHz);
              if (error || !(loss >= 0)) {
                block(s, id, p.id, "no-loss-data", `${p.id} → ${path.output}: ${error || "invalid loss"}`);
                continue;
              }
              const out = next(s, { kind: c.type, componentId: id, inputPort: p.id, outputPort: path.output, basis: path.basis || null, lossDb: loss });
              r.transfers.push({ signalId: s.signalId, carrierId: s.carrierId, inputPort: p.id, outputPort: path.output, inputDbm: s.powerDbm, lossDb: loss, outputDbm: out.powerDbm, basis: path.basis || null });
              const bucket = outStates.get(path.output);
              if (!bucket) {
                block(s, id, p.id, "invalid-transfer", `transfer path to unknown port ${path.output}`);
                continue;
              }
              if (bucket.has(s.signalId)) {
                bucket.delete(s.signalId);
                const reason = `reaches ${id} ${path.output} from more than one input; coherent recombination of one signal is not calculated`;
                escalate(signalOf(s.signalId), "unsupported", reason, { block: { componentId: id, portId: path.output, code: "coherent-recombination", reason } });
                issue("error", "coherent-recombination", `signal ${s.signalId} ${reason}`, { signalId: s.signalId, carrierId: s.carrierId, componentId: id });
                (poisoned.get(key(id, path.output)) || poisoned.set(key(id, path.output), new Set()).get(key(id, path.output))).add(s.signalId);
                continue;
              }
              if (poisoned.get(key(id, path.output))?.has(s.signalId)) continue;
              bucket.set(s.signalId, out);
            }
          }
        }
      }
    }

    // outputs onto their cables
    const outAll = [];
    for (const p of outs) {
      const states = outStates.get(p.id);
      if (!states.size) continue;
      const list = recordPort(id, p, states);
      outAll.push(...list);
      if (!p.enabled && c.type !== "bts") {
        list.forEach((s) => block(s, id, p.id, "inactive", `output port ${p.id} is disabled`));
        continue;
      }
      for (const cable of cablesFrom.get(key(id, p.id)) || []) {
        const res = (cableResults[cable.id] ||= {
          cableId: cable.id,
          from: cable.from,
          to: cable.to,
          lengthM: cable.lengthM,
          estimated: Boolean(cable.estimated),
          signals: {},
          compositeInDbm: null,
          compositeOutDbm: null,
        });
        const outgoing = [];
        for (const s of list) {
          const { loss: per100, error } = tableLoss(cable.lossDbPer100m, s.freqMHz);
          if (error || !(cable.lengthM >= 0)) {
            const reason = `cable ${cable.id}: ${error || "invalid length"}`;
            escalate(signalOf(s.signalId), "invalid", reason, { block: { cableId: cable.id, code: "no-loss-data", reason } });
            issue("error", "no-loss-data", `signal ${s.signalId}: ${reason}`, { signalId: s.signalId, carrierId: s.carrierId, cableId: cable.id });
            continue;
          }
          const cableDb = (per100 * cable.lengthM) / 100;
          const connectorsDb = (Number(cable.connectors) || 0) * (Number(cable.connectorLossDb) || 0);
          const extraDb = Number(cable.extraLossDb) || 0;
          let st = next(s, { kind: "cable", cableId: cable.id, fromComponentId: cable.from.componentId, fromPortId: cable.from.portId, toComponentId: cable.to.componentId, toPortId: cable.to.portId, lengthM: cable.lengthM, freqMHz: s.freqMHz, lossDb: cableDb });
          if (connectorsDb) st = next(st, { kind: "connectors", cableId: cable.id, connectors: Number(cable.connectors) || 0, lossDb: connectorsDb });
          if (extraDb) st = next(st, { kind: "extra", cableId: cable.id, lossDb: extraDb });
          res.signals[s.signalId] = {
            signalId: s.signalId,
            carrierId: s.carrierId,
            freqMHz: s.freqMHz,
            inputDbm: s.powerDbm,
            cableDb,
            connectorsDb,
            extraDb,
            totalDb: cableDb + connectorsDb + extraDb,
            outputDbm: st.powerDbm,
          };
          outgoing.push(st);
        }
        res.compositeInDbm = compositeDbm(Object.values(res.signals).map((x) => x.inputDbm));
        res.compositeOutDbm = compositeDbm(Object.values(res.signals).map((x) => x.outputDbm));
        if (finite(cable.maxPowerW) && cable.maxPowerW > 0 && finite(res.compositeInDbm) && res.compositeInDbm > wattsToDbm(cable.maxPowerW) + TOLERANCE_DB)
          issue("warning", "power-rating", `cable ${cable.id}: composite ${res.compositeInDbm.toFixed(2)} dBm is above its rating of ${cable.maxPowerW} W`, { cableId: cable.id });
        for (const st of outgoing) deliver(cable.to.componentId, cable.to.portId, st);
      }
    }
    r.compositeOutDbm = compositeDbm(outAll.map((s) => s.powerDbm));
  }

  // ---------- signal summary
  const signalList = [...signals.values()].sort((a, b) => byId(a.signalId, b.signalId)).map((s) => {
    if (s.status === "evaluated" && !s.antennaPorts) {
      if (s.blocked.some((b) => b.code === "inactive")) s.status = "inactive";
      else if (!s.blocked.length) s.reasons.push("reaches no antenna");
    }
    return s;
  });
  for (const s of signalList)
    if (s.status === "unevaluated")
      issue("error", "unevaluated-signal", `signal ${s.signalId}: ${s.reasons.join("; ") || "not evaluated"}`, { signalId: s.signalId, carrierId: s.carrierId });
    else if (s.status === "invalid" && !s.blocked.length)
      issue("error", "invalid-signal", `signal ${s.signalId}: ${s.reasons.join("; ")}`, { signalId: s.signalId, carrierId: s.carrierId });

  // antenna states
  const cabledTo = new Set(cables.map((x) => x.to.componentId));
  const blockedAt = new Set([...signals.values()].flatMap((s) => s.blocked.filter((b) => b.code !== "inactive").map((b) => b.componentId)));
  for (const c of components.values()) {
    if (c.type !== "antenna") continue;
    const res = (antennaResults[c.id] ||= { componentId: c.id, ports: {} });
    const entries = Object.values(res.ports).flat();
    const connected = cabledTo.has(c.id);
    const blockedHere = blockedAt.has(c.id);
    res.connected = connected;
    res.state = looped.has(c.id)
      ? "invalid"
      : blockedHere
        ? "unsupported"
        : entries.some((e) => e.evaluated)
          ? "evaluated"
          : entries.length
            ? "fed"
            : connected
              ? "connected"
              : "standalone";
  }

  return {
    engine: RF_ENGINE,
    units: { power: "dBm", loss: "dB", gain: "dBi", frequency: "MHz", length: "m", rating: "W" },
    carrierIds: want ? [...want].sort(byId) : [...carriers.keys()].sort(byId),
    signals: signalList,
    ports: portResults,
    components: componentResults,
    cables: cableResults,
    antennas: antennaResults,
    issues,
  };
}
