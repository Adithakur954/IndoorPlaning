// Wi-Fi AP optimiser: which candidate AP positions can be cabled. An AP takes its data and its power (PoE) from a
// switch port over one copper run, so a position whose run to the nearest rack is longer than the permanent-link
// limit (90 m by default) cannot be installed as drawn. Such positions are left out before the optimiser runs, with
// the reason shown in the candidate preview. The length is measured as the cabling design measures a run
// (positionLinkLengths in infra/wifi/design.js). With no rack placed, nothing is left out and that is said.
// Wi-Fi only: the cellular design has its own feeder (coax) losses.
import { positionLinkLengths } from "../infra/wifi/design.js";
import { DEFAULT_WIFI_RULES } from "../infra/wifi/catalogue.js";

export const CABLE_REACH_REASON = "cable";

export function cablingInputs(plan) {
  const cabling = plan.cabling || {};
  return {
    racks: (cabling.racks || []).filter((r) => !r.suggested),
    risers: cabling.risers || [],
    pathway: cabling.pathway || {},
    rules: { ...DEFAULT_WIFI_RULES, ...(cabling.rules || {}) },
  };
}

// generated: generateAllCandidates(...) output. Returns the same shape with the out-of-reach positions moved to
// `rejected` (reason "cable") and a `cabling` summary: { checked, racks, limitM, beyond, floorsWithout }.
export function withCablingReach(plan, generated) {
  const { racks, risers, pathway, rules } = cablingInputs(plan);
  const limitM = rules.maxPermanentLinkM;
  if (!racks.length || !generated?.valid?.length)
    return { ...generated, cabling: { checked: false, racks: 0, limitM, beyond: 0, floorsWithout: [] } };
  const reach = positionLinkLengths({
    plan, racks, risers, pathway, rules,
    positions: generated.valid.map((c) => ({ id: c.id, floorId: c.floorId, x: c.x, z: c.z, heightM: c.heightM })),
  });
  const valid = [];
  const rejected = [...generated.rejected];
  generated.valid.forEach((c, i) => {
    const r = reach[i];
    if (r.permanentLinkM <= limitM) valid.push({ ...c, cableM: r.permanentLinkM, rackId: r.rackId });
    else rejected.push({ ...c, reason: CABLE_REACH_REASON,
      reasonText: Number.isFinite(r.permanentLinkM)
        ? `cable to the nearest rack would be ${r.permanentLinkM} m, over the ${limitM} m link limit`
        : "no cable route to any rack (no rack on this floor and no riser to one)" });
  });
  const beyond = generated.valid.length - valid.length;
  const floorsWith = new Set(valid.map((c) => c.floorId));
  const floorsWithout = [...new Set(generated.valid.map((c) => c.floorId))].filter((f) => !floorsWith.has(f));
  const byReason = { ...generated.stats.byReason, ...(beyond ? { [CABLE_REACH_REASON]: beyond } : {}) };
  return {
    valid,
    rejected,
    stats: { valid: valid.length, rejected: rejected.length, byReason },
    cabling: { checked: true, racks: racks.length, limitM, beyond, floorsWithout },
  };
}
