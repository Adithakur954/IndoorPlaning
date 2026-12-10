import { assignWifiRacks } from "./engineeringService.js";
import { floorRoutingInput } from "../core/planGeometry.js";
import { DEFAULT_WIFI_RULES } from "./catalogue.js";
import { physicalWifiAps } from "./design.js";
import { wifiHeights } from "./route3d.js";
import { withDefaults } from "../core/pathway.js";

// Build the same per-rack candidate set used by the full design, then let Rust
// apply the regret ordering and rack capacities before the production design is
// assembled. A null result signals offline fallback to the JS assignment path.
export async function assignRacksWithRust(input, routingGrids) {
  if (!routingGrids?.size) return null;
  const rules = { ...DEFAULT_WIFI_RULES, ...(input.rules || {}) };
  const floors = new Set((input.plan?.floors || []).map((floor) => floor.id));
  const aps = physicalWifiAps((input.plan?.sources || []).filter((source) => floors.has(source.floorId)), input.pathway?.routeEdits || {});
  const requiredFloors = new Set([
    ...aps.map((ap) => ap.floorId),
    ...(input.racks || []).map((rack) => rack.floorId),
  ]);
  if ([...requiredFloors].some((floorId) => floorRoutingInput(input.plan, floorId, input.pathway)
    && !routingGrids.has(floorId))) return null;
  if ([...routingGrids.values()].some((entry) => !entry.routeComplete)) return null;
  const heights = wifiHeights({ plan: input.plan, pathway: withDefaults(input.pathway || {}), rules, floorInput: (id) => routingGrids.get(id)?.input });
  const floorElevation = (id) => Number((input.plan?.floors || []).find((floor) => floor.id === id)?.elevation) || 0;
  const candidates = [];
  for (const ap of aps) {
    const choices = [];
    const apDrop = Math.abs(heights.tray(ap.floorId).value - heights.ap(ap).value);
    for (const rack of input.racks || []) {
      const riserChoices = rack.floorId === ap.floorId
        ? [null]
        : (input.risers || []).filter((riser) => !riser.floorIds || (riser.floorIds.includes(ap.floorId) && riser.floorIds.includes(rack.floorId)));
      for (const riser of riserChoices) {
        const rackDrop = Math.abs(heights.tray(rack.floorId).value - heights.rackPort(rack, heights.tray(rack.floorId).value).value);
        let horizontal = 0; let vertical = apDrop + rackDrop;
        if (rack.floorId === ap.floorId) {
          const direct = routingGrids.get(ap.floorId)?.routes.get(`${rack.x},${rack.z}|${ap.x},${ap.z}`);
          if (direct) horizontal = direct.horizontalM;
          else continue;
        } else {
          if (!riser) continue;
          const apLeg = routingGrids.get(ap.floorId)?.routes.get(`${riser.x},${riser.z}|${ap.x},${ap.z}`);
          const rackLeg = routingGrids.get(rack.floorId)?.routes.get(`${rack.x},${rack.z}|${riser.x},${riser.z}`);
          if (!apLeg || !rackLeg) continue;
          horizontal = apLeg.horizontalM + rackLeg.horizontalM;
          vertical += Math.abs(floorElevation(ap.floorId) + heights.tray(ap.floorId).value - floorElevation(rack.floorId) - heights.tray(rack.floorId).value);
          vertical += Number(riser.extraVerticalM) > 0 ? Number(riser.extraVerticalM) : 0;
        }
        const permanent = (horizontal + vertical + rules.apLoopM + rules.rackLoopM) * (1 + rules.slackFraction);
        choices.push({ rack_id: rack.id, riser_id: riser?.id ?? null, permanent_link_m: permanent });
      }
    }
    candidates.push({ id: ap.id, label: ap.name || ap.id, candidates: choices });
  }
  try {
    const result = await assignWifiRacks({
      racks: (input.racks || []).map((rack) => ({ id: rack.id, max_aps: Number.isFinite(rack.maxAps) ? rack.maxAps : null })),
      aps: candidates,
    });
    return new Map((result.assignments || []).map((assignment) => [assignment.ap_id, { rackId: assignment.rack_id, riserId: assignment.riser_id }]));
  } catch {
    return null;
  }
}
