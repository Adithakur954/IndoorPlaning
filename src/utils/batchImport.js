// Several floor drawings (pictures, PDF pages) imported as a building in one go.
//
// Pure data and rules, no React and no network: the drawings of a batch, their
// status in the queue, their scale, the floors they make, and the one plan
// change that commits the approved ones. Draft geometry of a drawing is kept
// in the batch (never in the plan) until it is approved and applied; applying
// is a single edit, so one Undo takes the whole import back, and closing the
// batch without applying leaves the project as it was.

import { pointsOf } from "./geometry.js";
import { detectedDeviceSources } from "./detectedDevices.js";
import { duplicateFloor } from "./duplicateFloor.js";
import { stackElevations, elevationIssues } from "./floorElevations.js";
import { parseFloorName, typicalRange, uniqueName } from "./floorNaming.js";
import { twoLengthScale } from "./scaleCalibration.js";
import { relativeImportRows } from "./floorImportFlow.js";

// ---- queue states -------------------------------------------------------------------------------------------
export const STATUS = {
  waiting: "Waiting",
  uploading: "Uploading",
  reading: "Reading",
  "calibration-required": "Calibration required",
  calibrated: "Calibrated",
  detecting: "Detecting rooms",
  reconstructing: "Reconstructing",
  "review-required": "Review required",
  ready: "Ready",
  failed: "Failed",
  imported: "Imported",
  cancelled: "Cancelled",
  skipped: "Skipped",
};
export const BUSY = new Set(["uploading", "reading", "detecting", "reconstructing"]);
const DONE = new Set(["imported", "skipped", "cancelled"]);

// ---- how a drawing is read -----------------------------------------------------------------------------------
export const IMPORT_MODES = [
  ["image", "Background only", "The drawing is placed under the floor to trace over. No geometry is made."],
  ["advanced", "Reconstruct floor plan", "Walls, doors, windows and rooms read by the trained local model."],
];

// ---- where it goes ----------------------------------------------------------------------------------------------
export const TARGETS = [
  ["new", "New floor"],
  ["existing", "Existing floor"],
  ["background", "Replace background only"],
  ["reconstruct", "Reconstruct existing floor"],
  ["typical", "Typical floors (one drawing, several floors)"],
];
const ON_EXISTING = new Set(["existing", "background", "reconstruct"]);

// ---- scale ------------------------------------------------------------------------------------------------------
export const CALIBRATION = {
  uncalibrated: "Uncalibrated",
  estimated: "Estimated",
  suggested: "Suggested",
  verified: "User-verified",
};

/**
 * A drawing from a file or one page of a PDF. pixelWidth / pixelHeight are the
 * drawing's own pixels after its quarter turn (the PDF page rendered at 200 dpi).
 */
export function newDrawing({ key, fileName, fileType, page = 0, pageCount = 1, pixelWidth, pixelHeight, thumbUrl = null }) {
  const parsed = parseFloorName(pageCount > 1 ? `${fileName} p${page + 1}` : fileName);
  const fromName = pageCount > 1 && parsed.kind === "unknown" ? parseFloorName(fileName) : parsed;
  const range = typicalRange(fileName);
  return {
    key,
    fileName,
    fileType,
    page,
    pageCount,
    pixelWidth: pixelWidth || null,
    pixelHeight: pixelHeight || null,
    thumbUrl,
    name: fromName.kind === "unknown" && pageCount > 1 ? `${fromName.name} p${page + 1}` : fromName.name,
    level: fromName.level,
    kind: fromName.kind,
    nameConfidence: fromName.confidence,
    target: range ? "typical" : "new",
    targetFloorId: null,
    reconstructMode: "append", // reconstruct: "append" | "replace"
    confirmReplace: false,
    typical: range ? { from: range.from, to: range.to, names: [] } : null,
    elevationM: null,
    floorToFloorM: null,
    clearHeightM: null,
    splitLevel: false,
    rotate: 0,
    calibration: { status: "uncalibrated", source: null, xPxPerM: null, yPxPerM: null },
    importMode: "advanced", // the model reads every drawing unless the user chooses otherwise
    status: "waiting",
    error: null,
    selected: false,
    uploadId: null,
    pageUploadId: null,
    result: null,
    draft: null,
    image: null,
    alignment: { dx: 0, dz: 0, rotationDeg: 0 },
    referenceFloorId: null,
    review: "pending", // pending | approved | rejected
    acceptUnverified: false,
  };
}

