// Persistent wall relations. Geometry remains planar and is committed through
// geometryTopology.js by the caller after these deterministic projections.
const n = (v) => Number(v) || 0;
const length = (w) => Math.hypot(n(w.x2) - n(w.x1), n(w.z2) - n(w.z1));

export function createWallConstraint(plan, type, wallId, referenceId, makeId) {
  const walls = new Map((plan.interiorWalls || []).map((w) => [w.id, w]));
  const wall = walls.get(wallId);
  if (!wall) return { plan, error: "Select a loose wall first." };
  if (type === "dimension") {
    const constraint = { id: makeId(), type, wallId, lengthM: length(wall) };
    return { plan: { ...plan, constraints: [...(plan.constraints || []), constraint] }, constraint };
  }
  const reference = walls.get(referenceId);
  if (!reference || wallId === referenceId || wall.floorId !== reference.floorId)
    return { plan, error: "Choose two different loose walls on the same floor." };
  if (type !== "parallel" && type !== "perpendicular") return { plan, error: "Unknown wall constraint." };
  const constraint = { id: makeId(), type, referenceWallId: referenceId, wallId };
  const constrained = applyWallConstraints({ ...plan, constraints: [...(plan.constraints || []), constraint] }, referenceId);
  return { plan: constrained, constraint };
}

/** Project dependent walls after a driving wall changes, preserving their first endpoint and length. */
export function applyWallConstraints(plan, changedWallId) {
  const walls = (plan.interiorWalls || []).slice();
  const byId = new Map(walls.map((w) => [w.id, w]));
  let changed = false;
  const setEnd = (wall, x2, z2) => {
    if (Math.abs(n(wall.x2) - x2) < 1e-10 && Math.abs(n(wall.z2) - z2) < 1e-10) return false;
    const updated = { ...wall, x2, z2 };
    walls[walls.findIndex((w) => w.id === wall.id)] = updated;
    byId.set(wall.id, updated);
    return true;
  };
  for (const c of plan.constraints || []) {
    const dependent = byId.get(c.wallId);
    if (!dependent) continue;
    if (c.type === "dimension" && c.wallId === changedWallId) {
      const len = length(dependent);
      const target = Number(c.lengthM);
      if (!(target > 0) || len < 1e-9) continue;
      const scale = target / len;
      changed = setEnd(
        dependent,
        n(dependent.x1) + (n(dependent.x2) - n(dependent.x1)) * scale,
        n(dependent.z1) + (n(dependent.z2) - n(dependent.z1)) * scale,
      ) || changed;
      continue;
    }
    if ((c.type !== "parallel" && c.type !== "perpendicular") ||
        (changedWallId !== c.referenceWallId && changedWallId !== c.wallId)) continue;
    const reference = byId.get(c.referenceWallId);
    if (!reference || reference.floorId !== dependent.floorId) continue;
    const refLength = length(reference), depLength = length(dependent);
    if (refLength < 1e-9 || depLength < 1e-9) continue;
    const refAngle = Math.atan2(n(reference.z2) - n(reference.z1), n(reference.x2) - n(reference.x1));
    const current = Math.atan2(n(dependent.z2) - n(dependent.z1), n(dependent.x2) - n(dependent.x1));
    let angle = refAngle;
    if (c.type === "perpendicular") {
      const a = refAngle + Math.PI / 2, b = refAngle - Math.PI / 2;
      const delta = (x, y) => Math.abs(Math.atan2(Math.sin(x - y), Math.cos(x - y)));
      angle = delta(a, current) <= delta(b, current) ? a : b;
    } else if (Math.cos(current - refAngle) < 0) angle += Math.PI;
    changed = setEnd(
      dependent,
      n(dependent.x1) + Math.cos(angle) * depLength,
      n(dependent.z1) + Math.sin(angle) * depLength,
    ) || changed;
  }
  return changed ? { ...plan, interiorWalls: walls } : plan;
}
