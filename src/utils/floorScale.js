// Correct the size of one floor after import: a wrong A-B / C-D length makes everything on
// the floor too big or too small, so everything on it is resized together, about the top left
// corner of its picture. Across (x) and up-down (z) have their own factor, as at import.
// Resized: picture, walls, rooms, doors, windows, furniture, outline, dimensions, drawn
// regions, equipment places and cable routes. Not resized: other floors, heights, wall
// thickness, equipment itself (model, power, direction), ports and typed cable lengths.

import { twoLengthScale } from "./scaleCalibration.js";
import { pointsOf } from "./geometry.js";
import { geometryExtent } from "./floorAlignment.js";
import { arcPoints } from "./cadTools.js";
import { wallKey } from "../infra/core/pathway.js";
import { isValidAlignment, isValidLatLng } from "./geographicAlignment.js";

const SIDES = ["north", "east", "south", "west"];
const round = (v) => Math.round(v * 1e6) / 1e6;
const same = (a, b) => Math.abs(a / b - 1) < 1e-6;
const dist = (a, b) => Math.hypot(b.x - a.x, b.z - a.z);

/**
 * Factors { kx, kz } from the lines A-B and C-D (plan points) and their real lengths in metres.
 * One length alone resizes both directions by the same factor. Null when nothing usable is given.
 */
export function floorScaleFactors({ A, B, C, D, ab, cd }) {
  const one = (p, q, length) => (length > 0 && p && q && dist(p, q) > 0.01 ? length / dist(p, q) : null);
  let kx, kz;
  if (ab > 0 && cd > 0) {
    const mm = (p) => [p.x * 1000, p.z * 1000]; // the shared calculation wants lines of some length
    const two = A && B && C && D && twoLengthScale(mm(A), mm(B), ab, mm(C), mm(D), cd);
    if (!two) return null;
    kx = 1000 / two.xPxPerM;
    kz = 1000 / two.yPxPerM;
  } else kx = kz = one(A, B, ab) ?? one(C, D, cd);
  if (!(kx >= 0.01 && kx <= 100 && kz >= 0.01 && kz <= 100)) return null;
  return same(kx, kz) ? { kx, kz: kx } : { kx, kz };
}

/** Extent { x, z, width, depth } of what is drawn on a floor (its picture when nothing is), or null. */
export function floorExtent(plan, floorId) {
  const on = (key) => (plan[key] || []).filter((x) => x.floorId === floorId);
  const drawn = geometryExtent({ rooms: on("rooms"), interiorWalls: on("interiorWalls"), boundaries: on("boundaries") });
  if (drawn) return drawn;
  const im = plan.images?.[floorId];
  return im?.widthM > 0 && im?.heightM > 0 ? { x: im.offsetX || 0, z: im.offsetZ || 0, width: im.widthM, depth: im.heightM } : null;
}

