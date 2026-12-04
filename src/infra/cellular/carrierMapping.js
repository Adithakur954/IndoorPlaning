// Which logical carriers a radio unit transmits, on which RF output ports, and
// with how much power. Pure functions over the saved BTS part.
//
// Stored on each radio unit (radioUnits.js), next to the equipment record:
//   carrierAssignments: [{
//     id,                 stable ("<unitId>-a<n>", never reused; assignmentSeq)
//     carrierId,          a Network & RF carrier id, or null for a documented-only
//                         carrier (a technology prediction does not support: the
//                         unit's own operator / technology / band / frequency)
//     portIds: [portId],  the unit's RF output ports that carry it
//     sectorId,           optional cell / sector override (else the unit's sector)
//     branch,             optional branch label (MIMO branch, "A", "B", ...)
//     enabled,            false: kept, not transmitted
//     sameCellCombining,  "incoherent": the user states that this cell, sent by
//                         several radio units into one antenna, may be summed
//                         as incoherent power. Absent: refused.
//   }]
//   powerAllocation: { policy: "" | "equal" | "percent" | "explicit",
//                      shares: { "<assignmentId>@<portId>": percent | dBm } }
//
// Power basis (unit.power.basis):
//   "carrier": the value is the power of each carrier at each RF port carrying
//              it (per-branch carrier power, as RU datasheets state it). No
//              allocation needed; "explicit" may lower individual pairs.
//   "port":    the value is the total power of each RF port. A port carrying
//              one carrier gives it all; several carriers on one port need a policy.
//   "total":   the value is the whole radio output. Always needs a policy.
// Every division and sum is done in watts, never in dBm.

import { BANDS, bandInfo } from "./bands.js";
import { dbmToWatts, wattsToDbm } from "./engine/signalFlow.js";
import { PREDICTION_TECHNOLOGIES, normalizeRadioUnit, radioUnitPower } from "./radioUnits.js";

export const ALLOCATION_POLICIES = {
  equal: "Equal split (linear)",
  percent: "Percentage of the available power",
  explicit: "Explicit power per carrier and port (dBm)",
};
export const pairKey = (assignmentId, portId) => `${assignmentId}@${portId}`;

const text = (v) => String(v ?? "").trim();
const lower = (v) => text(v).toLowerCase();
const filled = (v) => v !== "" && v != null && Number.isFinite(Number(v));

export const assignmentsOf = (unit) => (Array.isArray(unit?.carrierAssignments) ? unit.carrierAssignments : []);

const assignmentNumber = (a) => Number(/-a(\d+)$/.exec(a.id)?.[1]) || 0;

/** A new assignment of a carrier (or null: documented-only) on the given ports. */
export function addCarrierAssignment(unit, carrierId, portIds) {
  const full = normalizeRadioUnit(unit);
  const seq = Math.max(Number(unit.assignmentSeq) || 0, 0, ...assignmentsOf(unit).map(assignmentNumber)) + 1;
  const ports = (portIds?.length ? portIds : full.ports.slice(0, 1).map((p) => p.id)).filter((id) => full.ports.some((p) => p.id === id));
  const assignment = { id: `${unit.id}-a${seq}`, carrierId: carrierId ?? null, portIds: ports, enabled: true };
  return { ...unit, carrierAssignments: [...assignmentsOf(unit), assignment], assignmentSeq: seq };
}

export function patchCarrierAssignment(unit, assignmentId, fields) {
  return {
    ...unit,
    carrierAssignments: assignmentsOf(unit).map((a) => {
      if (a.id !== assignmentId) return a;
      const next = { ...a, ...fields, id: a.id };
      for (const k of ["sectorId", "branch", "sameCellCombining"]) if (next[k] === "" || next[k] == null) delete next[k];
      if (next.enabled !== false) next.enabled = true;
      return next;
    }),
  };
}

export function removeCarrierAssignment(unit, assignmentId) {
  const shares = Object.fromEntries(Object.entries(unit.powerAllocation?.shares || {}).filter(([k]) => !k.startsWith(`${assignmentId}@`)));
  return {
    ...unit,
    carrierAssignments: assignmentsOf(unit).filter((a) => a.id !== assignmentId),
    ...(unit.powerAllocation ? { powerAllocation: { ...unit.powerAllocation, shares } } : {}),
  };
}

export function setAllocationPolicy(unit, policy) {
  return { ...unit, powerAllocation: { shares: {}, ...(unit.powerAllocation || {}), policy: ALLOCATION_POLICIES[policy] ? policy : "" } };
}

export function setAllocationShare(unit, assignmentId, portId, value) {
  const shares = { ...(unit.powerAllocation?.shares || {}) };
  if (value === "" || value == null) delete shares[pairKey(assignmentId, portId)];
  else shares[pairKey(assignmentId, portId)] = Number(value);
  return { ...unit, powerAllocation: { policy: "", ...(unit.powerAllocation || {}), shares } };
}

