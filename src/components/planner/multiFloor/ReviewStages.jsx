// Reconstruct, Review, Align and Import stages of the multi-floor import.
import React, { useEffect, useMemo, useState } from "react";
import { Badge, Button, Checkbox, Input, Select } from "../../ui/Controls.jsx";
import { BUSY, CALIBRATION, IMPORT_MODES, draftSummary, drawingSize, engineeringReady } from "../../../utils/batchImport.js";
import { buildingPreview } from "../../../utils/buildingPreview.js";
import { fitRigid, imageCentre, isIdentity, movePoint } from "../../../utils/floorAlignment.js";
import { pointsOf } from "../../../utils/geometry.js";
import { formatArea, formatLength, useMeasurementUnit } from "../../../utils/measurementUnits.jsx";
import { fileUrl } from "../../../services/floorplan.js";
import { CalibrationBadge, StatusBadge, Thumb } from "./MultiFloorImport.jsx";
import {importDestinationText,importRowAction,importRowReady,scaleToCheck} from "../../../utils/floorImportFlow.js";

// ---- a drawing and its geometry in metres (SVG) -------------------------------------------------------------------------
function extentOf(items) {
  const pts = items.flatMap((x) => x || []).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.z));
  if (!pts.length) return { x: 0, z: 0, w: 10, h: 10 };
  const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z);
  const x = Math.min(...xs), z = Math.min(...zs);
  return { x, z, w: Math.max(1, Math.max(...xs) - x), h: Math.max(1, Math.max(...zs) - z) };
}
const imageCorners = (im) => {
  if (!im) return [];
  const c = imageCentre(im);
  const x = im.offsetX || 0, z = im.offsetZ || 0;
  return [[x, z], [x + im.widthM, z], [x + im.widthM, z + im.heightM], [x, z + im.heightM]].map(([px, pz]) =>
    movePoint({ x: px, z: pz }, { rotationDeg: im.rotationDeg || 0 }, c));
};
const geometryPoints = (g) => [
  ...(g?.rooms || []).flatMap((r) => pointsOf(r)),
  ...(g?.interiorWalls || []).flatMap((w) => [{ x: w.x1, z: w.z1 }, { x: w.x2, z: w.z2 }]),
];

function Layer({ image, geometry, colour, opacity = 1, imageOpacity = 1, stroke }) {
  const c = image && imageCentre(image);
  return (
    <g>
      {image && (
        <image href={image.url} x={image.offsetX || 0} y={image.offsetZ || 0} width={image.widthM} height={image.heightM}
          preserveAspectRatio="none" opacity={imageOpacity} transform={`rotate(${image.rotationDeg || 0} ${c.x} ${c.z})`} />
      )}
      <g opacity={opacity}>
        {(geometry?.rooms || []).map((r) => (
          <polygon key={r.id} points={pointsOf(r).map((p) => `${p.x},${p.z}`).join(" ")} fill={colour} fillOpacity="0.12"
            stroke={r.needsReview ? "#d97706" : colour} strokeWidth={stroke} strokeDasharray={r.needsReview ? `${stroke * 3} ${stroke * 2}` : undefined} />
        ))}
        {(geometry?.interiorWalls || []).map((w) => (
          <line key={w.id} x1={w.x1} y1={w.z1} x2={w.x2} y2={w.z2} stroke={colour} strokeWidth={stroke * 2} strokeLinecap="round" />
        ))}
        {(geometry?.boundaries || []).map((b) => (
          <polygon key={b.id} points={(b.points || []).map((p) => `${p.x},${p.z}`).join(" ")} fill="none" stroke={colour} strokeWidth={stroke * 1.5} />
        ))}
      </g>
    </g>
  );
}

function DrawingView({ layers, onPick, marks = [], label }) {
  const box = extentOf(layers.flatMap((l) => [imageCorners(l.image), geometryPoints(l.geometry)]));
  const pad = Math.max(box.w, box.h) * 0.04;
  const stroke = Math.max(box.w, box.h) / 700;
  const pick = (e) => {
    if (!onPick) return;
    const svg = e.currentTarget;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const p = pt.matrixTransform(svg.getScreenCTM().inverse());
    onPick({ x: +p.x.toFixed(3), z: +p.y.toFixed(3) });
  };
  return (
    <svg viewBox={`${box.x - pad} ${box.z - pad} ${box.w + 2 * pad} ${box.h + 2 * pad}`} className={`block h-[44vh] w-full rounded-card border border-border-soft bg-white ${onPick ? "cursor-crosshair" : ""}`}
      onClick={pick} role="img" aria-label={label} data-drawing-view>
      {layers.map((l, i) => <Layer key={i} {...l} stroke={stroke} />)}
      {marks.map((m, i) => (
        <g key={i}>
          <circle cx={m.x} cy={m.z} r={stroke * 6} fill={m.colour} />
          <text x={m.x + stroke * 8} y={m.z - stroke * 6} fontSize={stroke * 16} fill={m.colour} fontWeight="700">{m.label}</text>
        </g>
      ))}
    </svg>
  );
}

