import React, { useEffect, useRef, useState } from "react";
import { Box, Cable, ChartNoAxesCombined, ClipboardList, FileText, Sheet } from "lucide-react";
import "./CellularReports.css";

export const WIFI_REPORT_PRESET = ["boq", "cabling", "prediction", "3d", "word", "statistics"];

const REPORTS = [
  ["boq", "Bill of quantities", "XLSX", ClipboardList],
  ["cabling", "Cabling plan", "PDF", Cable],
  ["prediction", "Prediction maps by frequency and metric", "PDF", ChartNoAxesCombined],
  ["3d", "3D model and offline viewer", "GLB + HTML", Box],
  ["word", "Wi-Fi engineering report", "DOCX", FileText],
  ["comparison", "2.4 vs 5 GHz comparison", "DOCX", FileText],
  ["statistics", "Coverage statistics", "CSV + JSON", Sheet],
];

export default function WifiReports({
  plan, selected, setSelected, hasPrediction, hasAps, hasOptimisedDesign,
  hasOptimisedComparison, onClose, onOpenCabling, onExport,
  // bands that can be exported ("2.4", "5"), and those with an optimiser result
  wifiBands = [], optimisedBands = [],
}) {
  const dialog = useRef(null);
  const inProgress = useRef(false);
  const [includeWifiRoutes, setIncludeWifiRoutes] = useState(true);
  const [bundle, setBundle] = useState(false);
  const [preferOptimisedWord, setPreferOptimisedWord] = useState(false);
  const [preferOptimisedComparison, setPreferOptimisedComparison] = useState(false);
  // the bands in the prediction maps, the 3D model and the statistics: all, or one
  const [bandChoice, setBandChoice] = useState("all");
  const [withOptimised, setWithOptimised] = useState(true);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [preflight, setPreflight] = useState(null);
  const includes = (id) => selected.includes(id);
  const needsCabling = includes("boq") || includes("cabling") || (includes("3d") && includeWifiRoutes);
  const hasRack = Boolean(plan.cabling?.racks?.length);
  const checking = needsCabling && hasRack && preflight?.plan !== plan;
  const cablingWarning = !needsCabling ? "" : !hasRack
    ? "No Wi-Fi rack is placed. Open Cabling and add a rack or apply a suggested rack."
    : preflight?.plan === plan ? preflight.error : "";
  const optimisedWord = hasOptimisedDesign && (preferOptimisedWord || !hasPrediction);
  const optimisedComparison = hasOptimisedComparison && (preferOptimisedComparison || !hasAps);
  const needsPrediction = includes("prediction") || includes("statistics") || (includes("word") && !optimisedWord);
  const predictionWarning = needsPrediction && !hasPrediction;
  const comparisonWarning = includes("comparison") && !hasAps && !hasOptimisedComparison;
  const packageRequired = selected.length > 1 || includes("3d") || includes("prediction") || includes("statistics");
  const outputFormat = bundle || packageRequired ? "ZIP" : REPORTS.find(([id]) => includes(id))?.[2];
  const busy = Boolean(status);
  const bandsWanted = includes("3d") || includes("prediction") || includes("statistics");
  const exportBands = bandChoice === "all" ? wifiBands : [bandChoice];
  const optimisedOffered = exportBands.filter((b) => optimisedBands.includes(b));
  const ready = selected.length > 0 && !checking && !cablingWarning && !predictionWarning && !comparisonWarning;

  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    if (!needsCabling || !hasRack) return undefined;
    let active = true;
    import("../../infra/export/wifiPackage.js")
      .then(({ prepareWifiCablingExport }) => prepareWifiCablingExport(plan))
      .then(() => { if (active) setPreflight({ plan, error: "" }); })
      .catch((err) => { if (active) setPreflight({ plan, error: err.message }); });
    return () => { active = false; };
  }, [needsCabling, hasRack, plan]);

  // The settings of a deliverable open directly under its row while it is ticked. The band choice serves the
  // prediction maps, the 3D model and the statistics together: it is shown once, under the first of them.
  const BAND_REPORTS = ["prediction", "3d", "statistics"];
  const bandHome = BAND_REPORTS.find((id) => includes(id));
  const BAND_NAMES = { prediction: "prediction maps", "3d": "3D model", statistics: "coverage statistics" };
  const bandUsers = BAND_REPORTS.filter((id) => includes(id) && id !== bandHome).map((id) => BAND_NAMES[id]);
  const bandOptions = () => hasAps && wifiBands.length > 0 && (
    <>
      <label className="report-suboption-field">
        <span>Bands</span>
        <select value={bandChoice} onChange={(e) => setBandChoice(e.target.value)} aria-label="Frequency bands to export">
          <option value="all">All bands ({wifiBands.map((b) => b + " GHz").join(" + ")})</option>
          {wifiBands.map((b) => <option key={b} value={b}>{b} GHz only</option>)}
        </select>
      </label>
      <small className="report-suboption-hint">
        A band uses its saved prediction while it still fits the plan; otherwise it is predicted for the export.
        {bandUsers.length > 0 && ` Also used for the ${bandUsers.join(" and ")}.`}
      </small>
      {optimisedOffered.length > 0 && <label className="report-choice">
        <input type="checkbox" checked={withOptimised} onChange={(e) => setWithOptimised(e.target.checked)} />
        Add the optimised design of the same band ({optimisedOffered.map((b) => b + " GHz").join(", ")})
        {includes("3d") ? ", side by side in the 3D viewer" : ""}
      </label>}
    </>
  );
  const optionsOf = (id) => {
    const parts = [];
    const bands = id === bandHome && bandOptions();
    if (bands) parts.push(<React.Fragment key="bands">{bands}</React.Fragment>);
    if (id === "3d") {
      parts.push(<label key="routes" className="report-choice">
        <input type="checkbox" checked={includeWifiRoutes} onChange={(e) => setIncludeWifiRoutes(e.target.checked)} />
        Include Ethernet routes in the 3D model
      </label>);
      if (!hasPrediction && !hasAps) parts.push(<small key="none" className="report-suboption-hint">The 3D model will have no prediction heatmaps until a Wi-Fi prediction is saved.</small>);
    }
    if (id === "word" && hasPrediction && hasOptimisedDesign) parts.push(<label key="ow" className="report-choice">
      <input type="checkbox" checked={preferOptimisedWord} onChange={(e) => setPreferOptimisedWord(e.target.checked)} />
      Use the optimised layout for the Word report
    </label>);
    if (id === "comparison" && hasAps && hasOptimisedComparison) parts.push(<label key="oc" className="report-choice">
      <input type="checkbox" checked={preferOptimisedComparison} onChange={(e) => setPreferOptimisedComparison(e.target.checked)} />
      Compare the optimised layouts
    </label>);
    return parts.length ? parts : null;
  };
  const toggle = (id) => {
    setError("");
    setSelected((items) => items.includes(id) ? items.filter((item) => item !== id) : [...items, id]);
  };
  const generate = async () => {
    if (!ready || inProgress.current) return;
    inProgress.current = true;
    setStatus("Preparing export");
    setError("");
    try {
      await onExport({
        selected, includeWifiRoutes, bundle, optimisedWord, optimisedComparison, progress: setStatus,
        bands: bandsWanted && hasAps ? exportBands : null,
        optimisedBands: bandsWanted && withOptimised ? optimisedOffered : [],
      });
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      inProgress.current = false;
      setStatus("");
    }
  };

  return (
    <dialog ref={dialog} className="cellular-reports wifi-reports" aria-labelledby="wifi-report-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
      <header>
        <h2 id="wifi-report-title">Export Wi-Fi reports</h2>
        <button type="button" disabled={busy} onClick={onClose} aria-label="Close Wi-Fi export">&times;</button>
      </header>
      <fieldset disabled={busy}>
        <div className="report-presets">
          <button type="button" onClick={() => { setSelected(WIFI_REPORT_PRESET); setError(""); }}>Client report pack</button>
          <button type="button" onClick={() => { setSelected([]); setError(""); }}>Clear selection</button>
        </div>
        <section className="report-group" aria-label="Wi-Fi deliverables">
          {REPORTS.map(([id, label, format, Icon]) => {
            const options = includes(id) ? optionsOf(id) : null;
            return (
              <React.Fragment key={id}>
                <div className="report-option-row">
                  <input id={"wifi-report-" + id} type="checkbox" checked={includes(id)} onChange={() => toggle(id)}
                    aria-expanded={options ? true : undefined} />
                  <label htmlFor={"wifi-report-" + id} className="report-option-label">
                    <Icon aria-hidden="true" size={16} />
                    <strong>{label}</strong>
                    <span className="report-format">{format}</span>
                  </label>
                </div>
                {options && <div className="report-suboptions" aria-label={label + " options"}>{options}</div>}
              </React.Fragment>
            );
          })}
        </section>
        {!packageRequired && selected.length > 0 && <label className="report-choice report-zip">
          <input type="checkbox" checked={bundle} onChange={(e) => setBundle(e.target.checked)} />
          Package in a ZIP
        </label>}
        {cablingWarning && <div className="report-critical-errors" role="alert">
          <p>{cablingWarning}</p>
          <button type="button" onClick={onOpenCabling}>Open Cabling</button>
        </div>}
        {predictionWarning && <div className="report-critical-errors" role="alert">Run and save a Wi-Fi prediction to export the selected prediction reports.</div>}
        {comparisonWarning && <div className="report-critical-errors" role="alert">Place Wi-Fi access points or run the optimiser for both bands to export the comparison.</div>}
        {error && <p className="report-error" role="alert">{error}</p>}
      </fieldset>
      <footer>
        <span className="report-footer-summary" role="status">{status || (checking ? "Checking Wi-Fi cable routes…" : selected.length + " selected")}</span>
        {outputFormat && <span className="report-footer-format">Output <strong>{outputFormat}</strong></span>}
        <div className="report-footer-actions">
          <button type="button" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className="report-download" disabled={!ready || busy} onClick={generate}>Export</button>
        </div>
      </footer>
    </dialog>
  );
}
