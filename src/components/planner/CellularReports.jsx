import React, { useEffect, useMemo, useRef, useState } from "react";
import { carrierHeading, cellularExportReadiness, reportCarrierOptions, reportSettings } from "../../infra/cellular/reportData.js";
import { downloadBlob } from "../../utils/sceneExport.js";
import ReportDocumentControl from "./ReportDocumentControl.jsx";
import { documentMetadata, metadataProblems } from "../../infra/export/reportCentre.js";
import "./CellularReports.css";

const options = [
  ["design", "Design Report PDF", "Trunking diagram and floor plans with antenna and cable locations"],
  ["coverage", "Prediction PDFs by frequency", "One file per selected carrier and metric"],
  ["coverageBook", "Frequency-wise prediction PDF", "Selected carriers and metrics in one document"],
  ["comparison", "Coverage comparison PDF", "Side-by-side coverage by floor"],
  ["boq", "BOQ Excel", "Summary, equipment specifications, supply and services"],
  ["link", "Link budget Excel", "Horizontal loss breakdown and every path step"],
  ["cableSchedule", "Cable schedule Excel", "Physical cable routes and losses for selected carriers"],
  ["compliance", "RF prediction analysis Excel", "Coverage, compliance and distributions"],
  ["feasibility", "Feasibility PowerPoint", "Site details, observations and photos"],
  ["costing", "Costing Excel", "Supply and services priced from the rate card"],
  ["model3d", "3D model and offline viewer", "Building_Model.glb and Interactive_3D_Viewer.html (works without a server)"],
];
const coverageKeys = new Set(["coverage", "coverageBook", "comparison", "compliance"]);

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