/** Size in metres of a drawing from its scale, or null. */
export function drawingSize(d) {
  const c = d.calibration || {};
  if (!(c.xPxPerM > 0 && c.yPxPerM > 0 && d.pixelWidth > 0 && d.pixelHeight > 0)) return null;
  return { widthM: d.pixelWidth / c.xPxPerM, heightM: d.pixelHeight / c.yPxPerM };
}

/** Scale from a typed physical width and height of the whole sheet (aspect corrected when they disagree with the pixels). */
export function scaleFromSize(d, widthM, heightM) {
  const w = Number(widthM), h = Number(heightM);
  if (!(w > 0) || !(d.pixelWidth > 0)) return null;
  const xPxPerM = d.pixelWidth / w;
  const yPxPerM = h > 0 && d.pixelHeight > 0 ? d.pixelHeight / h : xPxPerM;
  return { xPxPerM, yPxPerM, stretchPct: 100 * Math.abs(xPxPerM / yPxPerM - 1) };
}

/**
 * The calibration of a drawing from A-B / C-D (original pixels and metres), as
 * in the single import: { status: "verified", scale (for the worker), xPxPerM, yPxPerM }.
 * With notStretched, A-B alone sets both directions.
 */
export function calibrationFromPoints({ pointA, pointB, lengthM, pointC, pointD, heightM, notStretched = false }) {
  if (notStretched) {
    const px = pointA && pointB ? Math.hypot(pointB[0] - pointA[0], pointB[1] - pointA[1]) : 0;
    if (!(px > 5 && lengthM > 0)) return null;
    return {
      status: "verified", source: "A-B (not stretched)", xPxPerM: px / lengthM, yPxPerM: px / lengthM,
      scale: { pointA, pointB, lengthM, notStretched: true },
    };
  }
  const two = twoLengthScale(pointA, pointB, lengthM, pointC, pointD, heightM);
  if (!two) return null;
  return {
    status: "verified", source: "A-B and C-D", xPxPerM: two.xPxPerM, yPxPerM: two.yPxPerM, stretchPct: two.stretchPct,
    scale: { pointA, pointB, lengthM, pointC, pointD, heightM },
  };
}

/** The scale handed to the worker: the clicked lengths when there are some, else the px/m both ways as two lengths. */
export function workerScale(c) {
  if (c?.scale) return c.scale;
  if (!(c?.xPxPerM > 0 && c?.yPxPerM > 0)) return null;
  return { pointA: [0, 0], pointB: [c.xPxPerM * 10, 0], lengthM: 10, pointC: [0, 0], pointD: [0, c.yPxPerM * 10], heightM: 10 };
}

/** Apply scale atomically; an active reading finishes before the new one starts. */
export function applyDrawingCalibration(row, calibration) {
  const next={...row,calibration,draft:null,image:null,review:"pending",error:null};
  return {...next,status:BUSY.has(row.status)?row.status:statusAfterCalibration({...next,status:"calibrated"}),
    calibrationPending:BUSY.has(row.status),queued:!BUSY.has(row.status)&&Boolean(drawingSize(next))};
}

/** Never let an old pixel-only reading overwrite calibration entered while it ran. */
export function finishDrawingReading(row, submittedScale, change) {
  if(["skipped","cancelled","imported"].includes(row.status))return row;
  if (JSON.stringify(workerScale(row.calibration))!==JSON.stringify(submittedScale)) {
    return {...row,draft:null,image:null,review:"pending",error:null,calibrationPending:false,
      status:drawingSize(row)?"calibrated":"calibration-required",queued:Boolean(drawingSize(row))};
  }
  return {...row,...change,calibrationPending:false};
}