/** One floor resized, without the shafts it shares with other floors: { plan, move } or { error }. */
function scaleOne(plan, floorId, { kx, kz }) {
  if (!plan.floors.some((f) => f.id === floorId)) return { error: "The floor is not in the project." };
  if (!(kx > 0 && kz > 0)) return { error: "Type the real length." };
  const extent = floorExtent(plan, floorId);
  if (!extent) return { error: "There is nothing drawn on this floor." };
  const uniform = same(kx, kz);
  const image = plan.images?.[floorId];
  const turn = (((image?.rotationDeg || 0) % 180) + 180) % 180;
  const sideways = Math.abs(turn - 90) < 1e-6;
  if (image && !uniform && turn > 1e-6 && !sideways)
    return { error: "The floor picture is turned, so only one length can be corrected. Clear A-B or C-D." };

  const ox = image ? image.offsetX || 0 : extent.x;
  const oz = image ? image.offsetZ || 0 : extent.z;
  const X = (v) => round(ox + (Number(v) - ox) * kx);
  const Z = (v) => round(oz + (Number(v) - oz) * kz);
  const at = (p) => (Array.isArray(p) ? [X(p[0]), Z(p[1])] : { ...p, x: X(p.x), z: Z(p.z) });
  const along = (a, b) => {
    const l = dist(a, b);
    return l > 0 ? Math.hypot((b.x - a.x) * kx, (b.z - a.z) * kz) / l : 1;
  };
  const here = (x) => x?.floorId === floorId;
  const each = (list, fn) => (Array.isArray(list) ? list.map((x) => (here(x) ? fn(x) : x)) : list);
  const withPoints = (x) => ({
    ...x,
    ...(x.x != null && x.z != null ? { x: X(x.x), z: Z(x.z) } : {}),
    ...(x.x1 != null ? { x1: X(x.x1), z1: Z(x.z1), x2: X(x.x2), z2: Z(x.z2) } : {}),
    ...(Array.isArray(x.points) ? { points: x.points.map(at) } : {}),
    ...(Array.isArray(x.polygon) ? { polygon: x.polygon.map(at) } : {}),
  });
  const sized = (x) => ({
    ...withPoints(x),
    ...(x.width != null ? { width: round(x.width * kx) } : {}),
    ...(x.depth != null ? { depth: round(x.depth * kz) } : {}),
  });

  const room = (r) => {
    const out = sized(r);
    if (r.shape === "circle") {
      if (uniform) return r.radius == null ? out : { ...out, radius: round(r.radius * kx) };
      const { radius: _radius, ...rest } = out; // a stretched circle is no longer one
      return { ...rest, shape: "polygon", polygonPoints: pointsOf(r).map(at) };
    }
    if (Array.isArray(r.polygonPoints)) out.polygonPoints = r.polygonPoints.map(at);
    if (Array.isArray(r.holes)) out.holes = r.holes.map((h) => h.map(at));
    return out;
  };

  const roomOf = new Map((plan.rooms || []).map((r) => [r.id, r]));
  const wallOf = new Map((plan.interiorWalls || []).map((w) => [w.id, w]));
  const opening = (o) => {
    const w = wallOf.get(o.wallId);
    const r = roomOf.get(o.roomId);
    let k = null;
    if (w) k = along({ x: +w.x1, z: +w.z1 }, { x: +w.x2, z: +w.z2 });
    else if (r) {
      const pts = pointsOf(r);
      const i = r.shape === "polygon" ? Number(o.edgeIndex) : SIDES.indexOf(o.wallSide);
      if (r.shape !== "circle" && pts[i]) k = along(pts[i], pts[(i + 1) % pts.length]);
    }
    k ??= uniform ? kx : Math.sqrt(kx * kz);
    return {
      ...o,
      ...(o.offset != null ? { offset: round(o.offset * k) } : {}),
      ...(o.width != null ? { width: round(o.width * k) } : {}),
    };
  };

  // the pieces of a curved wall share one record of their arc
  const curves = new Map();
  const curveOf = (c) => {
    if (!curves.has(c.id)) {
      const start = at(c.start), end = at(c.end), through = at(c.through);
      const arc = arcPoints(start, end, through);
      curves.set(c.id, arc ? { ...c, start, end, through, cx: arc.centre.x, cz: arc.centre.z, radius: arc.radius } : null);
    }
    return curves.get(c.id);
  };
  const wall = (w) => {
    const out = withPoints(w);
    if (w.curve) {
      out.curve = curveOf(w.curve);
      if (!out.curve) delete out.curve;
    }
    return out;
  };

  const next = { ...plan };
  next.rooms = each(plan.rooms, room);
  next.interiorWalls = each(plan.interiorWalls, wall);
  next.doors = each(plan.doors, opening);
  next.windows = each(plan.windows, opening);
  next.furniture = each(plan.furniture, sized);
  for (const key of ["boundaries", "dimensions", "wallConflicts", "sources"])
    if (plan[key]) next[key] = each(plan[key], withPoints);
  // a sample placed by GPS is where it was measured, whatever the drawing's scale
  const gps = (l) => isValidAlignment(plan.alignment) && isValidLatLng(l.lat ?? l.latitude, l.lng ?? l.lon ?? l.longitude);
  if (plan.logs) next.logs = each(plan.logs, (l) => (gps(l) ? l : withPoints(l)));
  // a wall whose length was fixed keeps that rule at its corrected length
  if (plan.constraints)
    next.constraints = plan.constraints.map((c) => {
      const w = c.type === "dimension" && wallOf.get(c.wallId);
      return w && here(w) ? { ...c, lengthM: round(c.lengthM * along({ x: +w.x1, z: +w.z1 }, { x: +w.x2, z: +w.z2 })) } : c;
    });

  if (image) {
    // a picture turned by a quarter lies with its own width up-down
    const w = image.widthM * (sideways ? kz : kx), h = image.heightM * (sideways ? kx : kz);
    const cx = X(ox + image.widthM / 2), cz = Z(oz + image.heightM / 2);
    const moved = Math.abs(cx - w / 2) > 1e-5 || Math.abs(cz - h / 2) > 1e-5 || image.offsetX != null;
    next.images = {
      ...plan.images,
      [floorId]: { ...image, widthM: round(w), heightM: round(h), ...(moved ? { offsetX: round(cx - w / 2), offsetZ: round(cz - h / 2) } : {}) },
    };
  }
  if (plan.floorImports)
    next.floorImports = each(plan.floorImports, (f) => f.calibration?.widthM > 0
      ? { ...f, calibration: { ...f.calibration, source: "corrected after import", widthM: f.calibration.widthM * kx, heightM: f.calibration.heightM * kz } }
      : f);

  const area = plan.rf?.predictionArea;
  if (area)
    next.rf = { ...plan.rf, predictionArea: {
      ...area,
      ...(area.polygons ? { polygons: each(area.polygons, withPoints) } : {}),
      ...(area.excludePolygons ? { excludePolygons: each(area.excludePolygons, withPoints) } : {}),
    } };

  const sourceOf = new Map((plan.sources || []).map((s) => [s.id, s]));
  if (plan.cellular?.cables)
    next.cellular = { ...plan.cellular, cables: plan.cellular.cables.map((c) =>
      c.points?.some((p) => (p.floorId ?? sourceOf.get(c.from)?.floorId) === floorId)
        ? { ...c, points: c.points.map((p) => ((p.floorId ?? sourceOf.get(c.from)?.floorId) === floorId ? at(p) : p)) }
        : c) };

  const cabling = plan.cabling;
  if (cabling) {
    const out = { ...cabling };
    if (cabling.racks) out.racks = each(cabling.racks, withPoints);
    const p = cabling.pathway;
    if (p) {
      const path = { ...p };
      for (const key of ["trays", "noGo", "powerRoutes"]) if (p[key]) path[key] = each(p[key], withPoints);
      if (p.routeEdits)
        path.routeEdits = Object.fromEntries(Object.entries(p.routeEdits).map(([id, e]) =>
          [id, here(sourceOf.get(id)) && e.waypoints ? { ...e, waypoints: e.waypoints.map(at) } : e]));
      if (p.wallOverrides) {
        // walls are marked by their corners (2 decimals): look the exact corner up, then resize it
        const corners = new Map();
        const note = (q) => corners.set(`${q.x.toFixed(2)},${q.z.toFixed(2)}`, q);
        for (const r of (plan.rooms || []).filter(here)) pointsOf(r).forEach(note);
        for (const w of (plan.interiorWalls || []).filter(here)) [{ x: +w.x1, z: +w.z1 }, { x: +w.x2, z: +w.z2 }].forEach(note);
        for (const b of (plan.boundaries || []).filter(here)) (b.points || []).forEach((q) => note({ x: +q.x, z: +q.z }));
        const corner = (text) => {
          const [x, z] = text.split(",").map(Number);
          return at(corners.get(text) || { x, z });
        };
        path.wallOverrides = Object.fromEntries(Object.entries(p.wallOverrides).map(([key, mark]) => {
          const [f, a, b] = key.split("|");
          return f === floorId && a && b ? [wallKey(floorId, corner(a), corner(b)), mark] : [key, mark];
        }));
      }
      out.pathway = path;
    }
    next.cabling = out;
  }
  return { plan: next, move: at };
}

