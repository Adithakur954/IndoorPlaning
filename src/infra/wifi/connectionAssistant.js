// Interactive Wi-Fi connection recommendations.
//
// Wi-Fi is a structured Ethernet network: an AP has one home-run to a PoE
// switch in a rack (possibly through a declared riser). This module deliberately
// does not import or understand Cellular/DAS components such as splitters,
// couplers, feeders or RF antennas.
import { designWifiCabling, physicalWifiAps } from "./design.js";
import { DEFAULT_WIFI_CATALOGUE, DEFAULT_WIFI_RULES } from "./catalogue.js";
import { requestDesign } from "./designClient.js";
import { rankWifiConnections } from "./engineeringService.js";

const label = (x) => x?.name || x?.id || "Rack";

/**
 * Rank rack connection targets for one placed Wi-Fi AP.
 *
 * The result is advisory: it never changes the plan or automatically connects
 * anything. A candidate is usable only when the normal Wi-Fi cabling engine can
 * route the AP and the rack still has capacity. PoE/switch errors are surfaced
 * as reasons so the user can choose a different rack or switch profile.
 */
export function recommendWifiConnections({
  plan,
  apId,
  racks = [],
  risers = [],
  pathway = {},
  catalogue = DEFAULT_WIFI_CATALOGUE,
  rules: overrides = {},
  currentDesign = null,
  candidateDesigns = null,
}) {
  const ap = (plan?.sources || []).find((s) => s.id === apId && s.kind === "wifi");
  if (!ap) return [];
  const rules = { ...DEFAULT_WIFI_RULES, ...overrides };
  const existing = (currentDesign?.runs || []).filter((r) => r.apId !== apId);
  const usedByRack = new Map();
  for (const run of existing) usedByRack.set(run.rackId, (usedByRack.get(run.rackId) || 0) + 1);

  const probe = { ...plan, sources: [ap] };
  return racks.map((rack) => {
    let design = candidateDesigns?.get(rack.id);
    try {
      if (!candidateDesigns) design = designWifiCabling({ plan: probe, racks: [rack], risers, pathway, catalogue, rules });
    } catch (error) {
      return {
        rackId: rack.id,
        rackName: label(rack),
        floorId: rack.floorId,
        routed: false,
        usable: false,
        permanentLinkM: null,
        capacityUsed: usedByRack.get(rack.id) || 0,
        capacityLimit: Number.isFinite(rack.maxAps) ? rack.maxAps : null,
        checkErrors: [error.message || "Wi-Fi catalogue or routing error"],
        reasons: [error.message || "Wi-Fi catalogue or routing error"],
      };
    }
    if (!design) return {
      rackId: rack.id, rackName: label(rack), floorId: rack.floorId,
      routed: false, usable: false, permanentLinkM: null,
      capacityUsed: usedByRack.get(rack.id) || 0,
      capacityLimit: Number.isFinite(rack.maxAps) ? rack.maxAps : null,
      checkErrors: [],
      reasons: ["no permitted Ethernet route from this rack (check the riser, walls and ceiling pathway)"],
      score: Number.POSITIVE_INFINITY,
    };
    const run = design.runs.find((r) => r.apId === ap.id);
    const errors = design.violations
      .filter((v) => v.severity === "error")
      .map((v) => v.message);
    const capacity = Number.isFinite(rack.maxAps) ? rack.maxAps : Infinity;
    const used = usedByRack.get(rack.id) || 0;
    const capacityOk = used < capacity;
    const routed = Boolean(run);
    const lengthOk = routed && run.permanentLinkM <= rules.maxPermanentLinkM;
    const usable = routed && lengthOk && capacityOk && errors.length === 0;
    const reasons = [];
    if (!routed) reasons.push("no permitted Ethernet route from this rack (check the riser, walls and ceiling pathway)");
    if (routed && !lengthOk) reasons.push(`permanent link is ${run.permanentLinkM} m; limit is ${rules.maxPermanentLinkM} m`);
    if (!capacityOk) reasons.push(`rack capacity is full (${used}/${capacity} APs)`);
    reasons.push(...errors.filter((message) => !reasons.includes(message)));
    const sameFloor = rack.floorId === ap.floorId;
    const capacityLimit = Number.isFinite(rack.maxAps) ? rack.maxAps : null;
    return {
      rackId: rack.id,
      rackName: label(rack),
      floorId: rack.floorId,
      sameFloor,
      routed,
      usable,
      permanentLinkM: run?.permanentLinkM ?? null,
      capacityUsed: used,
      capacityLimit,
      checkErrors: errors,
      switchName: design.racks.find((r) => r.rackId === rack.id)?.switchName || null,
      reasons,
      // Same-floor targets are preferred; route length is the primary cost.
      score: (run?.permanentLinkM ?? Number.POSITIVE_INFINITY) + (sameFloor ? 0 : 5),
    };
  }).sort((a, b) => Number(a.usable) - Number(b.usable) || a.score - b.score || a.rackName.localeCompare(b.rackName));
}

// Production recommendations use the same Rust-backed design workflow as the
// cabling panel. The synchronous function above remains available as a reference
// for offline callers and parity tests.
export async function requestWifiConnectionRecommendations(options) {
  const { plan, apId, racks = [], risers = [], pathway = {}, catalogue, rules } = options;
  const ap = (plan?.sources || []).find((source) => source.id === apId && source.kind === "wifi");
  if (!ap) return [];
  const probe = { ...plan, sources: [ap] };
  const designs = new Map();
  await Promise.all(racks.map(async (rack) => {
    try {
      const result = await requestDesign({ plan: probe, racks: [{ ...rack, maxAps: undefined }], risers, pathway, catalogue, rules }, { supersede: false, channel: "recommendations" });
      if (result.design) designs.set(rack.id, result.design);
    } catch { /* The ranker reports a candidate with no route when the service is unavailable. */ }
  }));
  const candidates = recommendWifiConnections({ ...options, candidateDesigns: designs });
  try {
    const ranked = await rankWifiConnections({ max_permanent_link_m: options.rules?.maxPermanentLinkM ?? DEFAULT_WIFI_RULES.maxPermanentLinkM,
      candidates: candidates.map((candidate) => ({
      rack_id: candidate.rackId, rack_name: candidate.rackName, floor_id: candidate.floorId,
      same_floor: Boolean(candidate.sameFloor), routed: candidate.routed, usable: candidate.usable,
      permanent_link_m: candidate.permanentLinkM, reasons: candidate.reasons,
      capacity_used: candidate.capacityUsed, capacity_limit: candidate.capacityLimit,
      check_errors: candidate.checkErrors,
    })) });
    const byId = new Map(candidates.map((candidate) => [candidate.rackId, candidate]));
    return ranked.candidates.map((candidate) => {
      const original = byId.get(candidate.rack_id);
      return original && { ...original, usable: candidate.usable, reasons: candidate.reasons };
    }).filter(Boolean);
  } catch {
    return candidates;
  }
}

export const wifiPhysicalConnectionSummary = () =>
  "AP → Ethernet home-run → PoE switch/patch panel → rack → fibre uplink (when an IDF is used)";

