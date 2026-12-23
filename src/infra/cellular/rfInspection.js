// RF signal inspection on the Design Plan: which signals a filter selects
// (all, one operator, one carrier, one BTS or one radio unit), which cables and
// components they pass through, and the per-signal rows the inspector shows.
// Pure functions over the evaluated network (rfSignals.js rfSignalFlow); the
// numbers are the engine's, nothing is recalculated here.

import { cellularOf } from "./model.js";
import { describe, rfNames, signalLabel } from "./rfSignals.js";
import { componentPorts } from "./physicalPorts.js";
import { physicalComponentId } from "./physicalShafts.js";

const finite = (v) => typeof v === "number" && Number.isFinite(v);
export const RF_FILTER_ALL = "all";

/** The filter choices present in the network: [{ value, label, group }]. */
export function rfFilterOptions(plan, flow) {
  const names = rfNames(plan);
  const carriers = cellularOf(plan).carriers;
  const seen = new Map();
  const add = (value, label, group) => !seen.has(value) && seen.set(value, { value, label, group });
  const signals = [...(flow?.signals || [])].sort((a, b) => (a.signalId < b.signalId ? -1 : 1));
  for (const s of signals) if (s.operator) add(`operator:${s.operator}`, s.operator, "Operator");
  for (const s of signals) {
    const c = carriers.find((x) => x.id === s.carrierId);
    add(`carrier:${s.carrierId}`, c ? names.get(c.id) : [s.operator, s.technology, s.dlFreqMHz && `${s.dlFreqMHz} MHz`, "(documented)"].filter(Boolean).join(" · "), "Carrier");
  }
  for (const s of signals) add(`bts:${s.btsId}`, names.get(s.btsId) || "BTS", "BTS");
  for (const s of signals) if (s.radioUnitId) add(`ru:${s.radioUnitId}`, `${names.get(s.btsId) || "BTS"} / ${names.get(s.radioUnitId) || "radio unit"}`, "Radio unit");
  return [...seen.values()];
}

/** A predicate over engine signals for one filter value. */
export function signalFilter(filter) {
  if (!filter || filter === RF_FILTER_ALL) return () => true;
  const at = filter.indexOf(":");
  const kind = filter.slice(0, at);
  const id = filter.slice(at + 1);
  if (kind === "operator") return (s) => s.operator === id;
  if (kind === "carrier") return (s) => s.carrierId === id;
  if (kind === "bts") return (s) => s.btsId === id;
  if (kind === "ru") return (s) => s.radioUnitId === id;
  return () => false;
}

/** The signals, cables and components a filter selects: { signalIds, cableIds, componentIds }. */
export function rfHighlight(flow, filter) {
  const match = signalFilter(filter);
  const signalIds = new Set((flow?.signals || []).filter(match).map((s) => s.signalId));
  const cableIds = new Set();
  const componentIds = new Set();
  for (const s of flow?.signals || []) if (signalIds.has(s.signalId)) componentIds.add(s.btsId);
  for (const [id, cable] of Object.entries(flow?.cables || {}))
    if (Object.keys(cable.signals || {}).some((sid) => signalIds.has(sid))) cableIds.add(id);
  for (const port of Object.values(flow?.ports || {}))
    if (port.signals.some((x) => signalIds.has(x.signalId))) componentIds.add(physicalComponentId(port.componentId));
  for (const [id, antenna] of Object.entries(flow?.antennas || {}))
    if (Object.values(antenna.ports || {}).some((list) => list.some((e) => signalIds.has(e.signalId)))) componentIds.add(id);
  return { signalIds, cableIds, componentIds };
}

export function feederTrace(flow, seedCableIds) {
  const seeds = new Set(seedCableIds.filter((id) => Object.keys(flow?.cables?.[id]?.signals || {}).length));
  if (!seeds.size) return null;
  const wireIds = new Set(seeds);
  for (const antenna of Object.values(flow.antennas)) {
    for (const rows of Object.values(antenna.ports)) for (const row of rows) {
      const ids = (row.chain || []).filter((step) => step.kind === "cable").map((step) => step.cableId);
      if (ids.some((id) => seeds.has(id))) for (const id of ids) wireIds.add(id);
    }
  }
  const nodeIds = new Set();
  for (const id of wireIds) {
    const cable = flow.cables[id];
    if (cable) {
      nodeIds.add(physicalComponentId(cable.from.componentId));
      nodeIds.add(physicalComponentId(cable.to.componentId));
    }
  }
  return { nodeIds, wireIds };
}

