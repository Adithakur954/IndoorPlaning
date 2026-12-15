// Floor-local and building-global coordinates.
//
// Every floor is drawn in its own plan coordinates (x east, z south, metres),
// with heights measured from that floor's finished level. The building frame
// shares x / z with every floor and measures y from the building datum
// (elevation 0): building y = floor elevation + height above the floor.
// Floors below the datum (basements) have negative elevations.

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);

/**
 * The floors bottom to top with what the building model needs:
 * { id, name, elevation, index, basement, floorToFloorM, clearHeightM }.
 * floorToFloorM is the gap to the next floor up (null for the top floor);
 * clearHeightM the tallest room or boundary on the floor (3 m when none).
 */
export function floorStack(plan) {
  const floors = [...(plan.floors || [])]
    .map((f) => ({ ...f, elevation: num(f.elevation) }))
    .sort((a, b) => a.elevation - b.elevation);
  const tallest = (floorId) => {
    const hs = [
      ...(plan.rooms || []).filter((r) => r.floorId === floorId).map((r) => num(r.height)),
      ...(plan.boundaries || []).filter((b) => b.floorId === floorId).map((b) => num(b.height)),
      ...(plan.interiorWalls || []).filter((w) => w.floorId === floorId).map((w) => num(w.height)),
    ].filter((h) => h > 0);
    return hs.length ? Math.max(...hs) : 3;
  };
  return floors.map((f, i) => ({
    id: f.id,
    name: f.name,
    elevation: f.elevation,
    index: i,
    basement: f.elevation < 0,
    floorToFloorM: i + 1 < floors.length ? floors[i + 1].elevation - f.elevation : null,
    clearHeightM: tallest(f.id),
  }));
}

export const floorElevation = (plan, floorId) =>
  num((plan.floors || []).find((f) => f.id === floorId)?.elevation);

/** A point on a floor (y above that floor, default 0) in building coordinates. */
export function toBuilding(plan, floorId, p) {
  return { x: num(p.x), y: floorElevation(plan, floorId) + num(p.y), z: num(p.z) };
}

/**
 * A building point back to a floor: the floor whose level is the highest at or
 * below y (the lowest floor for points under it). Returns { floorId, x, y, z }
 * with y above that floor.
 */
export function toFloor(plan, q) {
  const stack = floorStack(plan);
  if (!stack.length) return null;
  const y = num(q.y);
  let floor = stack[0];
  for (const f of stack) if (f.elevation <= y + 1e-9) floor = f;
  return { floorId: floor.id, x: num(q.x), y: y - floor.elevation, z: num(q.z) };
}

/**
 * Vertical offset to draw `floorId` at in a 3D view centred on `baseFloorId`
 * (the base floor stays at 0 so editing keeps plan coordinates).
 * mode "building": real elevations; "exploded": floors pulled apart by
 * `gapM` extra per level so every floor can be seen.
 */
export function floorDrawOffset(plan, floorId, baseFloorId, mode = "building", gapM = 4) {
  const stack = floorStack(plan);
  const index = stack.findIndex((x) => x.id === floorId);
  const baseIndex = stack.findIndex((x) => x.id === baseFloorId);
  if (index < 0 || baseIndex < 0) return 0;
  // Older projects can have several floors with the same saved elevation.
  // Keep them from rendering in the same plane: infer a normal storey height
  // for coincident levels, while preserving explicitly spaced floors.
  const levels = [stack[0].elevation];
  for (let i = 1; i < stack.length; i += 1) {
    const actualGap = stack[i].elevation - stack[i - 1].elevation;
    const inferredGap = Math.max(3.2, stack[i - 1].clearHeightM + 0.2);
    levels.push(levels[i - 1] + (actualGap > 1e-3 ? actualGap : inferredGap));
  }
  const real = levels[index] - levels[baseIndex];
  return mode === "exploded" ? real + (index - baseIndex) * gapM : real;
}

/** Problems with the floor stack: shared levels, rooms taller than the floor gap. */
export function floorStackIssues(plan) {
  const issues = [];
  const stack = floorStack(plan);
  for (let i = 1; i < stack.length; i++)
    if (Math.abs(stack[i].elevation - stack[i - 1].elevation) < 1e-6)
      issues.push(`${stack[i - 1].name} and ${stack[i].name} are at the same level (${stack[i].elevation} m).`);
  for (const f of stack)
    if (f.floorToFloorM != null && f.clearHeightM > f.floorToFloorM + 1e-6)
      issues.push(
        `${f.name}: rooms or walls ${f.clearHeightM} m high do not fit the ${f.floorToFloorM} m to the next floor.`,
      );
  return issues;
}
