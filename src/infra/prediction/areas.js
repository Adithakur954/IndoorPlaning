// Prediction areas: where receivers are evaluated. The configuration is kept
// in the project (plan.rf.predictionArea) and built from the authoritative CAD
// geometry (rooms with their holes, building outlines):
//   scope:            "all" floors | "current" floor | "selected" floors (floorIds)
//   rooms:            [roomId]  only these rooms (empty: the whole floor)
//   excludeRoomIds:   [roomId]  rooms left out (rooms set to "excluded" always are)
//   polygons:         [{ id, floorId, points }]  drawn regions to predict
//   excludePolygons:  [{ id, floorId, points }]  drawn regions left out
//
// The current workers simulate each floor's bounding rectangle; areas are
// applied when results are read (statistics, display). That is reported as
// region mode "masked" so a masked region is never presented as simulated.

import { boundaryAreas, pointsOf } from "../../utils/geometry.js";
import { inSpans, spansAt } from "./statistics.js";

export const DEFAULT_AREA = Object.freeze({ scope: "all", floorIds: [], rooms: [], excludeRoomIds: [], polygons: [], excludePolygons: [] });

export const areaConfig = (plan) => ({ ...DEFAULT_AREA, ...(plan?.rf?.predictionArea || {}) });

/** Wi-Fi, a run on some floors: whether the other floors' APs are simulated too (their signal reaches the chosen
 * floors through the slabs, as in the building). Default yes; only an explicit "no" leaves them out. */
export const includesOtherFloorAps = (config) => config?.includeOtherFloorAps !== false;

/** The floors a run covers for a configuration (null = every floor). */
export function areaFloorIds(plan, config, currentFloorId) {
  if (config.scope === "current") return currentFloorId ? [currentFloorId] : null;
  if (config.scope === "selected") {
    const ids = (config.floorIds || []).filter((id) => (plan.floors || []).some((f) => f.id === id));
    return ids.length ? ids : null;
  }
  return null;
}

const ring = (pts) => pts.map((p) => ({ x: Number(p.x), z: Number(p.z) }));

/** Contract `receivers.areas` for the floors of a run. */
export function buildAreas(plan, config, floorIds) {
  const floors = (plan.floors || []).filter((f) => !floorIds || floorIds.includes(f.id));
  return floors.map((f) => {
    const rooms = (plan.rooms || []).filter((r) => r.floorId === f.id);
    const chosen = (config.rooms || []).length ? rooms.filter((r) => config.rooms.includes(r.id)) : [];
    const drawn = (config.polygons || []).filter((p) => p.floorId === f.id && p.points?.length >= 3);
    let include;
    let source;
    if (chosen.length || drawn.length) {
      include = [
        ...chosen.map((r) => ({ id: r.id, outer: ring(pointsOf(r)), ...(r.holes?.length ? { holes: r.holes.map(ring) } : {}) })),
        ...drawn.map((p) => ({ id: p.id, outer: ring(p.points) })),
      ];
      source = drawn.length && !chosen.length ? "drawn" : "rooms";
    } else {
      const outlines = boundaryAreas(plan, f.id);
      const base = outlines.length ? outlines : rooms;
      include = base.map((a) => ({ id: a.id, outer: ring(pointsOf(a)), ...(a.holes?.length ? { holes: a.holes.map(ring) } : {}) }));
      source = outlines.length ? "boundary" : "floor";
    }
    const exclude = [
      ...rooms
        .filter((r) => r.receiverGrid === "excluded" || (config.excludeRoomIds || []).includes(r.id))
        .map((r) => ({ id: r.id, outer: ring(pointsOf(r)) })),
      ...(config.excludePolygons || []).filter((p) => p.floorId === f.id && p.points?.length >= 3).map((p) => ({ id: p.id, outer: ring(p.points) })),
    ];
    return { floorId: f.id, include: include.filter((p) => p.outer.length >= 3), ...(exclude.length ? { exclude } : {}), source };
  });
}

/**
 * Per-cell mask of a radio-map grid for one floor's area: 1 = in the area,
 * 0 = outside every area polygon, 2 = excluded on purpose. Row-major z,x
 * (the radio map's order).
 */
export function areaMask(grid, area) {
  const out = new Uint8Array(grid.nx * grid.nz);
  if (!area) return out;
  for (let r = 0; r < grid.nz; r++) {
    const z = grid.zCentersM[r];
    // the polygons' x-intervals on this row, once (scanline)
    const inc = spansAt(area.include || [], z),
      exc = spansAt(area.exclude || [], z);
    for (let c = 0; c < grid.nx; c++) {
      const x = grid.xCentersM[c];
      const i = r * grid.nx + c;
      if (!inc.length || !inSpans(inc, x)) out[i] = 0;
      else if (exc.length && inSpans(exc, x)) out[i] = 2;
      else out[i] = 1;
    }
  }
  return out;
}

/** How an area is treated by a worker: "simulated" (worker masks) or "masked" (applied when results are read). */
export const regionMode = (caps) =>
  (caps?.workers || []).some((w) => w.areaMasking === true) ? "simulated" : "masked";

/** A short description of the configured areas for the UI and reports. */
export function describeAreas(plan, config, currentFloorId) {
  const floorIds = areaFloorIds(plan, config, currentFloorId);
  const floors = floorIds ? floorIds.length : (plan.floors || []).length;
  const parts = [`${floors} floor(s)`];
  if (config.rooms?.length) parts.push(`${config.rooms.length} selected room(s)`);
  if (config.polygons?.length) parts.push(`${config.polygons.length} drawn region(s)`);
  const excluded = (plan.rooms || []).filter((r) => r.receiverGrid === "excluded").length + (config.excludeRoomIds?.length || 0);
  if (excluded) parts.push(`${excluded} excluded room(s)`);
  if (config.excludePolygons?.length) parts.push(`${config.excludePolygons.length} excluded region(s)`);
  return parts.join(" · ");
}
