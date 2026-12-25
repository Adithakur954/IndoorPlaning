// Project settings: the project properties (units, carpet area, building
// rotation, static rooms, names shown, materials) and, in a cellular project,
// how the KPI legend and map show the prediction.
import React from "react";
import { Activity, Layers3, Settings2, SlidersHorizontal, X } from "lucide-react";
import Field from "../ui/Field.jsx";
import InfoPopover from "../ui/InfoPopover.jsx";
import { PropertyOptions } from "../planner/PropertyMenu.jsx";
import MaterialsEditor from "../planner/MaterialsEditor.jsx";
import LegendThresholdSettings from "./LegendThresholdSettings.jsx";
import NetworkLogSettings from "./NetworkLogSettings.jsx";
import { getModelDevice, setModelDevice } from "../../services/floorplan.js";
import { MEASUREMENT_UNITS, areaUnitFor, squareMetresToUnit } from "../../utils/measurementUnits.jsx";

const KPI_STYLES = [
  {
    id: "smooth",
    label: "Bar",
    note: "Colours blend smoothly between the edges; the legend is a colour bar with the share of the floor above each value.",
  },
  {
    id: "bands",
    label: "Ranges",
    note: "One flat colour per range; the legend lists each range with its share of the floor.",
  },
];

function SettingsDialog({ title, onClose, children, wide = false }) {
  const ref = React.useRef(null);
  React.useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className={`settings-dialog ${wide ? "wide" : ""}`}
      aria-label={title}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <header className="settings-dialog-head">
        <h2>{title}</h2>
        <button type="button" className="secondary settings-dialog-close" aria-label="Close" title="Close" onClick={onClose}>
          <X size={17} aria-hidden="true" />
        </button>
      </header>
      {children}
    </dialog>
  );
}

// The device the floor-plan model runs on is saved and reused for every import.
export function ModelDeviceSettings({ initial = null }) {
  const [info, setInfo] = React.useState(initial);
  const [busy, setBusy] = React.useState("");
  const [error, setError] = React.useState("");
  React.useEffect(() => {
    if (initial) return;
    getModelDevice().then(setInfo).catch((e) => setError(e.message));
  }, [initial]);
  const choose = async (device) => {
    setBusy(device);
    setError("");
    try {
      setInfo(await setModelDevice(device));
    } catch (e) {
      setError(e.message);
      getModelDevice().then(setInfo).catch(() => {});
    } finally {
      setBusy("");
    }
  };
  const current = info?.chosenBy === "user" ? info.device : "auto";
  const gpuName = info?.name || "The graphics card";
  const noGpu = Array.isArray(info?.available) && !info.available.some((p) => /CUDA|Dml/.test(p));
  return (
    <div className="settings-control" data-model-device-settings={current || "unknown"}>
      <label className="field settings-inline-control run-system-control">
        <span>Run system</span>
        <select
          aria-label="Run system"
          data-detect-device
          value={current}
          disabled={!info || !!busy}
          onChange={(event) => choose(event.target.value === "auto" ? "detect" : event.target.value)}
        >
          <option value="auto">{busy === "detect" ? "Detecting…" : "Auto"}</option>
          <option value="gpu" disabled={noGpu}>GPU</option>
          <option value="cpu">CPU</option>
          <option value="detect">Detect</option>
        </select>
      </label>
      <small className="settings-control-note">
        {!info ? "Reading saved choice…" : error || (current === "gpu" ? `${gpuName} runs the floor-plan model.` : current === "cpu" ? "The floor-plan model runs on the CPU." : "Choose a device automatically for floor-plan imports.")}
      </small>
      {error && <span className="error" role="alert">{error}</span>}
    </div>
  );
}

