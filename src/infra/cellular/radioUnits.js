// BTS configuration and the radio units mounted in each BTS. Pure functions;
// the UI is components/planner/RadioUnitsEditor.jsx and BtsConfigPanel.jsx.
//
// Stored on the BTS part itself (a plan source of kind "das", dasType "source"),
// so the record autosaves, restores and travels in IDA exports with the plan:
//   bts: { equipmentId, manufacturer, model, description, location,
//          dimensions: { widthMm, heightMm, depthMm }, status, notes }
//   radioUnits: [{
//     id,                 stable: never changes on rename or reorder
//     name, equipmentId, manufacturer, model, description, enabled,
//     operator, technology, band,
//     freqMHz,            downlink frequency (the field older projects used)
//     ulFreqMHz, bandwidthMHz, duplex ("FDD" | "TDD" | ""), mimo, sectorId,
//     power: { value, unit: "dBm" | "W", basis: "total" | "carrier" | "port" },
//     connector, ports: [{ id, name }],   one entry per RF output port
//     portSeq,            the highest port number issued (ids are never reused)
//     installNotes,
//     carrierAssignments, assignmentSeq, powerAllocation: the logical carriers the
//                         unit transmits, on which ports and with what power
//                         (carrierMapping.js)
//   }]
//
// A cable from a radio unit port is evaluated by the port-aware RF engine
// (rfSignals.js): each enabled carrier assignment on each of its ports is one
// RF signal with its allocated power. Names, descriptions, equipment IDs,
// manufacturer, model and notes are documentation only and never change a
// calculated result.
//
// No operator is chosen for the user: a new unit starts with none.

import { BANDS, BAND_PRESETS, bandCentreMHz, bandDefaults, bandInfo, bandwidthsFor, uplinkFor } from "./bands.js";
import { wattsToDbm } from "./engine/rf.js";

// Suggestions only (the operators the user asked for); users add their own.
export const RU_OPERATORS = ["Airtel", "VI", "JIO"];
export const RU_TECHNOLOGIES = ["GSM", "UMTS", "LTE", "NR"];
// technologies the prediction engine has band tables for
export const PREDICTION_TECHNOLOGIES = Object.keys(BANDS);
export const DUPLEX_MODES = ["FDD", "TDD"];
export const RU_MIMO = ["SISO", "2x2 MIMO", "4x4 MIMO", "8x8 MIMO"];
export const RU_CONNECTORS = ["N", "4.3-10", "7/16 DIN"].flatMap((family) => [`${family} female`, `${family} male`]);
export const POWER_UNITS = ["dBm", "W"];
export const POWER_BASES = { total: "Total radio output", carrier: "Per carrier", port: "Per RF port" };
export const BTS_STATUSES = ["Planned", "Installed", "In service", "Out of service", "Decommissioned"];
export const RU_OPTION_KINDS = ["operator", "manufacturer", "model", "technology", "band", "frequency", "bandwidth", "connector", "mimo"];
export const NUMERIC_OPTION_KINDS = ["frequency", "bandwidth"];

const TECH_LABELS = { GSM: "2G GSM", UMTS: "3G UMTS", LTE: "4G LTE", NR: "5G NR" };
export const technologyLabel = (t) => TECH_LABELS[t] || t;

const text = (v) => String(v ?? "").trim();
const filled = (v) => v !== "" && v != null && text(v) !== "";
const num = (v) => (filled(v) ? Number(v) : NaN);
const unique = (list) => {
  const seen = new Set();
  return list.map(String).filter((x) => x.trim() && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()));
};

// ---------- drop-down choices: built-in, then added by users, then the value in use

const STANDARD_BANDWIDTHS = [...new Set([...bandwidthsFor("LTE"), ...[15, 30, 60].flatMap((scs) => bandwidthsFor("NR", scs))])]
  .sort((a, b) => a - b);

