import { areaOf, isNestedIn, pointsOf } from "./geometry.js";
import { openingsOntoRoom } from "./wallRoom.js";

const MIN_WALL_LENGTH = 0.015;
const MIN_ROOM_AREA = 0.25;

const finitePoint = (x, z) =>
  Number.isFinite(Number(x)) && Number.isFinite(Number(z));
const lengthOf = (wall) =>
  Math.hypot(
    Number(wall.x2) - Number(wall.x1),
    Number(wall.z2) - Number(wall.z1),
  );

function signedArea(points) {
  return (
    points.reduce((sum, p, i) => {
      const q = points[(i + 1) % points.length];
      return sum + p.x * q.z - q.x * p.z;
    }, 0) / 2
  );
}

function removeCollinear(points) {
  let result = points;
  let changed = true;
  while (changed && result.length > 3) {
    changed = false;
    result = result.filter((p, i) => {
      const a = result[(i - 1 + result.length) % result.length];
      const b = result[(i + 1) % result.length];
      const cross = (p.x - a.x) * (b.z - p.z) - (p.z - a.z) * (b.x - p.x);
      const dot = (p.x - a.x) * (b.x - p.x) + (p.z - a.z) * (b.z - p.z);
      const collinear = Math.abs(cross) <= 1e-8 && dot >= -1e-8;
      if (collinear) changed = true;
      return !collinear;
    });
  }
  return result;
}

