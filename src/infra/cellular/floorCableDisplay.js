// Separate cable strokes on screen where their plan routes share a corridor.
// The returned points are for drawing and hit-testing only.
export function floorCableDisplay(cables, spacing) {
  const drawn = new Map();
  const prior = [];
  for (const cable of [...cables].sort((a, b) => Number(a.otherFloor) - Number(b.otherFloor))) {
    const segments = [];
    let anchor = null;
    let longest = -1;
    const runs = cable.runs.map((run) => {
      const points = run.slice(0, 1);
      for (let i = 1; i < run.length; i++) {
        const a = run[i - 1], b = run[i];
        const length = Math.hypot(b.x - a.x, b.z - a.z);
        if (!length) continue;
        const dx = (b.x - a.x) / length, dz = (b.z - a.z) / length;
        // Use the same side for a segment drawn in either network direction.
        const side = (Math.abs(dx) >= Math.abs(dz) ? dx : dz) < 0 ? -1 : 1;
        const segment = { a, b, length, dx, dz, lane: 0 };
        for (const other of prior) {
          if (sharesCorridor(segment, other, spacing * 0.65)) segment.lane = Math.max(segment.lane, other.lane + 1);
        }
        const offset = segment.lane * spacing * side;
        const point = (t, distance) => ({ x: a.x + dx * t - dz * distance, z: a.z + dz * t + dx * distance });
        if (offset) {
          const taper = Math.min(length / 4, Math.abs(offset));
          points.push(point(taper, offset), point(length - taper, offset));
        }
        points.push(b);
        if (length > longest) {
          longest = length;
          anchor = point(length / 2, offset);
        }
        segments.push(segment);
      }
      return points;
    });
    prior.push(...segments);
    drawn.set(cable.id, { ...cable, runs, anchor: anchor ?? cable.runs[0]?.[0] });
  }
  return cables.map(({ id }) => drawn.get(id));
}

function sharesCorridor(a, b, tolerance) {
  if (Math.abs(a.dx * b.dz - a.dz * b.dx) > 0.1) return false;
  const projection = (p) => (p.x - a.a.x) * a.dx + (p.z - a.a.z) * a.dz;
  const t0 = projection(b.a), t1 = projection(b.b);
  const start = Math.max(0, Math.min(t0, t1)), end = Math.min(a.length, Math.max(t0, t1));
  if (end - start <= 2 * tolerance) return false;
  const lateral = (p) => (p.z - a.a.z) * a.dx - (p.x - a.a.x) * a.dz;
  const from = lateral(b.a), to = lateral(b.b);
  const at = (t) => from + ((t - t0) / (t1 - t0)) * (to - from);
  return Math.max(Math.abs(at(start)), Math.abs(at(end))) <= tolerance;
}
