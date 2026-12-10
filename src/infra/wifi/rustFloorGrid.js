import { floorRoutingInput } from "../core/planGeometry.js";
import { buildWifiFloorGrid, routeWifiGridBatch } from "./engineeringService.js";

const point = ({ x, z }) => ({ x: Number(x), z: Number(z) });

function requestFor(input, cellM) {
  const { bounds, footprintPolygons, holes = [], walls, trays, noGo, columns } = input;
  const traySegments = trays.flatMap((tray) => (tray.points || []).slice(1).map((p, i) => ({
    a: point(tray.points[i]), b: point(p), kind: tray.kind,
  })));
  const columnPolygons = columns.map((c) => [
    { x: c.x0, z: c.z0 }, { x: c.x1, z: c.z0 }, { x: c.x1, z: c.z1 }, { x: c.x0, z: c.z1 },
  ]);
  return {
    bounds: { min_x: bounds.minX, max_x: bounds.maxX, min_z: bounds.minZ, max_z: bounds.maxZ },
    cell_m: cellM,
    footprint: footprintPolygons,
    walls: walls.map((w) => ({ a: point(w.a), b: point(w.b), policy: w.policy })),
    trays: traySegments,
    no_go: [...noGo, ...holes, ...columnPolygons],
  };
}

function gridFrom(result, request) {
  const grid = {
    // the service keeps the grid under this id: routing requests send it instead of the grid itself
    gridId: result.grid_id || null,
    request,
    nx: result.nx, nz: result.nz, cellM: result.cell_m,
    minX: result.min_x, minZ: result.min_z,
    allowed: Uint8Array.from(result.allowed, (v) => v ? 1 : 0),
    crossRight: Uint8Array.from(result.cross_right), crossDown: Uint8Array.from(result.cross_down),
    trayRight: Uint8Array.from(result.tray_right), trayDown: Uint8Array.from(result.tray_down),
  };
  grid.centerX = (ix) => grid.minX + (ix + 0.5) * grid.cellM;
  grid.centerZ = (iz) => grid.minZ + (iz + 0.5) * grid.cellM;
  return grid;
}

// A floor's routing grid depends only on its building geometry, the pathway settings and the cell size, never
// on where racks or APs are. Rust builds it once per such state (about a second on a large floor, ~1 MB); the
// copy is kept for the life of the page or worker, so moving a rack or an AP only asks Rust for the routes.
const MAX_CACHED_GRIDS = 24;
const gridCache = new Map(); // request text -> grid
export const clearRustGridCache = () => gridCache.clear();
async function floorGrid(request) {
  const key = JSON.stringify(request);
  const hit = gridCache.get(key);
  if (hit) {
    gridCache.delete(key); // most recently used last
    gridCache.set(key, hit);
    return hit;
  }
  const grid = gridFrom(await buildWifiFloorGrid(request), request);
  gridCache.set(key, grid);
  while (gridCache.size > MAX_CACHED_GRIDS) gridCache.delete(gridCache.keys().next().value);
  return grid;
}

// The routing costs of a request (with a grid id) and the full grid (the fallback, ~1 MB on a large floor).
const costsOf = (rules) => ({
  cross_penalty_m: rules.crossPenaltyM, permit_penalty_m: rules.permitPenaltyM,
  tray_factor: rules.trayFactor, turn_penalty_m: rules.turnPenaltyM,
});
export const fullGridRequest = (grid, rules) => ({
  nx: grid.nx, nz: grid.nz, cell_m: grid.cellM, min_x: grid.minX, min_z: grid.minZ,
  allowed: Array.from(grid.allowed, Boolean), cross_right: Array.from(grid.crossRight),
  cross_down: Array.from(grid.crossDown), tray_right: Array.from(grid.trayRight), tray_down: Array.from(grid.trayDown),
  start: 0, target: 0, ...costsOf(rules),
});
// Calls a routing endpoint with the grid's id; the full grid is sent only when the service cannot use the id: it
// restarted and no longer has the grid (409, the grid is registered again for the next request) or it is an older
// build without stored grids. The answer is the same either way.
export async function withGrid(grid, rules, call, body) {
  if (grid.gridId) {
    try {
      return await call({ grid_id: grid.gridId, costs: costsOf(rules), ...body });
    } catch (error) {
      if (error?.name === "AbortError" || ![400, 409, 422].includes(error?.status)) throw error;
      if (error.status === 409 && grid.request) buildWifiFloorGrid(grid.request).catch(() => {});
    }
  }
  return call({ grid: fullGridRequest(grid, rules), ...body });
}

