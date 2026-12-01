import React, { useEffect, useMemo, useRef, useState } from "react";
import { carrierHeading, reportCarrierOptions, reportSettings } from "../../infra/cellular/reportData.js";
import { downloadBlob } from "../../utils/sceneExport.js";
import "./CellularReports.css";

const options = [
  ["design", "Design PDF", "Floor plans, equipment, cabling and trunking"],
  ["coverage", "Coverage PDFs", "One file per selected carrier"],
  ["comparison", "Coverage comparison PDF", "Side-by-side coverage by floor"],
  ["boq", "Bill of quantities Excel", "Supply, service and cable schedule"],
  ["link", "Link budget Excel", "Antenna power, EIRP and loss by path"],
  ["compliance", "Compliance Excel", "Coverage against the selected targets"],
  ["feasibility", "Feasibility PowerPoint", "Site details, observations and photos"],
  ["costing", "Costing Excel", "Supply and services priced from the rate card"],
];
const coverageKeys = new Set(["coverage", "comparison", "compliance"]);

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
  const [carrierIds, setCarrierIds] = useState([]);
  const [floorIds, setFloorIds] = useState([]);
  const [metrics, setMetrics] = useState(["rsrp"]);
  const [bundle, setBundle] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const available = useMemo(() => reportCarrierOptions(plan), [plan]);
  const selectedCarriers = available.filter((option) => carrierIds.includes(option.carrier.id));
  const readyCarriers = selectedCarriers.filter((option) => option.ready);
  const hasSurvey = Boolean(template.address.trim() && (template.observations.trim() || template.photos.length));
  const hasRates = Boolean(template.currency.trim() && template.rates.trim());
  const ready = {
    design: plan.floors.length > 0, boq: plan.floors.length > 0, feasibility: hasSurvey, costing: hasRates,
    link: selectedCarriers.length > 0, coverage: readyCarriers.length > 0 && readyCarriers.length === selectedCarriers.length,
    comparison: readyCarriers.length > 1 && readyCarriers.length === selectedCarriers.length,
    compliance: readyCarriers.length > 0 && readyCarriers.length === selectedCarriers.length,
  };
  const unavailable = {
    design: "Add a floor first", boq: "Add a floor first", link: "Select a carrier",
    coverage: "Select carriers with current predictions", comparison: "Select at least two carriers with current predictions",
    compliance: "Select carriers with current predictions", feasibility: "Add a site address and observations or photos",
    costing: "Add a currency and rate card",
  };
  const needsCoverage = selected.some((id) => coverageKeys.has(id));
  const readyToExport = selected.length > 0 && selected.every((item) => ready[item]) && (!needsCoverage || metrics.length > 0);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const preset = (all) => {
    setError("");
    setBundle(all);
    if (!all) { setSelected(["design"]); setCarrierIds([]); return; }
    const current = available.filter((item) => item.ready);
    setCarrierIds((current.length ? current : available).map((item) => item.carrier.id));
    setSelected([
      ...(plan.floors.length ? ["design", "boq"] : []),
      ...(available.length ? ["link"] : []),
      ...(current.length ? ["coverage", "compliance"] : []),
      ...(current.length > 1 ? ["comparison"] : []),
      ...(hasSurvey ? ["feasibility"] : []),
      ...(hasRates ? ["costing"] : []),
    ]);
  };
  const toggle = (set, id) => set((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]);
  const setField = (name, value) => setTemplate((prev) => ({ ...prev, [name]: value }));
  const needCarrier = selected.some((id) => coverageKeys.has(id) || id === "link");
  const field = (name, label, props = {}) => (
    <label>{label}<input {...props} value={template[name]} onChange={(event) => setField(name, event.target.value)} /></label>
  );
  const textArea = (name, label, props = {}) => (
    <label>{label}<textarea {...props} value={template[name]} onChange={(event) => setField(name, event.target.value)} /></label>
  );
  async function download() {
    setError("");
    setStatus("Saving the design revision…");
    try {
      const snapshot = await captureProject();
      const { exportCellularReports } = await import("../../infra/cellular/reportExport.js");
      const { blob, name } = await exportCellularReports({
        snapshot, settings: template, selection: { reports: selected, carrierIds, floorIds, metrics, bundle }, progress: setStatus,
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
        <button type="button" disabled={Boolean(status)} onClick={onClose} aria-label="Close export reports">×</button>
      </header>
      <fieldset disabled={Boolean(status)}>
        <div className="report-presets">
          <button type="button" onClick={() => preset(false)}>Design only</button>
          <button type="button" onClick={() => preset(true)}>Full report pack</button>
        </div>
        <div className="report-options">
          {options.map(([id, label, detail]) => (
            <label key={id} className="report-choice">
              <input type="checkbox" checked={selected.includes(id)} onChange={() => toggle(setSelected, id)} />
              <span><strong>{label}</strong><small>{detail}</small>{!ready[id] && <small className="report-unavailable">{unavailable[id]}</small>}</span>
            </label>
          ))}
        </div>
        <section className="report-carriers" aria-label="Report floors">
          <h3>Floors <small>(none selected means all floors)</small></h3>
          <button type="button" onClick={() => setFloorIds([])}>All floors</button>
          <button type="button" onClick={() => setFloorIds(plan.floors.map((floor) => floor.id))}>Select all listed</button>
          {plan.floors.map((floor) => <label key={floor.id} className="report-choice">
            <input type="checkbox" checked={floorIds.includes(floor.id)} onChange={() => toggle(setFloorIds, floor.id)} />
            <span>{floor.name}</span>
          </label>)}
        </section>
        {selected.some((id) => coverageKeys.has(id)) && <section className="report-carriers" aria-label="RF prediction metrics">
          <h3>Prediction metrics</h3>
          {[ ["rsrp", "RSRP / SS-RSRP", "dBm"], ["sinr", "SINR", "dB"] ].map(([id, label, unit]) => (
            <label key={id} className="report-choice">
              <input type="checkbox" checked={metrics.includes(id)} onChange={() => toggle(setMetrics, id)} />
              <span>{label} <small>{unit}; export checks that each saved carrier map contains this metric</small></span>
            </label>
          ))}
        </section>}
        {needCarrier && <section className="report-carriers" aria-label="Carriers">
          <h3>Carriers</h3>
          {available.map(({ carrier, status: state }) => (
            <label key={carrier.id} className="report-choice">
              <input type="checkbox" checked={carrierIds.includes(carrier.id)} onChange={() => toggle(setCarrierIds, carrier.id)} />
              <span>{carrierHeading(carrier)} <small>{state}</small></span>
            </label>
          ))}
          {!available.length && <p>Add a cellular carrier in Network & RF.</p>}
        </section>}
        <details className="report-inputs">
          <summary>Report settings, survey and rates</summary>
          <div className="report-fields">
            {field("company", "Company")}
            {field("designer", "Designer")}
            {field("address", "Site address")}
            {field("bufferPct", "Supply buffer (%)", { type: "number", min: 0, max: 100 })}
            {field("goalPct", "Required floor coverage (%)", { type: "number", min: 0, max: 100, step: "0.1" })}
            {field("currency", "Rate card currency")}
            {textArea("observations", "Survey observations", { rows: 3 })}
            {textArea("itemCodes", "Item codes (part ID, item code per line)", { rows: 3 })}
            {textArea("rates", "Rates (part or service ID, amount per line)", { rows: 3 })}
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
            <button type="button" onClick={() => onSaveSettings(template)}>Save report settings</button>
          </div>
        </details>
        <label className="report-choice"><input type="checkbox" checked={bundle} onChange={(e) => setBundle(e.target.checked)} /> Package in a ZIP</label>
      </fieldset>
      {error && <p className="report-error" role="alert">{error}</p>}
      <footer>
        <span role="status">{status || (selected.length > 1 || bundle || (selected.includes("coverage") && selectedCarriers.length > 1)
          ? "One ZIP download" : "One file download")}</span>
        <button type="button" className="report-download" onClick={download} disabled={!readyToExport || Boolean(status)}>Export</button>
      </footer>
    </dialog>
  );
}