// ---------------------------------------------------------------- carriers

/** The carrier an assignment sends, as the engine sees it, or null. */
export function assignmentCarrier(plan, unit, assignment, carriers) {
  if (assignment.carrierId) {
    const c = carriers.find((x) => x.id === assignment.carrierId);
    return c
      ? { id: c.id, operator: text(c.operator) || null, technology: c.technology, band: c.band || null, dlFreqMHz: Number(c.freqMHz),
          ulFreqMHz: null, bandwidthMHz: Number(c.bandwidthMHz) || null, predictionSupported: PREDICTION_TECHNOLOGIES.includes(c.technology),
          sectorIds: Array.isArray(c.sectorIds) ? c.sectorIds : null, local: false }
      : null;
  }
  // documented-only: the unit's own RF record, never predicted
  const f = Number(unit.freqMHz);
  return {
    id: localCarrierId(unit),
    operator: text(unit.operator) || null,
    technology: text(unit.technology) || null,
    band: text(unit.band) || null,
    dlFreqMHz: Number.isFinite(f) && f > 0 ? f : null,
    ulFreqMHz: filled(unit.ulFreqMHz) ? Number(unit.ulFreqMHz) : null,
    bandwidthMHz: filled(unit.bandwidthMHz) ? Number(unit.bandwidthMHz) : null,
    predictionSupported: false,
    sectorIds: null,
    local: true,
  };
}
export const localCarrierId = (unit) => `local:${unit.id}`;

/**
 * Carriers that match the unit's record: [{ carrierId, score, exact, reasons }].
 * Different operators never match. `suggested` is set only when exactly one
 * carrier matches exactly; otherwise the user chooses.
 */
export function suggestCarriers(unit, carriers) {
  const u = normalizeRadioUnit(unit);
  const rows = [];
  for (const c of carriers) {
    if (lower(u.operator) && lower(c.operator) && lower(u.operator) !== lower(c.operator)) continue;
    const reasons = [];
    let score = 0;
    if (lower(u.operator) && lower(u.operator) === lower(c.operator)) (score += 4), reasons.push("operator");
    if (text(u.technology) && u.technology === c.technology) (score += 2), reasons.push("technology");
    if (text(u.band) && lower(u.band) === lower(c.band)) (score += 2), reasons.push("band");
    if (filled(u.freqMHz) && Math.abs(Number(u.freqMHz) - Number(c.freqMHz)) < 1e-6) (score += 3), reasons.push("frequency");
    if (!score) continue;
    const exact = reasons.includes("operator") && reasons.includes("technology") && (reasons.includes("band") || reasons.includes("frequency"));
    rows.push({ carrierId: c.id, score, exact, reasons });
  }
  rows.sort((a, b) => b.score - a.score || (a.carrierId < b.carrierId ? -1 : 1));
  const exact = rows.filter((r) => r.exact);
  return { candidates: rows, suggested: exact.length === 1 ? exact[0].carrierId : null, ambiguous: exact.length > 1 };
}

/**
 * Problems of one assignment: [{ level: "error" | "warning", field, text }].
 * Errors make that signal invalid (not evaluated); warnings are shown.
 */
