// Measurements kept on the plan (plan.dimensions): what they measure and how
// their points are edited.
//   distance: { id, floorId, x1, z1, x2, z2 }            (the original form)
//   angle:    { id, floorId, kind: "angle", points: [a, vertex, b] }
//   area:     { id, floorId, kind: "area", points: [p0, p1, ...] }  (closed)

export const dimensionKind = (d) => d?.kind || "distance";

/** The editable points of a dimension, in order. */
export function dimensionPoints(d) {
  if (dimensionKind(d) === "distance")
    return [
      { x: Number(d.x1), z: Number(d.z1) },
      { x: Number(d.x2), z: Number(d.z2) },
    ];
  return (d.points || []).map((p) => ({ x: Number(p.x), z: Number(p.z) }));
}

/** The dimension with point `index` at `p`. */
export function setDimensionPoint(d, index, p) {
  if (dimensionKind(d) === "distance")
    return index === 0 ? { ...d, x1: p.x, z1: p.z } : { ...d, x2: p.x, z2: p.z };
  return { ...d, points: (d.points || []).map((q, i) => (i === index ? { x: p.x, z: p.z } : q)) };
}

/** The dimension moved by (dx, dz). */
export function moveDimension(d, dx, dz) {
  if (dimensionKind(d) === "distance")
    return { ...d, x1: +d.x1 + dx, z1: +d.z1 + dz, x2: +d.x2 + dx, z2: +d.z2 + dz };
  return { ...d, points: d.points.map((p) => ({ x: +p.x + dx, z: +p.z + dz })) };
}

/** The angle at `vertex` between the rays to a and b, degrees 0..180 (null when a ray has no length). */
export function angleAt(a, vertex, b) {
  const ux = a.x - vertex.x,
    uz = a.z - vertex.z,
    vx = b.x - vertex.x,
    vz = b.z - vertex.z;
  const lu = Math.hypot(ux, uz),
    lv = Math.hypot(vx, vz);
  if (lu < 1e-9 || lv < 1e-9) return null;
  const c = Math.max(-1, Math.min(1, (ux * vx + uz * vz) / (lu * lv)));
  return (Math.acos(c) * 180) / Math.PI;
}

/** Area (m²) and perimeter (m) of a closed polygon. */
export function polygonMeasure(points) {
  let twice = 0,
    perimeter = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i],
      q = points[(i + 1) % points.length];
    twice += p.x * q.z - q.x * p.z;
    perimeter += Math.hypot(q.x - p.x, q.z - p.z);
  }
  return { area: Math.abs(twice) / 2, perimeter };
}

/** What a dimension reads: { text, value, unit }. */
export function dimensionValue(d) {
  const pts = dimensionPoints(d);
  const kind = dimensionKind(d);
  if (kind === "angle") {
    const a = pts.length === 3 ? angleAt(pts[0], pts[1], pts[2]) : null;
    return { kind, value: a, unit: "°" };
  }
  if (kind === "area") {
    const m = pts.length >= 3 ? polygonMeasure(pts) : { area: 0, perimeter: 0 };
    return { kind, value: m.area, perimeter: m.perimeter, unit: "m²" };
  }
  return { kind, value: Math.hypot(pts[1].x - pts[0].x, pts[1].z - pts[0].z), unit: "m" };
}