/**
 * A verified scale copied onto other drawings (sheets plotted at the same scale
 * and resolution). The copies are "suggested" until checked on each drawing.
 */
export function copyCalibration(from, to) {
  const c = from.calibration;
  if (c?.status !== "verified") throw new Error("Only a user-verified scale can be copied.");
  return {
    ...to,
    calibration: { status: "suggested", source: `copied from ${from.name}`, xPxPerM: c.xPxPerM, yPxPerM: c.yPxPerM },
    status: BUSY.has(to.status) || DONE.has(to.status) ? to.status : "calibrated",
  };
}

/** Whether geometry from this drawing can be called engineering-ready. */
export const engineeringReady = (d) => d.calibration?.status === "verified";

/** The next state after a change of scale or size (busy and finished drawings keep theirs). */
export function statusAfterCalibration(d) {
  if (BUSY.has(d.status) || DONE.has(d.status) || d.status === "failed") return d.status;
  return drawingSize(d) ? "calibrated" : "calibration-required";
}

// ---- floors the batch makes -------------------------------------------------------------------------------------

const activeRow = (d) => !DONE.has(d.status) && d.review !== "rejected";

/** The storeys of a typical drawing: { level, name } from `from` to `to`. */
export function typicalFloors(d) {
  const t = d.typical;
  if (!t || !(t.to >= t.from)) return [];
  return Array.from({ length: t.to - t.from + 1 }, (_, i) => ({
    level: t.from + i,
    name: (t.names?.[i] || "").trim() || `F${t.from + i}`,
  }));
}

/**
 * Every floor the batch makes or uses, bottom to top as the drawings are
 * ordered, with its elevation, spacing and clear height:
 * [{ key, rowKey, name, level, isNew, floorId (existing target), elevationM, floorToFloorM, clearHeightM, source, splitLevel }].
 * A drawing aimed at an existing floor takes that floor's level, and the new floors stack around it.
 */
export function batchFloors(drawings, settings, plan) {
  const floors = plan?.floors || [];
  const entries = [];
  for (const d of relativeImportRows(drawings,settings,plan).filter(activeRow)) {
    if (d.target === "typical") {
      typicalFloors(d).forEach((t, i) =>
        entries.push({
          key: `${d.key}#${i}`, rowKey: d.key, name: t.name, level: t.level, kind: "floor", isNew: true,
          elevationM: i === 0 ? d.elevationM : null, floorToFloorM: d.floorToFloorM, clearHeightM: d.clearHeightM, splitLevel: d.splitLevel,
        }),
      );
    } else if (ON_EXISTING.has(d.target)) {
      const f = floors.find((x) => x.id === d.targetFloorId);
      entries.push({
        key: d.key, rowKey: d.key, name: f?.name || d.name, level: d.level, kind: d.kind, isNew: false, floorId: d.targetFloorId,
        elevationM: f ? Number(f.elevation) || 0 : d.elevationM, floorToFloorM: d.floorToFloorM, clearHeightM: d.clearHeightM,
        splitLevel: true, // an existing floor is already where it is
        missing: !f,
      });
    } else {
      entries.push({
        key: d.key, rowKey: d.key, name: d.name, level: d.level, kind: d.kind, isNew: true,
        elevationM: d.elevationM, floorToFloorM: d.floorToFloorM, clearHeightM: d.clearHeightM, splitLevel: d.splitLevel,
      });
    }
  }
  if(drawings.some(d=>["above","below"].includes(d.placement)))entries.sort((a,b)=>(a.elevationM??0)-(b.elevationM??0));
  // A batch with no ground floor and no existing floor of its own (upper floors added later, or
  // pages of a set) stacks on the project's floor whose name gives the nearest level below.
  const context = contextFloor(entries, floors);
  const stack = context ? [context, ...entries] : entries;
  const levels = stackElevations(stack, settings).slice(context ? 1 : 0);
  return entries.map((e, i) => ({ ...e, ...levels[i] }));
}

