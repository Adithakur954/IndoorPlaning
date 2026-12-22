import { arcPoints, arcWallSegments, extendWallToPoint } from "./cadTools.js";
import { addWalls, applyTopology, MIN_WALL_LENGTH, moveWallEnds, TOPOLOGY_TOLERANCE } from "./geometryTopology.js";
import { wallThicknessOf } from "./wallSolids.js";

const ends = (wall) => [{ x: +wall.x1, z: +wall.z1 }, { x: +wall.x2, z: +wall.z2 }];
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const lengthOf = (wall) => distance(...ends(wall));

/** Close the gap between a straight wall and an existing arc. */
export function connectWallEnds(plan, straight, curve, makeId) {
  const fail = (error) => ({ plan, error });
  if (!straight || straight.curve || !curve?.id || !(lengthOf(straight) >= MIN_WALL_LENGTH)) {
    return fail("Select one straight wall and one curved wall to connect.");
  }
  const arcEnds = plan.interiorWalls.filter((wall) => wall.floorId === straight.floorId && wall.curve?.id === curve.id).flatMap(ends);
  const tips = [curve.start, curve.end].filter(Boolean).flatMap((tip) => {
    const points = arcEnds.filter((point) => distance(tip, point) <= TOPOLOGY_TOLERANCE);
    return points.length ? [points.reduce((a, b) => distance(a, tip) <= distance(b, tip) ? a : b)] : [];
  });
  if (!tips.length) return fail("The curved wall has no endpoint to connect on this floor.");

  const line = ends(straight);
  const pairs = line.flatMap((from, index) => tips.map((to) => ({ from, to, index, gap: distance(from, to) })));
  const { from, to, index, gap } = pairs.reduce((a, b) => a.gap <= b.gap ? a : b);
  if (gap <= TOPOLOGY_TOLERANCE) return fail("These wall ends already meet.");
  const other = line[1 - index];
  const dx = from.x - other.x, dz = from.z - other.z;
  const tx = to.x - from.x, tz = to.z - from.z;
  const aligned = Math.abs(dx * tz - dz * tx) / lengthOf(straight) <= 1e-6 && dx * tx + dz * tz > 0;
  const fixedLength = (plan.constraints || []).some((constraint) => constraint.type === "dimension" && constraint.wallId === straight.id);
  if (aligned && !fixedLength) return extendWallToPoint(plan, straight, index === 0 ? "start" : "end", to, makeId);

  const link = {
    id: makeId(), floorId: straight.floorId, name: "Wall connector", material: straight.material,
    height: straight.height, thickness: straight.thickness, x1: from.x, z1: from.z, x2: to.x, z2: to.z,
  };
  const result = addWalls(plan, link, makeId);
  if (!result.wallIds?.length) return fail(result.error || "An existing wall already spans this gap.");
  return { plan: result.plan, ids: result.wallIds, warnings: result.warnings };
}

function project(wall, point) {
  const [a, b] = ends(wall);
  const dx = b.x - a.x, dz = b.z - a.z;
  const length = Math.hypot(dx, dz);
  const fraction = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.z - a.z) * dz) / (length * length)));
  const at = { x: a.x + dx * fraction, z: a.z + dz * fraction };
  return { at, length, offset: fraction * length, gap: distance(at, point), wall };
}

function nearest(walls, point) {
  let best = null;
  for (const wall of walls) {
    const hit = project(wall, point);
    if (!best || hit.gap < best.gap) best = hit;
  }
  return best;
}

function straightWall(walls, template, tolerance) {
  const longest = walls.reduce((a, b) => lengthOf(a) >= lengthOf(b) ? a : b);
  const [a, b] = ends(longest);
  const along = (p) => (p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z);
  const points = walls.flatMap(ends).sort((p, q) => along(p) - along(q));
  const [first, last] = [points[0], points.at(-1)];
  const [anchorStart, anchorEnd] = ends(template);
  const [start, end] = along(anchorEnd) >= along(anchorStart) ? [first, last] : [last, first];
  const wall = { ...template, x1: start.x, z1: start.z, x2: end.x, z2: end.z };
  return points.every((p) => project(wall, p).gap <= tolerance) ? { walls: [wall] } : null;
}

