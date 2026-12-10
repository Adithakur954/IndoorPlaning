// Asks for a design without freezing the page. Only the newest request matters: an
// older answer that arrives late is discarded. Without Web Workers (or if one cannot
// start) the design is calculated directly, so it always works.
import { designWifiCabling } from "./design.js";
import { applyRustRouteMetrics } from "./rustRouteMetrics.js";
import { buildRustFloorGrids } from "./rustFloorGrid.js";
import { DEFAULT_WIFI_RULES } from "./catalogue.js";
import { assignRacksWithRust } from "./rustRackAssignment.js";

let worker = null;
let failed = false;
let counter = 0;
const waiting = new Map();

function start() {
  if (worker || failed || typeof Worker === "undefined") return worker;
  try {
    worker = new Worker(new URL("./designWorker.js", import.meta.url), { type: "module" });
    worker.onmessage = (event) => {
      const { id, design, error } = event.data;
      const job = waiting.get(id);
      if (!job) return;
      waiting.delete(id);
      if (error) job.reject(new Error(error));
      else job.resolve(design);
    };
    worker.onerror = () => {
      // the worker could not run: finish what is waiting directly and stop using it
      failed = true;
      worker = null;
      for (const [, job] of waiting) job.fallback();
      waiting.clear();
    };
  } catch {
    failed = true;
    worker = null;
  }
  return worker;
}

// Resolves to { design } or { stale: true } when a newer request replaced this one.
export function requestDesign(input, { supersede = true, channel = "design" } = {}) {
  const id = ++counter;
  return new Promise((resolve, reject) => {
    const direct = async () => {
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
        resolve({ design });
      } catch (e) {
        reject(e);
      }
    };
    const w = start();
    if (!w) return direct();
    // every older request is now out of date
    if (supersede) for (const [oldId, job] of waiting) {
      if (job.channel === channel && oldId < id) { waiting.delete(oldId); job.resolve({ stale: true }); }
    }
    waiting.set(id, {
      channel,
      resolve: (design) => resolve({ design }),
      reject,
      fallback: direct,
    });
    try {
      w.postMessage({ id, input });
    } catch {
      waiting.delete(id);
      direct();
    }
  }).then((r) => (r.stale || r.design ? r : r));
}

// Check optimizer proposals through the same Rust-backed production design as
// placed APs. The UI only formats the returned route facts and feasibility.
export async function requestPositionsCabling({ plan, positions = [], ...options }) {
  if (!positions.length) return [];
  const probe = {
    ...plan,
    sources: positions.map((position, index) => ({
      id: position.id ?? `pos-${index}`,
      name: position.name ?? `Position ${index + 1}`,
      kind: "wifi",
      floorId: position.floorId,
      x: position.x,
      z: position.z,
      heightM: position.heightM ?? 2.5,
    })),
  };
  const result = await requestDesign({ plan: probe, ...options }, { supersede: true, channel: "positions" });
  if (!result.design) return [];
  const design = result.design;
  const limit = design.rules.maxPermanentLinkM;
  return probe.sources.map((source) => {
    const run = design.runs.find((candidate) => candidate.apId === source.id);
    return {
      id: source.id,
      name: source.name,
      routed: Boolean(run),
      permanentLinkM: run?.permanentLinkM ?? null,
      rackId: run?.rackId ?? null,
      feasible: Boolean(run) && run.permanentLinkM <= limit,
    };
  });
}