function contextFloor(entries, floors) {
  if (!entries.length || entries.some((e) => !e.isNew || e.kind === "ground" || e.level === 0)) return null;
  const known = entries.filter((e) => Number.isFinite(e.level));
  if (!known.length) {
    // names that give no level ("img_008.png"): new floors go above the project's top floor, never onto ground
    const top = [...floors].sort((a, b) => (Number(b.elevation) || 0) - (Number(a.elevation) || 0))[0];
    return top ? { key: "__context", name: top.name, level: null, kind: "context", isNew: false, elevationM: Number(top.elevation) || 0 } : null;
  }
  if (!Number.isFinite(entries[0].level)) return null;
  const lowest = entries[0].level;
  let best = null;
  for (const f of floors) {
    const p = parseFloorName(f.name);
    if (!Number.isFinite(p.level) || p.level >= lowest) continue;
    if (!best || p.level > best.level) best = { key: "__context", name: f.name, level: p.level, kind: p.kind, isNew: false, elevationM: Number(f.elevation) || 0 };
  }
  return best;
}

/**
 * What stops the batch, or should be checked first: [{ level: "error" | "warning", key, text }].
 * Errors block Import; warnings are shown.
 */
export function batchIssues(drawings, settings, plan) {
  const floors = batchFloors(drawings, settings, plan);
  const issues = elevationIssues(
    floors.map((f) => ({ ...f, targetFloorId: f.isNew ? null : f.floorId })),
    plan?.floors || [],
  );
  for(const row of drawings.filter(activeRow)){
    if(["above","below"].includes(row.placement)){
      if(!(plan.floors||[]).some(f=>f.id===row.relativeTo))issues.push({level:"error",key:row.key,text:`${row.name}: choose the floor to add ${row.placement}.`});
      const level=floors.find(f=>f.rowKey===row.key);
      const collision=(plan.floors||[]).find(f=>Math.abs((Number(f.elevation)||0)-level?.elevationM)<1e-6);
      if(collision)issues.push({level:"error",key:row.key,text:`${row.name} would overlap ${collision.name}. Choose another reference floor or adjust the floor spacing.`});
      const other=floors.find(f=>f.rowKey!==row.key&&Math.abs(f.elevationM-level?.elevationM)<1e-6);
      if(other)issues.push({level:"error",key:row.key,text:`${row.name} and ${other.name} would use the same elevation. Choose another reference floor or adjust the floor spacing.`});
    }
  }
  const names = new Map();
  for (const f of plan?.floors || []) names.set(String(f.name).trim().toLowerCase(), "existing");
  for (const f of floors.filter((x) => x.isNew)) {
    const n = String(f.name).trim().toLowerCase();
    if (!n) issues.push({ level: "error", key: f.rowKey, text: "A new floor needs a name." });
    else if (names.has(n))
      issues.push({
        level: "error", key: f.rowKey,
        text: names.get(n) === "existing"
          ? `A floor named ${f.name} already exists: choose it as the target ("Existing floor") or rename the new one.`
          : `Two new floors are named ${f.name}: rename one.`,
      });
    names.set(n, "new");
  }
  const used = new Map();
  for (const d of drawings.filter(activeRow)) {
    if (ON_EXISTING.has(d.target)) {
      if (!d.targetFloorId || !(plan?.floors || []).some((f) => f.id === d.targetFloorId))
        issues.push({ level: "error", key: d.key, text: `${d.name}: choose the existing floor it goes to.` });
      else if (used.has(d.targetFloorId))
        issues.push({ level: "error", key: d.key, text: `${d.name} and ${used.get(d.targetFloorId)} are aimed at the same floor.` });
      else used.set(d.targetFloorId, d.name);
      if (d.target === "reconstruct" && d.reconstructMode === "replace" && !d.confirmReplace)
        issues.push({ level: "error", key: d.key, text: `${d.name}: confirm that the existing rooms and walls of that floor are replaced.` });
    }
    if (d.target === "typical" && !typicalFloors(d).length)
      issues.push({ level: "error", key: d.key, text: `${d.name}: give the first and last storey of the typical floors.` });
    if (d.target === "background" && d.importMode !== "image")
      issues.push({ level: "warning", key: d.key, text: `${d.name}: "Replace background only" keeps the floor's geometry; the drawing is placed as a picture.` });
    if (d.review === "approved" && !drawingSize(d) && !d.image)
      issues.push({ level: "error", key: d.key, text: `${d.name} has no scale: calibrate it first.` });
    if (d.review === "approved" && d.importMode !== "image" && !engineeringReady(d) && !d.acceptUnverified)
      issues.push({ level: "error", key: d.key, text: `${d.name}: the scale is ${CALIBRATION[d.calibration?.status || "uncalibrated"].toLowerCase()}; verify it or accept the geometry as not engineering-ready.` });
  }
  return issues;
}

