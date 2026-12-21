// User-facing placement choices map onto the existing, undoable import contract.
export function emptyImportFloors(plan) {
  return (plan.floors || []).filter(
    (f) =>
      !plan.images?.[f.id]?.url &&
      ![
        "rooms",
        "interiorWalls",
        "sources",
        "doors",
        "windows",
        "furniture",
        "boundaries",
      ].some((k) => (plan[k] || []).some((x) => x.floorId === f.id)),
  );
}
export function defaultImportDestination(row, plan, index = 0) {
  if (row.placement) return row;
  const floors = [...(plan.floors || [])].sort(
    (a, b) => (Number(a.elevation) || 0) - (Number(b.elevation) || 0),
  );
  const empty = emptyImportFloors(plan)[index];
  const hasPlanning = emptyImportFloors(plan).length < floors.length;
  if (empty && !hasPlanning)
    return {
      ...row,
      placement: "first",
      target: "existing",
      targetFloorId: empty.id,
      name: empty.name,
    };
  if (!floors.length)
    return {
      ...row,
      placement: "first",
      target: "new",
      elevationM: index * 3.2,
    };
  return {
    ...row,
    placement: "above",
    relativeTo: floors.at(-1).id,
    target: "new",
    targetFloorId: null,
    level: null,
    kind: "unknown",
  };
}
export function setImportDestination(row, placement, reference, plan) {
  const floor = (plan.floors || []).find((f) => f.id === reference);
  if (placement === "replace" || (placement === "first" && floor))
    return {
      ...row,
      placement,
      target: placement === "replace" ? "reconstruct" : "existing",
      targetFloorId: floor?.id || null,
      reconstructMode: placement === "replace" ? "replace" : "append",
      relativeTo: null,
      confirmReplace: false,
    };
  return {
    ...row,
    placement,
    target: "new",
    targetFloorId: null,
    relativeTo: reference || null,
    level: null,
    kind: "unknown",
    elevationM: null,
    confirmReplace: false,
  };
}
export function relativeImportRows(rows, settings, plan) {
  const counts = new Map();
  return rows.map((row) => {
    if (!["above", "below"].includes(row.placement)) return row;
    const reference = (plan.floors || []).find((f) => f.id === row.relativeTo);
    if (!reference) return row;
    const key = `${row.placement}/${reference.id}`;
    const spacing =
      Number(row.floorToFloorM) || Number(settings.floorSpacingM) || 3.2;
    const offset = (counts.get(key) || 0) + spacing;
    counts.set(key, offset);
    return {
      ...row,
      elevationM:
        (Number(reference.elevation) || 0) +
        (row.placement === "above" ? 1 : -1) * offset,
      level: null,
      kind: "unknown",
      splitLevel: true,
    };
  });
}
export function importRowReady(row) {
  if (
    !["review-required", "ready"].includes(row.status) ||
    row.calibrationPending
  )
    return false;
  if (!row.image) return false;
  return (
    row.importMode === "image" ||
    Boolean(
      row.draft &&
      row.calibration?.xPxPerM > 0 &&
      row.calibration?.yPxPerM > 0 &&
      (row.calibration.status === "verified" || row.acceptUnverified),
    )
  );
}
/** The drawing is read and placed in metres; only the scale found on it still needs the user's yes. */
export const scaleToCheck = (row) =>
  Boolean(row?.draft && row.image && row.calibration?.xPxPerM > 0 && !["verified"].includes(row.calibration.status) && !row.acceptUnverified);
/** The drawing can be read now: nobody has given a scale and the model has not seen it yet. */
export const readyToRead = (row) =>
  row.importMode !== "image" && row.status === "calibration-required" && !row.detected && !row.queued && row.pixelWidth > 0 &&
  !(row.fileType === "pdf" && !row.pageUpload) && row.review !== "rejected";
export function importRowAction(row) {
  if (
    ["skipped", "cancelled"].includes(row.status) ||
    row.review === "rejected"
  )
    return "Excluded";
  if (importRowReady(row)) return "Ready";
  if (
    ["uploading", "reading", "reconstructing", "calibrated"].includes(
      row.status,
    ) ||
    row.queued
  )
    return "Processing";
  if (row.status === "failed") return "Retry needed";
  // read, and its scale found on the drawing: the user only confirms it
  if (scaleToCheck(row)) return "Check the scale";
  if (
    !row.calibration?.xPxPerM ||
    (row.calibration.status !== "verified" && !row.acceptUnverified)
  )
    return "Set dimensions";
  return "Process drawing";
}
export function importDestinationText(row, plan) {
  const reference = (plan.floors || []).find(
    (f) => f.id === (row.relativeTo || row.targetFloorId),
  );
  if (row.placement === "above" || row.placement === "below")
    return `Add ${row.name} ${row.placement} ${reference?.name || "the selected floor"}`;
  if (row.placement === "replace")
    return `Replace ${reference?.name || "the selected floor"}'s ${row.importMode === "image" ? "background" : "plan"}`;
  return `Create first floor${reference ? ` on ${reference.name}` : `: ${row.name}`}`;
}