function builtIns(kind, context = {}) {
  switch (kind) {
    case "operator": return RU_OPERATORS;
    case "technology": return RU_TECHNOLOGIES;
    case "band": return Object.keys(BANDS[context.technology] || {});
    case "frequency": {
      // a known band: the middle of its downlink range (the preset names such as
      // "900" are band names, not downlink frequencies); otherwise the presets
      const centre = context.technology && context.band ? bandCentreMHz(context.technology, context.band) : null;
      return (Number.isFinite(centre) ? [centre] : BAND_PRESETS.map((p) => p.mhz)).map(String);
    }
    case "bandwidth": {
      // a known band: the standard bandwidths that fit it; otherwise all of them
      const info = bandInfo(context.technology, context.band);
      if (!info) return STANDARD_BANDWIDTHS.map(String);
      const scs = context.technology === "NR" ? (info.duplex === "TDD" ? 30 : 15) : 15;
      return bandwidthsFor(context.technology, scs).filter((b) => b <= info.dl[1] - info.dl[0]).map(String);
    }
    case "connector": return RU_CONNECTORS;
    case "mimo": return RU_MIMO;
    default: return []; // manufacturer, model: only what users add
  }
}

/** The choices of one drop-down: [{ value, custom }] (custom = added by a user, editable). */
export function optionChoices(kind, saved = {}, current, context = {}) {
  const base = builtIns(kind, context).map(String);
  const added = (saved[kind] || []).map(String);
  const known = new Set(base.map((x) => x.toLowerCase()));
  const list = [
    ...base.map((value) => ({ value, custom: false })),
    ...added.filter((x) => !known.has(x.toLowerCase())).map((value) => ({ value, custom: true })),
  ];
  if (filled(current) && !list.some((c) => c.value.toLowerCase() === String(current).toLowerCase()))
    list.push({ value: String(current), custom: false, inUse: true });
  const seen = new Set();
  const out = list.filter((c) => !seen.has(c.value.toLowerCase()) && seen.add(c.value.toLowerCase()));
  return NUMERIC_OPTION_KINDS.includes(kind) ? out.sort((a, b) => Number(a.value) - Number(b.value)) : out;
}

// earlier helpers, kept for callers and tests: plain value lists
export const operatorChoices = (saved = {}, current) => unique(optionChoices("operator", saved, current).map((c) => c.value));
export const technologyChoices = (saved = {}, current) => unique(optionChoices("technology", saved, current).map((c) => c.value));
export const bandChoices = (technology, saved = {}, current) =>
  unique(optionChoices("band", saved, current, { technology }).map((c) => c.value));
export const frequencyChoices = (saved = {}, current) => optionChoices("frequency", saved, current).map((c) => c.value);

/** A value typed into a drop-down, cleaned; throws when it is not valid for the list. */
export function cleanOptionValue(kind, value) {
  const v = text(value);
  if (!RU_OPTION_KINDS.includes(kind)) throw new Error("Unknown option list.");
  if (!v || v.length > 80) throw new Error("Enter a value of 1 to 80 characters.");
  if (NUMERIC_OPTION_KINDS.includes(kind)) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) throw new Error(kind === "frequency" ? "Enter the frequency in MHz, above 0." : "Enter the bandwidth in MHz, above 0.");
    if (n > 100000) throw new Error("That value is too large.");
    return String(n);
  }
  return v;
}

// ---------- power: watts and dBm

export const dbmToWatts = (dbm) => 10 ** ((dbm - 30) / 10);
export { wattsToDbm };

/** The unit's power in dBm and W (both NaN when not entered or invalid). */
export function radioUnitPower(unit) {
  const p = unit?.power || {};
  const v = num(p.value);
  if (!Number.isFinite(v)) return { dbm: NaN, watts: NaN, basis: p.basis || "total" };
  if (p.unit === "W") return v > 0 ? { dbm: wattsToDbm(v), watts: v, basis: p.basis || "total" } : { dbm: NaN, watts: NaN, basis: p.basis || "total" };
  return { dbm: v, watts: dbmToWatts(v), basis: p.basis || "total" };
}