/** What replacing an existing floor's geometry would take away and what to check: for the confirmation. */
export function replacementImpact(plan, floorId) {
  const on = (key) => (plan[key] || []).filter((x) => x.floorId === floorId);
  const sources = on("sources");
  const cables = (plan.cellular?.cables || []).filter((c) => (c.points || []).some((p) => p.floorId === floorId));
  return {
    removes: { rooms: on("rooms").length, interiorWalls: on("interiorWalls").length, doors: on("doors").length, windows: on("windows").length, furniture: on("furniture").length },
    // kept exactly where they are, listed for review against the new rooms and walls
    keeps: { equipment: sources.length, cables: cables.length, boundaries: on("boundaries").length },
    equipmentToReview: sources.map((s) => s.id),
  };
}

// ---- the plan change ------------------------------------------------------------------------------------------

const GEOMETRY = ["rooms", "interiorWalls", "doors", "windows", "furniture"];
const count = (draft) => Object.fromEntries(GEOMETRY.map((k) => [k, (draft?.[k] || []).length]));

/** The draft's objects on floorId (the draft was made on a placeholder floor) with fresh ids. */
function draftOn(draft, floorId, newId) {
  const ids = new Map();
  const fresh = (id) => {
    if (!ids.has(id)) ids.set(id, newId());
    return ids.get(id);
  };
  const out = {};
  for (const k of [...GEOMETRY, "boundaries"]) out[k] = (draft?.[k] || []).map((x) => ({ ...x, id: fresh(x.id), floorId }));
  for (const k of ["doors", "windows"])
    out[k] = out[k].map((o) => ({ ...o, ...(o.roomId && ids.has(o.roomId) ? { roomId: ids.get(o.roomId) } : {}), ...(o.wallId && ids.has(o.wallId) ? { wallId: ids.get(o.wallId) } : {}) }));
  out.rooms = out.rooms.map((r) => (Array.isArray(r.wallIds) ? { ...r, wallIds: r.wallIds.map((w) => ids.get(w) || w) } : r));
  out.wallTypes = Object.fromEntries(
    Object.entries(draft?.wallTypes || {}).flatMap(([k, v]) => {
      const [roomId, ...rest] = k.split(":");
      return ids.has(roomId) ? [[[ids.get(roomId), ...rest].join(":"), v]] : [];
    }),
  );
  // the drawing's wall thickness: the floor's default and the legend materials' (each wall keeps its own)
  out.wallThickness = draft?.wallThickness ?? null;
  out.materialThickness = draft?.materialThickness || {};
  return out;
}

/** Advanced reconstruction only: the antennas / RF devices a drawing showed, added as detected equipment to check
 * (detectedDevices.js). Drawings read with the current reconstruction carry none, so nothing changes for them. */