// Order the pieces along an open chain, including pieces drawn in reverse.
function orderedPoints(walls) {
  const remaining = walls.slice().sort((a, b) => lengthOf(b) - lengthOf(a));
  const points = ends(remaining.shift());
  while (remaining.length) {
    let best;
    remaining.forEach((wall, index) => {
      const pair = ends(wall);
      pair.forEach((point, from) => {
        for (const atStart of [true, false]) {
          const gap = distance(point, atStart ? points[0] : points.at(-1));
          if (!best || gap < best.gap) best = { index, pair, from, atStart, gap };
        }
      });
    });
    remaining.splice(best.index, 1);
    const [a, b] = [best.pair[best.from], best.pair[1 - best.from]];
    if (best.atStart) points.unshift(b, a);
    else points.push(a, b);
  }
  return points;
}

function curvedWall(walls, template, makeId, tolerance) {
  const points = orderedPoints(walls);
  const [start, end] = [points[0], points.at(-1)];
  const chord = distance(start, end);
  if (chord < MIN_WALL_LENGTH) return null;
  const mx = (start.x + end.x) / 2, mz = (start.z + end.z) / 2;
  const nx = (start.z - end.z) / chord, nz = (end.x - start.x) / chord;
  let numerator = 0, denominator = 0, side = 0, furthest;
  // Fit a circle through the two endpoints. Its centre lies on the
  // perpendicular bisector, leaving a single least-squares parameter.
  for (const point of points) {
    const x = point.x - mx, z = point.z - mz, h = x * nx + z * nz;
    numerator += h * (x * x + z * z - chord * chord / 4);
    denominator += 2 * h * h;
    if (Math.abs(h) > Math.abs(side)) { side = h; furthest = point; }
  }
  if (Math.abs(side) < MIN_WALL_LENGTH) return null;
  const offset = numerator / denominator;
  const centre = { x: mx + offset * nx, z: mz + offset * nz };
  const radius = distance(start, centre);
  if (points.some((point) => Math.abs(distance(point, centre) - radius) > tolerance)) return null;
  const scale = radius / (distance(furthest, centre) || 1);
  const through = { x: centre.x + (furthest.x - centre.x) * scale, z: centre.z + (furthest.z - centre.z) * scale };
  const arc = arcPoints(start, end, through);
  if (!arc) return null;
  const startAngle = Math.atan2(start.z - centre.z, start.x - centre.x);
  const turn = 2 * Math.PI;
  let previous = 0;
  for (const point of points) {
    const angle = (Math.atan2(point.z - centre.z, point.x - centre.x) - startAngle) * Math.sign(arc.sweep);
    const along = distance(point, start) < 1e-6 ? 0 : ((angle % turn + turn) % turn) * radius;
    if (along < previous - tolerance || along > Math.abs(arc.sweep) * radius + tolerance) return null;
    previous = Math.max(previous, along);
  }
  return arcWallSegments(template, start, end, through, makeId, { keepId: template.id });
}

