// Calibrate stage of the multi-floor import: every drawing gets its own scale.
// The same tools as the single import: A-B across and C-D up-down with their
// real lengths (a stretched picture is corrected), or A-B alone when the
// picture is not stretched, the sizes printed on the drawing as suggestions,
// or a typed sheet size. Only a scale the user has checked is "User-verified".
import React, { useEffect, useRef, useState } from "react";
import { Button, Checkbox, Input } from "../../ui/Controls.jsx";
import { applyDrawingCalibration, calibrationFromPoints, copyCalibration, drawingSize, scaleFromSize } from "../../../utils/batchImport.js";
import { startingPoints, twoLengthScale } from "../../../utils/scaleCalibration.js";
import { runReconstruction, uploadFloorplan, waitForReconstruction } from "../../../services/floorplan.js";
import { formatLength, unitToMetres, useMeasurementUnit } from "../../../utils/measurementUnits.jsx";
import { CalibrationBadge, StatusBadge, Thumb } from "./MultiFloorImport.jsx";

const KEYS = ["A", "B", "C", "D"];
const COLOURS = { A: "#0d7662", B: "#0d7662", C: "#a66112", D: "#a66112" };

export default function CalibrateStage({ rows, setRows, patch, current, setCurrent, previewOf, created,embedded=false,onApplied }) {
  const usable = rows.filter((r) => !["skipped", "cancelled"].includes(r.status));
  const row = usable.find((r) => r.key === current) || usable[0];
  useEffect(() => {
    if (row && row.key !== current) setCurrent(row.key);
  }, [row?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!row) return <p className="text-ui-sm text-text-secondary">No drawings to calibrate.</p>;
  if(embedded)return <Calibrator key={`${row.key}:${row.rotate}:${row.pixelWidth}`} row={row} rows={rows} setRows={setRows} patch={patch} previewOf={previewOf} created={created} embedded onApplied={onApplied}/>;
  return (
    <div className="grid min-h-[60vh] grid-cols-[230px_1fr] gap-3">
      <ul className="m-0 grid max-h-[64vh] list-none content-start gap-1 overflow-y-auto p-0" aria-label="Drawings to calibrate">
        {usable.map((r) => (
          <li key={r.key}>
            <button type="button" onClick={() => setCurrent(r.key)} aria-current={r.key === row.key}
              className={`flex w-full items-center gap-2 rounded-control border p-1 text-left ${r.key === row.key ? "border-primary bg-success-soft" : "border-border-soft bg-panel hover:bg-app"}`}>
              <Thumb url={r.thumbUrl} label={r.name} />
              <span className="grid min-w-0 gap-0.5">
                <strong className="truncate text-ui-sm">{r.name}</strong>
                <span className="flex flex-wrap gap-1"><CalibrationBadge calibration={r.calibration} /><StatusBadge status={r.status} /></span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <Calibrator key={`${row.key}:${row.rotate}:${row.pixelWidth}`} row={row} rows={rows} setRows={setRows} patch={patch} previewOf={previewOf} created={created} />
    </div>
  );
}

function Calibrator({ row, rows, setRows, patch, previewOf, created,embedded=false,onApplied }) {
  const unit = useMeasurementUnit();
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const [pts, setPts] = useState(() => row.calibrationDraft?.points || row.calibration?.points || {});
  const [lengths, setLengths] = useState(() => row.calibrationDraft?.lengths || row.calibration?.lengths || { ab: "", cd: "" });
  const [notStretched, setNotStretched] = useState(row.calibrationDraft?.notStretched ?? Boolean(row.calibration?.scale?.notStretched));
  const [dragging, setDragging] = useState(null);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const size = drawingSize(row);
  const [typed, setTyped] = useState(()=>row.calibrationDraft?.typed || { w: size ? String(+size.widthM.toFixed(2)) : "", h: size ? String(+size.heightM.toFixed(2)) : "", checked: false });
  const img = useRef(null);
  useEffect(()=>{
    patch(row.key,{calibrationDraft:{points:pts,lengths,notStretched,typed}});
  },[pts,lengths,notStretched,typed,row.key,patch]);

  useEffect(() => {
    let live = true;
    if (!row.pixelWidth) return undefined;
    previewOf(row).then((p) => live && setPreview(p)).catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [row.key, row.pageUpload?.id, row.pixelWidth]); // eslint-disable-line react-hooks/exhaustive-deps

  // the model has read the drawing already: the sizes it found printed on it are placed for checking
  useEffect(() => {
    if (preview && !Object.keys(pts).length && (row.printed?.length || row.calibration?.xPxPerM)) placePrinted(row.printed, preview.previewScale, row.calibration);
  }, [preview]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!row.pixelWidth) return <p className="text-ui-sm text-text-secondary">{row.status === "failed" ? row.error : "Reading the drawing…"}</p>;
  const toPreview = (e) => {
    const box = img.current.getBoundingClientRect();
    const k = preview.width / box.width;
    return [Math.round(Math.max(0, Math.min(box.width, e.clientX - box.left)) * k), Math.round(Math.max(0, Math.min(box.height, e.clientY - box.top)) * k)];
  };
  const previewReady=Boolean(preview?.previewScale>0);
  const orig = (p) => p && previewReady ? p.map((v) => v / preview.previewScale) : null;
  const metres = (v) => (Number(v) > 0 ? unitToMetres(Number(v), unit) : 0);
  const two = previewReady && !notStretched && pts.A && pts.B && pts.C && pts.D
    ? twoLengthScale(orig(pts.A), orig(pts.B), metres(lengths.ab), orig(pts.C), orig(pts.D), metres(lengths.cd)) : null;

  const applyPoints = (status = "verified") => {
    if(!previewReady)return setError("Wait for the drawing preview to load before applying the scale.");
    const c = calibrationFromPoints({
      pointA: orig(pts.A), pointB: orig(pts.B), lengthM: metres(lengths.ab),
      pointC: orig(pts.C), pointD: orig(pts.D), heightM: metres(lengths.cd), notStretched,
    });
    if (!c) return setError(notStretched ? "Place A-B and type its real length." : "Place A-B across and C-D up-down, and type both real lengths.");
    setError("");
    patch(row.key, cur=>applyDrawingCalibration(cur,{...c,status,points:pts,lengths}));
    setNote(embedded?"Dimensions saved. Processing the drawing; the result will appear here.":"Scale applied. Reconstruction will use these lengths; approve it after the updated reading finishes.");
    onApplied?.();
  };
  const applyTyped = () => {
    const k = scaleFromSize(row, metres(typed.w), metres(typed.h));
    if (!k) return setError("Type the sheet width (and height) in " + unit + ".");
    setError("");
    patch(row.key,cur=>applyDrawingCalibration(cur,{status:typed.checked?"verified":"estimated",source:typed.checked?"sheet size checked by you":"typed sheet size",...k}));
    onApplied?.();
  };
  // A-B / C-D on sizes printed on the drawing (original pixels, k: preview pixels per original pixel)
  function placePrinted(lines, k, calibration = null) { // eslint-disable-line no-inner-declarations
    const found = startingPoints(lines, calibration, row.pixelWidth, row.pixelHeight);
    if (!found.ab && !found.cd) return false;
    const toPv = (p) => p.map((v) => Math.round(v * k));
    setPts({ ...(found.ab ? { A: toPv(found.ab.a), B: toPv(found.ab.b) } : {}), ...(found.cd ? { C: toPv(found.cd.a), D: toPv(found.cd.b) } : {}) });
    const toUnit = (m) => String(+(m / unitToMetres(1, unit)).toFixed(3));
    setLengths({ ab: found.ab ? toUnit(found.ab.metres) : "", cd: found.cd ? toUnit(found.cd.metres) : "" });
    // one scale both ways: A-B alone sets it; untick to correct a stretched picture with C-D as well
    if (!found.cd || (calibration?.xPxPerM && Math.abs(calibration.xPxPerM / calibration.yPxPerM - 1) < 0.005)) setNotStretched(true);
    const printed = [found.ab?.text && `${found.ab.text} across`, found.cd?.text && `${found.cd.text} up-down`].filter(Boolean).join(" and ");
    setNote(`${printed ? `Found on the drawing: ${printed}.` : "The lines and lengths come from the scale that was found."} Correct a length or drag a point, then press "${embedded ? "Apply dimensions and process" : "Use as verified scale"}".`);
    return true;
  }
  // the printed sizes, read by the worker without a scale: suggestions to check, as in the single import
  const readPrinted = async () => {
    setBusy("Reading the sizes printed on the drawing…");
    setError("");
    try {
      let id = row.fileType === "pdf" ? row.pageUpload.id : row.workerId;
      if (!id) {
        const f = await fetch(preview.url).then((r) => r.blob());
        const up = await uploadFloorplan(new File([f], row.fileName.replace(/\.\w+$/, ".jpg"), { type: "image/jpeg" }));
        created.current.add(up.id);
        id = up.id; // the calibration picture itself (already turned): its pixels are the preview's
      }
      await runReconstruction(id, { scale: null, options: { ocr: true, engine: "model", wall_style: "auto", reconstruction: "rebuild" } });
      const done = await waitForReconstruction(id);
      // the worker's pixels are the preview's when it read the preview itself
      const k = row.fileType === "pdf" || row.workerId ? preview.previewScale : 1;
      const own = done.scale?.pxPerM ? { xPxPerM: done.scale.printedPxPerM?.xPxPerM || done.scale.pxPerM, yPxPerM: done.scale.printedPxPerM?.yPxPerM || done.scale.pxPerM } : null;
      // the lengths are placed in this drawing's pixels; the scale only serves to leave out sizes that do not fit
      const scale = own && k === preview.previewScale ? own : null;
      if (!placePrinted((done.scale?.printedLines || []).filter((l) => l.agrees !== false), k, scale))
        setNote("No printed sizes were found: place A-B and C-D on two known lengths, or type the sheet size.");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  };
  const others = rows.filter((r) => r.selected && r.key !== row.key);
  const wanted = KEYS.slice(0, notStretched ? 2 : 4);

  return (
    <div className="grid content-start gap-2">
      {!embedded&&<div className="flex flex-wrap items-center gap-2">
        <strong className="text-ui-base">{row.name}</strong>
        <span className="text-ui-xs text-text-secondary">{row.fileName}{row.pageCount > 1 ? `, page ${row.page + 1}` : ""} · {row.pixelWidth} × {row.pixelHeight} px</span>
        <CalibrationBadge calibration={row.calibration} />
        <StatusBadge status={row.status} />
        {size && <span className="text-ui-xs text-text-secondary">Sheet {formatLength(size.widthM, unit)} × {formatLength(size.heightM, unit)}{row.calibration?.stretchPct > 1 ? ` · stretched ${row.calibration.stretchPct.toFixed(1)} %, corrected` : ""}</span>}
      </div>}
      {row.detected && !row.draft && row.status !== "reconstructing" && (
        <p className="m-0 rounded-control bg-success-soft px-2 py-1 text-ui-xs text-success" data-detected-before-scale>
          The model has read this drawing: {row.detected.walls} walls, {row.detected.rooms} rooms, {row.detected.openings} doors / windows.
          Set the scale below; the model then runs again with it and the result goes to Review.
        </p>
      )}
      {row.status === "reconstructing" && <p className="m-0 text-ui-xs text-text-secondary">Running the model again with this scale…</p>}
      <p className="m-0 text-ui-xs text-text-secondary">
        Click A and B at the ends of a known length across, then C and D on one up-down (drag a point to move it).
        Two lengths show a stretched picture and correct it.
      </p>
      <div className="relative max-h-[46vh] overflow-auto rounded-card border border-border-soft bg-white" data-calibration-canvas>
        {preview ? (
          <div className="relative inline-block">
            <img ref={img} src={preview.url} alt={`Drawing ${row.name}`} draggable={false} className="block max-w-[860px] cursor-crosshair select-none"
              onClick={(e) => {
                const next = wanted.find((k) => !pts[k]);
                if (next) setPts((cur) => ({ ...cur, [next]: toPreview(e) }));
              }}
              onPointerMove={(e) => dragging && setPts((cur) => ({ ...cur, [dragging]: toPreview(e) }))}
              onPointerUp={() => setDragging(null)} />
            <svg className="pointer-events-none absolute inset-0 size-full" viewBox={`0 0 ${preview.width} ${preview.height}`} preserveAspectRatio="none">
              {[["A", "B"], ["C", "D"]].map(([a, b]) => pts[a] && pts[b] && (
                <line key={a} x1={pts[a][0]} y1={pts[a][1]} x2={pts[b][0]} y2={pts[b][1]} stroke={COLOURS[a]} strokeWidth={preview.width / 400} />
              ))}
              {KEYS.filter((k) => pts[k]).map((k) => (
                <g key={k} className="pointer-events-auto cursor-move" onPointerDown={(e) => { e.preventDefault(); setDragging(k); }}>
                  <circle cx={pts[k][0]} cy={pts[k][1]} r={preview.width / 120} fill={COLOURS[k]} fillOpacity="0.85" />
                  <text x={pts[k][0] + preview.width / 90} y={pts[k][1] - preview.width / 110} fontSize={preview.width / 55} fontWeight="700" fill={COLOURS[k]}>{k}</text>
                </g>
              ))}
            </svg>
          </div>
        ) : <p className="p-3 text-ui-sm text-text-secondary">Loading the drawing…</p>}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-0.5 text-ui-xs font-semibold text-text-secondary">A-B ({unit})
          <Input className="min-w-24 max-w-24" type="number" step="0.01" value={lengths.ab} onChange={(e) => setLengths((l) => ({ ...l, ab: e.target.value }))} aria-label="Length A-B" />
        </label>
        <label className="grid gap-0.5 text-ui-xs font-semibold text-text-secondary">C-D ({unit})
          <Input className="min-w-24 max-w-24" type="number" step="0.01" disabled={notStretched} value={lengths.cd} onChange={(e) => setLengths((l) => ({ ...l, cd: e.target.value }))} aria-label="Length C-D" />
        </label>
        <label className="flex items-center gap-1 pb-1 text-ui-xs"><Checkbox checked={notStretched} onChange={(e) => setNotStretched(e.target.checked)} /> not stretched (A-B only)</label>
        <Button size="sm" variant="primary" disabled={!previewReady} onClick={() => applyPoints("verified")} data-apply-points>{embedded?"Apply dimensions and process":"Use as verified scale"}</Button>
        <Button size="sm" onClick={() => setPts({})}>Clear points</Button>
        <Button size="sm" disabled={!previewReady || ["uploading","reconstructing","reading"].includes(row.status)} onClick={readPrinted} loading={Boolean(busy)} title="The worker reads dimension text on the drawing (OCR)">Read printed sizes</Button>
        {two && <span className="pb-1 text-ui-xs text-text-secondary">{two.stretchPct > 1 ? `Stretched by ${two.stretchPct.toFixed(1)} %: corrected.` : "Not stretched."}</span>}
      </div>
      <details open={!embedded}><summary className="cursor-pointer text-ui-sm">Alternative: use the whole drawing size</summary>
      <div className="flex flex-wrap items-end gap-2 rounded-control bg-app p-2">
        <span className="pb-1 text-ui-xs font-semibold text-text-secondary">Or the whole sheet:</span>
        <label className="grid gap-0.5 text-ui-xs font-semibold text-text-secondary">Width ({unit})
          <Input className="min-w-24 max-w-24" type="number" step="0.1" value={typed.w} onChange={(e) => setTyped((t) => ({ ...t, w: e.target.value }))} aria-label="Sheet width" />
        </label>
        <label className="grid gap-0.5 text-ui-xs font-semibold text-text-secondary">Height ({unit})
          <Input className="min-w-24 max-w-24" type="number" step="0.1" value={typed.h} onChange={(e) => setTyped((t) => ({ ...t, h: e.target.value }))} aria-label="Sheet height" />
        </label>
        <label className="flex items-center gap-1 pb-1 text-ui-xs"><Checkbox checked={typed.checked} onChange={(e) => setTyped((t) => ({ ...t, checked: e.target.checked }))} /> I checked this size on the drawing</label>
        <Button size="sm" onClick={applyTyped} data-apply-size>{embedded?"Apply sheet size and process":"Use size"}</Button>
        {row.calibration?.status === "suggested" && (
          <Button size="sm" variant="primary" onClick={() => patch(row.key, (cur) => ({ calibration: { ...cur.calibration, status: "verified", source: `${cur.calibration.source}, checked by you` } }))}>Confirm suggested scale</Button>
        )}
        {row.calibration?.status === "verified" && others.length > 0 && (
          <Button size="sm" onClick={() => setRows((list) => list.map((r) => (r.selected && r.key !== row.key ? copyCalibration(row, r) : r)))}>
            Copy to {others.length} selected (to check)
          </Button>
        )}
      </div>
      </details>
      {busy && <p className="m-0 text-ui-xs text-text-secondary">{busy}</p>}
      {note && <p className="m-0 text-ui-xs text-text-secondary">{note}</p>}
      {error && <p className="m-0 text-ui-xs text-error-strong" role="alert">{error}</p>}
      {row.calibration?.status !== "verified" && row.importMode !== "image" && (
        <p className="m-0 text-ui-xs text-warning-strong">Geometry from an unverified scale is marked as not engineering-ready.</p>
      )}
    </div>
  );
}