function RowList({ rows, current, setCurrent, extra }) {
  return (
    <ul className="m-0 grid max-h-[62vh] list-none content-start gap-1 overflow-y-auto p-0">
      {rows.map((r) => (
        <li key={r.key} className={`flex items-center gap-1.5 rounded-control border p-1 ${r.key === current ? "border-primary bg-success-soft" : "border-border-soft bg-panel"}`}>
          {extra?.(r)}
          <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 text-left" onClick={() => setCurrent(r.key)} aria-current={r.key === current}>
            <Thumb url={r.thumbUrl} label={r.name} />
            <span className="grid min-w-0 gap-0.5">
              <strong className="truncate text-ui-sm">{r.name}</strong>
              <span className="flex flex-wrap gap-1"><StatusBadge status={r.status} />{r.review === "approved" && <Badge variant="success">Approved</Badge>}{r.review === "rejected" && <Badge variant="error">Rejected</Badge>}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// ---- 3. Reconstruct (phase "process") and 5. Review (phase "review") -----------------------------------------------------
export function ReviewStage({ phase = "review", rows, setRows, patch, current, setCurrent, paused, setPaused, queue, cancel, retry, progress, onRecalibrate, floorsByRow,simple=false,renderCalibration,editingKey }) {
  const unit = useMeasurementUnit();
  const list = rows;
  const row = list.find((r) => r.key === current) || list[0];
  const approvable = (r) => ["review-required", "ready"].includes(r.status) && !r.calibrationPending &&
    (r.importMode === "image" || (r.draft && drawingSize(r) && (engineeringReady(r) || r.acceptUnverified)));
  const approve = (keys) => setRows((all) => all.map((r) => (keys.includes(r.key) && approvable(r) ? { ...r, review: "approved", status: "ready" } : r)));
  const waiting = rows.filter((r) => r.status === "calibrated" && !r.queued).map((r) => r.key);
  const summary = row?.draft ? draftSummary(row.draft) : null;
  const level = row && floorsByRow?.get(row.key);
  // a placed drawing has the size it was given from the printed lengths, not that of the untouched picture
  const size = row && (row.draft && row.image ? row.image : drawingSize(row));
  const excludedRow=row&&(["skipped","cancelled"].includes(row.status)||row.review==="rejected");
  const calibrating=simple&&row&&!excludedRow&&(editingKey===row.key||(!drawingSize(row)&&!BUSY.has(row.status)&&!row.queued&&row.status!=="failed"));
  const checking=simple&&row&&!excludedRow&&!calibrating&&!row.calibrationPending&&!BUSY.has(row.status)&&scaleToCheck(row);
  const approvalReason=!row||row.importMode==="image"?"":row.calibrationPending?"Your scale was saved. The current reading will finish, then reconstruction will run with the new scale.":BUSY.has(row.status)?"Wait for reconstruction to finish before approving.":!row.image||!row.draft?"Apply a valid scale in Calibrate and finish the metric reconstruction before approving.":!engineeringReady(row)&&!row.acceptUnverified?"Verify the scale, or explicitly accept its estimated dimensions.":"";
  return (
    <div className="grid gap-2">
      {!simple&&<div className="flex flex-wrap items-center gap-1.5 rounded-control bg-app p-1.5" data-queue-bar>
        <div className="h-2 w-40 overflow-hidden rounded-full bg-disabled" role="progressbar" aria-valuenow={Math.round(progress.fraction * 100)} aria-valuemin={0} aria-valuemax={100} aria-label="Batch progress">
          <div className={`h-full bg-primary ${progress.busy ? "animate-pulse" : ""}`} style={{ width: `${Math.max(progress.fraction * 100, progress.busy ? 8 : 0)}%` }} />
        </div>
        <span className="text-ui-xs text-text-secondary">{progress.done}/{progress.total} read · {progress.failed} failed{row && BUSY.has(row.status) ? ` · now: ${row.name}` : ""}</span>
        {waiting.length > 0 && <Button size="sm" variant="primary" onClick={() => queue(waiting)}>Process {waiting.length} waiting</Button>}
        <Button size="sm" onClick={() => setPaused(!paused)} aria-pressed={paused}>{paused ? "Continue" : "Pause new jobs"}</Button>
        <Button size="sm" variant="danger" onClick={() => rows.filter((r) => BUSY.has(r.status) || r.queued).forEach((r) => cancel(r.key))}>Cancel batch</Button>
        <span className="ml-auto" />
        {phase === "review" && <Button size="sm" onClick={() => approve(rows.filter((r) => r.selected).map((r) => r.key))}>Approve selected</Button>}
        {phase === "review" && <Button size="sm" variant="primary" onClick={() => approve(rows.map((r) => r.key))} data-approve-all>Approve all ready</Button>}
      </div>}
      {rows.some((r) => r.status === "calibration-required" && r.detected) && (
        <p className="m-0 text-ui-xs text-warning-strong" data-needs-scale>
          {rows.filter((r) => r.status === "calibration-required" && r.detected).map((r) => r.name).join(", ")}: read by the model, but no size is
          printed on the drawing. {simple?"Set dimensions here to process the drawing in metres.":"Set the scale in the Calibrate step; the model then runs again with it."}
        </p>
      )}
      {rows.some((r) => r.status === "calibration-required" && !r.detected) && (
        <p className="m-0 text-ui-xs text-text-secondary">
          {rows.filter((r) => r.status === "calibration-required" && !r.detected).map((r) => r.name).join(", ")}: {""}
          {simple?"set dimensions on this screen before processing.":`${rows.some((r) => r.status === "calibration-required" && !r.detected && r.importMode === "image") ? "pictures that" : "drawings that"} need a scale (Calibrate step) before they are placed.`}
        </p>
      )}
      <div className={simple&&list.length===1?"grid gap-3":"grid grid-cols-[230px_1fr] gap-3"}>
        {(!simple||list.length>1)&&<RowList rows={list} current={row?.key} setCurrent={setCurrent}
          extra={simple?null:(r) => <Checkbox checked={r.selected} onChange={(e) => patch(r.key, { selected: e.target.checked })} aria-label={`Select ${r.name}`} />} />}
        {row && (
          <div className="grid content-start gap-2" data-review={row.name}>
            {!calibrating&&!checking&&!excludedRow&&approvalReason&&<p className="m-0 text-ui-xs text-warning-strong" role="status" data-approval-reason>{simple?approvalReason.replace("before approving","before continuing").replace("in Calibrate","below"):approvalReason}</p>}
            <div className="flex flex-wrap items-center gap-2">
              <strong className="text-ui-base">{row.name}</strong>
              <StatusBadge status={row.status} />
              <CalibrationBadge calibration={row.calibration} />
              <span className="text-ui-xs text-text-secondary">
                {level ? `${formatLength(level.elevationM, unit)} · clear ${formatLength(level.clearHeightM, unit)}` : ""}
                {size ? ` · sheet ${formatLength(size.widthM, unit)} × ${formatLength(size.heightM, unit)}` : ""}
                {isIdentity(row.alignment) ? "" : " · aligned"}
              </span>
            </div>
            {simple&&<p className="m-0 text-ui-sm font-semibold" data-row-action>{importRowAction(row)}{importRowReady(row)?" — check the drawing, then continue to Confirm import.":""}</p>}
            {calibrating?renderCalibration?.(row):row.image ? (
              <DrawingView label={`Detected geometry on ${row.name}`} layers={[{ image: row.image, geometry: row.draft, colour: "#0d7662", imageOpacity: 0.85 }]} />
            ) : row.detected && (row.workerId || row.pageUpload?.id) && !BUSY.has(row.status) && !row.queued ? (
              <figure className="m-0 grid gap-1" data-pixel-result>
                <img src={fileUrl(row.workerId || row.pageUpload.id, "overlay.png")} alt={`What the model found on ${row.name}`} className="max-h-[44vh] w-full rounded-card border border-border-soft bg-white object-contain" />
                <figcaption className="text-ui-xs text-text-secondary">
                  Found <strong>{row.detected.walls}</strong> walls, <strong>{row.detected.rooms}</strong> rooms, <strong>{row.detected.openings}</strong> doors / windows, in pixels: set the scale to place them in metres.
                  {row.detected.seconds != null && <span data-model-device={row.detected.device}> Read in {Math.round(row.detected.seconds)} s, {row.detected.cadLines ? "from the PDF lines" : `model on the ${row.detected.device === "gpu" ? `GPU${row.detected.gpuName ? ` (${row.detected.gpuName})` : ""}` : "CPU"}`}.</span>}
                  {row.detected.deviceFallback && <span className="text-warning-strong"> GPU not used: {row.detected.deviceFallback}</span>}
                </figcaption>
              </figure>
            ) : BUSY.has(row.status) || (row.queued && row.status === "waiting") ? (
              <Working row={row} />
            ) : (
              <p className={`m-0 rounded-card border border-dashed p-6 text-center text-ui-sm ${row.status === "failed" ? "border-error text-error-strong" : "border-border text-text-secondary"}`}>
                {row.status === "failed" ? row.error : row.status === "calibration-required" ? "Needs a scale before it is placed (Calibrate step)." : "Not read yet."}
              </p>
            )}
            {calibrating && row.detected && !row.draft && (row.workerId || row.pageUpload?.id) && (
              <details open><summary className="cursor-pointer text-ui-sm">What was found on the drawing: {row.detected.walls} walls, {row.detected.rooms} rooms, {row.detected.openings} doors / windows</summary>
                <img src={fileUrl(row.workerId || row.pageUpload.id, "overlay.png")} alt={`What was found on ${row.name}`} className="max-h-[34vh] w-full rounded-card border border-border-soft bg-white object-contain" />
              </details>
            )}
            {checking && <ScaleCheck row={row} size={size} unit={unit} onRight={() => patch(row.key, (cur) => ({ calibration: { ...cur.calibration, status: "verified", source: `${cur.calibration.source}, checked by you` } }))} onChange={() => onRecalibrate(row.key)}
              onFollow={(key) => { patch(row.key, { printedFit: { use: [key] } }); retry(row.key); }} />}
            {summary && (
              <div className="flex flex-wrap gap-3 text-ui-sm" data-counts>
                <span><strong>{summary.rooms}</strong> rooms</span>
                <span title="Detected walls: those around rooms become the rooms' sides, the others loose walls">
                  <strong>{row.detected?.walls ?? summary.interiorWalls}</strong> walls{row.detected ? ` (${summary.interiorWalls} loose)` : ""}
                </span>
                <span><strong>{summary.doors}</strong> doors</span>
                <span><strong>{summary.windows}</strong> windows</span>
                <span><strong>{summary.furniture}</strong> furniture</span>
                <span><strong>{summary.toReview}</strong> to review</span>
                {summary.meanConfidence != null && <span>confidence <strong>{Math.round(summary.meanConfidence * 100)} %</strong></span>}
                {row.detected?.seconds != null && <span data-model-device={row.detected.device}>read in {Math.round(row.detected.seconds)} s, {row.detected.cadLines ? "from the PDF lines" : `model on the ${row.detected.device === "gpu" ? "GPU" : "CPU"}`}</span>}
                <span>room area {formatArea(summary.areaM2, unit)}</span>
              </div>
            )}
            {(row.notes || []).slice(0, 6).map((n) => <p key={n} className="m-0 text-ui-xs text-warning-strong">⚠ {n}</p>)}
            <div className="flex flex-wrap items-center gap-1.5">
              {simple&&excludedRow&&<Button size="sm" onClick={()=>patch(row.key,{status:drawingSize(row)?"calibrated":"calibration-required",review:"pending",queued:Boolean(drawingSize(row))})}>Restore drawing</Button>}
              {!simple&&phase === "review" && <Button size="sm" variant="primary" disabled={!approvable(row)} onClick={() => approve([row.key])} data-approve>Approve</Button>}
              {!simple&&phase === "review" && <Button size="sm" onClick={() => patch(row.key, { review: "rejected", status: row.status === "ready" ? "review-required" : row.status })}>Reject</Button>}
              {!calibrating&&!checking&&<Button size="sm" onClick={() => onRecalibrate(row.key)}>{simple?"Edit dimensions":row.status === "calibration-required" ? "Set the scale" : "Correct calibration"}</Button>}
              <Button size="sm" disabled={BUSY.has(row.status)} onClick={() => retry(row.key)}>{row.status === "failed" ? "Retry" : "Re-run"}</Button>
              {BUSY.has(row.status) || row.queued ? <Button size="sm" variant="danger" onClick={() => cancel(row.key)}>Cancel</Button> : null}
              <Button size="sm" variant="ghost" onClick={() => {if(BUSY.has(row.status)||row.queued)cancel(row.key);patch(row.key, { status: "skipped", review: "pending", queued: false });}}>{simple?"Exclude this drawing":"Skip"}</Button>
              {!simple&&<Select className="min-w-48 max-w-48" value={row.importMode} aria-label={`Import mode of ${row.name}`}
                onChange={(e) => { patch(row.key, { importMode: e.target.value }); retry(row.key); }}>
                {IMPORT_MODES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </Select>}
              {phase === "review" && !checking && row.importMode !== "image" && !engineeringReady(row) && drawingSize(row) && (
                <label className="flex items-center gap-1 text-ui-xs text-warning-strong">
                  <Checkbox checked={row.acceptUnverified} onChange={(e) => patch(row.key, { acceptUnverified: e.target.checked })} />
                  Accept with a {CALIBRATION[row.calibration?.status || "uncalibrated"].toLowerCase()} scale (not engineering-ready)
                </label>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
// The scale found on the drawing, for one yes or no: which printed sizes gave it and which do not fit.
function ScaleCheck({ row, size, unit, onRight, onChange, onFollow }) {
  if (row.fit?.sizes?.length) return <PrintedFit fit={row.fit} chosen={Boolean(row.printedFit?.use?.length)} size={size} unit={unit} onRight={onRight} onChange={onChange} onFollow={onFollow} />;
  const printed = row.printed || [];
  const fit = printed.filter((l) => l.agrees !== false), odd = printed.filter((l) => l.agrees === false);
  const name = (l) => `${l.text} ${l.horizontal ? "across" : "up-down"}`;
  const doubt = Boolean(row.calibration.doubt);
  return (
    <div className={`grid gap-1 rounded-card border p-2 text-ui-sm ${doubt ? "border-warning bg-warning-soft" : "border-border-soft bg-success-soft"}`} data-scale-check>
      <strong>{doubt ? "Check the lengths: the sizes printed on the drawing do not settle the scale" : "Is this scale right?"}</strong>
      <span>
        The whole sheet is {formatLength(size.widthM, unit)} × {formatLength(size.heightM, unit)}.{" "}
        {fit.length ? <>Taken from: <strong>{fit.slice(0, 8).map(name).join(", ")}</strong>.</> : <>Taken from: {row.calibration.source}.</>}
      </span>
      {odd.length > 0 && <span className="text-warning-strong">Printed but not matching the others: {odd.slice(0, 8).map(name).join(", ")}.</span>}
      <span className="flex flex-wrap gap-1.5">
        <Button size="sm" variant={doubt ? undefined : "primary"} onClick={onRight} data-scale-right>Yes, use this scale</Button>
        <Button size="sm" variant={doubt ? "primary" : undefined} onClick={onChange} data-scale-change>Change a length</Button>
      </span>
    </div>
  );
}

// The plan was set to the lengths printed on the drawing. Only a printed length that cannot be true with the others is
// asked about, and only once: after a choice the other length is named, not offered again.
function PrintedFit({ fit, chosen, size, unit, onRight, onChange, onFollow }) {
  const name = (s) => `${s.text} ${s.horizontal ? "across" : "up-down"}`;
  const used = fit.sizes.filter((s) => s.state === "used"), left = fit.sizes.filter((s) => s.state === "conflict"), conflict = chosen ? [] : left, loose = fit.sizes.filter((s) => s.state === "loose");
  return (
    <div className={`grid gap-1 rounded-card border p-2 text-ui-sm ${conflict.length ? "border-warning bg-warning-soft" : "border-border-soft bg-success-soft"}`} data-scale-check data-printed-fit>
      <strong>{conflict.length ? "One printed length does not fit the others" : "The floor has the lengths printed on the drawing"}</strong>
      <span>
        {used.length > 0 && <>Set to: <strong>{used.map(name).join(", ")}</strong>. </>}
        {fit.changed && "The picture was stretched to lie under the floor. "}
        The whole sheet is {formatLength(size.widthM, unit)} × {formatLength(size.heightM, unit)}.
      </span>
      {(fit.rest || []).map((q, i) => (
        <span key={i} data-size-rest>
          One part has no printed length: it became {formatLength(q.metres, unit)} {q.horizontal ? "wide" : "high"} (drawn as {formatLength(q.drawnM, unit)}), what the printed lengths leave.
        </span>
      ))}
      {chosen && left.length > 0 && <span>As you chose, not followed: {left.map(name).join(", ")}.</span>}
      {conflict.map((s) => (
        <span key={s.key} className="flex flex-wrap items-center gap-1.5 text-warning-strong" data-size-conflict>
          {name(s)} cannot be true together with these: this part is {formatLength(s.drawnM, unit)} here. Ask the client which is right.
          <Button size="sm" onClick={() => onFollow(s.key)} data-follow-size>Use {name(s)} instead</Button>
        </span>
      ))}
      {loose.length > 0 && <span className="text-warning-strong">Not used, no wall at both ends of the arrow: {loose.map(name).join(", ")}.</span>}
      <span className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="primary" onClick={onRight} data-scale-right>{conflict.length ? "Keep these lengths" : "Yes, use these lengths"}</Button>
        <Button size="sm" onClick={onChange} data-scale-change>Change a length</Button>
      </span>
    </div>
  );
}

const STATUS_TEXT = {
  waiting: "Waiting for a free slot",
  uploading: "Sending the drawing to the model",
  reading: "Placing the picture",
  detecting: "Finding the rooms",
  reconstructing: "The model is reading walls, rooms, doors and windows",
};

// A drawing being read: the drawing itself, dimmed, with a spinner, what is happening and for how long.
function Working({ row }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const since = row.startedAt ? Math.max(0, Math.round((now - row.startedAt) / 1000)) : 0;
  const clock = `${Math.floor(since / 60)}:${String(since % 60).padStart(2, "0")}`;
  const id = row.workerId || row.pageUpload?.id;
  const picture = id ? fileUrl(id, "preview.png") : row.thumbUrl;
  return (
    <figure className="relative m-0 grid place-items-center overflow-hidden rounded-card border border-border-soft bg-white" data-working={row.status}>
      {picture && <img src={picture} alt={`${row.name} being read`} className="max-h-[44vh] w-full object-contain opacity-35" />}
      <figcaption className={`${picture ? "absolute inset-0" : "p-8"} grid place-content-center`} role="status" aria-live="polite">
        <span className="grid justify-items-center gap-2 rounded-card border border-border-soft bg-white/95 px-6 py-4 text-center shadow-dialog">
        <span className="size-10 animate-spin rounded-full border-4 border-primary border-r-transparent" aria-hidden="true" />
        <strong className="text-ui-base text-text">{STATUS_TEXT[row.status] || "Working"}…</strong>
        <span className="text-ui-sm text-text-secondary" data-elapsed>{row.startedAt ? clock : ""}</span>
        <span className="max-w-md text-ui-xs text-text-secondary">
          {row.status === "reconstructing"
            ? "The model and the text reading use the GPU when there is one; joining walls and rooms is CPU work. The model device and stage timings appear when the reading finishes. You can change steps while it runs."
            : "This drawing starts when one of the two model slots is free."}
        </span>
        </span>
      </figcaption>
    </figure>
  );
}

// ---- 5. Align ------------------------------------------------------------------------------------------------------------
export function AlignStage({ plan, rows, aligned, patch, current, setCurrent }) {
  const unit = useMeasurementUnit();
  const usable = aligned.filter((r) => r.image && r.review !== "rejected" && !["skipped", "cancelled", "failed"].includes(r.status));
  const row = usable.find((r) => r.key === current) || usable[0];
  const raw = row && rows.find((r) => r.key === row.key);
  const [opacity, setOpacity] = useState(0.6);
  const [pairs, setPairs] = useState([]);
  const [pending, setPending] = useState(null);
  const [fit, setFit] = useState(null);
  const [allowTurn, setAllowTurn] = useState(false);
  const refs = [
    ...plan.floors.filter((f) => plan.images?.[f.id] || (plan.rooms || []).some((r) => r.floorId === f.id)).map((f) => [`floor:${f.id}`, `${f.name} (in the project)`]),
    ...usable.filter((r) => r.key !== row?.key).map((r) => [`row:${r.key}`, `${r.name} (this import)`]),
  ];
  const refKey = row?.referenceFloorId && refs.some(([k]) => k === row.referenceFloorId) ? row.referenceFloorId : refs[0]?.[0];
  const reference = useMemo(() => {
    if (!refKey) return null;
    if (refKey.startsWith("floor:")) {
      const id = refKey.slice(6);
      const on = (k) => (plan[k] || []).filter((x) => x.floorId === id);
      return { image: plan.images?.[id], geometry: { rooms: on("rooms"), interiorWalls: on("interiorWalls"), boundaries: on("boundaries") } };
    }
    const other = aligned.find((r) => r.key === refKey.slice(4));
    return other ? { image: other.image, geometry: other.draft } : null;
  }, [refKey, plan, aligned]);
  if (!row) return <p className="text-ui-sm text-text-secondary">No processed drawings to align yet: the pictures appear here when they have been read.</p>;
  const t = raw.alignment || { dx: 0, dz: 0, rotationDeg: 0 };
  const centre = imageCentre(raw.image);
  // a click on the moved drawing, back in the drawing's own coordinates
  const unmove = (q) => {
    const a = (-(t.rotationDeg || 0) * Math.PI) / 180;
    const x = q.x - t.dx - centre.x, z = q.z - t.dz - centre.z;
    return { x: centre.x + x * Math.cos(a) - z * Math.sin(a), z: centre.z + x * Math.sin(a) + z * Math.cos(a) };
  };
  const onPick = (p) => {
    if (!pending) setPending({ from: unmove(p), shown: p });
    else {
      setPairs((list) => [...list, { from: pending.from, to: p }]);
      setPending(null);
    }
  };
  const setT = (change) => patch(row.key, { alignment: { ...t, ...change }, referenceFloorId: refKey });
  const marks = [
    ...pairs.flatMap((p, i) => [{ ...movePoint(p.from, t, centre), colour: "#2563eb", label: `${i + 1}` }, { ...p.to, colour: "#dc2626", label: `${i + 1}′` }]),
    ...(pending ? [{ ...pending.shown, colour: "#2563eb", label: `${pairs.length + 1}` }] : []),
  ];
  return (
    <div className="grid grid-cols-[230px_1fr] gap-3">
      <RowList rows={usable} current={row.key} setCurrent={(k) => { setCurrent(k); setPairs([]); setPending(null); setFit(null); }} />
      <div className="grid content-start gap-2" data-align={row.name}>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid gap-0.5 text-ui-xs font-semibold text-text-secondary">Reference floor
            <Select className="min-w-56 max-w-56" value={refKey || ""} onChange={(e) => patch(row.key, { referenceFloorId: e.target.value })} aria-label="Reference floor">
              {refs.length ? refs.map(([k, label]) => <option key={k} value={k}>{label}</option>) : <option value="">None yet</option>}
            </Select>
          </label>
          {[["dx", "Shift X (m)"], ["dz", "Shift Z (m)"], ["rotationDeg", "Turn (°)"]].map(([k, label]) => (
            <label key={k} className="grid gap-0.5 text-ui-xs font-semibold text-text-secondary">{label}
              <Input className="min-w-24 max-w-24" type="number" step={k === "rotationDeg" ? 0.5 : 0.05} value={+(t[k] || 0).toFixed(3)} onChange={(e) => setT({ [k]: Number(e.target.value) || 0 })} aria-label={label} />
            </label>
          ))}
          <label className="grid gap-0.5 text-ui-xs font-semibold text-text-secondary">Overlay opacity
            <input type="range" min="0.1" max="1" step="0.05" value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} aria-label="Overlay opacity" className="accent-primary" />
          </label>
          <Button size="sm" onClick={() => { setT({ dx: 0, dz: 0, rotationDeg: 0 }); setFit(null); }}>Reset</Button>
        </div>
        <p className="m-0 text-ui-xs text-text-secondary">
          Click a feature on this drawing (a lift shaft, stair, column or building corner), then the same feature on the reference (red outlines). With "turn as well", two or more pairs set the turn too. The move is rigid: the scale is never changed here.
        </p>
        <DrawingView label={`Alignment of ${row.name}`} onPick={onPick} marks={marks}
          layers={[
            ...(reference ? [{ image: reference.image, geometry: reference.geometry, colour: "#dc2626", imageOpacity: 0.35 }] : []),
            { image: row.image, geometry: row.draft, colour: "#2563eb", imageOpacity: opacity, opacity },
          ]} />
        <div className="flex flex-wrap items-center gap-1.5 text-ui-xs">
          <span>{pairs.length} pair(s){pending ? ", now click the same point on the reference" : ""}</span>
          <Button size="sm" variant="primary" disabled={!pairs.length} onClick={() => {
            const f = fitRigid(pairs, centre, { rotate: allowTurn });
            setFit(f);
            setT({ dx: f.dx, dz: f.dz, rotationDeg: f.rotationDeg });
          }}>Align from the points</Button>
          <label className="flex items-center gap-1" title="Off: the points set the shift only (drawings of one building usually share their orientation). On: they set the turn too; turned rectangular rooms become polygons.">
            <Checkbox checked={allowTurn} onChange={(e) => setAllowTurn(e.target.checked)} /> turn as well
          </label>
          <Button size="sm" onClick={() => { setPairs([]); setPending(null); }}>Clear points</Button>
          {fit && <span className="text-text-secondary">fit error {formatLength(fit.residualM, unit)}</span>}
          {fit?.scaleRatio && Math.abs(fit.scaleRatio - 1) > 0.02 && (
            <span className="text-warning-strong">⚠ The points say this drawing is {Math.round((fit.scaleRatio - 1) * 100)} % off the reference's scale: recalibrate it (the alignment never rescales).</span>
          )}
        </div>
      </div>
    </div>
  );
}

// ---- 6. Import -----------------------------------------------------------------------------------------------------------
export function ImportStage({ plan, rows, settings, issues, onImport,simple=false }) {
  const unit = useMeasurementUnit();
  const approved = rows.filter((r) => r.review === "approved" && !["imported", "skipped", "cancelled"].includes(r.status));
  const preview = useMemo(() => buildingPreview(plan, rows.map(r=>r.review==="approved"?r:{...r,status:"skipped"}), settings), [plan, rows, settings]);
  const blocking = issues.filter((i) => i.level === "error" && approved.some((r) => r.key === i.key));
  const left = rows.filter((r) => r.review !== "approved" && !["skipped", "cancelled"].includes(r.status));
  const excluded=rows.filter(r=>["skipped","cancelled"].includes(r.status)||r.review==="rejected");
  return (
    <div className="grid gap-3" data-building-preview>
      <div className="grid gap-2" data-import-actions>{approved.map(row=><p key={row.key} className="m-0 rounded-control bg-success-soft p-2 font-semibold">{importDestinationText(row,plan)}</p>)}</div>
      <div className="flex flex-wrap gap-4 rounded-card border border-border-soft bg-app p-2 text-ui-sm">
        <span><strong>{preview.total}</strong> floors ({preview.newFloors} new)</span>
        <span><strong>{preview.basements}</strong> basement{preview.basements === 1 ? "" : "s"}</span>
        <span>height <strong>{formatLength(preview.heightM, unit)}</strong> (lowest floor to the top ceiling)</span>
        {preview.footprint && <span>footprint {formatLength(preview.footprint.widthM, unit)} × {formatLength(preview.footprint.depthM, unit)}</span>}
        <span title="From the building outline where there is one, else the sum of the rooms (rooms that overlap are counted twice). A picture alone gives no area.">area {formatArea(preview.areaM2, unit)} on {preview.areaFloors} floor(s) with geometry</span>
      </div>
      <div className="grid grid-cols-[1fr_320px] items-start gap-3">
        <table className="w-full border-collapse text-ui-sm">
          <thead>
            <tr className="border-b border-border text-left text-ui-xs text-text-secondary">
              <th className="p-1">Floor</th><th className="p-1">Elevation</th><th className="p-1">Clear height</th><th className="p-1">Size (geometry)</th><th className="p-1">Area</th><th className="p-1">Basis</th><th className="p-1">Drawing</th>
            </tr>
          </thead>
          <tbody>
            {[...preview.floors].reverse().map((f) => (
              <tr key={f.id || f.key} className={`border-b border-border-soft ${f.isNew ? "bg-success-soft" : f.changed ? "bg-warning-soft" : ""}`} data-preview-floor={f.name}>
                <td className="p-1 font-semibold">{f.name} {f.isNew ? <Badge variant="success">new</Badge> : f.changed ? <Badge variant="warning">changed</Badge> : null}</td>
                <td className="p-1">{formatLength(f.elevationM, unit)}</td>
                <td className="p-1">{f.clearHeightM ? formatLength(f.clearHeightM, unit) : "—"}</td>
                <td className="p-1">{f.extent ? `${formatLength(f.extent.width, unit)} × ${formatLength(f.extent.depth, unit)}` : "—"}</td>
                <td className="p-1">{f.areaM2 != null ? formatArea(f.areaM2, unit) : "unknown"}</td>
                <td className="p-1 text-ui-xs text-text-secondary">{f.basis}</td>
                <td className="p-1 text-ui-xs text-text-secondary">{f.source || ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <StackPreview floors={preview.floors} />
      </div>
      {preview.warnings.map((w) => <p key={w} className="m-0 text-ui-xs text-warning-strong">⚠ {w}</p>)}
      {blocking.map((w) => <p key={w.text} className="m-0 text-ui-xs text-error-strong" role="alert">✕ {w.text}</p>)}
      {left.length > 0 && <p className="m-0 text-ui-xs text-text-secondary">Not imported (not approved): {left.map((r) => r.name).join(", ")}.</p>}
      {excluded.length>0&&<p className="m-0 rounded-control bg-warning-soft p-2" data-excluded-drawings>Excluded from this import: {excluded.map(r=>r.name).join(", ")}.</p>}
      <div className="flex items-center gap-2">
        <Button variant="primary" disabled={!approved.length || blocking.length > 0} onClick={onImport} data-import>
          {simple?`Import ${approved.length} floor${approved.length===1?"":"s"}`:<>Import {approved.length} approved drawing{approved.length === 1 ? "" : "s"}</>}
        </Button>
        <span className="text-ui-xs text-text-secondary">One step: Undo takes the whole import back. Existing floors, equipment and cables are not moved.</span>
      </div>
    </div>
  );
}

/** A light stacked-floor view: each floor's geometry outline (or a dashed sheet when it has none) at its elevation. */
function StackPreview({ floors }) {
  const iso = (x, z, y) => ({ u: (x - z) * 0.866, v: (x + z) * 0.5 - y * 4 });
  const shapes = floors.map((f) => {
    const e = f.extent || (f.sheet ? { x: 0, z: 0, width: f.sheet.widthM, depth: f.sheet.heightM } : { x: 0, z: 0, width: 20, depth: 15 });
    const pts = [[e.x, e.z], [e.x + e.width, e.z], [e.x + e.width, e.z + e.depth], [e.x, e.z + e.depth]].map(([x, z]) => iso(x, z, f.elevationM));
    return { f, pts, dashed: !f.extent };
  });
  const all = shapes.flatMap((s) => s.pts);
  if (!all.length) return null;
  const u0 = Math.min(...all.map((p) => p.u)), u1 = Math.max(...all.map((p) => p.u));
  const v0 = Math.min(...all.map((p) => p.v)), v1 = Math.max(...all.map((p) => p.v));
  const pad = Math.max(u1 - u0, v1 - v0) * 0.06 + 1;
  const sw = Math.max(u1 - u0, v1 - v0) / 300;
  return (
    <svg viewBox={`${u0 - pad} ${v0 - pad} ${u1 - u0 + 2 * pad} ${v1 - v0 + 2 * pad}`} className="h-72 w-full rounded-card border border-border-soft bg-white" role="img" aria-label="Stacked floors">
      {shapes.map(({ f, pts, dashed }) => (
        <g key={f.id || f.key}>
          <polygon points={pts.map((p) => `${p.u},${p.v}`).join(" ")} fill={f.isNew ? "#0d7662" : "#82968c"} fillOpacity={f.basement ? 0.08 : 0.16}
            stroke={f.isNew ? "#0d7662" : "#58716b"} strokeWidth={sw} strokeDasharray={dashed ? `${sw * 4} ${sw * 3}` : undefined} />
          <text x={pts[1].u + sw * 4} y={pts[1].v} fontSize={sw * 11} fill="#203b38">{f.name}</text>
        </g>
      ))}
    </svg>
  );
}
