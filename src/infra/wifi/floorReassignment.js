import { placementStatus } from "../cellular/floorReassignment.js";
import { currentWifiDesignPlan } from "./wifiDesignPlanView.js";

/** Move only a Wi-Fi AP's installation floor; plan position and cabling edits remain intact. */
export function reassignWifiApFloor(plan, apId, floorId) {
  const ap = (plan?.sources || []).find((source) => source.id === apId && source.kind === "wifi");
  if (!ap) return { plan, changed: false, problem: "That access point is not in the project.", warnings: [], placement: null };
  if (!(plan?.floors || []).some((floor) => floor.id === floorId))
    return { plan, changed: false, problem: "Choose an existing floor.", warnings: [], placement: null };
  if (ap.floorId === floorId) return { plan, changed: false, warnings: [], placement: placementStatus(plan, ap, floorId) };

  const moved = { ...ap, floorId };
  const sources = plan.sources.map((source) => source.id === apId ? moved : source);
  const current = currentWifiDesignPlan(plan);
  const pos = { ...(current.pos || {}) };
  delete pos[`ap:${apId}`];
  const apOrder = { ...(current.apOrder || {}) };
  for (const [id, order] of Object.entries(apOrder)) apOrder[id] = (order || []).filter((candidate) => candidate !== apId);
  apOrder[floorId] = [...(apOrder[floorId] || []).filter((candidate) => candidate !== apId), apId];
  const next = { ...plan, sources, wifiDesignPlan: { ...current, pos, apOrder } };
  const placement = placementStatus(next, moved, floorId);
  const warnings = placement.status === "inside" ? [] : [placement.text];
  return { plan: next, changed: true, warnings, placement };
}

/** Review the newly recalculated route after the floor reassignment. */
export function wifiFloorMoveWarnings(plan, apId, previousRun, design) {
  const ap = (plan?.sources || []).find((source) => source.id === apId && source.kind === "wifi");
  if (!ap) return [];
  const warnings = [];
  const placement = placementStatus(plan, ap, ap.floorId);
  if (placement.status !== "inside") warnings.push(placement.text);
  const previousRuns = Array.isArray(previousRun) ? previousRun : previousRun ? [previousRun] : [];
  const oldMovedRun = previousRuns.find((item) => item.apId === apId) || (!Array.isArray(previousRun) ? previousRun : null);
  const run = (design?.runs || []).find((item) => item.apId === apId);
  if (!run) {
    warnings.push("No cable route to a rack is available on this floor. Check the rack, riser and route before using this AP.");
    if (oldMovedRun?.rackId) warnings.push("The AP no longer fits its previous rack assignment; no route can reach that rack from the new floor.");
  }
  else {
    if (run.check === "too long") warnings.push(`The recalculated cable is too long (${Number(run.permanentLinkM || 0).toFixed(1)} m). Review the route or cable.`);
    if (oldMovedRun?.rackId && run.rackId !== oldMovedRun.rackId) warnings.push("The AP no longer fits its previous rack assignment; cabling selected a different rack. Review the assignment.");
    if (oldMovedRun?.riserId && run.riserId !== oldMovedRun.riserId) warnings.push("The AP no longer fits its previous riser assignment. Review the new route.");
  }
  const changedElsewhere = previousRuns.filter((old) => old.apId !== apId).flatMap((old) => {
    const next = (design?.runs || []).find((item) => item.apId === old.apId);
    if (!next) return [old.apName || old.apId];
    const differs = old.rackId !== next.rackId || old.riserId !== next.riserId || old.check !== next.check || Math.abs(Number(old.permanentLinkM || 0) - Number(next.permanentLinkM || 0)) > 0.05 || JSON.stringify(old.route3d?.points || []) !== JSON.stringify(next.route3d?.points || []);
    return differs ? [next.apName || old.apName || old.apId] : [];
  });
  if (changedElsewhere.length) warnings.push(`Other AP cable routes changed during recalculation (${changedElsewhere.join(", ")}). Review those routes; no other AP was moved in the plan.`);
  const name = ap.name || ap.id;
  const routeEdit = plan.cabling?.pathway?.routeEdits?.[apId];
  if (routeEdit?.waypoints?.length) {
    const routeWarnings = (design?.violations || []).filter((item) => item.item === name || item.item === run?.apName)
      .filter((item) => /route|waypoint|riser|rack/i.test(item.message));
    if (routeWarnings.length) warnings.push(...routeWarnings.map((item) => `Manual route review: ${item.message}`));
    else if (!run) warnings.push("The manual cable route was kept, but no recalculated rack route is available; review its waypoints.");
  }
  return [...new Set(warnings)];
}
