import React, { useEffect, useMemo, useRef, useState } from "react";
import { carrierHeading, cellularExportReadiness, exportPredictionNeeds, reportCarrierOptions, reportSettings } from "../../infra/cellular/reportData.js";
import { pendingPatternChoices } from "../../infra/cellular/patternUpload.js";
import FloorPicker from "./FloorPicker.jsx";
import { useId } from "react";
import { Box, Cable, Calculator, CheckSquare, CircleHelp, ClipboardList, FileText, GitCompareArrows, Layers3, Presentation, Radio, Settings2, Wifi } from "lucide-react";
import { downloadBlob } from "../../utils/sceneExport.js";
import ReportDocumentControl from "./ReportDocumentControl.jsx";
import { documentMetadata, metadataProblems } from "../../infra/export/reportCentre.js";

const reportGroups = [
  { title: "Design & Prediction", reports: [
    ["design", "Design report", "PDF", FileText, "Trunking, equipment floor plans and 2D prediction maps"],
    ["coverage", "Prediction by frequency", "PDF", Radio, "One file per selected carrier and metric"],
    ["coverageBook", "Combined prediction report", "PDF", Layers3, "Selected carriers and metrics in one document"],
    ["comparison", "Coverage comparison", "PDF", GitCompareArrows, "Side-by-side coverage by floor"],
  ] },
  { title: "Engineering", reports: [
    ["boq", "Bill of quantities", "Excel", ClipboardList, "Summary, equipment specifications, supply and services"],
    ["link", "Link budget", "Excel", Wifi, "Horizontal loss breakdown and every path step"],
    ["cableSchedule", "Cable schedule", "Excel", Cable, "Physical cable routes and losses for selected carriers"],
    ["compliance", "RF prediction analysis", "Excel", CheckSquare, "Coverage, compliance and distributions"],
  ] },
  { title: "Additional Exports", reports: [
    ["feasibility", "Feasibility report", "PowerPoint", Presentation, "Site details, observations and photos"],
    ["costing", "Cost estimation", "Excel", Calculator, "Supply and services priced from the rate card"],
    ["model3d", "Interactive 3D model", "GLB + HTML", Box, "Building_Model.glb and Interactive_3D_Viewer.html (works without a server)"],
  ] },
];
const options = reportGroups.flatMap((group) => group.reports);
const coverageKeys = new Set(["coverage", "coverageBook", "comparison", "compliance"]);

function HelpButton({ text, label }) {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState(null);
  const root = useRef(null);
  const button = useRef(null);
  const popoverId = useId();
  useEffect(() => {
    if (!open) return undefined;
    const place = () => {
      const rect = button.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(270, window.innerWidth - 16);
      const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width));
      const top = rect.bottom + 120 < window.innerHeight ? rect.bottom + 5 : Math.max(8, rect.top - 120);
      setPlacement({ left, top, width });
    };
    place();
    const outside = (event) => { if (!root.current?.contains(event.target)) setOpen(false); };
    const keydown = (event) => {
      if (event.key === "Escape") { event.stopPropagation(); setOpen(false); button.current?.focus(); }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", keydown, true);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", keydown, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);
  return <span className="report-help" ref={root}>
    <button ref={button} type="button" className="report-icon-button report-help-button" aria-label={label || "More information"}
      aria-expanded={open} aria-controls={open ? popoverId : undefined} onClick={(event) => { event.preventDefault(); event.stopPropagation(); setOpen((value) => !value); }}>
      <CircleHelp aria-hidden="true" size={15} strokeWidth={1.8} />
    </button>
    {open && <span id={popoverId} role="tooltip" className="report-help-popover" style={placement || undefined}>{text}</span>}
  </span>;
}

