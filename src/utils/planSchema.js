// Versioned saved-plan schema.
//
// Version 1 (no `schemaVersion`): rooms are drawn shapes whose sides are their
//   walls; loose walls live in `interiorWalls`; doors/windows sit on a room side
//   (roomId + wallSide/edgeIndex) or on a loose wall (wallId).
// Version 2: adds rooms found from walls (`wallBound: true`, `wallIds`, optional
//   `holes`). Their walls stay in `interiorWalls` with their own material,
//   height and openings; such a room emits no walls of its own. Version-1 data
//   is valid version-2 data, so migrating only stamps the version and repairs
//   malformed wall-bound fields. No room, wall, opening, equipment or cable is
//   changed, re-numbered or removed.

export const PLAN_SCHEMA_VERSION = 2;

const isPoint = (p) =>
  p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.z));

/**
 * Bring a loaded plan to the current schema. Returns
 * { plan, from, to, changes: [text] }. A plan from a newer version is returned
 * unchanged (with a note), never down-converted.
 */
export function migratePlan(input) {
  const plan = input || {};
  const from = Number(plan.schemaVersion) || 1;
  if (from > PLAN_SCHEMA_VERSION)
    return {
      plan,
      from,
      to: from,
      changes: [
        `Plan schema ${from} is newer than this app (${PLAN_SCHEMA_VERSION}); it was opened unchanged.`,
      ],
    };
  const changes = [];
  let rooms = plan.rooms;
  if (Array.isArray(rooms) && rooms.some((r) => r?.wallBound)) {
    const wallIds = new Set((plan.interiorWalls || []).map((w) => w.id));
    rooms = rooms.map((r) => {
      if (!r?.wallBound) return r;
      const fixed = { ...r };
      if (!Array.isArray(fixed.wallIds)) {
        fixed.wallIds = [];
        changes.push(`Room ${r.name || r.id}: missing wall list added.`);
      }
      const known = fixed.wallIds.filter(
        (id) => wallIds.has(id) || String(id).startsWith("__"),
      );
      if (known.length !== fixed.wallIds.length) {
        changes.push(
          `Room ${r.name || r.id}: ${fixed.wallIds.length - known.length} missing wall reference(s) dropped.`,
        );
        fixed.wallIds = known;
      }
      if (
        fixed.holes &&
        !(
          Array.isArray(fixed.holes) &&
          fixed.holes.every((h) => Array.isArray(h) && h.every(isPoint))
        )
      ) {
        delete fixed.holes;
        changes.push(`Room ${r.name || r.id}: invalid holes removed.`);
      }
      return fixed;
    });
  }
  const out = {
    ...plan,
    rooms: rooms ?? plan.rooms,
    schemaVersion: PLAN_SCHEMA_VERSION,
  };
  if (from < 2)
    changes.push("Plan schema 1 -> 2: version stamped; no geometry changed.");
  return { plan: out, from, to: PLAN_SCHEMA_VERSION, changes };
}