/** The same power written in the other unit (the basis is kept, never changed). */
export function convertPower(power, unit) {
  if (!POWER_UNITS.includes(unit) || power?.unit === unit) return { ...power, unit: unit || power?.unit };
  const { dbm, watts } = radioUnitPower({ power });
  const value = unit === "W" ? watts : dbm;
  return { ...power, unit, value: Number.isFinite(value) ? Number(value.toFixed(unit === "W" ? 4 : 2)) : power?.value ?? "" };
}

// ---------- records

export const radioUnitsOf = (part) => (Array.isArray(part?.radioUnits) ? part.radioUnits : []);
export const btsOf = (part) => ({ ...BTS_DEFAULTS, ...(part?.bts || {}), dimensions: { ...BTS_DEFAULTS.dimensions, ...(part?.bts?.dimensions || {}) } });

const BTS_DEFAULTS = {
  equipmentId: "", manufacturer: "", model: "", description: "", location: "",
  dimensions: { widthMm: "", heightMm: "", depthMm: "" }, status: "", notes: "",
};
const UNIT_DEFAULTS = {
  name: "", equipmentId: "", manufacturer: "", model: "", description: "", enabled: true,
  operator: "", technology: "LTE", band: "", freqMHz: "", ulFreqMHz: "", bandwidthMHz: "",
  duplex: "", mimo: "", sectorId: "", power: { value: "", unit: "dBm", basis: "total" },
  connector: "", ports: [], installNotes: "", carrierAssignments: [],
};

/** A saved unit with every field present. Values already entered are never changed. */
export function normalizeRadioUnit(unit) {
  const out = { ...UNIT_DEFAULTS, ...unit, power: { ...UNIT_DEFAULTS.power, ...(unit?.power || {}) } };
  if (!Array.isArray(out.ports) || !out.ports.length) Object.assign(out, portsFor(out.id, 1, [], out.portSeq));
  return out;
}

// Port ids are `${unitId}-p${n}`; n only grows (portSeq), so a removed port's
// id is never given to a new port that a later cable could confuse with it.
const portNumber = (port) => Number(/-p(\d+)$/.exec(port.id)?.[1]) || 0;
const portsFor = (unitId, count, existing = [], seq = 0) => {
  let next = Math.max(seq, 0, ...existing.map(portNumber));
  const ports = existing.slice(0, count);
  while (ports.length < count) {
    next += 1;
    ports.push({ id: `${unitId}-p${next}`, name: `P${ports.length + 1}` });
  }
  return { ports, portSeq: next };
};

function nextName(part, base = "RU") {
  const names = new Set(radioUnitsOf(part).map((u) => text(u.name).toLowerCase()));
  for (let n = radioUnitsOf(part).length + 1; ; n++) if (!names.has(`${base}${n}`.toLowerCase())) return `${base}${n}`;
}

export function newRadioUnit(part, id) {
  return { id, name: nextName(part), operator: "", technology: "LTE", band: "", freqMHz: "" };
}

const withUnits = (part, radioUnits) => ({ ...part, radioUnits });

export const addRadioUnit = (part, id) => withUnits(part, [...radioUnitsOf(part), newRadioUnit(part, id)]);

// The band decides the RF values, so nobody types MHz to get a valid unit:
// - a new band or technology sets the downlink (kept when it lies in the band,
//   else the band's middle), the uplink, the duplex and a bandwidth that fits;
//   a technology change keeps the band people mean (B8 <-> n8, "900");
// - a new downlink moves the uplink with it, unless the uplink was typed apart.
function withBandRules(prev, next, fields) {
  let unit = next;
  if ("technology" in fields && !("band" in fields) && !bandInfo(unit.technology, unit.band)) {
    const preset = BAND_PRESETS.find((p) => p[prev.technology] && p[prev.technology] === prev.band);
    if (preset?.[unit.technology]) unit = { ...unit, band: preset[unit.technology] };
  }
  if (("band" in fields || "technology" in fields) && bandInfo(unit.technology, unit.band)) {
    const d = bandDefaults(unit.technology, unit.band, { freqMHz: unit.freqMHz, bandwidthMHz: unit.bandwidthMHz });
    return { ...unit, ...d };
  }
  if ("freqMHz" in fields && !("ulFreqMHz" in fields) && bandInfo(unit.technology, unit.band) && filled(unit.freqMHz)) {
    const was = prev.ulFreqMHz;
    const derived = !filled(was) || num(was) === num(prev.freqMHz) || num(was) === uplinkFor(prev.technology, prev.band, prev.freqMHz);
    const ul = uplinkFor(unit.technology, unit.band, unit.freqMHz);
    if (derived && ul != null) return { ...unit, ulFreqMHz: ul };
  }
  return unit;
}