function placeDetectedDevices(plan, devices, floorId, workspace, newId) {
  if (!devices?.length || !workspace) return plan;
  const added = detectedDeviceSources(plan, devices, floorId, workspace, newId);
  return added.length ? { ...plan, sources: [...(plan.sources || []), ...added] } : plan;
}

/** Puts a draft onto a floor: appended, or in place of the floor's rooms, walls, doors, windows and furniture. Equipment, cables and the outline are never touched. */
function placeGeometry(plan, geometry, floorId, replace) {
  const next = { ...plan };
  const gone = new Set(replace ? (plan.rooms || []).filter((r) => r.floorId === floorId).map((r) => r.id) : []);
  for (const k of GEOMETRY) {
    const list = plan[k] || [];
    next[k] = [...(replace ? list.filter((x) => x.floorId !== floorId) : list), ...(geometry[k] || [])];
  }
  if ((geometry.boundaries || []).length) next.boundaries = [...(plan.boundaries || []), ...geometry.boundaries];
  let wallTypes = plan.wallTypes || {};
  if (gone.size) wallTypes = Object.fromEntries(Object.entries(wallTypes).filter(([k]) => !gone.has(k.split(":")[0])));
  if (Object.keys(geometry.wallTypes || {}).length) wallTypes = { ...wallTypes, ...geometry.wallTypes };
  if (gone.size || Object.keys(geometry.wallTypes || {}).length) next.wallTypes = wallTypes;
  // materials read from a legend fill only thicknesses you have not set; the plan-wide wall thickness is kept
  const mt = geometry.materialThickness || {};
  if (Object.keys(mt).length) {
    const overrides = { ...(plan.materialOverrides || {}) };
    for (const [m, t] of Object.entries(mt))
      if (overrides[m]?.thicknessM == null || overrides[m]?.thicknessM === "") overrides[m] = { ...(overrides[m] || {}), thicknessM: t };
    next.materialOverrides = overrides;
  }
  // the plan-wide default (for walls with no thickness of their own) follows the drawing unless you set it yourself:
  // a new plan's 0.2 m is only a placeholder
  if (geometry.wallThickness != null && plan.wallThicknessSource !== "manual") {
    next.wallThickness = geometry.wallThickness;
    next.wallThicknessSource = "drawing";
  }
  return next;
}

/** floors with `floor` placed among them by height (before the first higher floor), as Add floor does. */
function insertByHeight(floors, floor) {
  const rest = floors.filter((f) => f.id !== floor.id);
  const at = rest.findIndex((f) => (Number(f.elevation) || 0) > floor.elevation);
  return at < 0 ? [...rest, floor] : [...rest.slice(0, at), floor, ...rest.slice(at)];
}

/**
 * Commits the approved drawings of a batch: one new plan, nothing else changed.
 * options: { settings, newId, now, batchId }.
 * Returns { plan, floors: [{ rowKey, floorId, name, created }], skipped: [rowKey], records }.
 * Throws (and changes nothing) when the batch has an error (see batchIssues).
 */