export default function SettingsPanel({
  plan,
  mutate,
  workspace,
  cellular,
  carpetArea,
  isCustomCarpetArea,
  isStatic,
  onStaticChange,
  showRoomNames,
  onShowRoomNamesChange,
  showFurnitureNames,
  onShowFurnitureNamesChange,
  showWifiNames,
  onShowWifiNamesChange,
  onCarpetAreaChange,
  onCarpetAreaReset,
  carpetFit,
  boundaryAreaM2,
  carpetLengthM,
  carpetWidthM,
  onCarpetSize,
  onCarpetFitBoundary,
  rotateWholeBuilding,
  metric,
  setMetric,
  kpiOptions = [],
  metricRanges = [],
  ribbon = false,
  ...logProps
}) {
  const [dialog, setDialog] = React.useState("");
  const unit = plan.property?.unit || "m";
  const currentStyle = workspace === "wifi" ? plan.wifiDisplay?.mapStyle || "bands" : cellular?.mapStyle || "bands";
  const styleChange = (style) => workspace === "wifi"
    ? mutate((p) => ({ ...p, wifiDisplay: { ...p.wifiDisplay, mapStyle: style } }))
    : cellular?.setMapStyle(style);

  return (
    <div className={`settings-page${ribbon ? " settings-ribbon" : ""}`}>
      <div className="settings-controls-grid">
        <section className="panel settings-control-card">
          <label className="field settings-inline-control">
            <span>Building units</span>
            <select
              value={unit}
              onChange={(event) => mutate((p) => ({ ...p, property: { ...p.property, unit: event.target.value } }))}
            >
              {MEASUREMENT_UNITS.map((option) => <option key={option} value={option}>{option === "m" ? "M" : "ft"}</option>)}
            </select>
          </label>
          <small>Used for dimensions throughout this project.</small>
        </section>

        <section className="panel settings-control-card">
          <div>
            <h2>Carpet area</h2>
            <p className="settings-value">
              {Number.isFinite(carpetArea) ? `${squareMetresToUnit(carpetArea, unit).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${areaUnitFor(unit)}²` : "Set carpet area"}
            </p>
          </div>
          <button className="settings-action" type="button" onClick={() => setDialog("carpet")}>
            <SlidersHorizontal size={14} aria-hidden="true" />
            <span>Configure</span>
          </button>
        </section>

        <section className="panel settings-control-card">
          <ModelDeviceSettings />
        </section>

        <section className="panel settings-control-card">
          <div>
            <h2 className="flex items-center gap-1">Materials<InfoPopover title="Materials" description="Set wall material and thickness values. These affect predicted signal loss through building walls." /></h2>
          </div>
          <button className="settings-action" type="button" onClick={() => setDialog("materials")}>
            <Layers3 size={14} aria-hidden="true" />
            <span>Edit</span>
          </button>
        </section>

        {(workspace === "wifi" || (workspace === "cellular" && cellular)) && (
          <section className="panel settings-control-card">
            <div>
              <div className="settings-kpi-heading">
                <h2>KPI display</h2>
                <InfoPopover title="KPI display" description="Choose how the map displays values." />
                <button
                  type="button"
                  className="settings-icon-trigger"
                  aria-label="KPI legend settings"
                  title="KPI legend settings"
                  onClick={() => setDialog("legend")}
                >
                  <Settings2 size={15} aria-hidden="true" />
                </button>
              </div>
            </div>
            <div className="settings-toggle" role="group" aria-label="KPI display">
              {KPI_STYLES.map((style) => (
                <button
                  key={style.id}
                  type="button"
                  className={currentStyle === style.id ? "active" : ""}
                  aria-pressed={currentStyle === style.id}
                  onClick={() => styleChange(style.id)}
                >
                  {style.label}
                </button>
              ))}
            </div>
          </section>
        )}

        <section className="panel settings-control-card" data-network-logs-card>
          <div>
            <h2 className="flex items-center gap-1">Network logs<InfoPopover title="Network logs" description="Show measured logs on the plan, aggregate them to a grid, load sessions and manage each floor's logs. Import a log file from Home › Import." /></h2>
            <p className="settings-value">{(plan.logs || []).length} sample{(plan.logs || []).length === 1 ? "" : "s"}</p>
          </div>
          <button className="settings-action" type="button" onClick={() => setDialog("logs")}>
            <Activity size={14} aria-hidden="true" />
            <span>Configure</span>
          </button>
        </section>

        <section className="panel settings-control-card settings-display-card">
          <h2>Plan display</h2>
          <PropertyOptions
            variant="display"
            unit={unit}
            isStatic={isStatic}
            onStaticChange={onStaticChange}
            showRoomNames={showRoomNames}
            onShowRoomNamesChange={onShowRoomNamesChange}
            showFurnitureNames={showFurnitureNames}
            onShowFurnitureNamesChange={onShowFurnitureNamesChange}
            showWifiNames={showWifiNames}
            onShowWifiNamesChange={onShowWifiNamesChange}
            workspace={workspace}
          />
        </section>
      </div>

      {dialog === "carpet" && (
        <SettingsDialog title="Carpet area" onClose={() => setDialog("")}>
          <InfoPopover title="Carpet area" description="Enter the carpet dimensions, fit to the external boundary, or rotate the building." />
          <PropertyOptions
            variant="carpet"
            unit={unit}
            carpetArea={carpetArea}
            isCustom={isCustomCarpetArea}
            fit={carpetFit}
            boundaryAreaM2={boundaryAreaM2}
            lengthM={carpetLengthM}
            widthM={carpetWidthM}
            onChange={onCarpetAreaChange}
            onReset={onCarpetAreaReset}
            onSize={onCarpetSize}
            onFitBoundary={onCarpetFitBoundary}
            onRotateBuilding={rotateWholeBuilding}
          />
          <div className="dialog-actions"><button type="button" onClick={() => setDialog("")}>Done</button></div>
        </SettingsDialog>
      )}

      {dialog === "materials" && (
        <SettingsDialog title="Materials" wide onClose={() => setDialog("")}>
          <MaterialsEditor plan={plan} mutate={mutate} workspace={workspace} />
          <div className="dialog-actions"><button type="button" onClick={() => setDialog("")}>Done</button></div>
        </SettingsDialog>
      )}

      {dialog === "logs" && (
        <SettingsDialog title="Network logs" wide onClose={() => setDialog("")}>
          <NetworkLogSettings plan={plan} mutate={mutate} metric={metric} kpiOptions={kpiOptions} {...logProps} />
          <div className="dialog-actions"><button type="button" onClick={() => setDialog("")}>Done</button></div>
        </SettingsDialog>
      )}

      {dialog === "legend" && (
        <SettingsDialog title="KPI legend settings" onClose={() => setDialog("")}>
          <Field
            label="KPI"
            value={metric}
            options={kpiOptions.map((option) => option.key)}
            onChange={setMetric}
          />
          <h3 className="settings-dialog-subheading">Threshold bands</h3>
          <LegendThresholdSettings
            workspace={workspace}
            plan={plan}
            mutate={mutate}
            metric={metric}
            metricRanges={metricRanges}
          />
          <div className="dialog-actions"><button type="button" onClick={() => setDialog("")}>Done</button></div>
        </SettingsDialog>
      )}
    </div>
  );
}