export const patchRadioUnit = (part, unitId, fields) =>
  withUnits(part, radioUnitsOf(part).map((u) => (u.id === unitId ? withBandRules(u, { ...u, ...fields }, fields) : u)));
export const removeRadioUnit = (part, unitId) => withUnits(part, radioUnitsOf(part).filter((u) => u.id !== unitId));
export const setRadioUnitEnabled = (part, unitId, enabled) => patchRadioUnit(part, unitId, { enabled: Boolean(enabled) });

/** A copy placed after the original, with its own id and port ids. The equipment ID is left empty (it must be unique). */
export function duplicateRadioUnit(part, unitId, newId) {
  const units = radioUnitsOf(part);
  const index = units.findIndex((u) => u.id === unitId);
  if (index < 0) return part;
  const original = normalizeRadioUnit(units[index]);
  const names = new Set(units.map((u) => text(u.name).toLowerCase()));
  let name = `${text(original.name) || "RU"} copy`;
  for (let n = 2; names.has(name.toLowerCase()); n++) name = `${text(original.name) || "RU"} copy ${n}`;
  const fresh = portsFor(newId, original.ports.length);
  const portIds = new Map(original.ports.map((p, i) => [p.id, fresh.ports[i].id]));
  const copy = { ...structuredClone(original), id: newId, name, equipmentId: "", portSeq: fresh.portSeq,
    ports: fresh.ports.map((p, i) => ({ ...p, name: original.ports[i]?.name || p.name })),
    ...remapAssignments(original, newId, portIds) };
  return withUnits(part, [...units.slice(0, index + 1), copy, ...units.slice(index + 1)]);
}

/** Move a unit by delta places (−1 up, +1 down); its id does not change. */
export function moveRadioUnit(part, unitId, delta) {
  const units = [...radioUnitsOf(part)];
  const from = units.findIndex((u) => u.id === unitId);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= units.length) return part;
  const [unit] = units.splice(from, 1);
  units.splice(to, 0, unit);
  return withUnits(part, units);
}

/** Change the number of RF output ports. Existing ports keep their ids; throws on a bad count. */
export function setPortCount(part, unitId, count) {
  const n = Number(count);
  if (!Number.isInteger(n) || n < 1 || n > 64) throw new Error("Enter a whole number of ports from 1 to 64.");
  const unit = normalizeRadioUnit(radioUnitsOf(part).find((u) => u.id === unitId));
  const next = portsFor(unitId, n, unit.ports, unit.portSeq);
  // a removed port leaves the carrier assignments and power shares that used it
  const kept = new Set(next.ports.map((p) => p.id));
  const assignments = Array.isArray(unit.carrierAssignments)
    ? { carrierAssignments: unit.carrierAssignments.map((a) => ({ ...a, portIds: (a.portIds || []).filter((id) => kept.has(id)) })) }
    : {};
  const allocation = unit.powerAllocation?.shares
    ? { powerAllocation: { ...unit.powerAllocation, shares: Object.fromEntries(Object.entries(unit.powerAllocation.shares).filter(([k]) => kept.has(k.slice(k.indexOf("@") + 1)))) } }
    : {};
  return patchRadioUnit(part, unitId, { ...next, ...assignments, ...allocation });
}