export function assignmentIssues(plan, unit, assignment, { carriers, sectors, portRanges = new Map() } = {}) {
  const out = [];
  const add = (level, field, message) => out.push({ level, field, text: message });
  const u = normalizeRadioUnit(unit);
  const carrier = assignmentCarrier(plan, u, assignment, carriers);
  if (assignment.carrierId && !carrier) add("error", "carrierId", "its carrier no longer exists in Network & RF");
  if (!assignment.carrierId) {
    if (!carrier.dlFreqMHz) add("error", "carrierId", "a documented-only carrier needs the radio unit's downlink frequency");
    if (PREDICTION_TECHNOLOGIES.includes(u.technology))
      add("warning", "carrierId", `not linked to a Network & RF carrier: documented and calculated for passive losses, never predicted`);
  }
  if (carrier && !carrier.local) {
    const c = carriers.find((x) => x.id === assignment.carrierId);
    if (lower(u.operator) && lower(c.operator) && lower(u.operator) !== lower(c.operator))
      add("error", "carrierId", `the radio unit is ${u.operator} and the carrier is ${c.operator}: operators are never merged`);
    if (text(u.technology) && c.technology && u.technology !== c.technology)
      add("warning", "carrierId", `the radio unit is ${u.technology} and the carrier is ${c.technology}`);
    if (text(u.band) && text(c.band) && lower(u.band) !== lower(c.band))
      add("warning", "carrierId", `the radio unit is band ${u.band} and the carrier is ${c.band}`);
    if (filled(u.freqMHz) && Number.isFinite(carrier.dlFreqMHz) && Math.abs(Number(u.freqMHz) - carrier.dlFreqMHz) > 1e-6)
      add("warning", "carrierId", `the radio unit record says ${Number(u.freqMHz)} MHz; the calculation uses the carrier's ${carrier.dlFreqMHz} MHz`);
    if (filled(u.bandwidthMHz) && carrier.bandwidthMHz && Number(u.bandwidthMHz) !== carrier.bandwidthMHz)
      add("warning", "carrierId", `the radio unit record says ${Number(u.bandwidthMHz)} MHz bandwidth; the carrier is ${carrier.bandwidthMHz} MHz`);
  }
  const ports = assignment.portIds || [];
  if (!ports.length) add("error", "portIds", "choose the RF output ports that carry it");
  for (const id of ports) {
    if (!u.ports.some((p) => p.id === id)) add("error", "portIds", `port ${id} no longer exists on this radio unit`);
    const range = portRanges.get(id);
    if (range && carrier?.dlFreqMHz && Number.isFinite(range.fromMHz) && Number.isFinite(range.toMHz) &&
      (carrier.dlFreqMHz < range.fromMHz || carrier.dlFreqMHz > range.toMHz))
      add("error", "portIds", `${carrier.dlFreqMHz} MHz is outside port ${range.name || id} (${range.fromMHz}–${range.toMHz} MHz)`);
  }
  const sector = text(assignment.sectorId) || text(u.sectorId);
  if (sector && Array.isArray(sectors) && !sectors.some((s) => s.id === sector))
    add("error", "sectorId", "its sector no longer exists");
  if (sector && carrier?.sectorIds && !carrier.sectorIds.includes(sector))
    add("error", "sectorId", "that sector does not send this carrier (Network & RF)");
  if (carrier?.technology && !PREDICTION_TECHNOLOGIES.includes(carrier.technology) && BANDS[carrier.technology] === undefined && assignment.carrierId)
    add("warning", "carrierId", `${carrier.technology} is calculated for passive losses only: prediction supports LTE and NR`);
  if (assignmentsOf(u).some((a) => a.id !== assignment.id && a.carrierId && a.carrierId === assignment.carrierId && (a.branch || "") === (assignment.branch || "")))
    add("error", "carrierId", "the same carrier is assigned twice on this radio unit (give each a different branch)");
  return out;
}

// ---------------------------------------------------------------- power

/**
 * The power of every (assignment, port) pair of a unit:
 *   { pairs: [{ key, assignmentId, carrierId, portId, configuredDbm, allocatedDbm, status, reasons }],
 *     totalAllocatedW, availableW, issues: [{ level, text }] }
 * status: "ok" | "unevaluated" | "inactive" | "invalid". Never a default power.
 * portRatings: Map(portId -> maxPowerW) of the unit's ports.
 */
