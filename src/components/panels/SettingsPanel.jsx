// Project settings: the project properties (units, carpet area, building
// rotation, static rooms, names shown, materials) and, in a cellular project,
// how the KPI legend and map show the prediction.
import React from "react";
import { PropertyOptions } from "../planner/PropertyMenu.jsx";
import MaterialsEditor from "../planner/MaterialsEditor.jsx";
import { getModelDevice, setModelDevice } from "../../services/floorplan.js";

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

// The device the floor-plan model (image -> walls, rooms, openings) runs on. Chosen once at install
// (or at the first start) and saved; every import uses it directly. Changing it here rewrites that choice.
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
  const current = info?.device || "";
  const gpuName = info?.name || "The graphics card";
  // the providers this onnxruntime build has (saved by the detection): no GPU one means the GPU cannot be chosen
  const noGpu = Array.isArray(info?.available) && !info.available.some((p) => /CUDA|Dml/.test(p));
  const choices = [
    {
      id: "gpu",
      label: "GPU",
      note: noGpu
        ? "No GPU that can run the model was found on this computer."
        : `${gpuName}${info?.runSeconds512 && current === "gpu" ? ` · test run ${Math.round(info.runSeconds512 * 1000)} ms` : ""}. Several times faster.`,
      disabled: noGpu,
    },
    { id: "cpu", label: "CPU", note: "Works on every computer; slower on large drawings." },
  ];
  return (
    <section className="panel" data-model-device-settings={current || "unknown"}>
      <h2>Floor-plan model device</h2>
      <p className="muted">
        The model that reads walls, rooms, doors and windows from a drawing runs on the device chosen here. It
        was chosen when the app was installed and is used for every import; nothing is tried again on each run.
        {info?.chosenBy === "user" ? " You chose it here." : info ? " Chosen automatically." : ""}
      </p>
      {!info && !error && <p className="muted">Reading the saved choice…</p>}
      {info && (
        <div className="settings-choice" role="radiogroup" aria-label="Floor-plan model device">
          {choices.map((c) => (
            <label key={c.id} className={current === c.id ? "active" : ""} aria-disabled={c.disabled || undefined}>
              <input
                type="radio"
                name="model-device"
                value={c.id}
                checked={current === c.id}
                disabled={c.disabled || !!busy}
                onChange={() => choose(c.id)}
              />
              <span>
                <strong>{c.label}{busy === c.id ? " — checking…" : ""}</strong>
                <small>{c.note}</small>
              </span>
            </label>
          ))}
        </div>
      )}
      <p>
        <button type="button" className="secondary" disabled={!!busy} onClick={() => choose("detect")} data-detect-device>
          {busy === "detect" ? "Detecting…" : "Detect again"}
        </button>
      </p>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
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
}) {
  return (
    <div className="panel-grid settings-page">
      <section className="panel">
        <h2>Project properties</h2>
        <PropertyOptions
          workspace={workspace}
          unit={plan.property?.unit || "m"}
          onUnitChange={(unit) =>
            mutate((p) => ({
              ...p,
              property: { ...p.property, unit },
            }))
          }
          carpetArea={carpetArea}
          isCustom={isCustomCarpetArea}
          isStatic={isStatic}
          onStaticChange={onStaticChange}
          showRoomNames={showRoomNames}
          onShowRoomNamesChange={onShowRoomNamesChange}
          showFurnitureNames={showFurnitureNames}
          onShowFurnitureNamesChange={onShowFurnitureNamesChange}
          showWifiNames={showWifiNames}
          onShowWifiNamesChange={onShowWifiNamesChange}
          onChange={onCarpetAreaChange}
          onReset={onCarpetAreaReset}
          fit={carpetFit}
          boundaryAreaM2={boundaryAreaM2}
          lengthM={carpetLengthM}
          widthM={carpetWidthM}
          onSize={onCarpetSize}
          onFitBoundary={onCarpetFitBoundary}
          onRotateBuilding={rotateWholeBuilding}
        />
      </section>
      <section className="panel">
        <h2>Materials</h2>
          <MaterialsEditor plan={plan} mutate={mutate} workspace={workspace} />
      </section>
      <ModelDeviceSettings />
      {(workspace === "wifi" || (workspace === "cellular" && cellular)) && (
        <section className="panel">
          <h2>KPI display</h2>
          <div className="settings-choice" role="radiogroup" aria-label="KPI display">
            {KPI_STYLES.map((s) => {
              const wifi = workspace === "wifi";
              const style = wifi ? plan.wifiDisplay?.mapStyle || "bands" : cellular.mapStyle;
              return (
                <label key={s.id} className={style === s.id ? "active" : ""}>
                  <input
                    type="radio"
                    name="kpi-display"
                    value={s.id}
                    checked={style === s.id}
                    onChange={() => wifi
                      ? mutate((p) => ({ ...p, wifiDisplay: { ...p.wifiDisplay, mapStyle: s.id } }))
                      : cellular.setMapStyle(s.id)}
                  />
                  <span>
                    <strong>{s.label}</strong>
                    <small>{wifi && s.id === "bands" ? "One colour per range, with the share of samples at or above its lower threshold." : s.note}</small>
                  </span>
                </label>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
