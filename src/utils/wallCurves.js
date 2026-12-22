import { arcPoints } from "./cadTools.js";
import { TOPOLOGY_TOLERANCE } from "./geometryTopology.js";
import { wallThicknessOf } from "./wallSolids.js";

const TAU = Math.PI * 2;
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

export function wallArcPath(start, end, radius, sweep) {
  return `M${start.x},${start.z} A${radius},${radius} 0 ${Math.abs(sweep) > Math.PI ? 1 : 0},${sweep > 0 ? 1 : 0} ${end.x},${end.z}`;
}

// Merge the visible stretches of one logical curve. Gaps, changed properties,
// hosted openings (when excluded by the 3D caller) and off-arc walls stay distinct.
export function curvedWallRuns(plan, floorId, excluded = new Set()) {
  const groups = new Map();
  for (const wall of plan.interiorWalls || []) {
    if (wall.floorId !== floorId || !wall.curve?.id || excluded.has(wall.id)) continue;
    if (!groups.has(wall.curve.id)) groups.set(wall.curve.id, []);
    groups.get(wall.curve.id).push(wall);
  }
  const runs = [];
  for (const walls of groups.values()) {
    const { start, end, through } = walls[0].curve;
    const arc = start && end && through && arcPoints(start, end, through);
    if (!arc) continue;
    const { centre, radius } = arc;
    const startAngle = Math.atan2(start.z - centre.z, start.x - centre.x);
    const length = Math.abs(arc.sweep);
    const direction = Math.sign(arc.sweep);
    const angleAt = (point) => {
      if (Math.abs(distance(centre, point) - radius) > TOPOLOGY_TOLERANCE) return NaN;
      if (distance(start, point) < 1e-6) return 0;
      if (distance(end, point) < 1e-6) return length;
      const advance = direction * (Math.atan2(point.z - centre.z, point.x - centre.x) - startAngle);
      return ((advance % TAU) + TAU) % TAU;
    };
    const spans = walls.flatMap((wall) => {
      const a = angleAt({ x: +wall.x1, z: +wall.z1 });
      const b = angleAt({ x: +wall.x2, z: +wall.z2 });
      const from = Math.min(a, b), to = Math.max(a, b);
      if (!(to > from && to <= length + 1e-6)) return [];
      const thickness = wallThicknessOf(wall, plan);
      if (thickness >= radius * 2) return [];
      return [{ wall, from, to, thickness, height: Number(wall.height) || 3, material: wall.material || "drywall" }];
    }).sort((a, b) => a.from - b.from);

    let run = null;
    for (const { wall, ...span } of spans) {
      if (run && Math.abs(span.from - run.to) * radius < 1e-6 && span.material === run.material &&
          span.height === run.height && span.thickness === run.thickness) {
        run.to = span.to;
        run.ids.push(wall.id);
      } else {
        run = { ...span, curveId: wall.curve.id, ids: [wall.id], centre, radius, startAngle, direction };
        runs.push(run);
      }
    }
  }
  return runs.map(({ from, to, startAngle, direction, ...run }) => {
    const angle = startAngle + from * direction;
    const sweep = (to - from) * direction;
    const at = (t) => ({ x: run.centre.x + run.radius * Math.cos(t), z: run.centre.z + run.radius * Math.sin(t) });
    return { ...run, angle, sweep, path: wallArcPath(at(angle), at(angle + sweep), run.radius, sweep) };
  });
}
