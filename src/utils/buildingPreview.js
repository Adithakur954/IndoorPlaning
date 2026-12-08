// The building a batch import would give: floors by elevation, counts, height,
// footprint and area, and warnings about floors that do not line up.
//
// Areas and sizes come from geometry only (rooms, walls, the outline), never
// from the picture rectangle: a drawing sheet has margins, title blocks and
// legends, so its size is not the floor's. A floor with a picture only has no
// known area and says so.

import { areaOf } from "./geometry.js";
import { batchFloors, drawingSize } from "./batchImport.js";
import { extentOverlap, geometryExtent } from "./floorAlignment.js";
import { floorStackIssues } from "./buildingCoords.js";

const on = (list, floorId) => (list || []).filter((x) => x.floorId === floorId);

/** Area of one floor and what it is based on: the outline, else the rooms, else unknown. */
export function floorArea({ rooms = [], boundaries = [] }) {
  const outline = boundaries.reduce((s, b) => s + (b.points?.length >= 3 ? areaOf({ shape: "polygon", polygonPoints: b.points }) : 0), 0);
  if (outline > 0) return { areaM2: outline, basis: "building outline" };
  const roomSum = rooms.reduce((s, r) => s + areaOf(r), 0);
  if (roomSum > 0) return { areaM2: roomSum, basis: "sum of rooms" };
  return { areaM2: null, basis: "no geometry (picture only)" };
}

/**
 * The building after the batch: existing floors plus the drawings' floors.
 * Returns { floors: [{ id|key, name, elevationM, clearHeightM, isNew, basement, areaM2, basis, extent, source }],
 *           total, basements, newFloors, heightM, footprint: {widthM, depthM} | null, areaM2, warnings }.
 */
export function buildingPreview(plan, drawings, settings, { minOverlap = 0.5 } = {}) {
  const fromBatch = batchFloors(drawings, settings, plan);
  const byRow = new Map(drawings.map((d) => [d.key, d]));
  const usedExisting = new Set(fromBatch.filter((f) => !f.isNew).map((f) => f.floorId));
  const existing = (plan.floors || []).map((f) => {
    const geometry = { rooms: on(plan.rooms, f.id), interiorWalls: on(plan.interiorWalls, f.id), boundaries: on(plan.boundaries, f.id) };
    const pending = fromBatch.find((x) => !x.isNew && x.floorId === f.id);
    const d = pending && byRow.get(pending.rowKey);
    const replaced = d && d.target === "reconstruct" && d.reconstructMode === "replace" && d.draft;
    const added = d && d.draft && d.importMode !== "image" && d.target !== "background";
    const g = replaced ? d.draft : added ? merge(geometry, d.draft) : geometry;
    const tallest = Math.max(0, ...(g.rooms || []).map((r) => Number(r.height) || 0));
    return {
      id: f.id, name: f.name, elevationM: Number(f.elevation) || 0, clearHeightM: Number(f.clearHeightM) || tallest || null,
      isNew: false, changed: usedExisting.has(f.id), extent: geometryExtent(g), ...floorArea(g), source: pending ? d?.fileName : null,
    };
  });
  const created = fromBatch.filter((f) => f.isNew).map((f) => {
    const d = byRow.get(f.rowKey);
    const g = d?.draft && d.importMode !== "image" ? d.draft : { rooms: [], interiorWalls: [], boundaries: [] };
    const size = d && drawingSize(d);
    return {
      key: f.key, name: f.name, elevationM: f.elevationM, clearHeightM: f.clearHeightM, isNew: true, changed: true,
      extent: geometryExtent(g), ...floorArea(g), source: d?.fileName, sheet: size,
    };
  });
  const floors = [...existing, ...created]
    .map((f) => ({ ...f, basement: f.elevationM < 0 }))
    .sort((a, b) => a.elevationM - b.elevationM);
  const warnings = [];
  // floors that do not overlap the largest floor were probably drawn from another origin
  const withExtent = floors.filter((f) => f.extent);
  const reference = withExtent.toSorted((a, b) => b.extent.width * b.extent.depth - a.extent.width * a.extent.depth)[0];
  for (const f of withExtent) {
    if (f === reference || !f.changed) continue;
    const overlap = extentOverlap(f.extent, reference.extent);
    if (overlap != null && overlap < minOverlap)
      warnings.push(`${f.name} overlaps ${reference.name} by ${Math.round(overlap * 100)} % only: use optional alignment before importing.`);
  }
  const stack = { floors: floors.map((f) => ({ id: f.id || f.key, name: f.name, elevation: f.elevationM })), rooms: [], boundaries: [], interiorWalls: [] };
  for (const issue of floorStackIssues(stack)) warnings.push(issue);
  for (const f of floors) if (f.isNew && f.areaM2 == null) warnings.push(`${f.name}: no geometry yet, so its area is not known (the sheet size is not the floor area).`);
  const top = floors.at(-1), bottom = floors[0];
  const all = withExtent.map((f) => f.extent);
  const footprint = all.length
    ? (() => {
        const x0 = Math.min(...all.map((e) => e.x)), z0 = Math.min(...all.map((e) => e.z));
        const x1 = Math.max(...all.map((e) => e.x + e.width)), z1 = Math.max(...all.map((e) => e.z + e.depth));
        return { widthM: x1 - x0, depthM: z1 - z0 };
      })()
    : null;
  const known = floors.filter((f) => f.areaM2 != null);
  return {
    floors,
    total: floors.length,
    basements: floors.filter((f) => f.basement).length,
    newFloors: created.length,
    heightM: top ? top.elevationM + (top.clearHeightM || 0) - bottom.elevationM : 0,
    footprint,
    areaM2: known.reduce((s, f) => s + f.areaM2, 0),
    areaFloors: known.length,
    warnings,
  };
}

const merge = (a, b) => ({
  rooms: [...(a.rooms || []), ...(b.rooms || [])],
  interiorWalls: [...(a.interiorWalls || []), ...(b.interiorWalls || [])],
  boundaries: [...(a.boundaries || []), ...(b.boundaries || [])],
});