const shortCarrier = (plan, signal) => {
  const c = cellularOf(plan).carriers.find((x) => x.id === signal?.carrierId);
  const f = finite(Number(c?.freqMHz)) ? Number(c.freqMHz) : signal?.dlFreqMHz;
  return [c?.operator || signal?.operator, finite(f) ? `${Math.round(f)}` : null].filter(Boolean).join(" ") || "carrier";
};

/** Per-signal rows of one cable: [{ signalId, label, short, status, inputDbm, outputDbm, lossDb }]. */
export function cableSignalRows(plan, flow, cableId, filter) {
  const match = signalFilter(filter);
  const bySignal = new Map((flow?.signals || []).map((s) => [s.signalId, s]));
  return Object.entries(flow?.cables?.[cableId]?.signals || {})
    .map(([sid, r]) => ({ s: bySignal.get(sid), sid, r }))
    .filter(({ s }) => s && match(s))
    .sort((a, b) => (a.sid < b.sid ? -1 : 1))
    .map(({ s, sid, r }) => ({ signalId: sid, label: signalLabel(plan, s), short: shortCarrier(plan, s), status: s.status,
      freqMHz: r.freqMHz, inputDbm: r.inputDbm, outputDbm: r.outputDbm, lossDb: r.totalDb }));
}

/** The compact per-carrier power label drawn on a cable: "Airtel 1842 37.0 · VI 2140 36.9". */
export function cableLabelText(rows, max = 2) {
  const parts = rows.slice(0, max).map((r) => `${r.short} ${finite(r.outputDbm) ? r.outputDbm.toFixed(1) : "n/e"}`);
  return rows.length > max ? `${parts.join(" · ")} +${rows.length - max}` : parts.join(" · ");
}

/**
 * What the inspector shows for one component:
 *   { kind: "antenna", ports: [{ portId, rows: [{ label, inputDbm, gainDbi, eirpDbm, pathLossDb, evaluated }] }], state }
 *   { kind: "component", ports: [{ portId, direction, compositeDbm, rows: [{ label, powerDbm, status }] }],
 *     compositeInDbm, compositeOutDbm, blocked: [{ label, reason }], warnings }
 */
export function componentSignalRows(plan, flow, componentId, filter) {
  const match = signalFilter(filter);
  const bySignal = new Map((flow?.signals || []).map((s) => [s.signalId, s]));
  const names = rfNames(plan);
  const antenna = flow?.antennas?.[componentId];
  if (antenna) {
    return {
      kind: "antenna",
      state: antenna.state,
      ports: Object.entries(antenna.ports || {}).sort(([a], [b]) => (a < b ? -1 : 1)).map(([portId, list]) => ({
        portId,
        rows: list.filter((e) => match(bySignal.get(e.signalId) || e)).map((e) => ({
          signalId: e.signalId, label: signalLabel(plan, bySignal.get(e.signalId) || e), inputDbm: e.inputDbm, gainDbi: e.gainDbi,
          eirpDbm: e.eirpDbm, pathLossDb: e.pathLossDb, evaluated: e.evaluated })),
      })),
    };
  }
  const result = flow?.components?.[componentId];
  const physicalPorts = new Map(componentPorts(plan, componentId).map((port) => [port.id, port]));
  const ports = Object.values(flow?.ports || {})
    .filter((p) => physicalComponentId(p.componentId) === componentId)
    .sort((a, b) => (a.portId < b.portId ? -1 : 1))
    .map((p) => ({
      portId: p.portId,
      name: names.get(p.portId) || physicalPorts.get(p.portId)?.name || p.portId,
      direction: p.direction,
      compositeDbm: p.compositeDbm,
      rows: p.signals.filter((x) => bySignal.get(x.signalId) && match(bySignal.get(x.signalId))).map((x) => ({
        signalId: x.signalId, label: signalLabel(plan, bySignal.get(x.signalId)), powerDbm: x.powerDbm, status: bySignal.get(x.signalId).status })),
    }));
  return {
    kind: "component",
    ports,
    compositeInDbm: result?.compositeInDbm ?? null,
    compositeOutDbm: result?.compositeOutDbm ?? null,
    blocked: [...(result?.blocked || []), ...(result?.inactive || [])]
      .filter((b) => bySignal.get(b.signalId) && match(bySignal.get(b.signalId)))
      .map((b) => ({ signalId: b.signalId, label: signalLabel(plan, bySignal.get(b.signalId)), reason: describe(plan, b.reason), code: b.code })),
    warnings: (result?.ratingWarnings || []).map((w) => describe(plan, w)),
  };
}
