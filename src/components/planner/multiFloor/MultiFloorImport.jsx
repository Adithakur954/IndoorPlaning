// Import several floor drawings (pictures, PDF pages) as a building in one go:
// Drawings and destination -> Dimensions and review -> Confirm import.
// Set dimensions before reconstruction; processing and results share one screen.
// Alignment is optional, and final confirmation replaces per-drawing approval.
//
// Everything stays in this dialog until Import: drafts, pictures and scales are
// batch state, not plan state. Import is one plan change (one Undo); closing the
// dialog applies nothing and removes the worker uploads this batch made.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Checkbox, Dialog, Input, Select } from "../../ui/Controls.jsx";
import {
  BUSY, CALIBRATION, IMPORT_MODES, STATUS, TARGETS, batchFloors, batchIssues, batchProgress, dedupeNames,
  copyCalibration, drawingSize, finishDrawingReading, newDrawing, nextToProcess, replacementImpact, scaleFromSize, statusAfterCalibration, suggestTargets, workerScale,
} from "../../../utils/batchImport.js";
import { DEFAULT_LEVELS } from "../../../utils/floorElevations.js";
import { orderFloors, parseFloorName } from "../../../utils/floorNaming.js";
import { moveDraft } from "../../../utils/floorAlignment.js";
import { reconstructionToPlan } from "../../../utils/reconstruction.js";
import {
  cancelReconstruction, fileUrl, openPage, removeReconstruction, runReconstruction, uploadFloorplan, waitForReconstruction,
} from "../../../services/floorplan.js";
import { ACCEPT, LIMITS, isPdf, parsePageRange, raster, readPictureFile, screenFiles } from "../../../services/drawingFiles.js";
import CalibrateStage from "./CalibrateStage.jsx";
import { AlignStage, ImportStage, ReviewStage } from "./ReviewStages.jsx";
import DestinationStage from "./DestinationStage.jsx";
import {defaultImportDestination,importRowAction,importRowReady,readyToRead} from "../../../utils/floorImportFlow.js";

export const STAGES = [
  ["files", "Drawings and destination"],
  ["review", "Dimensions and review"],
  ["import", "Confirm import"],
];

const STATUS_VARIANT = {
  failed: "error", cancelled: "neutral", skipped: "neutral", "calibration-required": "warning", "review-required": "warning",
  ready: "success", imported: "success", calibrated: "success",
};
export const StatusBadge = ({ status }) => <Badge variant={STATUS_VARIANT[status] || "neutral"} data-status={status}>{STATUS[status] || status}</Badge>;
const CAL_VARIANT = { verified: "success", suggested: "warning", estimated: "warning", uncalibrated: "error" };
export const CalibrationBadge = ({ calibration }) => {
  const s = calibration?.status || "uncalibrated";
  return <Badge variant={CAL_VARIANT[s]} title={calibration?.source || ""} data-calibration={s}>{CALIBRATION[s]}</Badge>;
};
export const Thumb = ({ url, label, className = "" }) =>
  url ? <img src={url} alt={label} className={`h-10 w-14 shrink-0 rounded border border-border-soft bg-white object-contain ${className}`} /> : <span className={`grid h-10 w-14 shrink-0 place-items-center rounded border border-dashed border-border text-ui-xs text-muted ${className}`}>…</span>;

const fmt = (v, d = 2) => (Number.isFinite(v) ? String(+v.toFixed(d)) : "");
const numOrNull = (v) => (v === "" || v == null || !Number.isFinite(Number(v)) ? null : Number(v));

export class ImportStageBoundary extends React.Component {
  state={error:null};
  static getDerivedStateFromError(error){return {error};}
  render(){
    if(this.state.error)return <div role="alert" className="grid gap-2 p-4">
      <strong>This import step could not be displayed.</strong>
      <p>Your drawings remain in this import. Return to drawings and open the step again; a full page refresh is not needed.</p>
      <Button onClick={this.props.onReturn}>Return to drawings</Button>
    </div>;
    return this.props.children;
  }
}

// a new key: a choice saved while this was an opt-in test does not switch it off now
const ADVANCED_RECON_KEY = "floorplan.advancedReconstruction.v2";