// Carrier assignments and power shares copied to a unit with new unit and port ids.
function remapAssignments(unit, newUnitId, portIds) {
  if (!Array.isArray(unit.carrierAssignments) && !unit.powerAllocation) return {};
  const ids = new Map();
  const carrierAssignments = (unit.carrierAssignments || []).map((a) => {
    const id = `${newUnitId}-a${Number(/-a(\d+)$/.exec(a.id)?.[1]) || 1}`;
    ids.set(a.id, id);
    return { ...structuredClone(a), id, portIds: (a.portIds || []).map((p) => portIds.get(p) || p) };
  });
  const out = { carrierAssignments };
  if (unit.assignmentSeq != null) out.assignmentSeq = unit.assignmentSeq;
  if (unit.powerAllocation) {
    const shares = {};
    for (const [k, v] of Object.entries(unit.powerAllocation.shares || {})) {
      const at = k.indexOf("@");
      shares[`${ids.get(k.slice(0, at)) || k.slice(0, at)}@${portIds.get(k.slice(at + 1)) || k.slice(at + 1)}`] = v;
    }
    out.powerAllocation = { ...unit.powerAllocation, shares };
  }
  return out;
}

/** The ports that setPortCount(part, unitId, count) would remove (the last ones). */
export function portsRemovedBy(part, unitId, count) {
  const unit = radioUnitsOf(part).find((u) => u.id === unitId);
  if (!unit) return [];
  return normalizeRadioUnit(unit).ports.slice(Math.max(0, Number(count) || 0));
}

// Fields a single RF port can carry (units: MHz, W). Empty values are dropped.
export const PORT_FIELDS = ["name", "connector", "enabled", "description", "maxPowerW", "fromMHz", "toMHz"];

/** Change one port of a radio unit (rename, connector, on/off, notes, rating, band). Its id never changes. */
export function patchRadioUnitPort(part, unitId, portId, fields) {
  const unit = radioUnitsOf(part).find((u) => u.id === unitId);
  if (!unit) return part;
  const full = normalizeRadioUnit(unit);
  const ports = full.ports.map((p) => {
    if (p.id !== portId) return p;
    const next = { ...p };
    for (const [k, v] of Object.entries(fields)) {
      if (!PORT_FIELDS.includes(k)) continue;
      if (v === "" || v == null || (k === "enabled" && v === true)) delete next[k];
      else next[k] = k === "enabled" ? Boolean(v) : ["maxPowerW", "fromMHz", "toMHz"].includes(k) ? Number(v) : v;
    }
    next.id = p.id;
    next.name = text(next.name) || p.name;
    return next;
  });
  return patchRadioUnit(part, unitId, { ports, portSeq: full.portSeq });
}

/** Problems with one port's optional specifications, as { field, text } (errors only). */
export function radioUnitPortIssues(port) {
  const out = [];
  for (const [field, label] of [["maxPowerW", "Maximum power (W)"], ["fromMHz", "Lowest frequency (MHz)"], ["toMHz", "Highest frequency (MHz)"]])
    if (filled(port[field]) && !positive(port[field])) out.push({ field, text: `${label} must be a number above 0` });
  if (positive(port.fromMHz) && positive(port.toMHz) && num(port.toMHz) < num(port.fromMHz))
    out.push({ field: "toMHz", text: "the highest frequency is below the lowest" });
  return out;
}

/**
 * A copy of a BTS part with new radio unit ids and port ids (for copy/paste and
 * floor duplication). Returns { part, unitIds, portIds } with old -> new maps.
 */
export function withFreshRadioUnitIds(part, makeId) {
  const unitIds = new Map();
  const portIds = new Map();
  if (!radioUnitsOf(part).length) return { part, unitIds, portIds };
  const radioUnits = radioUnitsOf(part).map((u) => {
    const id = makeId();
    unitIds.set(u.id, id);
    const full = normalizeRadioUnit(u);
    const ports = full.ports.map((p) => {
      const pid = `${id}-p${portNumber(p) || 1}`;
      portIds.set(p.id, pid);
      return { ...p, id: pid };
    });
    return { ...structuredClone(u), id, ports, portSeq: full.portSeq, ...remapAssignments(u, id, portIds) };
  });
  return { part: { ...part, radioUnits }, unitIds, portIds };
}