// Returns Rust-built grids keyed by floor. A null result means use the offline
// JavaScript fallback; one bad floor does not prevent the other floors routing.
export async function buildRustFloorGrids({ plan, racks = [], risers = [], pathway = {}, rules = {} }) {
  const grids = new Map();
  await Promise.all((plan?.floors || []).map(async (floor) => {
    const input = floorRoutingInput(plan, floor.id, pathway);
    if (!input) return;
    try {
      const grid = await floorGrid(requestFor(input, rules.cellM || 0.5));
      const floorAps = (plan.sources || []).filter((s) => s.floorId === floor.id && s.kind === "wifi");
      const floorRacks = racks.filter((r) => r.floorId === floor.id);
      const floorRisers = risers.filter((r) => !r.floorIds || r.floorIds.includes(floor.id));
      const pairMap = new Map();
      const addPair = (source, target) => {
        if (!source || !target) return;
        if (![source.x, source.z, target.x, target.z].every((value) => Number.isFinite(Number(value)))) return;
        const key = `${source.x},${source.z}|${target.x},${target.z}`;
        pairMap.set(key, [source, target]);
      };
      // Only request directed endpoint pairs consumed by rack assignment,
      // edited routes and MDF/IDF topology. All-pairs routing needlessly
      // repeated Dijkstra work and forced large projects back to JS.
      for (const ap of floorAps) {
        const compatibleRisers = floorRisers.filter((riser) => !riser.floorIds
          || riser.floorIds.includes(floor.id));
        for (const rack of floorRacks) addPair(rack, ap);
        for (const riser of compatibleRisers) addPair(riser, ap);
        const waypoints = (pathway?.routeEdits?.[ap.id]?.waypoints || []);
        if (waypoints.length) {
          for (const rack of floorRacks) {
            const stops = [rack, ...waypoints, ap];
            for (let i = 0; i < stops.length - 1; i++) addPair(stops[i], stops[i + 1]);
          }
        }
      }
      for (const rack of floorRacks) {
        for (const other of floorRacks) if (other !== rack) addPair(rack, other);
        for (const riser of floorRisers) { addPair(rack, riser); addPair(riser, rack); }
      }
      const pairs = [...pairMap.values()];
      let routes = new Map();
      let routeComplete = true;
      if (pairs.length > 0) {
        const chunks = [];
        const sourceGroups = new Map();
        for (const pair of pairs) {
          const key = `${pair[0].x},${pair[0].z}`;
          (sourceGroups.get(key) || sourceGroups.set(key, []).get(key)).push(pair);
        }
        let chunk = [];
        for (const group of sourceGroups.values()) {
          for (let offset = 0; offset < group.length; offset += 256) {
            const part = group.slice(offset, offset + 256);
            if (chunk.length && chunk.length + part.length > 256) {
              chunks.push(chunk); chunk = [];
            }
            if (part.length > 256) {
              chunks.push(part);
            } else chunk.push(...part);
          }
        }
        if (chunk.length) chunks.push(chunk);
        const batches = await Promise.all(chunks.map((chunk) => withGrid(grid, rules, routeWifiGridBatch, {
          pairs: chunk.map(([source, target]) => ({ source: point(source), target: point(target) })),
        }).then((result) => ({ chunk, result }))));
        for (const { chunk, result } of batches) for (let offset = 0; offset < result.routes.length; offset++) {
          const route = result.routes[offset]; const [source, target] = chunk[offset];
          if (!route) continue;
          routes.set(`${source.x},${source.z}|${target.x},${target.z}`, {
            cells: route.cells, edges: route.edges, horizontalM: route.horizontal_m,
            crossings: route.crossings, permittedCrossings: route.permitted_crossings,
            penetrations: route.penetrations, onTrayM: route.on_tray_m,
            snapM: route.snap_m, gridM: route.edges.length * grid.cellM,
            crossingPoints: route.crossing_points || [],
          });
        }
      }
      grids.set(floor.id, { input, grid, routes, routeComplete });
    } catch {
      // Preserve offline and partially reachable floor behavior.
    }
  }));
  return grids;
}
