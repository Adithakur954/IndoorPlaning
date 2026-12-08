// Geometry/provenance only: no electrical assumptions, network conversion or
// guessed rack/BTS location. Both exporters supply their own routed centre-lines.
export function expandRouteFloors(points, floors) {
  const result = [];
  for (let i = 0; i < points.length; i++) {
    const b = points[i],
      a = points[i - 1];
    if (
      a &&
      Math.hypot(b.x - a.x, b.z - a.z) < 0.001 &&
      Math.abs(b.y - a.y) > 0.001
    ) {
      const levels = floors
        .filter(
          (f) =>
            f.id !== a.floorId &&
            f.id !== b.floorId &&
            Number.isFinite(f.elevation) &&
            f.elevation >= Math.min(a.y, b.y) &&
            f.elevation <= Math.max(a.y, b.y),
        )
        .sort((c, d) => (b.y > a.y ? 1 : -1) * (c.elevation - d.elevation));
      for (const f of levels)
        result.push({
          x: a.x,
          y: f.elevation,
          z: a.z,
          floorId: f.id,
          estimated: Boolean(a.estimated || b.estimated),
        });
    }
    result.push({
      x: b.x,
      y: b.y,
      z: b.z,
      floorId: b.floorId,
      estimated: Boolean(b.estimated),
    });
  }
  return result;
}