export default function CellularReports({ plan, onClose, captureProject, onSaveSettings }) {
  const dialog = useRef(null);
  const [template, setTemplate] = useState(() => reportSettings(plan.cellularReport));
  const [selected, setSelected] = useState(["design"]);
  const [activeReport, setActiveReport] = useState(null);
  const [carrierIds, setCarrierIds] = useState([]);
  const [floorIds, setFloorIds] = useState([]);
  const [metrics, setMetrics] = useState(["rsrp"]);
  const [bundle, setBundle] = useState(false);
  const [allowPartial, setAllowPartial] = useState(false);
  const [profile, setProfile] = useState("customer");
  const [engineeringData, setEngineeringData] = useState(false);
  const [viewerCompanion, setViewerCompanion] = useState(false);
  const [viewerEngineering, setViewerEngineering] = useState(true);
  const [metadata, setMetadata] = useState(() => plan.reportCentre?.metadata || {});
  const metadataOk = metadataProblems(documentMetadata(metadata, template, plan.name)).length === 0;
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const available = useMemo(() => reportCarrierOptions(plan), [plan]);
  const selectedCarriers = available.filter((option) => carrierIds.includes(option.carrier.id));
  const readyCarriers = selectedCarriers.filter((option) => option.ready);
  const hasSurvey = Boolean(template.address.trim() && (template.observations.trim() || template.photos.length));
  const hasRates = Boolean(template.currency.trim() && template.rates.trim());
  const ready = {
    design: plan.floors.length > 0, cableSchedule: plan.floors.length > 0,
    boq: plan.floors.length > 0, model3d: plan.floors.length > 0, feasibility: hasSurvey, costing: hasRates,
    link: selectedCarriers.length > 0, coverage: readyCarriers.length > 0 && readyCarriers.length === selectedCarriers.length,
    coverageBook: readyCarriers.length > 0 && readyCarriers.length === selectedCarriers.length,
    comparison: readyCarriers.length > 1 && readyCarriers.length === selectedCarriers.length,
    compliance: readyCarriers.length > 0 && readyCarriers.length === selectedCarriers.length,
  };
  const unavailable = {
    design: "Add a floor first", cableSchedule: "Add a floor first", boq: "Add a floor first", model3d: "Add a floor first", link: "Select a carrier",
    coverage: "Select carriers with current predictions", coverageBook: "Select carriers with current predictions", comparison: "Select at least two carriers with current predictions",
    compliance: "Select carriers with current predictions", feasibility: "Add a site address and observations or photos",
    costing: "Add a currency and rate card",
  };
  const needsCoverage = selected.some((id) => coverageKeys.has(id));
  // pre-export check of every selected document: ready / partial / missing / stale / unsupported / unavailable
  const readiness = useMemo(() => cellularExportReadiness(plan, { reports: selected, carrierIds, metrics }, template),
    [plan, selected, carrierIds, metrics, template]);
  const fullyReady = selected.length > 0 && selected.every((item) => ready[item]) && (!needsCoverage || metrics.length > 0);
  const readyToExport = metadataOk && (fullyReady || (allowPartial && readiness.anyAvailable));
  useEffect(() => { dialog.current?.showModal(); }, []);
  const preset = (pack) => {
    setError("");
    setBundle(pack);
    if (!pack) { setSelected(["design"]); setCarrierIds([]); setActiveReport("design"); return; }
    const current = available.filter((item) => item.ready);
    const saved = available.filter((item) => item.run);
    setCarrierIds((current.length ? current : saved.length ? saved : available).map((item) => item.carrier.id));
    const reports = [
      ...(plan.floors.length ? ["design", "boq"] : []),
      ...(available.length ? ["link", "coverage"] : []),
    ];
    setSelected(reports);
    setActiveReport(reports[0] || null);
  };
  const toggle = (set, id) => set((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]);
  const chooseReport = (id) => {
    const isSelected = selected.includes(id);
    setSelected((prev) => isSelected ? prev.filter((item) => item !== id) : [...prev, id]);
    if (!isSelected) setActiveReport(id);
  };
  const setField = (name, value) => setTemplate((prev) => ({ ...prev, [name]: value }));
  const field = (name, label, props = {}) => (
    <label>{label}<input {...props} value={template[name]} onChange={(event) => setField(name, event.target.value)} /></label>
  );
  const textArea = (name, label, props = {}) => (
    <label>{label}<textarea {...props} value={template[name]} onChange={(event) => setField(name, event.target.value)} /></label>
  );
  async function download() {
    setError("");
    setStatus("Saving the design revisionâ€¦");
    try {
      const snapshot = await captureProject();
      const { exportCellularReports } = await import("../../infra/cellular/reportExport.js");
      const { blob, name } = await exportCellularReports({
        snapshot, settings: template, selection: { reports: selected, carrierIds, floorIds, metrics, bundle, allowPartial: !fullyReady && allowPartial, metadata, profile, engineeringData, viewerCompanion, viewerEngineering, boqOptions: template.boqOptions }, progress: setStatus,
      });
      downloadBlob(blob, name);
      onClose();
    } catch (problem) {
      setError(problem.message);
    } finally { setStatus(""); }
  }
  return (
    <dialog ref={dialog} className="cellular-reports" aria-labelledby="cellular-report-title"
      onCancel={(event) => { event.preventDefault(); if (!status) onClose(); }}>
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
          {options.map(([id, label, detail]) => (
            <div key={id} className="report-option-row">
              <label className="report-choice">
                <input type="checkbox" checked={selected.includes(id)} onChange={() => chooseReport(id)} />
                <span><strong>{label}</strong><small>{detail}</small>{!ready[id] && <small className="report-unavailable">{unavailable[id]}</small>}</span>
              </label>
              {selected.includes(id) && <button type="button" onClick={() => setActiveReport(id)}>Settings</button>}
            </div>
          ))}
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
        <ReportDocumentControl value={metadata} onChange={setMetadata} onError={setError} />
        <label className="report-choice"><input type="checkbox" checked={bundle} onChange={(e) => setBundle(e.target.checked)} /> Package in a ZIP</label>
        <section className="report-carriers" aria-label="Export profile">
          <h3>Export profile</h3>
          <label className="report-choice"><input type="radio" name="report-profile" checked={profile === "customer"} onChange={() => setProfile("customer")} />
            <span>Customer <small>Documents only; pricing only when the costing workbook is selected</small></span></label>
          <label className="report-choice"><input type="radio" name="report-profile" checked={profile === "internal"} onChange={() => setProfile("internal")} />
            <span>Internal <small>Adds engineering data with run IDs, model versions, assumptions and warnings</small></span></label>
          {profile === "customer" && <label className="report-choice"><input type="checkbox" checked={engineeringData} onChange={(e) => setEngineeringData(e.target.checked)} />
            <span>Include coverage statistics data (JSON / CSV) <small>No run IDs or internal notes</small></span></label>}
          {selected.includes("model3d") && <label className="report-choice"><input type="checkbox" checked={viewerCompanion} onChange={(e) => setViewerCompanion(e.target.checked)} />
            <span>Keep the 3D model as a companion file <small>For large models: the viewer opens Building_Model.glb from a file picker</small></span></label>}
          {selected.includes("model3d") && <label className="report-choice"><input type="checkbox" checked={viewerEngineering} onChange={(e) => setViewerEngineering(e.target.checked)} />
            <span>Include equipment models and carrier power in the 3D files</span></label>}
        </section>
        {selected.length > 0 && <section className="report-readiness" aria-label="Export check">
          <h3>Export check</h3>
          <ul>
            {readiness.items.map((item) => (
              <li key={item.document} data-status={item.status}>
                <strong>{item.label}</strong>: {{ ready: "ready", partial: "only some carriers available", missing: "prediction missing",
                  stale: "prediction out of date", unsupported: "metric not supported", unavailable: "unavailable" }[item.status]}
                {item.reasons.length > 0 && <small> {item.reasons.join(" ")}</small>}
              </li>
            ))}
          </ul>
          {!fullyReady && readiness.anyAvailable && (
            <label className="report-choice">
              <input type="checkbox" checked={allowPartial} onChange={(e) => setAllowPartial(e.target.checked)} />
              <span>Export the available documents only <small>Missing, stale or unsupported results are left out and listed in the export.</small></span>
            </label>
          )}
        </section>}
      </fieldset>
      {activeReport && (() => {
        const label = options.find(([id]) => id === activeReport)?.[1] || activeReport;
        const reportNeedsCarrier = coverageKeys.has(activeReport) || ["link", "cableSchedule", "model3d"].includes(activeReport);
        return <div className="report-settings-backdrop" role="presentation">
          <section className="report-settings-popup" role="dialog" aria-modal="true" aria-labelledby="report-settings-title">
            <header>
              <div><h3 id="report-settings-title">{label} settings</h3><p>Choose the content for this report.</p></div>
              <button type="button" onClick={() => setActiveReport(null)} aria-label="Close report settings">&times;</button>
            </header>
            <div className="report-settings-content">
              <section className="report-carriers" aria-label="Report floors">
                <h4>Floors <small>(none selected means all floors)</small></h4>
                <button type="button" onClick={() => setFloorIds([])}>All floors</button>
                <button type="button" onClick={() => setFloorIds(plan.floors.map((floor) => floor.id))}>Select all listed</button>
                {plan.floors.map((floor) => <label key={floor.id} className="report-choice">
                  <input type="checkbox" checked={floorIds.includes(floor.id)} onChange={() => toggle(setFloorIds, floor.id)} />
                  <span>{floor.name}</span>
                </label>)}
              </section>
              {coverageKeys.has(activeReport) && <section className="report-carriers" aria-label="Prediction metrics">
                <h4>Prediction metrics</h4>
                {[["rsrp", "RSRP (equal-spread estimate; NR is not SS-RSRP)", "dBm"], ["sinr", "SINR", "dB"]].map(([id, metricLabel, unit]) => (
                  <label key={id} className="report-choice"><input type="checkbox" checked={metrics.includes(id)} onChange={() => toggle(setMetrics, id)} />
                    <span>{metricLabel}<small>{unit}; checked against each saved carrier map</small></span></label>
                ))}
              </section>}
              {reportNeedsCarrier && <section className="report-carriers" aria-label="Carriers">
                <h4>Carriers</h4>
                {available.map(({ carrier, status: state }) => <label key={carrier.id} className="report-choice">
                  <input type="checkbox" checked={carrierIds.includes(carrier.id)} onChange={() => toggle(setCarrierIds, carrier.id)} />
                  <span>{carrierHeading(carrier)}<small>{state}</small></span>
                </label>)}
                {!available.length && <p>Add a cellular carrier in Network &amp; RF.</p>}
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
                <small>Add survey photos under “Report settings, survey and rates”.</small>
              </section>}
              {activeReport === "costing" && <section className="report-carriers"><h4>Pricing</h4>
                {field("currency", "Rate card currency")}{textArea("rates", "Rates (part or service ID, amount per line)", { rows: 3 })}
              </section>}
              {activeReport === "model3d" && <section className="report-carriers"><h4>3D model options</h4>
                <label className="report-choice"><input type="checkbox" checked={viewerCompanion} onChange={(e) => setViewerCompanion(e.target.checked)} />
                  <span>Keep the 3D model as a companion file</span></label>
                <label className="report-choice"><input type="checkbox" checked={viewerEngineering} onChange={(e) => setViewerEngineering(e.target.checked)} />
                  <span>Include equipment models and carrier power</span></label>
              </section>}
            </div>
            <footer><button type="button" className="report-download" onClick={() => setActiveReport(null)}>Apply settings</button></footer>
          </section>
        </div>;
      })()}
      {error && <p className="report-error" role="alert">{error}</p>}
      <footer>
        <span role="status">{status || (selected.length > 1 || bundle || (selected.includes("coverage") && selectedCarriers.length > 1)
          ? "One ZIP download" : "One file download")}</span>
        <button type="button" className="report-download" onClick={download} disabled={!readyToExport || Boolean(status)}>Export</button>
      </footer>
    </dialog>
  );
}