/** A cable copied with its parts: its ends, radio unit and source port point to the copies. */
export function remapCopiedCable(cable, ids, unitIds = new Map(), portIds = new Map()) {
  const next = { ...cable, from: ids.get(cable.from) ?? cable.from, to: ids.get(cable.to) ?? cable.to };
  if (cable.fromUnitId && unitIds.has(cable.fromUnitId)) next.fromUnitId = unitIds.get(cable.fromUnitId);
  if (cable.port && portIds.has(cable.port)) next.port = portIds.get(cable.port);
  return next;
}

export const patchBts = (part, fields) => ({ ...part, bts: { ...(part.bts || {}), ...fields } });

// ---------- validation
// Each issue: { level: "missing" | "error" | "warning", field, text }.
// "missing": a draft (saved, but not complete). "error": a value that cannot be
// right. "warning": cannot be checked against the built-in tables, or unusual.

const key = (id) => text(id).toLowerCase();

/** Equipment IDs used more than once in the project (BTS and radio units), lower-case. */
export function duplicateEquipmentIds(plan) {
  const count = new Map();
  for (const s of plan?.sources || []) {
    if (s.kind !== "das" || s.dasType !== "source") continue;
    for (const id of [s.bts?.equipmentId, ...radioUnitsOf(s).map((u) => u.equipmentId)])
      if (key(id)) count.set(key(id), (count.get(key(id)) || 0) + 1);
  }
  return new Set([...count].filter(([, n]) => n > 1).map(([id]) => id));
}

const positive = (v) => Number.isFinite(num(v)) && num(v) > 0;

export function radioUnitIssues(input, { sectors, duplicateIds = new Set() } = {}) {
  const unit = normalizeRadioUnit(input);
  const out = [];
  const add = (level, field, message) => out.push({ level, field, text: message });
  if (!text(unit.name)) add("missing", "name", "enter a name");
  if (!text(unit.operator)) add("missing", "operator", "choose the operator");
  if (!text(unit.technology)) add("missing", "technology", "choose the technology");
  if (!text(unit.band)) add("missing", "band", "choose the band");
  if (!filled(unit.freqMHz)) add("missing", "freqMHz", "choose the frequency");

  for (const [field, label] of [["freqMHz", "Downlink frequency"], ["ulFreqMHz", "Uplink frequency"], ["bandwidthMHz", "Bandwidth"]])
    if (filled(unit[field]) && !positive(unit[field])) add("error", field, `${label} must be a number of MHz above 0`);

  if (key(unit.equipmentId) && duplicateIds.has(key(unit.equipmentId)))
    add("error", "equipmentId", `equipment ID ${text(unit.equipmentId)} is used more than once in this project`);

  if (filled(unit.duplex) && !DUPLEX_MODES.includes(unit.duplex)) add("error", "duplex", "duplex mode must be FDD or TDD");

  const tech = text(unit.technology);
  const info = BANDS[tech]?.[text(unit.band)];
  if (tech && !PREDICTION_TECHNOLOGIES.includes(tech))
    add("warning", "technology", `${technologyLabel(tech)} is recorded only: prediction supports LTE and NR carriers`);
  if (text(unit.band) && BANDS[tech] && !info)
    add("warning", "band", `band ${unit.band} is not in the built-in ${tech} table: its frequencies cannot be checked`);
  if (info) {
    const [lo, hi] = info.dl;
    if (positive(unit.freqMHz) && (num(unit.freqMHz) < lo || num(unit.freqMHz) > hi))
      add("warning", "freqMHz", `downlink ${num(unit.freqMHz)} MHz is outside band ${unit.band} (${lo}–${hi} MHz)`);
    if (filled(unit.duplex) && DUPLEX_MODES.includes(unit.duplex) && unit.duplex !== info.duplex)
      add("error", "duplex", `band ${unit.band} is ${info.duplex}, not ${unit.duplex}`);
    if (positive(unit.bandwidthMHz) && num(unit.bandwidthMHz) > hi - lo)
      add("error", "bandwidthMHz", `${num(unit.bandwidthMHz)} MHz is wider than band ${unit.band} (${hi - lo} MHz)`);
  }
  const duplex = filled(unit.duplex) ? unit.duplex : info?.duplex;
  if (duplex === "TDD" && positive(unit.ulFreqMHz) && positive(unit.freqMHz) && num(unit.ulFreqMHz) !== num(unit.freqMHz))
    add("warning", "ulFreqMHz", "TDD uses one frequency for uplink and downlink");
  if (duplex === "FDD" && positive(unit.ulFreqMHz) && num(unit.ulFreqMHz) === num(unit.freqMHz))
    add("warning", "ulFreqMHz", "FDD uplink and downlink are normally different frequencies");
  if (positive(unit.bandwidthMHz) && PREDICTION_TECHNOLOGIES.includes(tech) && !STANDARD_BANDWIDTHS.includes(num(unit.bandwidthMHz)))
    add("warning", "bandwidthMHz", `${num(unit.bandwidthMHz)} MHz is not a standard LTE/NR channel bandwidth`);

  const p = unit.power;
  if (filled(p.value)) {
    const v = num(p.value);
    if (!POWER_UNITS.includes(p.unit)) add("error", "power", "power unit must be dBm or W");
    else if (!Number.isFinite(v)) add("error", "power", "output power must be a number");
    else if (p.unit === "W" && v <= 0) add("error", "power", "output power in watts must be above 0");
    else {
      const dbm = radioUnitPower(unit).dbm;
      if (dbm > 70 || dbm < -30) add("error", "power", `output power ${dbm.toFixed(1)} dBm is outside −30 to 70 dBm`);
    }
    if (!POWER_BASES[p.basis]) add("error", "power", "say whether the power is total, per carrier or per port");
  }
  if (!unit.ports.length || unit.ports.some((x) => !text(x.id))) add("error", "ports", "a radio unit needs at least one RF output port");
  if (text(unit.sectorId) && Array.isArray(sectors) && !sectors.some((s) => s.id === unit.sectorId))
    add("error", "sectorId", "its sector no longer exists: choose another");
  return out;
}