function loadPhoto(file) {
  return new Promise((resolve, reject) => {
    if (!["image/jpeg", "image/png"].includes(file.type) || file.size > 2_000_000) {
      reject(Error(`${file.name}: choose a JPG or PNG under 2 MB.`));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(Error(`Could not open ${file.name}.`));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(Error(`Could not decode ${file.name}.`));
      image.onload = () => resolve({ name: file.name, data: reader.result, width: image.naturalWidth, height: image.naturalHeight });
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// prediction: the cellular prediction (useCellularPrediction); with it, Export first predicts the floors and bands it is missing
export default function CellularReports({ plan, onClose, captureProject, onSaveSettings, prediction = null }) {
  const dialog = useRef(null);
  const settingsTriggers = useRef({});
  const settingsPanelRef = useRef(null);
  const settingsCloseRef = useRef(null);
  const [template, setTemplate] = useState(() => reportSettings(plan.cellularReport));
  const [selected, setSelected] = useState(["design"]);
  const [activeReport, setActiveReport] = useState(null);
  const [carrierIds, setCarrierIds] = useState([]);
  const [floorIds, setFloorIds] = useState([]);
  const [floorMode, setFloorMode] = useState("all");
  const [metrics, setMetrics] = useState(["rsrp"]);
  const [bundle, setBundle] = useState(false);
  const [allowPartial, setAllowPartial] = useState(false);
  const [profile, setProfile] = useState("customer");
  const [engineeringData, setEngineeringData] = useState(false);
  const [viewerCompanion, setViewerCompanion] = useState(false);
  const [viewerEngineering, setViewerEngineering] = useState(true);
  const [viewerSplitView, setViewerSplitView] = useState(false);
  const [metadata, setMetadata] = useState(() => plan.reportCentre?.metadata || {});
  const metadataIssues = metadataProblems(documentMetadata(metadata, template, plan.name));
  const metadataOk = metadataIssues.length === 0;
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const closeSettings = () => {
    const report = activeReport;
    setActiveReport(null);
    if (report) requestAnimationFrame(() => settingsTriggers.current[report]?.focus());
  };
  const available = useMemo(() => reportCarrierOptions(plan), [plan]);
  const canSplitViewer = (carrierIds.length || available.length) > 1;
  const selectedCarriers = available.filter((option) => carrierIds.includes(option.carrier.id));
  // a band with no current prediction is predicted by Export itself (not one with a design problem)
  const readyCarriers = selectedCarriers.filter((option) => option.ready || (prediction && ["missing", "stale"].includes(option.state)));
  const hasSurvey = Boolean(template.address.trim() && (template.observations.trim() || template.photos.length));
  const hasRates = Boolean(template.currency.trim() && template.rates.trim());
  const ready = {
    design: plan.floors.length > 0, cableSchedule: plan.floors.length > 0,
    boq: plan.floors.length > 0, model3d: plan.floors.length > 0, feasibility: hasSurvey, costing: hasRates,
    // no carrier ticked: the link budget covers every carrier of the project
    link: selectedCarriers.length > 0 || (available.length > 0 && !selected.some((id) => coverageKeys.has(id))), coverage: readyCarriers.length > 0 && readyCarriers.length === selectedCarriers.length,
    coverageBook: readyCarriers.length > 0 && readyCarriers.length === selectedCarriers.length,
    comparison: readyCarriers.length > 1 && readyCarriers.length === selectedCarriers.length,
    compliance: readyCarriers.length > 0 && readyCarriers.length === selectedCarriers.length,
  };
  const needsCoverage = selected.some((id) => coverageKeys.has(id));
  // pre-export check of every selected document: ready / partial / missing / stale / unsupported / unavailable
  const readiness = useMemo(() => cellularExportReadiness(plan, { reports: selected, carrierIds, floorIds, metrics, metadata }, template),
    [plan, selected, carrierIds, floorIds, metrics, metadata, template]);
  const predictionNeeds = useMemo(() => exportPredictionNeeds(plan, { reports: selected, carrierIds, floorIds, metadata }),
    [plan, selected, carrierIds, floorIds, metadata]);
  const fullyReady = selected.length > 0 && selected.every((item) => ready[item]) && (!needsCoverage || metrics.length > 0);
  const readyToExport = metadataOk && (fullyReady || (allowPartial && readiness.anyAvailable));
  const outputFormat = bundle || selected.length > 1 || (selected.includes("coverage") && selectedCarriers.length > 1)
    ? "ZIP" : options.find(([id]) => id === selected[0])?.[2] || "—";
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => { if (activeReport) settingsCloseRef.current?.focus(); }, [activeReport]);
  const preset = (pack) => {
    setError("");
    setBundle(pack);
    if (!pack) { setSelected(["design"]); setCarrierIds([]); setActiveReport(null); setFloorIds([]); setFloorMode("all"); return; }
    const current = available.filter((item) => item.ready);
    const saved = available.filter((item) => item.run);
    setCarrierIds((current.length ? current : saved.length ? saved : available).map((item) => item.carrier.id));
    const reports = [
      ...(plan.floors.length ? ["design", "boq"] : []),
      ...(available.length ? ["link", "coverage"] : []),
    ];
    setSelected(reports);
    setActiveReport(null);
  };
  // the floors of every document: all, or the ones ticked (the shared floor dropdown)
  const floorChoice = plan.floors.length > 1 && <FloorPicker label="Floors" floors={plan.floors} value={floorMode === "all" ? null : floorIds}
    startWith={plan.selectedFloorId}
    onChange={(next) => {
      if (next === null) { setFloorMode("all"); setFloorIds([]); }
      else if (next.length) { setFloorMode("selected"); setFloorIds(next); }
    }} />;
  const toggle = (set, id) => set((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]);
  const chooseReport = (id) => {
    const isSelected = selected.includes(id);
    setSelected((prev) => isSelected ? prev.filter((item) => item !== id) : [...prev, id]);
  };
  const setField = (name, value) => setTemplate((prev) => ({ ...prev, [name]: value }));
  const field = (name, label, props = {}) => (
    <label>{label}<input {...props} value={template[name]} onChange={(event) => setField(name, event.target.value)} /></label>
  );
  const textArea = (name, label, props = {}) => (
    <label>{label}<textarea {...props} value={template[name]} onChange={(event) => setField(name, event.target.value)} /></label>
  );
  // the floors and bands the export needs that have no current prediction: run them now
  const predictMissing = async (selection) => {
    const needs = exportPredictionNeeds(plan, selection);
    if (!needs.length) return;
    if (!prediction) throw Error(`${carrierHeading(needs[0].carrier)} has no saved prediction for some floors. Run the prediction first.`);
    if (pendingPatternChoices(plan).length)
      throw Error("Choose Uploaded or Default for the uploaded antenna patterns (Prediction panel), then export again.");
    const floorName = (id) => plan.floors.find((f) => f.id === id)?.name || id;
    for (const [i, need] of needs.entries()) {
      const what = `${carrierHeading(need.carrier)} · ${need.floorIds.length === plan.floors.length ? "all floors" : need.floorIds.map(floorName).join(", ")}`;
      setStatus(`Predicting ${what}${needs.length > 1 ? ` (${i + 1} of ${needs.length})` : ""}…`);
      const out = await prediction.runPrediction({ carrierId: need.carrierId, floorIds: need.floorIds, background: true });
      if (out?.cancelled) throw Error("The prediction was cancelled: nothing was exported.");
      if (out?.error) throw Error(`Could not predict ${what}: ${out.error}`);
    }
  };
  async function download() {
    setError("");
    setStatus("Preparing export…");
    try {
      await predictMissing({ reports: selected, carrierIds, floorIds, metrics, metadata });
      setStatus("Saving the design revision…");
      const snapshot = await captureProject();
      const { exportCellularReports } = await import("../../infra/cellular/reportExport.js");
      const { blob, name } = await exportCellularReports({
        snapshot, settings: template, selection: { reports: selected, carrierIds, floorIds, metrics, bundle, allowPartial: !fullyReady && allowPartial, metadata, profile, engineeringData, viewerCompanion, viewerEngineering, viewerSplitView, boqOptions: template.boqOptions }, progress: setStatus,
      });
      downloadBlob(blob, name);
      onClose();
    } catch (problem) {
      setError(problem.message);
    } finally { setStatus(""); }
  }
  return (
    <dialog ref={dialog} className="cellular-reports" aria-labelledby="cellular-report-title"
      onCancel={(event) => { event.preventDefault(); if (activeReport) closeSettings(); else if (!status) onClose(); }}>
      <header>
        <h2 id="cellular-report-title">Export cellular reports</h2>
        <button type="button" disabled={Boolean(status)} onClick={onClose} aria-label="Close export reports">&times;</button>
      </header>
      <fieldset disabled={Boolean(status)}>
        <div className="report-presets">
          <button type="button" onClick={() => preset(false)}>Design only</button>
          <button type="button" onClick={() => preset(true)}>Client report pack</button>
        </div>
        <div className="report-options">
          {reportGroups.map((group) => <section className="report-group" key={group.title} aria-label={group.title}>
            <h3>{group.title}</h3>
            {group.reports.map(([id, label, format, Icon, description]) => (
              <div key={id} className="report-option-row">
                <input id={`report-${id}`} type="checkbox" checked={selected.includes(id)} onChange={() => chooseReport(id)} />
                <label htmlFor={`report-${id}`} className="report-option-label">
                  <Icon aria-hidden="true" size={16} strokeWidth={1.8} />
                  <strong>{label}</strong>
                  <span className="report-format">{format}</span>
                </label>
                {selected.includes(id) && <button ref={(node) => { settingsTriggers.current[id] = node; }} type="button" className="report-icon-button" aria-label={`Settings for ${label}`}
                  title={`Settings for ${label}`} onClick={() => setActiveReport(id)}><Settings2 aria-hidden="true" size={16} /></button>}
                <HelpButton label={`About ${label}`} text={description} />
              </div>
            ))}
          </section>)}
        </div>
        <details className="report-inputs">
          <summary>Report settings, survey and rates</summary>
          <div className="report-fields">
            {field("company", "Company")}
            {field("customer", "Customer")}
            {field("designer", "Designer")}
            {field("address", "Site address")}
            {field("siteId", "Site ID")}
            {field("businessPartner", "Business partner")}
            {field("anchorName", "Anchor name")}
            {field("buildingType", "Building type")}
            {field("designType", "Design type (SISO or MIMO)")}
            {field("siteName", "BOQ site name")}
            {field("supplyFrequencyRange", "BOQ supply specification")}
            {field("architecture", "Network architecture")}
            {field("compatibility", "Design compatibility")}
            {field("uncoveredReason", "Reason for uncovered area")}
            {field("bufferPct", "Supply buffer (%)", { type: "number", min: 0, max: 100 })}
            {field("minEirp", "Minimum report EIRP (dBm)", { type: "number", step: "0.1" })}
            {field("maxEirp", "Maximum report EIRP (dBm)", { type: "number", step: "0.1" })}
            {field("goalPct", "Required floor coverage (%)", { type: "number", min: 0, max: 100, step: "0.1" })}
            <label className="report-field">RF cable labels<select value={template.cableLabelMode} onChange={(event) => setField("cableLabelMode", event.target.value)}><option value="length">Length only (with jumper length in brackets)</option><option value="detailed">Detailed (cable ID and type)</option></select></label>
            {field("currency", "Rate card currency")}
            {textArea("observations", "Survey observations", { rows: 3 })}
            {textArea("itemCodes", "Item codes (part ID, item code per line)", { rows: 3 })}
            {textArea("itemDescriptions", "Supply descriptions (part ID, description per line)", { rows: 3 })}
            {textArea("rates", "Rates (part or service ID, amount per line)", { rows: 3 })}
            {textArea("commercial", "Accessory and service rules (JSON)", { rows: 4, placeholder: '{"accessories":[{"id":"clamp","name":"Cable clamp","unit":"nos","basis":"feederMetres","per":2}]}' })}            {(selected.includes("boq") || selected.includes("costing")) && <section className="report-boq-options">
              <h4>BOQ workbook</h4>
              <label><input type="radio" name="boq-mode" checked={(template.boqOptions?.mode || "standard") === "standard"} onChange={() => setField("boqOptions", { ...template.boqOptions, mode: "standard" })} /> Standard BOQ</label>
              <label><input type="radio" name="boq-mode" checked={template.boqOptions?.mode === "detailed"} onChange={() => setField("boqOptions", { ...template.boqOptions, mode: "detailed" })} /> Detailed engineering BOQ</label>
              <details>
                <summary>Advanced BOQ settings</summary>
                <label><input type="checkbox" checked={template.boqOptions?.includeBuildingBoq !== false} onChange={(e) => setField("boqOptions", { ...template.boqOptions, includeBuildingBoq: e.target.checked })} /> Consolidated building BOQ</label>
                <label><input type="checkbox" checked={template.boqOptions?.includeFloorSheets !== false} onChange={(e) => setField("boqOptions", { ...template.boqOptions, includeFloorSheets: e.target.checked })} /> Individual floor sheets</label>
                <label><input type="checkbox" checked={template.boqOptions?.includeShared !== false} onChange={(e) => setField("boqOptions", { ...template.boqOptions, includeShared: e.target.checked })} /> Shared infrastructure</label>
                <label><input type="checkbox" checked={template.boqOptions?.includeServiceBoq !== false} onChange={(e) => setField("boqOptions", { ...template.boqOptions, includeServiceBoq: e.target.checked })} /> Service BOQ</label>
                <label><input type="checkbox" checked={Boolean(template.boqOptions?.includeZeroItems)} onChange={(e) => setField("boqOptions", { ...template.boqOptions, includeZeroItems: e.target.checked })} /> Include zero-quantity catalogue items</label>
                <label><input type="checkbox" checked={Boolean(template.boqOptions?.includeFullSpecs)} onChange={(e) => setField("boqOptions", { ...template.boqOptions, includeFullSpecs: e.target.checked })} /> Include full technical specifications</label>
                <label><input type="checkbox" checked={Boolean(template.boqOptions?.includeCostSummary)} onChange={(e) => setField("boqOptions", { ...template.boqOptions, includeCostSummary: e.target.checked })} /> Add cost summary from the rate card</label>
                <label><input type="checkbox" checked={Boolean(template.boqOptions?.includeCalculationDetails)} onChange={(e) => setField("boqOptions", { ...template.boqOptions, includeCalculationDetails: e.target.checked })} /> Include calculation details</label>
                <label><input type="checkbox" checked={template.boqOptions?.includeWarnings ?? template.boqOptions?.mode === "detailed"} onChange={(e) => setField("boqOptions", { ...template.boqOptions, includeWarnings: e.target.checked })} /> Include engineering warnings</label>
                <label>Page size<select value={template.boqOptions?.pageSize || "A4"} onChange={(e) => setField("boqOptions", { ...template.boqOptions, pageSize: e.target.value })}><option>A4</option><option>A3</option></select></label>
              </details>
            </section>}
            <label>Survey photos (up to 8)
              <input type="file" accept="image/jpeg,image/png" multiple onChange={async (event) => {
                const files = [...event.target.files];
                event.target.value = "";
                setError("");
                if (template.photos.length + files.length > 8) { setError("Attach up to 8 survey photos."); return; }
                try {
                  const photos = await Promise.all(files.map(loadPhoto));
                  setTemplate((prev) => ({ ...prev, photos: [...prev.photos, ...photos].slice(0, 8) }));
                } catch (problem) { setError(problem.message); }
              }} />
            </label>
            {template.photos.map((photo, index) => (
              <div className="report-photo" key={index}>{photo.name}
                <button type="button" onClick={() => setField("photos", template.photos.filter((_, i) => index !== i))}>Remove</button>
              </div>
            ))}
            <button type="button" onClick={() => onSaveSettings(template, metadata)}>Save report settings</button>
          </div>
        </details>
        <details className="report-inputs">
          <summary>Document control and sections</summary>
          <ReportDocumentControl value={metadata} onChange={setMetadata} onError={setError} />
        </details>
        <section className="report-profile" aria-label="Export profile">
          <strong>Profile</strong>
          <div className="report-segmented" role="radiogroup" aria-label="Export profile">
            <div className="report-segment-item"><label><input type="radio" name="report-profile" checked={profile === "customer"} onChange={() => setProfile("customer")} /><span>Customer</span></label>
              <HelpButton label="About Customer profile" text="Documents only; pricing is included only when the costing workbook is selected." /></div>
            <div className="report-segment-item"><label><input type="radio" name="report-profile" checked={profile === "internal"} onChange={() => setProfile("internal")} /><span>Internal</span></label>
              <HelpButton label="About Internal profile" text="Adds engineering data with run IDs, model versions, assumptions and warnings." /></div>
          </div>
          {profile === "customer" && <div className="customer-data"><label className="report-choice"><input type="checkbox" checked={engineeringData} onChange={(e) => setEngineeringData(e.target.checked)} />
            <span>Include coverage statistics data (JSON / CSV)</span></label><HelpButton label="About coverage statistics data" text="Includes coverage statistics data without run IDs or internal notes." /></div>}
        </section>
        {floorChoice && <section className="report-floors" aria-label="Floors to export">{floorChoice}</section>}
        <label className="report-choice report-zip"><input type="checkbox" checked={bundle} onChange={(e) => setBundle(e.target.checked)} /> Package in a ZIP</label>
        {selected.length > 0 && <section className="report-readiness" aria-label="Export readiness">
          <h3>Readiness</h3>
          {prediction && predictionNeeds.length > 0 && <p>Export will automatically run missing or outdated predictions for the selected floors ({predictionNeeds.length} {predictionNeeds.length === 1 ? "band" : "bands"}).</p>}
          <ul>
            {readiness.items.map((item) => {
              const statusLabel = { ready: "Ready", partial: "Partial", missing: "Missing prediction", stale: "Stale prediction", unsupported: "Metric unsupported", unavailable: "Unavailable" }[item.status];
              return <li key={item.document} data-status={item.status}>
                <span className="readiness-name">{item.label}</span><strong className="readiness-status">{statusLabel}</strong>
                {item.reasons.length > 0 && <details><summary>Details ({item.reasons.length})</summary><ul>{item.reasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul></details>}
              </li>;
            })}
          </ul>
          {!fullyReady && readiness.anyAvailable && (
            <div className="report-partial-control"><label className="report-choice">
              <input type="checkbox" checked={allowPartial} onChange={(e) => setAllowPartial(e.target.checked)} />
              <span>Export available documents only</span>
            </label><HelpButton label="About partial report export" text="Missing, stale or unsupported results are left out and listed in the export." /></div>
          )}
        </section>}
      </fieldset>
      {activeReport && (() => {
        const label = options.find(([id]) => id === activeReport)?.[1] || activeReport;
        const reportUsesMetrics = activeReport === "design" || coverageKeys.has(activeReport);
        const reportNeedsCarrier = reportUsesMetrics || ["link", "cableSchedule", "model3d"].includes(activeReport);
        return <div className="report-settings-backdrop" role="presentation">
          <section ref={settingsPanelRef} className="report-settings-popup" role="dialog" aria-modal="true" aria-labelledby="report-settings-title"
            onKeyDown={(event) => {
              if (event.key !== "Tab") return;
              const focusable = [...(settingsPanelRef.current?.querySelectorAll("button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])") || [])];
              if (!focusable.length) return;
              const first = focusable[0];
              const last = focusable[focusable.length - 1];
              if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
              else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
            }}>
            <header>
              <div><h3 id="report-settings-title">{label} settings</h3></div>
              <button ref={settingsCloseRef} type="button" onClick={closeSettings} aria-label="Close report settings">&times;</button>
            </header>
            <div className="report-settings-content">
              <section className="report-carriers" aria-label="Report floors">
                <h4>Floors</h4>
                {floorChoice}
              </section>
              {reportUsesMetrics && <section className="report-carriers" aria-label="Prediction metrics">
                <h4>Prediction metrics</h4>
                {[["rsrp", "RSRP", "dBm", "Equal-spread estimate; NR is not SS-RSRP."], ["sinr", "SINR", "dB", "Signal-to-interference-plus-noise ratio."]].map(([id, metricLabel, unit, definition]) => (
                  <div key={id} className="report-metric-row"><label className="report-choice"><input type="checkbox" checked={metrics.includes(id)} onChange={() => toggle(setMetrics, id)} />
                    <span>{metricLabel} ({unit})</span></label><HelpButton label="About prediction metric" text={definition + " Export validates that each saved carrier map contains this metric."} />
                  </div>
                ))}
              </section>}
              {reportNeedsCarrier && <section className="report-carriers" aria-label="Carriers">
                <h4>Carriers</h4>
                {available.map(({ carrier, status: state }) => <label key={carrier.id} className="report-choice">
                  <input type="checkbox" checked={carrierIds.includes(carrier.id)} onChange={() => toggle(setCarrierIds, carrier.id)} />
                  <span>{carrierHeading(carrier)}<small>{state}</small></span>
                </label>)}
                {!available.length && <p>Add a radio unit and band in the BTS settings.</p>}
              </section>}
              {(activeReport === "boq" || activeReport === "costing") && <section className="report-carriers report-boq-options">
                <h4>Workbook options</h4>
                <label className="report-choice"><input type="radio" name="boq-mode" checked={(template.boqOptions?.mode || "standard") === "standard"}
                  onChange={() => setField("boqOptions", { ...template.boqOptions, mode: "standard" })} /><span>Standard BOQ</span></label>
                <label className="report-choice"><input type="radio" name="boq-mode" checked={template.boqOptions?.mode === "detailed"}
                  onChange={() => setField("boqOptions", { ...template.boqOptions, mode: "detailed" })} /><span>Detailed engineering BOQ</span></label>
                <label className="report-choice"><input type="checkbox" checked={template.boqOptions?.includeFloorSheets !== false}
                  onChange={(e) => setField("boqOptions", { ...template.boqOptions, includeFloorSheets: e.target.checked })} /><span>Individual floor sheets</span></label>
                <label className="report-choice"><input type="checkbox" checked={Boolean(template.boqOptions?.includeFullSpecs)}
                  onChange={(e) => setField("boqOptions", { ...template.boqOptions, includeFullSpecs: e.target.checked })} /><span>Include full technical specifications</span></label>
              </section>}
              {activeReport === "feasibility" && <section className="report-carriers"><h4>Site survey</h4>
                {field("address", "Site address")}{textArea("observations", "Survey observations", { rows: 3 })}
              </section>}
              {activeReport === "costing" && <section className="report-carriers"><h4>Pricing</h4>
                {field("currency", "Rate card currency")}{textArea("rates", "Rates (part or service ID, amount per line)", { rows: 3 })}
              </section>}
              {activeReport === "model3d" && <section className="report-carriers"><h4>3D model options</h4>
                <label className="report-choice"><input type="checkbox" checked={viewerCompanion} onChange={(e) => setViewerCompanion(e.target.checked)} />
                  <span>Keep the 3D model as a companion file</span></label>
                <label className="report-choice"><input type="checkbox" checked={viewerEngineering} onChange={(e) => setViewerEngineering(e.target.checked)} />
                  <span>Include equipment models and carrier power</span></label>
                <label className="report-choice"><input type="checkbox" checked={viewerSplitView} disabled={!canSplitViewer} onChange={(e) => setViewerSplitView(e.target.checked)} />
                  <span>Open the HTML viewer in split view to compare carriers</span></label>
                {!canSplitViewer && <small className="report-suboption-hint">Select at least two carriers to compare them side by side.</small>}
              </section>}
            </div>
            <footer><button type="button" onClick={closeSettings}>Cancel</button><button type="button" className="report-download" onClick={closeSettings}>Apply</button></footer>
          </section>
        </div>;
      })()}
      {metadataIssues.length > 0 && <div className="report-critical-errors" role="alert">
        <strong>Document control needs attention:</strong> {metadataIssues.join(" ")}
      </div>}
      {error && <p className="report-error" role="alert">{error}</p>}
      <footer>
        <span className="report-footer-summary" role="status">{status
          ? `${status}${status.startsWith("Predicting") && prediction?.run?.phase ? ` ${prediction.run.phase}` : ""}`
          : `${selected.length} ${selected.length === 1 ? "report" : "reports"} selected`}</span>
        <span className="report-footer-format">Output: <strong>{outputFormat}</strong></span>
        <div className="report-footer-actions">
          <button type="button" disabled={Boolean(status)} onClick={onClose}>Cancel</button>
          <button type="button" className="report-download" onClick={download} disabled={!readyToExport || Boolean(status)}>Export</button>
        </div>
      </footer>
    </dialog>
  );
}
