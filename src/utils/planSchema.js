// Versioned saved-plan schema.
//
// Version 1 (no `schemaVersion`): rooms are drawn shapes whose sides are their
//   walls; loose walls live in `interiorWalls`; doors/windows sit on a room side
//   (roomId + wallSide/edgeIndex) or on a loose wall (wallId).
// Version 2: adds rooms found from walls (`wallBound: true`, `wallIds`, optional
//   `holes`). Their walls stay in `interiorWalls` with their own material,
//   height and openings; such a room emits no walls of its own. Version-1 data
//   is valid version-2 data, so migrating only stamps the version and repairs
//   malformed wall-bound fields. Legacy built-in antenna references are also
//   updated to the equivalent generic profiles.

import { genericAntennaModelId } from "../infra/cellular/builtInAntennas.js";
import { cleanDesignPlan, isDasItem, migrateDesignPlan } from "../infra/cellular/designPlanView.js";
import { cleanWifiDesignPlan } from "../infra/wifi/wifiDesignPlanView.js";
import { migratePhysicalShafts } from "../infra/cellular/physicalShafts.js";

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
  const importedAntennas = plan.cellular?.catalogue?.antennas || {};
  const renameAntenna = (id) =>
    Object.hasOwn(importedAntennas, id) ? id : genericAntennaModelId(id);
  const sources = Array.isArray(plan.sources) ? plan.sources.map((source) => {
    if (source.kind !== "cellular") return source;
    const antennaModelId = renameAntenna(source.antennaModelId);
    return antennaModelId === source.antennaModelId ? source : { ...source, antennaModelId };
  }) : undefined;
  const settings = plan.cellular?.settings;
  const defaultAntennaModelId = renameAntenna(settings?.defaultAntennaModelId);
  const approval = plan.cellular?.optimizationParts;
  const approvedAntennas = Array.isArray(approval?.antennas)
    ? approval.antennas.map(renameAntenna)
    : undefined;
  const settingsChanged = settings && defaultAntennaModelId !== settings.defaultAntennaModelId;
  const approvalChanged = approvedAntennas?.some((id, i) => id !== approval.antennas[i]);
  const sourcesChanged = sources?.some((source, i) => source !== plan.sources[i]);
  if (settingsChanged || approvalChanged || sourcesChanged) changes.push("Updated built-in antenna IDs to generic profiles.");

  const out = {
    ...plan,
    rooms: rooms ?? plan.rooms,
    ...(sourcesChanged && { sources }),
    ...((settingsChanged || approvalChanged) && {
      cellular: {
        ...plan.cellular,
        ...(settingsChanged && { settings: { ...settings, defaultAntennaModelId } }),
        ...(approvalChanged && { optimizationParts: { ...approval, antennas: approvedAntennas } }),
      },
    }),
    schemaVersion: PLAN_SCHEMA_VERSION,
  };
  if (from < 2)
    changes.push("Plan schema 1 -> 2: version stamped; no geometry changed.");
  // Design Plan presentation: automatic visibility and floor-relative places
  // (presentation only: no equipment, cable or floor is changed)
  let result = out;
  if (out.designPlan || (out.sources || []).some(isDasItem)) {
    if (out.designPlan?.version !== 2) {
      const migrated = migrateDesignPlan(out);
      changes.push(...migrated.changes);
      result = { ...out, designPlan: migrated.designPlan };
    }
    result = cleanDesignPlan(result);
  }
  result = migratePhysicalShafts(cleanWifiDesignPlan(result));
  return { plan: result, from, to: PLAN_SCHEMA_VERSION, changes };
}
