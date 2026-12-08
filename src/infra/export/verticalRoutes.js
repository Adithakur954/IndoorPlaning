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

export function shaftPaths(routes, floors) {
  const groups = new Map();
  for (const route of routes)
    for (let i = 1; i < route.points.length; i++) {
      const a = route.points[i - 1],
        b = route.points[i];
      if (
        a.floorId === b.floorId ||
        Math.hypot(a.x - b.x, a.z - b.z) > 0.001 ||
        Math.abs(a.y - b.y) < 0.001
      )
        continue;
      const key = `${route.network}/${a.x.toFixed(3)}/${a.z.toFixed(3)}`;
      if (!groups.has(key))
        groups.set(key, {
          network: route.network,
          x: a.x,
          z: a.z,
          spans: [],
          cables: new Set(),
        });
      const group = groups.get(key);
      group.spans.push({
        low: Math.min(a.y, b.y),
        high: Math.max(a.y, b.y),
        estimated: route.estimated || a.estimated || b.estimated,
        floorIds: new Set([a.floorId, b.floorId]),
        cables: new Set([route.name]),
      });
      group.cables.add(route.name);
    }
  const paths = [];
  for (const group of groups.values()) {
    // Join touching spans only. Separate routes at the same x/z never imply an
    // unsupplied vertical connection across a gap.
    const spans = [];
    for (const span of group.spans.sort((a, b) => a.low - b.low)) {
      const last = spans.at(-1);
      if (last && span.low <= last.high + 0.001) {
        last.high = Math.max(last.high, span.high);
        last.estimated ||= span.estimated;
        for (const id of span.floorIds) last.floorIds.add(id);
        for (const id of span.cables) last.cables.add(id);
      } else spans.push({ ...span });
    }
    for (const span of spans) {
      const served = floors.filter(
        (f) =>
          span.floorIds.has(f.id) ||
          (f.elevation >= span.low - 0.001 && f.elevation <= span.high + 0.001),
      );
      paths.push({
        network: group.network,
        x: group.x,
        z: group.z,
        ...span,
        floors: served,
        cables: [...span.cables],
      });
    }
  }
  return paths;
}