/** Replace selected loose-wall fragments with one straight or circular wall. */
export function joinWallFragments(plan, ids, kind, makeId) {
  const fail = (error) => ({ plan, error });
  const source = [...new Set(ids)].map((id) => plan.interiorWalls.find((wall) => wall.id === id));
  if (source.length < 2 || source.some((wall) => !wall || wall.curve || !(lengthOf(wall) >= MIN_WALL_LENGTH)))
    return fail("Select at least two straight wall pieces to join.");
  const anchor = source[0];
  if (source.some((wall) => wall.floorId !== anchor.floorId)) return fail("Select pieces on the same floor.");
  const removed = new Set(source.map((wall) => wall.id));
  if ((plan.constraints || []).some((constraint) => removed.has(constraint.wallId) || removed.has(constraint.referenceWallId)))
    return fail("A selected wall has a CAD constraint. Remove it before joining the pieces.");

  const tolerance = Math.max(0.3, ...source.map((wall) => wallThicknessOf(wall, plan)));
  const template = { ...anchor, height: Math.max(...source.map((wall) => Number(wall.height) || 3)) };
  const fit = kind === "curve" ? curvedWall(source, template, makeId, tolerance) : straightWall(source, template, tolerance);
  if (!fit || fit.walls.some((wall) => lengthOf(wall) < MIN_WALL_LENGTH))
    return fail(kind === "curve" ? "These pieces do not follow a single circular arc. Select one curved run." : "These pieces do not follow one straight line.");

  const sourceById = new Map(source.map((wall) => [wall.id, wall]));
  const attachments = plan.interiorWalls.filter((wall) => wall.floorId === anchor.floorId && !removed.has(wall.id));
  const moves = attachments.flatMap(ends).flatMap((point) => {
    if (nearest(source, point).gap > TOPOLOGY_TOLERANCE) return [];
    const target = nearest(fit.walls, point).at;
    return distance(target, point) > 1e-6 ? [{ ...point, dx: target.x - point.x, dz: target.z - point.z }] : [];
  });
  const base = moves.length ? moveWallEnds(plan, anchor.floorId, moves, { carried: removed }) : plan;
  const originalAttachments = new Set(attachments);
  const movedIds = base.interiorWalls.filter((wall) => wall.floorId === anchor.floorId &&
    !removed.has(wall.id) && !originalAttachments.has(wall)).map((wall) => wall.id);
  let openingError = false;
  const remapOpening = (opening) => {
    const original = sourceById.get(opening.wallId);
    if (!original) return opening;
    const [a, b] = ends(original);
    const width = Number(opening.width) || 0;
    const t = (Number(opening.offset || 0) + width / 2) / lengthOf(original);
    const centre = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
    const target = nearest(fit.walls.filter((wall) => lengthOf(wall) + 1e-6 >= width), centre);
    if (!target || target.gap > tolerance) { openingError = true; return opening; }
    const offset = Math.max(0, Math.min(target.length - width, target.offset - width / 2));
    return { ...opening, wallId: target.wall.id, offset,
      ...(target.gap > TOPOLOGY_TOLERANCE && { needsReview: true, reviewNote: "Opening moved when the wall pieces were joined." }) };
  };
  const doors = base.doors.map(remapOpening), windows = base.windows.map(remapOpening);
  if (openingError) return fail("A door or window cannot fit on the joined wall at its current location.");

  const result = applyTopology({
    ...base, doors, windows,
    interiorWalls: base.interiorWalls.flatMap((wall) => wall.id === anchor.id ? fit.walls : removed.has(wall.id) ? [] : [wall]),
  }, anchor.floorId, { makeId, changedIds: [...removed, ...movedIds, ...fit.walls.map((wall) => wall.id)] });
  const finalIds = new Set(fit.walls.flatMap((wall) => result.splits[wall.id] || [wall.id]));
  const present = result.plan.interiorWalls.filter((wall) => finalIds.has(wall.id)).map((wall) => wall.id);
  if (!present.length) return fail("The joined wall overlaps an existing wall.");
  const touched = (plan.groups || []).filter((group) => group.members.some((member) => member.type === "wall" && removed.has(member.id)));
  if (touched.length || kind === "straight" && present.length > 1) {
    const members = new Map(touched.flatMap((group) => group.members)
      .filter((member) => member.type !== "wall" || !removed.has(member.id))
      .map((member) => [`${member.type}:${member.id}`, member]));
    for (const id of present) members.set(`wall:${id}`, { type: "wall", id });
    const group = { ...(touched[0] || { id: makeId(), floorId: anchor.floorId, name: anchor.name || "Joined wall" }), members: [...members.values()] };
    result.plan = { ...result.plan, groups: [...(plan.groups || []).filter((item) => !touched.includes(item)), group] };
  }
  return { plan: result.plan, ids: present, warnings: result.warnings };
}