/**
 * The given floors resized by the same factors, each about its own picture; every other floor
 * stays as it is. Returns { plan, warnings: [text] } or { error }.
 */
export function scaleFloors(plan, floorIds, factors) {
  const ids = [...new Set(floorIds)];
  const moves = new Map();
  let next = plan;
  for (const id of ids) {
    const r = scaleOne(next, id, factors);
    if (r.error) return { error: ids.length > 1 ? `${plan.floors.find((f) => f.id === id)?.name || "Floor"}: ${r.error}` : r.error };
    next = r.plan;
    moves.set(id, r.move);
  }
  const warnings = [];
  const far = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  if (plan.cabling?.risers) {
    const risers = plan.cabling.risers.map((r) => {
      const floors = r.floorIds || [];
      const to = floors.filter((id) => moves.has(id)).map((id) => moves.get(id)(r));
      if (!to.length) return r;
      // a shaft has one place on all its floors: it moves only when they all move it alike
      if (to.length === floors.length && to.every((p) => far(p, to[0]) < 0.05)) return to[0];
      if (to.some((p) => far(p, r) > 0.5)) warnings.push(`${r.name || "A riser"} also serves other floors and stays where it is: check its place.`);
      return r;
    });
    next = { ...next, cabling: { ...next.cabling, risers } };
  }
  // a cable straight up to another floor: its two ends were above each other and no longer are
  const before = new Map((plan.sources || []).map((s) => [s.id, s]));
  const after = new Map((next.sources || []).map((s) => [s.id, s]));
  const nameOf = (id) => plan.floors.find((f) => f.id === id)?.name || "another floor";
  const broken = new Set();
  for (const c of plan.cellular?.cables || []) {
    const a = before.get(c.from), b = before.get(c.to);
    if (!a || !b || a.floorId === b.floorId) continue;
    if (far(a, b) <= 1 && far(after.get(a.id), after.get(b.id)) > 1)
      broken.add([a.floorId, b.floorId].map(nameOf).sort().join(" and "));
  }
  for (const pair of broken) warnings.push(`The riser between ${pair} no longer lines up: check it.`);
  return { plan: next, warnings };
}

/** What scaleFloors changed put back as it was in `before` (only while those parts have no later edit). */
export function undoFloorScale(plan, before, after) {
  const out = { ...plan };
  for (const key of Object.keys(after)) if (after[key] !== before[key]) out[key] = before[key];
  return out;
}
