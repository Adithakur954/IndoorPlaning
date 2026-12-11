// A radio unit that states its operator, technology and band is linked to its carrier by
// itself: nothing has to be entered twice. The carrier is the project's Network & RF
// carrier of that operator, technology and band. If there is none it is created from
// the radio unit (frequency and bandwidth from the unit, else from the band table) and
// marked source: "radio-unit". Radio units of the same operator and band share it.
//
// What the user chose is never overridden:
// - an assignment already linked to a carrier they picked stays;
// - "Documented only" chosen in the drop-down (documentedOnly: true) stays unlinked;
// - an explicit power, percentage or policy they entered stays.
// A carrier made here is removed again once no radio unit uses it, for example after
// the unit's band changed. Network & RF still lists and edits every carrier.

import { addCarrierAssignment, assignmentsOf } from "./carrierMapping.js";
import { PREDICTION_TECHNOLOGIES, normalizeRadioUnit, radioUnitsOf } from "./radioUnits.js";
import { BANDS, bandInfo, presetCarrierFields } from "./bands.js";
import { cellularOf, newCarrier } from "./model.js";

const text = (v) => String(v ?? "").trim();
const lower = (v) => text(v).toLowerCase();
const filled = (v) => v !== "" && v != null && Number.isFinite(Number(v));
export const FROM_RADIO_UNIT = "radio-unit";

/** A radio unit that states enough to be predicted: operator, a predicted technology and a known band. */
export function linkableUnit(unit) {
  const u = normalizeRadioUnit(unit);
  return Boolean(text(u.operator) && PREDICTION_TECHNOLOGIES.includes(u.technology) && bandInfo(u.technology, text(u.band)));
}

// same operator, technology and band (the frequency may be edited in Network & RF)
const matches = (u, c) => lower(c.operator) === lower(u.operator) && c.technology === u.technology && lower(c.band) === lower(u.band);

/** The carrier of this unit among `carriers`: the one match (the unit's frequency picks between several), else null. */
export function carrierForUnit(unit, carriers) {
  const u = normalizeRadioUnit(unit);
  const found = carriers.filter((c) => matches(u, c));
  if (found.length <= 1) return found[0] || null;
  const byFreq = filled(u.freqMHz) ? found.filter((c) => Math.abs(Number(c.freqMHz) - Number(u.freqMHz)) < 1e-6) : [];
  return byFreq.length === 1 ? byFreq[0] : null;
}

/** A new carrier made from a radio unit (frequency and bandwidth from the unit, else the band's usual values). */
export function carrierFromUnit(unit, id) {
  const u = normalizeRadioUnit(unit);
  const band = text(u.band);
  const info = BANDS[u.technology][band];
  // the unit's frequency and bandwidth only when they fit the band (a copied unit whose band
  // was changed still carries the old band's values): else the band's usual values
  const inBand = filled(u.freqMHz) && Number(u.freqMHz) >= info.dl[0] && Number(u.freqMHz) <= info.dl[1];
  const freq = inBand ? Number(u.freqMHz) : (info.dl[0] + info.dl[1]) / 2;
  const preset = presetCarrierFields({ first: u.technology, [u.technology]: band, mhz: freq });
  const bwFits = filled(u.bandwidthMHz) && Number(u.bandwidthMHz) > 0 && Number(u.bandwidthMHz) <= info.dl[1] - info.dl[0];
  return {
    ...newCarrier(u.technology, band),
    ...preset,
    ...(id && { id }),
    freqMHz: freq,
    ...(bwFits && { bandwidthMHz: Number(u.bandwidthMHz) }),
    name: `${text(u.operator)} ${band}`,
    operator: text(u.operator),
    source: FROM_RADIO_UNIT,
  };
}

const noPowerEntered = (unit) => {
  const shares = unit.powerAllocation?.shares || {};
  return !Object.values(shares).some(filled);
};

/**
 * The plan with every linkable radio unit linked to its carrier (see the top of this file).
 * Returns the same plan object when nothing changes. newId() makes new carrier ids.
 */
export function linkRadioUnitCarriers(plan, { newId } = {}) {
  if (!Array.isArray(plan?.sources) || !plan.sources.some((s) => radioUnitsOf(s).length)) return plan;
  const cellular = cellularOf(plan);
  let carriers = cellular.carriers;
  let carriersChanged = false;
  const byId = () => new Map(carriers.map((c) => [c.id, c]));

  const carrierFor = (unit) => {
    const found = carrierForUnit(unit, carriers);
    if (found) return found;
    // several carriers of this operator and band (two channels) and no frequency to choose: the user chooses
    if (carriers.some((c) => matches(unit, c))) return null;
    const made = carrierFromUnit(unit, newId?.());
    carriers = [...carriers, made];
    carriersChanged = true;
    return made;
  };

  let sourcesChanged = false;
  const sources = plan.sources.map((part) => {
    const units = radioUnitsOf(part);
    if (!units.length) return part;
    let partChanged = false;
    const next = units.map((raw) => {
      if (!linkableUnit(raw)) return raw;
      const u = normalizeRadioUnit(raw);
      const known = byId();
      const list = assignmentsOf(raw);
      // which assignments this pass may link: no carrier and not chosen "Documented only",
      // or linked to a carrier made from a radio unit that no longer fits this unit
      const relink = (a) =>
        (!a.carrierId && !a.documentedOnly) ||
        (a.carrierId && known.get(a.carrierId)?.source === FROM_RADIO_UNIT && !matches(u, known.get(a.carrierId)));
      if (list.length && !list.some(relink)) return raw;
      const carrier = carrierFor(u);
      if (!carrier) return raw;
      let unit = raw;
      if (!list.length) unit = addCarrierAssignment(raw, carrier.id, u.ports.map((p) => p.id));
      else unit = { ...raw, carrierAssignments: list.map((a) => (relink(a) ? { ...a, carrierId: carrier.id } : a)) };
      // the power: the unit's rating split equally, unless the user entered how
      const linked = assignmentsOf(unit).filter((a) => a.carrierId && a.enabled !== false);
      if (linked.length && (!unit.powerAllocation?.policy || (unit.powerAllocation.policy === "explicit" && noPowerEntered(unit))))
        unit = { ...unit, powerAllocation: { ...(unit.powerAllocation || {}), policy: "equal", shares: unit.powerAllocation?.shares || {} } };
      partChanged = true;
      return unit;
    });
    if (!partChanged) return part;
    sourcesChanged = true;
    return { ...part, radioUnits: next };
  });

  // carriers made from radio units that no unit uses any more
  const used = new Set();
  for (const part of sources) for (const unit of radioUnitsOf(part)) for (const a of assignmentsOf(unit)) if (a.carrierId) used.add(a.carrierId);
  const kept = carriers.filter((c) => c.source !== FROM_RADIO_UNIT || used.has(c.id));
  if (kept.length !== carriers.length) {
    carriers = kept;
    carriersChanged = true;
  }

  if (!sourcesChanged && !carriersChanged) return plan;
  return {
    ...plan,
    ...(sourcesChanged && { sources }),
    ...(carriersChanged && { cellular: { ...(plan.cellular || {}), carriers } }),
  };
}