export function applyBatchImport(plan, drawings, { settings = {}, newId, now = new Date().toISOString(), batchId = "batch", workspace = null } = {}) {
  if (typeof newId !== "function") throw new Error("applyBatchImport needs newId.");
  const done = new Set((plan.floorImports || []).map((r) => r.importKey));
  const out = { floors: [], skipped: [], records: [] };
  const approved = drawings.filter((d) => {
    if (d.review !== "approved" || DONE.has(d.status)) return false;
    // applied before: never a second copy of the floor
    if (done.has(`${batchId}:${d.key}`)) out.skipped.push(d.key);
    return !done.has(`${batchId}:${d.key}`);
  });
  // Keep excluded positions in relative stacks during validation, matching the preview.
  const approvedKeys = new Set(approved.map(d=>d.key));
  const validationRows = drawings.map(d=>approvedKeys.has(d.key)?d:{...d,status:"skipped"});
  const errors = batchIssues(validationRows, settings, plan).filter((i) => i.level === "error");
  if (errors.length) throw new Error(errors.map((e) => e.text).join(" "));
  // levels as shown in the batch (all its drawings), so leaving one out does not move the others
  const levels = new Map(batchFloors(drawings, settings, plan).map((f) => [f.key, f]));
  let next = { ...plan, floors: [...plan.floors] };

  for (const d of approved) {
    const importKey = `${batchId}:${d.key}`;
    const size = drawingSize(d);
    const image = d.image ? { ...d.image } : null;
    const geometryOn = (floorId) => (d.importMode === "image" || d.target === "background" ? null : draftOn(d.draft, floorId, newId));
    const record = {
      id: newId(), importKey, at: now, fileName: d.fileName, page: d.pageCount > 1 ? d.page + 1 : null,
      target: d.target, importMode: d.importMode,
      calibration: { status: d.calibration?.status || "uncalibrated", source: d.calibration?.source || null, widthM: size?.widthM ?? image?.widthM ?? null, heightM: size?.heightM ?? image?.heightM ?? null },
      engineeringReady: d.importMode !== "image" && engineeringReady(d),
      alignment: { ...d.alignment, referenceFloorId: d.referenceFloorId || null },
    };
    if (d.target === "new" || d.target === "typical") {
      const first = d.target === "typical" ? levels.get(`${d.key}#0`) : levels.get(d.key);
      const id = newId();
      next.floors = insertByHeight(next.floors, { id, name: first.name, elevation: first.elevationM, clearHeightM: first.clearHeightM });
      const g = geometryOn(id);
      if (g) next = placeGeometry(next, g, id, false);
      if (g) next = placeDetectedDevices(next, d.draft?.devices, id, workspace, newId);
      if (image) next.images = { ...(next.images || {}), [id]: image };
      out.floors.push({ rowKey: d.key, floorId: id, name: first.name, created: true });
      out.records.push({ ...record, floorId: id, floorName: first.name, counts: count(g), elevationM: first.elevationM });
      if (d.target === "typical") {
        // the other storeys are architectural copies of the first: rooms, walls and picture, never equipment
        typicalFloors(d).slice(1).forEach((t, i) => {
          const f = levels.get(`${d.key}#${i + 1}`);
          const copyId = newId();
          next = duplicateFloor(next, id, { id: copyId, name: f.name, elevation: f.elevationM, building: true, components: false, image: true }, newId);
          next.floors = insertByHeight(next.floors, { ...next.floors.find((x) => x.id === copyId), clearHeightM: f.clearHeightM });
          out.floors.push({ rowKey: d.key, floorId: copyId, name: f.name, created: true, copyOf: id });
          out.records.push({ ...record, id: newId(), floorId: copyId, floorName: f.name, copyOf: id, counts: count(g), elevationM: f.elevationM });
        });
      }
    } else {
      const floorId = d.targetFloorId;
      const floor = plan.floors.find((f) => f.id === floorId);
      const replace = d.target === "reconstruct" && d.reconstructMode === "replace" && d.importMode !== "image";
      const impact = replace ? replacementImpact(next, floorId) : null;
      const g = geometryOn(floorId);
      if (g) next = placeGeometry(next, g, floorId, replace);
      if (g) next = placeDetectedDevices(next, d.draft?.devices, floorId, workspace, newId);
      if (image) next.images = { ...(next.images || {}), [floorId]: image };
      out.floors.push({ rowKey: d.key, floorId, name: floor.name, created: false });
      out.records.push({
        ...record, floorId, floorName: floor.name, counts: count(g), elevationM: Number(floor.elevation) || 0,
        replacedPicture: Boolean(plan.images?.[floorId] && image),
        ...(impact ? { removed: impact.removes, equipmentToReview: impact.equipmentToReview } : {}),
      });
    }
  }
  if (out.records.length) next.floorImports = [...(plan.floorImports || []), ...out.records];
  // open the first new floor, else the first floor that received a drawing
  const shown = out.floors.find((f) => f.created) || out.floors[0];
  if (shown) next.selectedFloorId = shown.floorId;
  return { plan: next, ...out };
}