// earlier helper, kept: the "missing" messages only (empty when complete)
export const radioUnitProblems = (unit) => radioUnitIssues(unit).filter((i) => i.level === "missing").map((i) => i.text);

export function btsIssues(part, { duplicateIds = new Set() } = {}) {
  const b = btsOf(part);
  const out = [];
  if (key(b.equipmentId) && duplicateIds.has(key(b.equipmentId)))
    out.push({ level: "error", field: "equipmentId", text: `equipment ID ${text(b.equipmentId)} is used more than once in this project` });
  for (const [field, label] of [["widthMm", "Width"], ["heightMm", "Height"], ["depthMm", "Depth"]])
    if (filled(b.dimensions[field]) && !positive(b.dimensions[field]))
      out.push({ level: "error", field, text: `${label} must be a number of mm above 0` });
  return out;
}

// ---------- labels

// "RU1 · Operator · 4G LTE B3 · 1800 MHz" (only what is filled in)
export function radioUnitLabel(unit) {
  const tech = [unit.technology ? technologyLabel(unit.technology) : "", unit.band].filter(Boolean).join(" ");
  const freq = filled(unit.freqMHz) ? `${unit.freqMHz} MHz` : "";
  return [unit.name, unit.operator, tech, freq].filter(Boolean).join(" · ");
}

/** Short lines for the BTS box on the design plan: at most `max`, then "+N more". */
export function btsNodeLines(part, max = 5) {
  const units = radioUnitsOf(part);
  const lines = units.slice(0, units.length > max ? max - 1 : max).map((u) => ({
    id: u.id,
    text: [u.name, u.operator, u.band || (filled(u.freqMHz) ? `${u.freqMHz}` : "")].filter((x) => text(x)).join(" · "),
    title: radioUnitLabel(u),
    enabled: u.enabled !== false,
  }));
  if (units.length > max) lines.push({ id: "more", text: `+${units.length - (max - 1)} more`, title: units.slice(max - 1).map(radioUnitLabel).join("\n"), enabled: true });
  return lines;
}
