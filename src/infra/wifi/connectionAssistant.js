// Interactive Wi-Fi connection recommendations.
//
// Wi-Fi is a structured Ethernet network: an AP has one home-run to a PoE
// switch in a rack (possibly through a declared riser). This module deliberately
// does not import or understand Cellular/DAS components such as splitters,
// couplers, feeders or RF antennas.
import { designWifiCabling, physicalWifiAps } from "./design.js";
import { DEFAULT_WIFI_CATALOGUE, DEFAULT_WIFI_RULES } from "./catalogue.js";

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
}) {
  const ap = (plan?.sources || []).find((s) => s.id === apId && s.kind === "wifi");
  if (!ap) return [];
  const rules = { ...DEFAULT_WIFI_RULES, ...overrides };
  const existing = (currentDesign?.runs || []).filter((r) => r.apId !== apId);
  const usedByRack = new Map();
  for (const run of existing) usedByRack.set(run.rackId, (usedByRack.get(run.rackId) || 0) + 1);

  const probe = { ...plan, sources: [ap] };
  return racks.map((rack) => {
    let design;
    try {
      design = designWifiCabling({ plan: probe, racks: [rack], risers, pathway, catalogue, rules });
    } catch (error) {
      return {
        rackId: rack.id,
        rackName: label(rack),
        floorId: rack.floorId,
        routed: false,
        usable: false,
        permanentLinkM: null,
        reasons: [error.message || "Wi-Fi catalogue or routing error"],
      };
    }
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
    return {
      rackId: rack.id,
      rackName: label(rack),
      floorId: rack.floorId,
      sameFloor,
      routed,
      usable,
      permanentLinkM: run?.permanentLinkM ?? null,
      switchName: design.racks.find((r) => r.rackId === rack.id)?.switchName || null,
      reasons,
      // Same-floor targets are preferred; route length is the primary cost.
      score: (run?.permanentLinkM ?? Number.POSITIVE_INFINITY) + (sameFloor ? 0 : 5),
    };
  }).sort((a, b) => Number(a.usable) - Number(b.usable) || a.score - b.score || a.rackName.localeCompare(b.rackName));
}

export const wifiPhysicalConnectionSummary = () =>
  "AP → Ethernet home-run → PoE switch/patch panel → rack → fibre uplink (when an IDF is used)";