function makeVertexRegistry(tolerance) {
  const vertices = [];
  const buckets = new Map();
  const cell = Math.max(tolerance, 1e-6);
  const key = (x, z) => `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
  return {
    vertices,
    get(point) {
      const x = Number(point.x),
        z = Number(point.z);
      const [cx, cz] = key(x, z).split(",").map(Number);
      let nearest = null;
      for (let ix = cx - 1; ix <= cx + 1; ix++)
        for (let iz = cz - 1; iz <= cz + 1; iz++)
          for (const index of buckets.get(`${ix},${iz}`) || []) {
            const v = vertices[index];
            const distance = Math.hypot(v.x - x, v.z - z);
            if (
              distance <= tolerance &&
              (!nearest || distance < nearest.distance)
            )
              nearest = { index, distance };
          }
      if (nearest) return nearest.index;
      const index = vertices.push({ x, z }) - 1;
      const bucket = key(x, z);
      if (!buckets.has(bucket)) buckets.set(bucket, []);
      buckets.get(bucket).push(index);
      return index;
    },
  };
}

/**
 * Find bounded planar faces in a set of endpoint-connected wall segments.
 * Intersections are currently expected to be explicit endpoints; the CAD
 * transaction layer can split edges at intersections before passing them in.
 * Returned faces contain original wall IDs so the caller can preserve model
 * identity when turning a loop into a room.
 */
export function detectEnclosedFaces(
  walls,
  { tolerance = 0.03, minArea = MIN_ROOM_AREA } = {},
) {
  if (!Array.isArray(walls) || walls.length < 3) return [];
  const registry = makeVertexRegistry(Math.max(0, Number(tolerance) || 0));
  const edges = [];
  const edgeKeys = new Set();

  for (const wall of walls) {
    if (
      !wall?.id ||
      !finitePoint(wall.x1, wall.z1) ||
      !finitePoint(wall.x2, wall.z2)
    )
      continue;
    if (lengthOf(wall) < MIN_WALL_LENGTH) continue;
    const a = registry.get({ x: wall.x1, z: wall.z1 });
    const b = registry.get({ x: wall.x2, z: wall.z2 });
    if (a === b) continue;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);
    edges.push({ a, b, wallId: wall.id });
  }
  if (edges.length < 3) return [];

  const halfEdges = [];
  const outgoing = registry.vertices.map(() => []);
  for (const edge of edges) {
    const forward = halfEdges.length;
    halfEdges.push({
      from: edge.a,
      to: edge.b,
      twin: forward + 1,
      wallId: edge.wallId,
    });
    halfEdges.push({
      from: edge.b,
      to: edge.a,
      twin: forward,
      wallId: edge.wallId,
    });
    outgoing[edge.a].push(forward);
    outgoing[edge.b].push(forward + 1);
  }
  for (let vertex = 0; vertex < outgoing.length; vertex++) {
    outgoing[vertex].sort((left, right) => {
      const a = registry.vertices[halfEdges[left].to];
      const b = registry.vertices[halfEdges[right].to];
      const origin = registry.vertices[vertex];
      return (
        Math.atan2(a.z - origin.z, a.x - origin.x) -
        Math.atan2(b.z - origin.z, b.x - origin.x)
      );
    });
  }

  const visited = new Set();
  const faces = [];
  for (let start = 0; start < halfEdges.length; start++) {
    if (visited.has(start)) continue;
    const cycle = [];
    const cycleEdges = [];
    let current = start;
    let closed = false;
    for (let steps = 0; steps <= halfEdges.length; steps++) {
      if (visited.has(current)) {
        closed = current === start;
        break;
      }
      visited.add(current);
      const half = halfEdges[current];
      cycle.push(registry.vertices[half.from]);
      cycleEdges.push(half);
      const around = outgoing[half.to];
      const twinAt = around.indexOf(half.twin);
      if (twinAt < 0 || !around.length) break;
      // Take the clockwise neighbor of the incoming reverse edge. This keeps
      // the face on the left and walks each planar face once per orientation.
      current = around[(twinAt - 1 + around.length) % around.length];
    }
    if (!closed || cycle.length < 3) continue;
    const points = removeCollinear(cycle);
    const signed = signedArea(points);
    // The unbounded exterior face has the opposite winding.
    if (signed <= minArea) continue;
    const area = areaOf({ shape: "polygon", polygonPoints: points });
    if (area < minArea) continue;
    faces.push({
      points,
      area,
      wallIds: [...new Set(cycleEdges.map((edge) => edge.wallId))],
    });
  }
  return faces;
}

/** Add a loose wall and convert newly closed wall loops into room entities. */
export function addWallAndDetectRooms(
  plan,
  wall,
  makeId,
  { tolerance = 0.03 } = {},
) {
  const length = lengthOf(wall);
  if (
    !finitePoint(wall?.x1, wall?.z1) ||
    !finitePoint(wall?.x2, wall?.z2) ||
    length < MIN_WALL_LENGTH
  )
    return { plan, added: false, error: "Draw a wall at least 1.5 cm long." };
  const floorWalls = (plan.interiorWalls || []).filter(
    (item) => item.floorId === wall.floorId,
  );
  const duplicate = floorWalls.some(
    (item) =>
      (Math.hypot(
        Number(item.x1) - Number(wall.x1),
        Number(item.z1) - Number(wall.z1),
      ) <= tolerance &&
        Math.hypot(
          Number(item.x2) - Number(wall.x2),
          Number(item.z2) - Number(wall.z2),
        ) <= tolerance) ||
      (Math.hypot(
        Number(item.x1) - Number(wall.x2),
        Number(item.z1) - Number(wall.z2),
      ) <= tolerance &&
        Math.hypot(
          Number(item.x2) - Number(wall.x1),
          Number(item.z2) - Number(wall.z1),
        ) <= tolerance),
  );
  if (duplicate)
    return {
      plan,
      added: false,
      error: "A wall already exists along that segment.",
    };

  const walls = [...(plan.interiorWalls || []), wall];
  const roomEdges = (plan.rooms || [])
    .filter((room) => room.floorId === wall.floorId)
    .flatMap((room) => {
      const points = pointsOf(room);
      return points.map((a, index) => {
        const b = points[(index + 1) % points.length];
        return {
          id: `__room-edge:${room.id}:${index}`,
          floorId: room.floorId,
          x1: a.x,
          z1: a.z,
          x2: b.x,
          z2: b.z,
          material: room.material || "drywall",
          height: room.height,
        };
      });
    });
  const graphWalls = [...walls, ...roomEdges];
  const faces = detectEnclosedFaces(
    graphWalls.filter((item) => item.floorId === wall.floorId),
    { tolerance },
  )
    .filter((face) => face.wallIds.includes(wall.id))
    .filter((face) => {
      const shape = { shape: "polygon", polygonPoints: face.points };
      return !(plan.rooms || []).some(
        (room) => room.floorId === wall.floorId && isNestedIn(shape, room),
      );
    });
  if (!faces.length)
    return { plan: { ...plan, interiorWalls: walls }, added: true, rooms: [] };

  const byId = new Map(graphWalls.map((item) => [item.id, item]));
  const usedIds = new Set(faces.flatMap((face) => face.wallIds));
  let rooms = [...(plan.rooms || [])];
  let doors = plan.doors || [];
  let windows = plan.windows || [];
  const created = [];
  for (const face of faces) {
    const sourceWalls = face.wallIds.map((id) => byId.get(id)).filter(Boolean);
    const xs = face.points.map((point) => point.x),
      zs = face.points.map((point) => point.z);
    const counts = new Map();
    for (const source of sourceWalls) {
      const material = source.material || "drywall";
      counts.set(material, (counts.get(material) || 0) + 1);
    }
    const material =
      [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || "drywall";
    const room = {
      id: makeId(),
      floorId: wall.floorId,
      name: `Room ${rooms.length + 1}`,
      shape: "polygon",
      x: Math.min(...xs),
      z: Math.min(...zs),
      width: Math.max(...xs) - Math.min(...xs),
      depth: Math.max(...zs) - Math.min(...zs),
      height:
        Math.max(...sourceWalls.map((item) => Number(item.height) || 0), 0) ||
        3,
      material,
      polygonPoints: face.points.map((point) => ({ x: point.x, z: point.z })),
    };
    rooms.push(room);
    doors = openingsOntoRoom(room, sourceWalls, doors);
    windows = openingsOntoRoom(room, sourceWalls, windows);
    created.push(room);
  }

  return {
    plan: {
      ...plan,
      rooms,
      doors,
      windows,
      interiorWalls: walls.filter((item) => !usedIds.has(item.id)),
    },
    added: true,
    rooms: created,
  };
}