export function allocateRadioUnitPower(unit, { portRatings = new Map(), portEnabled = () => true } = {}) {
  const u = normalizeRadioUnit(unit);
  const power = radioUnitPower(u);
  const basis = u.power.basis || "total";
  const policy = u.powerAllocation?.policy || "";
  const shares = u.powerAllocation?.shares || {};
  const issues = [];
  const pairs = [];
  for (const a of assignmentsOf(u))
    for (const portId of a.portIds || [])
      pairs.push({ key: pairKey(a.id, portId), assignmentId: a.id, carrierId: a.carrierId ?? null, portId, configuredDbm: Number.isFinite(power.dbm) ? power.dbm : null,
        allocatedDbm: null, status: "ok", reasons: [], active: u.enabled !== false && a.enabled !== false && portEnabled(portId) });
  const set = (pair, status, reason) => {
    pair.status = status;
    if (reason) pair.reasons.push(reason);
  };
  for (const p of pairs)
    if (!p.active) set(p, "inactive", u.enabled === false ? "radio unit switched off" : !portEnabled(p.portId) ? "port disabled" : "assignment disabled");
  const active = pairs.filter((p) => p.active);
  if (!active.length) return { pairs, totalAllocatedW: 0, availableW: power.watts, issues };
  if (!Number.isFinite(power.dbm)) {
    active.forEach((p) => set(p, "unevaluated", "the radio unit output power is not entered"));
    issues.push({ level: "error", text: "enter the radio unit output power" });
    return { pairs, totalAllocatedW: 0, availableW: NaN, issues };
  }
  const W = power.watts;
  const share = (p) => (filled(shares[p.key]) ? Number(shares[p.key]) : null);
  const assignWatts = (p, watts) => {
    if (!(watts > 0)) return set(p, "invalid", "allocated power must be above 0 W");
    p.allocatedDbm = wattsToDbm(watts);
  };
  const divide = (group, budgetW, label) => {
    if (!policy) {
      group.forEach((p) => set(p, "unevaluated", `${label} needs an allocation policy (equal, percentage or explicit)`));
      issues.push({ level: "error", text: `${label}: choose how the power is allocated` });
      return;
    }
    if (policy === "equal") return group.forEach((p) => assignWatts(p, budgetW / group.length));
    if (policy === "percent") {
      let sum = 0;
      for (const p of group) {
        const v = share(p);
        if (v == null) set(p, "unevaluated", "no percentage entered");
        else if (!(v > 0 && v <= 100)) set(p, "invalid", "a percentage must be above 0 and at most 100");
        else {
          sum += v;
          assignWatts(p, (budgetW * v) / 100);
        }
      }
      if (sum > 100 + 1e-9) {
        group.forEach((p) => p.allocatedDbm != null && (set(p, "invalid", `percentages add up to ${sum.toFixed(2)} %`), (p.allocatedDbm = null)));
        issues.push({ level: "error", text: `${label}: percentages add up to ${sum.toFixed(2)} % (at most 100 %)` });
      }
      return;
    }
    // explicit dBm per pair
    let sumW = 0;
    for (const p of group) {
      const v = share(p);
      if (v == null) set(p, "unevaluated", "no explicit power entered");
      else {
        p.allocatedDbm = v;
        sumW += dbmToWatts(v);
      }
    }
    if (sumW > budgetW * (1 + 1e-9)) {
      group.forEach((p) => p.allocatedDbm != null && (set(p, "invalid", "explicit powers exceed the available power"), (p.allocatedDbm = null)));
      issues.push({ level: "error", text: `${label}: explicit powers add up to ${wattsToDbm(sumW).toFixed(2)} dBm, above ${wattsToDbm(budgetW).toFixed(2)} dBm` });
    }
  };
  if (basis === "carrier") {
    if (policy === "explicit") {
      for (const p of active) {
        const v = share(p);
        if (v == null) p.allocatedDbm = power.dbm;
        else if (v > power.dbm + 1e-9) set(p, "invalid", `explicit ${v} dBm is above the per-carrier power ${power.dbm.toFixed(2)} dBm`);
        else p.allocatedDbm = v;
      }
    } else active.forEach((p) => (p.allocatedDbm = power.dbm));
  } else if (basis === "port") {
    const byPort = new Map();
    for (const p of active) (byPort.get(p.portId) || byPort.set(p.portId, []).get(p.portId)).push(p);
    for (const [portId, group] of byPort) {
      if (group.length === 1 && policy !== "explicit" && policy !== "percent") group[0].allocatedDbm = power.dbm;
      else divide(group, W, `port ${u.ports.find((x) => x.id === portId)?.name || portId} (${group.length} carriers)`);
    }
  } else divide(active, W, "total radio output");
  // ratings: each port's composite power, and the whole unit for a total basis
  const byPort = new Map();
  for (const p of active) if (p.allocatedDbm != null && p.status === "ok") byPort.set(p.portId, (byPort.get(p.portId) || 0) + dbmToWatts(p.allocatedDbm));
  for (const [portId, watts] of byPort) {
    const rating = portRatings.get(portId);
    if (Number.isFinite(rating) && rating > 0 && watts > rating * (1 + 1e-9)) {
      const name = u.ports.find((x) => x.id === portId)?.name || portId;
      issues.push({ level: "error", text: `port ${name}: ${watts.toFixed(2)} W allocated, above its ${rating} W rating` });
      active.filter((p) => p.portId === portId && p.status === "ok").forEach((p) => set(p, "invalid", `port ${name} rating exceeded`));
    }
  }
  for (const p of active) if (p.status === "ok" && p.allocatedDbm == null) set(p, "unevaluated", "no power allocated");
  const totalAllocatedW = active.filter((p) => p.status === "ok").reduce((s, p) => s + dbmToWatts(p.allocatedDbm), 0);
  if (basis === "total" && totalAllocatedW > W * (1 + 1e-9))
    issues.push({ level: "error", text: `allocated ${totalAllocatedW.toFixed(3)} W is above the ${W.toFixed(3)} W radio output` });
  return { pairs, totalAllocatedW, availableW: basis === "total" ? W : NaN, issues };
}

/** The downlink range of a radio unit port, for the frequency check (MHz). */
export function radioUnitPortRange(unit, port) {
  const band = bandInfo(unit.technology, unit.band)?.dl || [];
  const from = filled(port.fromMHz) ? Number(port.fromMHz) : band[0];
  const to = filled(port.toMHz) ? Number(port.toMHz) : band[1];
  return { name: port.name, fromMHz: Number.isFinite(from) ? from : null, toMHz: Number.isFinite(to) ? to : null };
}