export default function MultiFloorImport({ open = true, plan, workspace = "wifi", onApply, onClose, initialFiles = null }) {
  const [stage, setStage] = useState("files");
  const stepRoot=useRef(null);
  useEffect(()=>{stepRoot.current?.closest("dialog")?.querySelector("[data-dialog-content]")?.scrollTo({top:0});},[stage]);
  const [files, setFiles] = useState([]); // { key, file, name, kind, status, error, upload, pages: [{ page, selected, thumbUrl }], pixelWidth, pixelHeight, thumbUrl }
  const [rows, setRows] = useState([]);
  const settings = DEFAULT_LEVELS;
  const [paused, setPaused] = useState(false);
  const [current, setCurrent] = useState(null);
  const [notice, setNotice] = useState("");
  const [editingKey,setEditingKey]=useState(null);
  const [alignmentOpen,setAlignmentOpen]=useState(false);
  const selectionVersion=useRef("");
  const [dragOver, setDragOver] = useState(false);
  // "Advanced reconstruction (beta)": on by default; unticked = the earlier reconstruction.
  // On = options.reconstruction "rebuild" (worker/floorplan/advanced.py). The earlier "advanced" value still works in the worker.
  // Remembered on this computer. Read through a ref so a drawing starting later uses the latest choice.
  const [advancedRecon, setAdvancedRecon] = useState(() => {
    try { return localStorage.getItem(ADVANCED_RECON_KEY) !== "0"; } catch { return true; }
  });
  const advancedReconRef = useRef(advancedRecon);
  advancedReconRef.current = advancedRecon;
  const toggleAdvancedRecon = (on) => {
    setAdvancedRecon(on);
    try { localStorage.setItem(ADVANCED_RECON_KEY, on ? "1" : "0"); } catch { /* private mode: not remembered */ }
    // drawings already read, or being read, are read again the chosen way
    for (const r of rowsRef.current)
      if (r.importMode !== "image" && (r.detected || controllers.current.has(r.key)) && !["skipped", "cancelled", "imported"].includes(r.status) && r.review !== "rejected") {
        stopReading(r.key);
        retry(r.key);
      }
  };
  const batchId = useMemo(() => `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, []);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const filesRef = useRef(files);
  filesRef.current = files;
  const created = useRef(new Set()); // worker uploads made by this batch (removed when it closes)
  const controllers = useRef(new Map());
  const stops = useRef(new Map()); // key -> the cancel request a new reading of the drawing waits for
  const previews = useRef(new Map()); // key -> { url, width, height, previewScale } of a picture row
  const keySeq = useRef(0);
  const nextKey = (p) => `${p}${(keySeq.current += 1)}`;

  const patchFile = (key, change) => setFiles((list) => list.map((f) => (f.key === key ? { ...f, ...(typeof change === "function" ? change(f) : change) } : f)));
  const patch = useCallback((key, change) =>
    setRows((list) => list.map((r) => (r.key === key ? { ...r, ...(typeof change === "function" ? change(r) : change) } : r))), []);

  // ---- 1. files ----------------------------------------------------------------------------------------------------
  const addFiles = async (list) => {
    const { ok, rejected } = screenFiles([...list]);
    const room = LIMITS.maxDrawings - filesRef.current.length;
    const taken = ok.slice(0, Math.max(0, room));
    setNotice(
      [rejected.length && `Not added: ${rejected.map((r) => `${r.name} (${r.reason})`).join(", ")}.`,
        ok.length > taken.length && `Only ${LIMITS.maxDrawings} files per batch: ${ok.length - taken.length} left out.`].filter(Boolean).join(" "),
    );
    const entries = taken.map((file) => ({ key: nextKey("f"), file, name: file.name, kind: isPdf(file) ? "pdf" : "image", status: "reading", pages: [] }));
    setFiles((cur) => [...cur, ...entries]);
    // one file at a time: never every full-resolution drawing in memory together
    for (const e of entries) {
      try {
        if (e.kind === "image") {
          const info = await readPictureFile(e.file);
          patchFile(e.key, { ...info, status: "ready", pages: [{ page: 0, selected: true, thumbUrl: info.thumbUrl }] });
        } else {
          patchFile(e.key, { status: "uploading" });
          const upload = await uploadFloorplan(e.file);
          created.current.add(upload.id);
          const count = upload.pages || 1;
          const pages = Array.from({ length: count }, (_, i) => ({
            page: i, selected: true,
            thumbUrl: upload.thumbnails?.some((t) => t.page === i) ? fileUrl(upload.id, `thumb-${i}.png`) : i === 0 ? fileUrl(upload.id, "preview.png") : null,
          }));
          patchFile(e.key, { status: "ready", upload, pages, thumbUrl: pages[0].thumbUrl });
        }
      } catch (err) {
        patchFile(e.key, { status: "failed", error: err.message });
      }
    }
  };
  useEffect(() => {
    if (initialFiles?.length) addFiles(initialFiles);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // the selected pages become drawings, bottom to top by the levels read from their names
  const makeRows = async () => {
    const made = [];
    for (const f of files.filter((x) => x.status === "ready")) {
      const pageCount = f.kind === "pdf" ? f.upload.pages || 1 : 1;
      for (const p of f.pages.filter((x) => x.selected)) {
        const existing = rows.find((r) => r.fileKey === f.key && r.page === p.page);
        if (existing) {
          made.push(existing);
          continue;
        }
        const d = newDrawing({
          key: nextKey("d"), fileName: f.name, fileType: f.kind, page: p.page, pageCount,
          pixelWidth: f.kind === "image" ? f.pixelWidth : p.page === 0 ? f.upload.originalWidth : null,
          pixelHeight: f.kind === "image" ? f.pixelHeight : p.page === 0 ? f.upload.originalHeight : null,
          thumbUrl: p.thumbUrl,
        });
        made.push({
          ...d, fileKey: f.key, uploadId: f.kind === "pdf" ? f.upload.id : null,
          pageUpload: f.kind === "pdf" && p.page === 0 ? f.upload : null,
          status: f.kind === "pdf" && p.page > 0 ? "reading" : "calibration-required",
        });
      }
    }
    const ordered = suggestTargets(dedupeNames(orderFloors(made), plan), plan).map((row,i)=>defaultImportDestination(row,plan,i));
    setRows(ordered);

    // other PDF pages are opened as drawings of their own (their size and calibration preview)
    for (const r of ordered.filter((x) => x.status === "reading" && !x.pageUpload)) {
      try {
        const page = await openPage(r.uploadId, { page: r.page, rotate: r.rotate });
        created.current.add(page.id);
        patch(r.key, (cur) => statusUpdate({ ...cur, pageUpload: page, pixelWidth: page.originalWidth, pixelHeight: page.originalHeight }));
      } catch (err) {
        patch(r.key, { status: "failed", error: err.message });
      }
    }
  };
  useEffect(()=>{
    if(stage!=="files"||files.some(f=>["reading","uploading"].includes(f.status)))return;
    const version=JSON.stringify(files.map(f=>[f.key,f.status,f.pages?.filter(p=>p.selected).map(p=>p.page)]));
    if(selectionVersion.current===version)return;
    selectionVersion.current=version;
    makeRows();
  },[files,stage]); // eslint-disable-line react-hooks/exhaustive-deps
  const statusUpdate = (r) => ({ ...r, status: r.status === "reading" ? (drawingSize(r) ? "calibrated" : "calibration-required") : statusAfterCalibration(r) });

  // a reading in progress is dropped: its result no longer reaches the drawing (see `live` in process)
  const stopReading = (key) => {
    const running = controllers.current.get(key);
    if (!running) return;
    controllers.current.delete(key);
    running.abort();
    const r = rowsRef.current.find((x) => x.key === key);
    if (r?.workerId || r?.pageUpload?.id) stops.current.set(key, cancelReconstruction(r.workerId || r.pageUpload.id));
  };

  // ---- rotation: the drawing's pixels change, so its scale is asked for again ---------------------------------------
  const setRotation = async (r, rotate) => {
    stopReading(r.key); // it is read again the new way up
    const reset = { rotate, workerId:null,queued:false,detected:null,printed:null,calibration: { status: "uncalibrated", source: null, xPxPerM: null, yPxPerM: null }, calibrationDraft:null,calibrationPending:false,draft: null, image: null, review: "pending" };
    previews.current.delete(r.key);
    if (r.fileType === "pdf") {
      patch(r.key, { ...reset, status: "reading" });
      try {
        const page = await openPage(r.uploadId, { page: r.page, rotate });
        created.current.add(page.id);
        patch(r.key, { pageUpload: page, pixelWidth: page.originalWidth, pixelHeight: page.originalHeight, status: "calibration-required" });
      } catch (err) {
        patch(r.key, { status: "failed", error: err.message });
      }
    } else {
      const quarter = rotate === 90 || rotate === 270;
      const f = files.find((x) => x.key === r.fileKey);
      patch(r.key, { ...reset, pixelWidth: quarter ? f.pixelHeight : f.pixelWidth, pixelHeight: quarter ? f.pixelWidth : f.pixelHeight, status: "calibration-required", uploadId: null, pageUpload: null });
    }
  };

  // the calibration picture of a drawing (worker preview for PDF pages, the picture itself turned for files)
  const previewOf = useCallback(async (r) => {
    if (r.fileType === "pdf") {
      const u = r.pageUpload;
      return u ? { url: fileUrl(u.id, "preview.png"), width: u.width, height: u.height, previewScale: u.previewScale } : null;
    }
    if (previews.current.has(r.key)) return previews.current.get(r.key);
    const f = filesRef.current.find((x) => x.key === r.fileKey);
    const pic = await raster(f.file, { rotate: r.rotate, maxSide: LIMITS.previewSide, type: "image/jpeg", quality: 0.9 });
    const value = { ...pic, previewScale: pic.width / r.pixelWidth };
    previews.current.set(r.key, value);
    return value;
  }, []);

  // ---- 4. the queue ------------------------------------------------------------------------------------------------
  const floorsByRow = useMemo(() => {
    const map = new Map();
    for (const f of batchFloors(rows, settings, plan)) if (!map.has(f.rowKey)) map.set(f.rowKey, f);
    return map;
  }, [rows, settings, plan]);

  const ensureUpload = async (r, signal) => {
    if (r.fileType === "pdf") return r.pageUpload.id;
    if (r.workerId) return r.workerId;
    const f = filesRef.current.find((x) => x.key === r.fileKey);
    patch(r.key, { status: "uploading" });
    const up = await uploadFloorplan(f.file);
    created.current.add(up.id);
    let id = up.id;
    if (r.rotate) {
      const turned = await openPage(up.id, { page: 0, rotate: r.rotate });
      created.current.add(turned.id);
      id = turned.id;
    }
    if (signal.aborted) throw Object.assign(new Error("Cancelled"), { cancelled: true });
    patch(r.key, { workerId: id, status: "reconstructing" });
    return id;
  };

  const process = useCallback(async (r) => {
    const submittedScale=workerScale(r.calibration);
    const ac = new AbortController();
    controllers.current.set(r.key, ac);
    const live=()=>controllers.current.get(r.key)===ac;
    const finish=(change)=>live()&&patch(r.key,cur=>finishDrawingReading(cur,submittedScale,change));
    const level = floorsByRow.get(r.key);
    const clear = level?.clearHeightM || settings.clearHeightM;
    patch(r.key, { status: r.importMode === "image" ? "reading" : "reconstructing", error: null, queued: false, startedAt: Date.now() });
    const stopIfCancelled = () => {
      if (ac.signal.aborted) throw Object.assign(new Error("Cancelled"), { cancelled: true });
    };
    try {
      const size = drawingSize(r);
      const source = { fileName: r.fileName, ...(r.pageCount > 1 ? { page: r.page + 1 } : {}) };
      let image, draft = null, notes = [], detected = null, suggestedCalibration=null;
      if (r.importMode === "image") {
        const f = filesRef.current.find((x) => x.key === r.fileKey);
        const pic = await raster(r.fileType === "pdf" ? fileUrl(r.pageUpload.id, "preview.png") : f.file, { rotate: r.fileType === "pdf" ? 0 : r.rotate });
        stopIfCancelled();
        image = { url: pic.url, widthM: size.widthM, heightM: size.heightM, ...source };
      } else {
        const id = await ensureUpload(r, ac.signal);
        await stops.current.get(r.key);
        stopIfCancelled();
        // without a scale the model still reads the drawing: it finds the scale when sizes are printed on it
        await runReconstruction(id, { scale: submittedScale, options: { ocr: true, engine: "model", wall_style: "auto", reconstruction: advancedReconRef.current ? "rebuild" : "current" } });
        const result = await waitForReconstruction(id, { signal: ac.signal });
        stopIfCancelled();
        if(!live())return;
        if(JSON.stringify(workerScale(rowsRef.current.find(x=>x.key===r.key)?.calibration))!==JSON.stringify(submittedScale)){finish({});return;}
        detected = {
          walls: (result.walls || []).length, openings: (result.openings || []).length, rooms: (result.rooms || []).length,
          seconds: result.metrics?.totalSeconds ?? null, device: result.metrics?.device || null, gpuName: result.metrics?.gpuName || null,
          deviceFallback: result.metrics?.deviceFallback || null, cadLines: result.readFrom === "cad-lines",
        };
        const printed = result.scale?.printedLines || [];
        if (!result.scale?.pxPerM) {
          // read in pixels only: the scale is set on the drawing (Calibrate), then the model runs again with it
          finish({
            status: "calibration-required", workerId: id, detected, printed, draft: null, image: null, notes: [],
          });
          return;
        }
        if (!r.calibration?.xPxPerM) {
          // the scale came from the sizes printed on the drawing: a suggestion to check
          const k = result.image?.resizeFactor || 1;
          const x = result.scale.printedPxPerM?.xPxPerM || result.scale.pxPerM / k;
          const y = result.scale.printedPxPerM?.yPxPerM || x;
          suggestedCalibration={status:"suggested",source:result.scale.source||"printed sizes",xPxPerM:x,yPxPerM:y,doubt:!(result.scale.confidence>=0.7)};
        }
        const converted = reconstructionToPlan(result, `draft:${r.key}`, { height: clear });
        const pic = await raster(fileUrl(id, "deskewed.png"));
        stopIfCancelled();
        image = { url: pic.url, widthM: converted.image.widthM, heightM: converted.image.heightM, ...source };
        draft = {
          rooms: converted.rooms, interiorWalls: converted.interiorWalls, doors: converted.doors, windows: converted.windows,
          furniture: converted.furniture, boundaries: [], wallTypes: converted.wallTypes, materialThickness: converted.materialThickness,
          wallThickness: converted.wallThickness,
          // advanced reconstruction only: antennas / RF devices found on the drawing (empty otherwise)
          devices: converted.detectedDevices || [],
        };
        notes = [...(converted.warnings || [])];
        if(live())patch(r.key, { printed });
      }
      if(live())patch(r.key, (cur) => finishDrawingReading(cur,submittedScale,{
        status: cur.importMode === "image" ? "ready" : "review-required",
        review: cur.importMode === "image" ? "approved" : "pending",
        image, draft, notes, detected, workerId: cur.workerId,
        ...(suggestedCalibration?{calibration:suggestedCalibration}:{}),
      }));
    } catch (err) {
      if(!live())return;
      if(err.cancelled||ac.signal.aborted)patch(r.key,cur=>cur.status==="skipped"?{}:{status:"cancelled"});else finish({status:"failed",error:err.message});
    } finally {
      if(live())controllers.current.delete(r.key);
    }
  }, [floorsByRow, settings.clearHeightM, patch]); // eslint-disable-line react-hooks/exhaustive-deps

  // every drawing is read as soon as it is there, without asking for anything: the sizes printed on it give the scale
  useEffect(() => {
    const keys = rows.filter(readyToRead).map((r) => r.key);
    if (keys.length) setRows((list) => list.map((r) => (keys.includes(r.key) && readyToRead(r) ? { ...r, status: "waiting", queued: true } : r)));
  }, [rows]);
  useEffect(() => {
    for (const r of nextToProcess(rows, { concurrency: LIMITS.concurrency, paused })) {
      if (controllers.current.has(r.key)) continue;
      process(r);
    }
  }, [rows, paused, process]);

  const queue = (keys) => setRows((list) => list.map((r) => (keys.includes(r.key) && r.status === "calibrated" ? { ...r, queued: true } : r)));
  const cancel = (key) => {
    const r = rowsRef.current.find((x) => x.key === key);
    controllers.current.get(key)?.abort();
    if (r?.workerId || r?.pageUpload?.id) cancelReconstruction(r.workerId || r.pageUpload.id);
    patch(key, (cur) => (BUSY.has(cur.status) || cur.queued ? { status: "cancelled", queued: false } : {}));
  };
  const retry = (key) => patch(key, (cur) => {
    const reset = { error: null, review: "pending", draft: null, image: null };
    if (drawingSize(cur)) return { ...reset, status: "calibrated", queued: true };
    // no scale yet: the model reads it again in pixels (a reconstruction drawing); the others wait for a scale
    return cur.importMode !== "image" ? { ...reset, status: "waiting", queued: true, detected: null } : { ...reset, status: "calibration-required", queued: false };
  });

  // ---- close: nothing is applied; the batch's worker uploads are removed ---------------------------------------------
  const cleanup = () => {
    for (const c of controllers.current.values()) c.abort();
    for (const id of created.current) {
      cancelReconstruction(id);
      removeReconstruction(id);
    }
    created.current.clear();
  };
  useEffect(() => cleanup, []); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => {
    cleanup();
    onClose?.();
  };

  // ---- stages ------------------------------------------------------------------------------------------------------
  const stages=STAGES;
  const at=stages.findIndex(([id])=>id===stage);
  const aligned=useMemo(()=>rows.map(r=>r.draft||r.image?{...r,...moveDraft(r.draft||{},r.image,r.alignment)}:r),[rows]);
  const issues=useMemo(()=>batchIssues(rows,settings,plan),[rows,settings,plan]);
  const progress=batchProgress(rows);
  const selectedFiles=files.filter(f=>f.status==="ready").reduce((n,f)=>n+f.pages.filter(p=>p.selected).length,0);
  const destinationErrors=issues.filter(i=>i.level==="error"&&!/scale|calibrate|engineering/.test(i.text));
  const candidates=rows.filter(r=>!["skipped","cancelled","imported"].includes(r.status)&&r.review!=="rejected");
  const blocked=candidates.find(r=>r.key===editingKey||!importRowReady(r));
  const next=()=>{
    setNotice("");
    if(stage==="files"){
      if(!rows.length||destinationErrors.length)return;
      setCurrent(rows[0].key);setStage("review");return;
    }
    if(blocked){
      setCurrent(blocked.key);
      if(importRowAction(blocked)==="Set dimensions")setEditingKey(blocked.key);
      if(importRowAction(blocked)==="Check the scale"&&blocked.key!==editingKey){setNotice(`${blocked.name}: say whether the scale found on the drawing is right, below the picture.`);return;}
      setNotice(`${blocked.name}: ${blocked.key===editingKey?"apply dimensions and process":importRowAction(blocked).toLowerCase()}. Complete this floor or explicitly exclude it before continuing.`);
      return;
    }
    if(!candidates.length){setNotice("No drawings are ready. Add or restore a drawing before continuing.");return;}
    setRows(list=>list.map(r=>candidates.some(c=>c.key===r.key)?{...r,review:"approved",status:"ready"}:r));
    setStage("import");
  };
  const go=(id)=>{if(id==="import"||id==="review"&&stage==="files"){next();return;}setNotice("");setStage(id);};
  useEffect(()=>{
    if(stage!=="review")return;
    const keys=rows.filter(r=>r.status==="calibrated"&&!r.queued&&!r.image&&r.review!=="rejected").map(r=>r.key);
    if(keys.length)queue(keys);
  },[rows,stage]); // eslint-disable-line react-hooks/exhaustive-deps

  const apply = () => {
    const result = onApply?.(aligned, settings, batchId);
    if (result) {
      setRows((list) => list.map((r) => (result.floors.some((f) => f.rowKey === r.key) ? { ...r, status: "imported" } : r)));
      close();
    }
  };

  const footer = (
    <>
      <span className="mr-auto text-ui-sm text-text-secondary" data-batch-progress>
        {rows.length ? `${progress.done} of ${progress.total} drawings read${progress.busy ? ` · ${progress.busy} working` : ""}${progress.failed ? ` · ${progress.failed} failed` : ""}` : `${selectedFiles} page(s) selected`}
      </span>
      <label className="flex items-center gap-1 text-ui-xs text-text-secondary" title="On by default. A CAD PDF is read from its own wall, door and glass lines; a picture or scan is read by the model and its walls are rebuilt so rooms close. Changing it reads the drawings again. Off = the earlier reconstruction.">
        <input type="checkbox" checked={advancedRecon} onChange={(e) => toggleAdvancedRecon(e.target.checked)} data-advanced-reconstruction />
        Advanced reconstruction (beta)
      </label>
      <Button variant="ghost" onClick={close}>Cancel</Button>
      {at > 0 && <Button onClick={() => setStage(stages[at - 1][0])}>Back</Button>}
      {stage !== "import" ? (
        <Button variant="primary" disabled={stage==="files"&&(!selectedFiles||rows.length!==selectedFiles||files.some(f=>["reading","uploading"].includes(f.status))||destinationErrors.length>0)} onClick={next} data-next-stage>
          {stage==="files"?"Review floor plan":blocked?importRowAction(blocked)==="Processing"?"Reading the drawings…":importRowAction(blocked)==="Check the scale"&&blocked.key!==editingKey?`Check the scale of ${blocked.name}`:`Complete ${blocked.name}`:"Review import"}
        </Button>
      ) : null}
    </>
  );

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Import floors from drawings"
      description="Pictures and PDF pages become the floors of the building: check each one before it is added."
      className="w-[min(1240px,calc(100vw-2rem))]"
      footer={footer}
    >
      <div ref={stepRoot}>
      <nav aria-label="Import steps" className="mb-3 flex flex-wrap items-center gap-1">
        {stages.map(([id, label], i) => (
          <button
            key={id}
            type="button"
            disabled={id!=="files"&&!rows.length}
            onClick={() => (rows.length || id === "files" ? go(id) : null)}
            aria-current={id === stage ? "step" : undefined}
            className={`rounded-full border px-2.5 py-0.5 text-ui-xs font-semibold ${id === stage ? "border-primary bg-primary text-white" : i < at ? "border-border-soft bg-success-soft text-success" : "border-border bg-panel text-text-secondary"} disabled:opacity-50`}
          >
            {i + 1}. {label}
          </button>
        ))}
      </nav>
      {notice && <p className="m-0 mb-2 rounded-control bg-warning-soft px-2 py-1 text-ui-sm text-warning-strong">{notice}</p>}

      <ImportStageBoundary key={stage} onReturn={()=>setStage("files")}>
      {stage === "files" && (
        <FilesStage
          files={files} dragOver={dragOver} setDragOver={setDragOver} addFiles={addFiles}
          setPages={(key, fn) => patchFile(key, (f) => ({ pages: fn(f.pages) }))}
          removeFile={(key) => {
            const f = files.find((x) => x.key === key);
            rows.filter((r) => r.fileKey === key).forEach((r) => stopReading(r.key));
            if (f?.upload?.id) {
              removeReconstruction(f.upload.id);
              created.current.delete(f.upload.id);
            }
            setFiles((list) => list.filter((x) => x.key !== key));
            setRows((list) => list.filter((r) => r.fileKey !== key));
          }}
        />
      )}
      {stage==="files"&&rows.length>0&&<DestinationStage plan={plan} rows={rows} patch={patch} settings={settings} setRotation={setRotation} stopReading={stopReading} issues={issues} floorsByRow={floorsByRow}/>}
      {stage==="review"&&<>
        <ReviewStage simple phase="review" rows={rows} setRows={setRows} patch={patch} current={current} setCurrent={key=>{setCurrent(key);setEditingKey(null);}}
          paused={paused} setPaused={setPaused} queue={queue} cancel={cancel} retry={retry} progress={progress} floorsByRow={floorsByRow}
          editingKey={editingKey} onRecalibrate={key=>{setCurrent(key);setEditingKey(key);}}
          renderCalibration={row=><CalibrateStage embedded rows={[row]} setRows={setRows} patch={patch} current={row.key} setCurrent={setCurrent} previewOf={previewOf} created={created} onApplied={()=>setEditingKey(null)}/>}/>
        {rows.some(r=>r.image)&&<details open={alignmentOpen} onToggle={e=>setAlignmentOpen(e.currentTarget.open)}>
          <summary className="cursor-pointer">Optional: align this drawing to another floor</summary>
          {alignmentOpen&&<AlignStage plan={plan} rows={rows} aligned={aligned} patch={patch} current={current} setCurrent={setCurrent}/>}
        </details>}
      </>}
      {stage === "import" && (
        <ImportStage simple plan={plan} rows={aligned} settings={settings} issues={issues} onImport={apply} />
      )}
      </ImportStageBoundary>
      </div>
    </Dialog>
  );
}

// ---- 1. Select files ------------------------------------------------------------------------------------------------
export function FilesStage({ files, dragOver, setDragOver, addFiles, setPages, removeFile }) {
  const input = useRef(null);
  const [preview, setPreview] = useState(null);
  return (
    <div className="grid gap-3">
      <div
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer.files); }}
        className={`grid justify-items-center gap-2 rounded-card border-2 border-dashed p-6 text-center ${dragOver ? "border-primary bg-success-soft" : "border-border bg-app"}`}
        data-drop-zone
      >
        <strong className="text-ui-base text-text">Drop floor drawings here</strong>
        <span className="text-ui-sm text-text-secondary">PNG, JPG or PDF (one or many pages), up to 60 MB each and {LIMITS.maxDrawings} files per batch.</span>
        <Button variant="primary" onClick={() => input.current?.click()}>Choose files…</Button>
        <input ref={input} type="file" multiple accept={ACCEPT} hidden aria-label="Floor drawings" onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
      </div>
      {files.map((f) => (
        <section key={f.key} className="grid gap-2 rounded-card border border-border-soft bg-panel p-2" data-file={f.name}>
          <div className="flex items-center gap-2">
            <Thumb url={f.thumbUrl} label={f.name} />
            <div className="grid min-w-0 flex-1">
              <strong className="truncate text-ui-sm text-text">{f.name}</strong>
              <span className="text-ui-xs text-text-secondary">
                {f.status === "failed" ? <span className="text-error-strong">{f.error}</span>
                  : f.status !== "ready" ? (f.status === "uploading" ? "Reading the PDF pages…" : "Reading…")
                  : f.kind === "pdf" ? `PDF, ${f.pages.length} page${f.pages.length === 1 ? "" : "s"} · ${f.pages.filter((p) => p.selected).length} selected`
                  : `Picture, ${f.pixelWidth} × ${f.pixelHeight} px`}
              </span>
            </div>
            <Button size="sm" variant="ghost" onClick={() => removeFile(f.key)} aria-label={`Remove ${f.name}`}>Remove</Button>
          </div>
          {f.kind === "pdf" && f.pages.length > 1 && <PagePicker file={f} setPages={(fn) => setPages(f.key, fn)} onPreview={setPreview} />}
        </section>
      ))}
      {preview && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-overlay p-6" onClick={() => setPreview(null)} role="presentation">
          <figure className="m-0 grid max-h-full gap-2 rounded-dialog bg-panel p-3 shadow-dialog">
            <img src={preview.url} alt={preview.label} className="max-h-[70vh] max-w-[80vw] object-contain" />
            <figcaption className="text-ui-sm text-text-secondary">{preview.label} (click to close)</figcaption>
          </figure>
        </div>
      )}
    </div>
  );
}

function PagePicker({ file, setPages, onPreview }) {
  const [range, setRange] = useState("");
  const [error, setError] = useState("");
  const count = file.pages.length;
  const pick = () => {
    try {
      const chosen = new Set(parsePageRange(range, count));
      setPages((pages) => pages.map((p) => ({ ...p, selected: chosen.has(p.page) })));
      setError("");
    } catch (e) {
      setError(e.message);
    }
  };
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-1.5 text-ui-xs">
        <Button size="sm" onClick={() => setPages((pages) => pages.map((p) => ({ ...p, selected: true })))}>All pages</Button>
        <Button size="sm" onClick={() => setPages((pages) => pages.map((p) => ({ ...p, selected: false })))}>None</Button>
        <Input className="min-w-36 max-w-36" placeholder="e.g. 2-5, 8" value={range} onChange={(e) => setRange(e.target.value)} aria-label={`Pages of ${file.name}`}
          onKeyDown={(e) => e.key === "Enter" && pick()} />
        <Button size="sm" onClick={pick}>Select pages</Button>
        <span className="text-text-secondary">Leave out covers, schedules, legends, sections and elevations: only floor plans become floors.</span>
        {error && <span className="text-error-strong">{error}</span>}
      </div>
      <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(110px,1fr))] gap-1.5 p-0">
        {file.pages.map((p) => (
          <li key={p.page} className={`grid gap-1 rounded-control border p-1 ${p.selected ? "border-primary bg-success-soft" : "border-border-soft bg-app opacity-70"}`}>
            <button type="button" className="grid h-20 place-items-center overflow-hidden rounded bg-white" onClick={() => p.thumbUrl && onPreview({ url: p.thumbUrl, label: `${file.name}, page ${p.page + 1}` })} title="Preview">
              {p.thumbUrl ? <img src={p.thumbUrl} alt={`Page ${p.page + 1}`} className="max-h-20 max-w-full object-contain" /> : <span className="text-ui-xs text-muted">no preview</span>}
            </button>
            <label className="flex items-center gap-1 text-ui-xs font-semibold text-text">
              <Checkbox checked={p.selected} onChange={(e) => setPages((pages) => pages.map((x) => (x.page === p.page ? { ...x, selected: e.target.checked } : x)))}
                aria-label={`Use page ${p.page + 1} of ${file.name}`} />
              Page {p.page + 1}
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---- 2. Configure -----------------------------------------------------------------------------------------------------
export function ConfigureStage({ plan, rows, setRows, patch, settings, setSettings, floorsByRow, issues, setRotation, workspace }) {
  const selected = rows.filter((r) => r.selected);
  const verified = rows.filter((r) => r.calibration?.status === "verified");
  const [bulkSize, setBulkSize] = useState({ w: "", h: "" });
  const all = rows.length > 0 && selected.length === rows.length;
  const move = (i, by) => setRows((list) => {
    const j = i + by;
    if (j < 0 || j >= list.length) return list;
    const copy = [...list];
    [copy[i], copy[j]] = [copy[j], copy[i]];
    return copy;
  });
  const bulk = (change) => setRows((list) => list.map((r) => (r.selected ? { ...r, ...change } : r)));
  const levelField = (key, label, title) => (
    <label className="grid gap-0.5 text-ui-xs font-semibold text-text-secondary" title={title}>
      {label}
      <Input type="number" step="0.05" className="min-w-24 max-w-24" value={settings[key]} onChange={(e) => setSettings((s) => ({ ...s, [key]: e.target.value === "" ? "" : Number(e.target.value) }))} aria-label={label} />
    </label>
  );
  const rowIssues = (key) => issues.filter((i) => i.key === key || i.key === undefined);
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-end gap-3 rounded-card border border-border-soft bg-app p-2">
        {levelField("groundElevationM", "Ground floor elevation (m)", "Where the ground floor sits in the building datum")}
        {levelField("floorSpacingM", "Floor-to-floor (m)", "Structural spacing between floors above ground")}
        {levelField("basementSpacingM", "Basement floor-to-floor (m)", "Structural spacing between floors below ground")}
        {levelField("clearHeightM", "Clear height (m)", "Floor to ceiling: what rooms and walls are built to (not the spacing)")}
        <span className="max-w-sm text-ui-xs text-text-secondary">
          Names and order come from the file names and are only suggestions: list the drawings bottom to top. Elevations follow the order; type one to override it.
        </span>
      </div>
      {selected.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-control bg-success-soft px-2 py-1 text-ui-xs" data-bulk-bar>
          <strong>{selected.length} selected:</strong>
          <Select className="min-w-44 max-w-44" value="" onChange={(e) => e.target.value && bulk({ importMode: e.target.value })} aria-label="Import mode of the selected drawings">
            <option value="">Set import mode…</option>
            {IMPORT_MODES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </Select>
          <Input className="min-w-28 max-w-28" type="number" step="0.05" placeholder="Clear height" aria-label="Clear height of the selected drawings"
            onKeyDown={(e) => e.key === "Enter" && bulk({ clearHeightM: numOrNull(e.currentTarget.value) })} />
          <Input className="min-w-28 max-w-28" type="number" step="0.05" placeholder="Floor-to-floor" aria-label="Floor-to-floor of the selected drawings"
            onKeyDown={(e) => e.key === "Enter" && bulk({ floorToFloorM: numOrNull(e.currentTarget.value) })} />
          <Input className="min-w-24 max-w-24" type="number" step="0.1" placeholder="Width m" aria-label="Width of the selected drawings" value={bulkSize.w} onChange={(e) => setBulkSize((b) => ({ ...b, w: e.target.value }))} />
          <Input className="min-w-24 max-w-24" type="number" step="0.1" placeholder="Height m" aria-label="Height of the selected drawings" value={bulkSize.h} onChange={(e) => setBulkSize((b) => ({ ...b, h: e.target.value }))} />
          <Button size="sm" disabled={!(Number(bulkSize.w) > 0)} onClick={() => setRows((list) => list.map((r) => (r.selected ? withSize(r, bulkSize.w, bulkSize.h) : r)))}>Apply size</Button>
          {verified.length > 0 && (
            <Select className="min-w-52 max-w-52" value="" aria-label="Copy a verified scale to the selected drawings"
              onChange={(e) => {
                const from = rows.find((x) => x.key === e.target.value);
                if (from) setRows((list) => list.map((r) => (r.selected && r.key !== from.key ? copyCalibration(from, r) : r)));
              }}>
              <option value="">Copy verified scale from…</option>
              {verified.map((v) => <option key={v.key} value={v.key}>{v.name}</option>)}
            </Select>
          )}
          <Button size="sm" variant="danger" onClick={() => setRows((list) => list.filter((r) => !r.selected))}>Remove</Button>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-ui-sm" data-batch-table>
          <thead>
            <tr className="border-b border-border text-left text-ui-xs text-text-secondary">
              <th className="p-1"><Checkbox checked={all} onChange={(e) => setRows((list) => list.map((r) => ({ ...r, selected: e.target.checked })))} aria-label="Select all drawings" /></th>
              <th className="p-1">Order</th><th className="p-1">Drawing</th><th className="p-1">Floor name</th><th className="p-1">Target</th>
              <th className="p-1">Elevation (m)</th><th className="p-1">To next (m)</th><th className="p-1">Clear ht (m)</th>
              <th className="p-1">Width × height (m)</th><th className="p-1">Turn</th><th className="p-1">Mode</th><th className="p-1">Scale</th><th className="p-1">Status</th><th className="p-1" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const level = floorsByRow.get(r.key);
              const onExisting = ["existing", "background", "reconstruct"].includes(r.target);
              const impact = r.target === "reconstruct" && r.reconstructMode === "replace" && r.targetFloorId ? replacementImpact(plan, r.targetFloorId) : null;
              const mine = rowIssues(r.key).filter((x) => x.key === r.key);
              return (
                <React.Fragment key={r.key}>
                  <tr className="border-b border-border-soft align-top" data-row={r.name}>
                    <td className="p-1"><Checkbox checked={r.selected} onChange={(e) => patch(r.key, { selected: e.target.checked })} aria-label={`Select ${r.name}`} /></td>
                    <td className="p-1 whitespace-nowrap">
                      <Button size="sm" variant="ghost" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${r.name} down the building`} title="Lower in the building">↓</Button>
                      <Button size="sm" variant="ghost" onClick={() => move(i, 1)} disabled={i === rows.length - 1} aria-label={`Move ${r.name} up the building`} title="Higher in the building">↑</Button>
                    </td>
                    <td className="p-1">
                      <div className="flex items-center gap-1.5">
                        <Thumb url={r.thumbUrl} label={r.fileName} />
                        <span className="grid min-w-0 max-w-40">
                          <span className="truncate text-ui-xs font-semibold" title={r.fileName}>{r.fileName}</span>
                          <span className="text-ui-xs text-muted">{r.pageCount > 1 ? `page ${r.page + 1} of ${r.pageCount}` : r.fileType.toUpperCase()}{r.pixelWidth ? ` · ${r.pixelWidth}×${r.pixelHeight}` : ""}</span>
                        </span>
                      </div>
                    </td>
                    <td className="p-1">
                      {r.target === "typical" ? (
                        <TypicalFields row={r} patch={patch} />
                      ) : onExisting ? (
                        <span className="text-ui-xs text-text-secondary">{plan.floors.find((f) => f.id === r.targetFloorId)?.name || "—"}</span>
                      ) : (
                        <Input className="min-w-28 max-w-28" value={r.name} onChange={(e) => {
                          // a typed name that reads as a level ("F4", "B2", "Roof") places the floor by it
                          const read = parseFloorName(e.target.value);
                          patch(r.key, { name: e.target.value, nameConfidence: "user", ...(read.kind !== "unknown" ? { level: read.level, kind: read.kind } : {}) });
                        }} aria-label={`Floor name of ${r.fileName}${r.pageCount > 1 ? ` page ${r.page + 1}` : ""}`} />
                      )}
                    </td>
                    <td className="p-1">
                      <div className="grid gap-1">
                        <Select className="min-w-44 max-w-44" value={r.target} aria-label={`Target of ${r.name}`}
                          onChange={(e) => patch(r.key, (cur) => ({
                            target: e.target.value,
                            typical: e.target.value === "typical" ? cur.typical || { from: Number.isFinite(cur.level) ? Math.max(1, Math.round(cur.level)) : 1, to: (Number.isFinite(cur.level) ? Math.max(1, Math.round(cur.level)) : 1) + 1, names: [] } : cur.typical,
                            importMode: e.target.value === "background" ? "image" : cur.importMode,
                            confirmReplace: false,
                          }))}>
                          {TARGETS.map(([id, label]) => <option key={id} value={id} disabled={id !== "new" && id !== "typical" && !plan.floors.length}>{label}</option>)}
                        </Select>
                        {onExisting && (
                          <Select className="min-w-44 max-w-44" value={r.targetFloorId || ""} onChange={(e) => patch(r.key, { targetFloorId: e.target.value || null, confirmReplace: false })} aria-label={`Existing floor for ${r.name}`}>
                            <option value="">Choose a floor…</option>
                            {plan.floors.map((f) => <option key={f.id} value={f.id}>{f.name} ({f.elevation ?? 0} m)</option>)}
                          </Select>
                        )}
                        {r.target === "reconstruct" && (
                          <Select className="min-w-44 max-w-44" value={r.reconstructMode} onChange={(e) => patch(r.key, { reconstructMode: e.target.value, confirmReplace: false })} aria-label={`Reconstruct ${r.name}`}>
                            <option value="append">Add to its rooms and walls</option>
                            <option value="replace">Replace its rooms and walls</option>
                          </Select>
                        )}
                      </div>
                    </td>
                    <td className="p-1">
                      <Input className="min-w-20 max-w-20" type="number" step="0.05" disabled={onExisting} value={r.elevationM ?? ""} placeholder={fmt(level?.elevationM)}
                        onChange={(e) => patch(r.key, { elevationM: numOrNull(e.target.value) })} aria-label={`Elevation of ${r.name}`} title={level?.source === "override" ? "Typed" : "From the order and the spacing (type to override)"} />
                      <label className="mt-0.5 flex items-center gap-1 text-ui-xs text-text-secondary" title="Two drawings may share a level (split-level or two wings)">
                        <Checkbox checked={r.splitLevel} onChange={(e) => patch(r.key, { splitLevel: e.target.checked })} /> split level
                      </label>
                    </td>
                    <td className="p-1"><Input className="min-w-20 max-w-20" type="number" step="0.05" value={r.floorToFloorM ?? ""} placeholder={fmt(level?.floorToFloorM)} onChange={(e) => patch(r.key, { floorToFloorM: numOrNull(e.target.value) })} aria-label={`Floor-to-floor of ${r.name}`} /></td>
                    <td className="p-1"><Input className="min-w-20 max-w-20" type="number" step="0.05" value={r.clearHeightM ?? ""} placeholder={fmt(level?.clearHeightM)} onChange={(e) => patch(r.key, { clearHeightM: numOrNull(e.target.value) })} aria-label={`Clear height of ${r.name}`} /></td>
                    <td className="p-1"><SizeFields row={r} patch={patch} /></td>
                    <td className="p-1">
                      <Select className="min-w-20 max-w-20" value={r.rotate} onChange={(e) => setRotation(r, Number(e.target.value))} aria-label={`Rotation of ${r.name}`} title="Turn a sheet scanned on its side">
                        {[0, 90, 180, 270].map((d) => <option key={d} value={d}>{d}°</option>)}
                      </Select>
                    </td>
                    <td className="p-1">
                      <Select className="min-w-40 max-w-40" value={r.importMode} disabled={r.target === "background"} onChange={(e) => patch(r.key, { importMode: e.target.value, draft: null, review: "pending", status: statusAfterCalibration({ ...r, status: ["review-required", "ready"].includes(r.status) ? "calibrated" : r.status }) })} aria-label={`Import mode of ${r.name}`}>
                        {IMPORT_MODES.map(([id, label, title]) => <option key={id} value={id} title={title}>{label}</option>)}
                      </Select>
                    </td>
                    <td className="p-1"><CalibrationBadge calibration={r.calibration} /></td>
                    <td className="p-1"><StatusBadge status={r.status} />{r.error && <div className="max-w-40 text-ui-xs text-error-strong">{r.error}</div>}</td>
                    <td className="p-1"><Button size="sm" variant="ghost" onClick={() => setRows((list) => list.filter((x) => x.key !== r.key))} aria-label={`Remove ${r.name}`}>×</Button></td>
                  </tr>
                  {(impact || mine.length > 0) && (
                    <tr>
                      <td colSpan={14} className="px-1 pb-1">
                        {impact && (
                          <label className="flex flex-wrap items-center gap-1.5 rounded-control bg-error-soft px-2 py-1 text-ui-xs text-error-strong">
                            <Checkbox checked={r.confirmReplace} onChange={(e) => patch(r.key, { confirmReplace: e.target.checked })} aria-label={`Confirm replacing the geometry of ${plan.floors.find((f) => f.id === r.targetFloorId)?.name}`} />
                            Replace {impact.removes.rooms} rooms, {impact.removes.interiorWalls} walls, {impact.removes.doors} doors, {impact.removes.windows} windows and {impact.removes.furniture} furniture.
                            {impact.keeps.equipment ? ` ${impact.keeps.equipment} equipment item(s) and ${impact.keeps.cables} cable(s) stay where they are and are listed for review.` : ""}
                          </label>
                        )}
                        {mine.map((x) => (
                          <p key={x.text} className={`m-0 text-ui-xs ${x.level === "error" ? "text-error-strong" : "text-warning-strong"}`}>{x.level === "error" ? "✕ " : "⚠ "}{x.text}</p>
                        ))}
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {workspace === "cellular" && <p className="m-0 text-ui-xs text-text-secondary">No antennas, radio units or cables are made from drawings: place DAS equipment on the new floors afterwards. (With the beta reconstruction switch at the bottom of this window on, antennas and RF devices found on a drawing are added as detected equipment to check.)</p>}
    </div>
  );
}

/** A typed sheet size: an estimated scale (not verified) until it is checked on the drawing. */
export function withSize(r, widthM, heightM) {
  const k = scaleFromSize(r, widthM, heightM);
  if (!k) return r;
  const next = { ...r, calibration: { status: "estimated", source: "typed sheet size", xPxPerM: k.xPxPerM, yPxPerM: k.yPxPerM, stretchPct: k.stretchPct } };
  return { ...next, status: statusAfterCalibration(next) };
}

function SizeFields({ row, patch }) {
  const size = drawingSize(row);
  const [w, setW] = useState(""), [h, setH] = useState("");
  useEffect(() => {
    setW(size ? fmt(size.widthM) : "");
    setH(size ? fmt(size.heightM) : "");
  }, [row.calibration?.xPxPerM, row.calibration?.yPxPerM, row.pixelWidth]); // eslint-disable-line react-hooks/exhaustive-deps
  const commit = () => {
    if (!(Number(w) > 0)) return;
    if (size && fmt(size.widthM) === w && fmt(size.heightM) === h) return;
    patch(row.key, (cur) => withSize(cur, w, h));
  };
  return (
    <span className="flex items-center gap-0.5" title="The whole sheet in metres: an estimate until the scale is verified in Calibrate">
      <Input className="min-w-16 max-w-16" type="number" step="0.1" value={w} disabled={!row.pixelWidth} onChange={(e) => setW(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} aria-label={`Width of ${row.name}`} />
      ×
      <Input className="min-w-16 max-w-16" type="number" step="0.1" value={h} disabled={!row.pixelWidth} onChange={(e) => setH(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} aria-label={`Height of ${row.name}`} />
    </span>
  );
}

function TypicalFields({ row, patch }) {
  const t = row.typical || { from: 1, to: 2, names: [] };
  const set = (change) => patch(row.key, { typical: { ...t, ...change } });
  return (
    <div className="grid gap-1 text-ui-xs" data-typical>
      <span className="flex items-center gap-1">
        storeys <Input className="min-w-14 max-w-14" type="number" value={t.from} onChange={(e) => set({ from: Math.round(Number(e.target.value)) })} aria-label={`First typical storey of ${row.fileName}`} />
        to <Input className="min-w-14 max-w-14" type="number" value={t.to} onChange={(e) => set({ to: Math.round(Number(e.target.value)) })} aria-label={`Last typical storey of ${row.fileName}`} />
      </span>
      <span className="text-muted">{t.to >= t.from ? `${t.to - t.from + 1} floors: F${t.from} … F${t.to}` : "the last storey must not be below the first"}</span>
    </div>
  );
}
