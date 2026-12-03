// Radio units of a BTS (DAS source): the RRUs / RUs mounted in it, one per
// operator band. Stored on the source part as
//   radioUnits: [{ id, name, operator, technology, band, freqMHz }]
// Every field is a drop-down of the built-in choices below plus the ones users
// added (saved in the project database, services/radioUnitOptions.js).
// No operator is chosen for the user: a new unit starts with none.

import { BANDS, BAND_PRESETS } from "./bands.js";

export const RU_OPERATORS = ["Airtel", "VI", "JIO"];
export const RU_TECHNOLOGIES = ["GSM", "UMTS", "LTE", "NR"];
const TECH_LABELS = { GSM: "2G GSM", UMTS: "3G UMTS", LTE: "4G LTE", NR: "5G NR" };
export const technologyLabel = (t) => TECH_LABELS[t] || t;

const unique = (list) => [...new Set(list.map(String).filter((x) => x.trim()))];

// The choices of each drop-down: built-in, then added; the unit's own value stays listed.
export function operatorChoices(saved = {}, current) {
  return unique([...RU_OPERATORS, ...(saved.operator || []), ...(current ? [current] : [])]);
}
export function technologyChoices(saved = {}, current) {
  return unique([...RU_TECHNOLOGIES, ...(saved.technology || []), ...(current ? [current] : [])]);
}
// the 3GPP bands of the technology (LTE / NR), then the added ones
export function bandChoices(technology, saved = {}, current) {
  return unique([...Object.keys(BANDS[technology] || {}), ...(saved.band || []), ...(current ? [current] : [])]);
}
// the usual band frequencies, the added ones, in MHz order
export function frequencyChoices(saved = {}, current) {
  const all = unique([...BAND_PRESETS.map((p) => p.mhz), ...(saved.frequency || []), ...(current !== "" && current != null ? [current] : [])]);
  return all.sort((a, b) => Number(a) - Number(b));
}

export const radioUnitsOf = (part) => (Array.isArray(part?.radioUnits) ? part.radioUnits : []);

export function newRadioUnit(part, id) {
  return { id, name: `RU${radioUnitsOf(part).length + 1}`, operator: "", technology: "LTE", band: "", freqMHz: "" };
}

// Problems with a unit as filled in (empty when it is complete).
export function radioUnitProblems(unit) {
  const out = [];
  if (!String(unit.name || "").trim()) out.push("enter a name");
  if (!String(unit.operator || "").trim()) out.push("choose the operator");
  if (!String(unit.technology || "").trim()) out.push("choose the technology");
  if (!String(unit.band || "").trim()) out.push("choose the band");
  if (unit.freqMHz === "" || unit.freqMHz == null) out.push("choose the frequency");
  return out;
}

// "RU1 · Operator · 4G LTE B3 · 1800 MHz" (only what is filled in)
export function radioUnitLabel(unit) {
  const tech = [unit.technology ? technologyLabel(unit.technology) : "", unit.band].filter(Boolean).join(" ");
  const freq = unit.freqMHz !== "" && unit.freqMHz != null ? `${unit.freqMHz} MHz` : "";
  return [unit.name, unit.operator, tech, freq].filter(Boolean).join(" · ");
}

export const patchRadioUnit = (part, unitId, fields) => ({
  ...part,
  radioUnits: radioUnitsOf(part).map((u) => (u.id === unitId ? { ...u, ...fields } : u)),
});
