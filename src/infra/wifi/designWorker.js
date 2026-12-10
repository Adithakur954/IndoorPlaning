// Runs the Wi-Fi cabling design off the page's main thread. The worker lives as long
// as the page, so its routing cache survives between calculations: after the first
// one, a small change (an AP or a rack moved) is quick.
import { designWifiCabling } from "./design.js";
import { applyRustRouteMetrics } from "./rustRouteMetrics.js";
import { buildRustFloorGrids } from "./rustFloorGrid.js";
import { DEFAULT_WIFI_RULES } from "./catalogue.js";
import { assignRacksWithRust } from "./rustRackAssignment.js";

self.onmessage = async (event) => {
  const { id, input } = event.data;
  try {
    const routingGrids = await buildRustFloorGrids({ ...input, rules: { ...DEFAULT_WIFI_RULES, ...(input.rules || {}) } });
    const rules = { ...DEFAULT_WIFI_RULES, ...(input.rules || {}) };
    const useRustSharing = rules.trayShareFactor < 1 && routingGrids.size > 0;
    const forcedRackByAp = await assignRacksWithRust(input, routingGrids);
    const rustAuthority = routingGrids.size > 0 && forcedRackByAp != null;
    let design = designWifiCabling({ ...input, routingGrids, forcedRackByAp, disableSharedRouting: useRustSharing,
      deferRustLengths: rustAuthority, deferRustSwitchPacking: rustAuthority, deferRustNetworkTopology: rustAuthority });
    design = await applyRustRouteMetrics(design, input, routingGrids);
    if (design.__rustEngineeringFailed) design = designWifiCabling(input);
    if (useRustSharing && design.__rustSharedApplied === false) {
      design = await applyRustRouteMetrics(designWifiCabling({ ...input, routingGrids, forcedRackByAp }), input, routingGrids);
      if (design.__rustEngineeringFailed) design = designWifiCabling(input);
    }
    delete design.__rustSharedApplied;
    delete design.__rustEngineeringFailed;
    self.postMessage({ id, design });
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