/**
 * Drawings whose name gives no level go, as a suggestion, to the project's
 * floors that have nothing yet (no picture, no rooms, no walls), lowest first;
 * the others stay new floors (above the top floor). Named drawings are left as read.
 */
export function suggestTargets(drawings, plan) {
  const floors = [...(plan?.floors || [])].sort((a, b) => (Number(a.elevation) || 0) - (Number(b.elevation) || 0));
  const used = new Set(drawings.filter((d) => d.targetFloorId).map((d) => d.targetFloorId));
  const empty = floors.filter((f) =>
    !used.has(f.id) && !plan?.images?.[f.id]?.url
    && !(plan.rooms || []).some((r) => r.floorId === f.id) && !(plan.interiorWalls || []).some((w) => w.floorId === f.id));
  return drawings.map((d) => {
    if (d.kind !== "unknown" || d.target !== "new" || !empty.length) return d;
    const f = empty.shift();
    return { ...d, target: "existing", targetFloorId: f.id, suggestedTarget: true };
  });
}

/** Floor names for new drawings that do not clash with the plan or with each other (suggestions only). */
export function dedupeNames(drawings, plan) {
  const taken = new Set((plan?.floors || []).map((f) => f.name));
  return drawings.map((d) => {
    if (d.target !== "new") return d;
    const name = uniqueName(d.name, taken);
    taken.add(name);
    return name === d.name ? d : { ...d, name };
  });
}

/** Draft counts and confidence for the review list. */
export function draftSummary(draft) {
  const c = count(draft);
  const items = [...(draft?.rooms || []), ...(draft?.interiorWalls || []), ...(draft?.doors || []), ...(draft?.windows || [])];
  const scored = items.filter((x) => Number.isFinite(x.confidence));
  return {
    ...c,
    toReview: items.filter((x) => x.needsReview).length,
    meanConfidence: scored.length ? scored.reduce((s, x) => s + x.confidence, 0) / scored.length : null,
    areaM2: (draft?.rooms || []).reduce((s, r) => s + roomArea(r), 0),
  };
}

const roomArea = (r) => {
  const p = pointsOf(r);
  let a = 0;
  for (let i = 0; i < p.length; i += 1) a += p[i].x * p[(i + 1) % p.length].z - p[(i + 1) % p.length].x * p[i].z;
  return Math.abs(a) / 2;
};

/** Drawings that can start now: queued for processing, up to the free slots of each kind (reconstruction jobs share `concurrency`). */
export function nextToProcess(drawings, { concurrency = 2, paused = false } = {}) {
  if (paused) return [];
  const running = drawings.filter((d) => d.status === "reconstructing" || d.status === "detecting").length;
  const free = Math.max(0, concurrency - running);
  // "waiting": a drawing without a scale yet; the model reads it first (it may find the scale printed on it)
  return drawings.filter((d) => d.queued && (d.status === "calibrated" || d.status === "waiting") && d.review !== "rejected").slice(0, free);
}

/** Overall progress of the batch: { total, done, failed, busy, fraction }. */
export function batchProgress(drawings) {
  const live = drawings.filter((d) => d.status !== "skipped" && d.status !== "cancelled");
  // read by the model in pixels (waiting for a scale) counts as read
  const finished = live.filter((d) => ["review-required", "ready", "imported", "failed"].includes(d.status) || (d.status === "calibration-required" && d.detected));
  return {
    total: live.length,
    done: finished.length,
    failed: live.filter((d) => d.status === "failed").length,
    busy: live.filter((d) => BUSY.has(d.status)).length,
    fraction: live.length ? finished.length / live.length : 0,
  };
}
