import React, { useState } from "react";
import FloorPicker from "./FloorPicker.jsx";
import Field from "../ui/Field.jsx";
import { QUALITY_PROFILES, matchProfile, profileSettings, runSizeEstimate } from "../../infra/prediction/profiles.js";
import { areaConfig, describeAreas, regionMode } from "../../infra/prediction/areas.js";
import { metricsFor } from "../../infra/prediction/metrics.js";
import { workerFor } from "../../infra/prediction/capabilities.js";

const MODE_KEY = "prediction-workspace-mode";
const readMode = () => {
  try {
    return localStorage.getItem(MODE_KEY) === "advanced" ? "advanced" : "basic";
  } catch {
    return "basic";
  }
};

// The prediction workspace shared by the Wi-Fi and cellular panels: quality
// profile, prediction areas, receivers, metrics (with what the connected
// worker computes) and the preflight report. Equipment, carriers and DAS are
// edited where they already are; this only prepares and checks the run.
export default function PredictionWorkspace({
  plan,
  mutate,
  technology, // "wifi" | "lte" | "nr"
  settings,
  onSettings, // (patch) => void
  caps,
  report,
  floorId,
  setTool,
  receiverHeightKey = null, // the settings key of the receiver height, when the panel has one
}) {
  const [mode, setModeState] = useState(readMode);
  const setMode = (m) => {
    setModeState(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* per-viewer convenience only */
    }
  };
  const advanced = mode === "advanced";
  const adaptiveWifi = technology === "wifi";
  const profile = adaptiveWifi
    ? QUALITY_PROFILES.find((item) => item.resolutionM === settings.resolutionM && item.maxDepth === settings.maxDepth)?.id || "custom"
    : matchProfile(settings);
  const [clampNotes, setClampNotes] = useState([]);
  const area = areaConfig(plan);
  const setArea = (patch) => mutate((p) => ({ ...p, rf: { ...(p.rf || {}), predictionArea: { ...areaConfig(p), ...patch } } }));
  const worker = workerFor(caps, technology);
  const metrics = adaptiveWifi ? [] : metricsFor(technology, caps);
  const est = report?.estimate
    ? runSizeEstimate({ cells: report.estimate.cells, transmitters: report.estimate.transmitters, samplesPerTx: adaptiveWifi ? 0 : Number(settings.samplesPerTx), maxDepth: Number(settings.maxDepth) })
    : null;
  const floorRooms = (plan.rooms || []).filter((r) => r.floorId === floorId);
  const toggle = (list, id) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const counts = { error: 0, warning: 0, info: 0 };
  for (const f of report?.findings || []) counts[f.severity]++;
  const showChecks = report && (!adaptiveWifi || counts.error > 0 || counts.warning > 0);

  return (
    <div className="prediction-workspace">
      <div className="segmented" role="group" aria-label="Settings detail">
        {["basic", "advanced"].map((m) => (
          <button key={m} type="button" className={mode === m ? "active" : ""} aria-pressed={mode === m} onClick={() => setMode(m)}>
            {m === "basic" ? "Basic" : "Advanced"}
          </button>
        ))}
      </div>

      <details className="inspector-section" open>
        <summary>Quality</summary>
        <div className="inspector-fields">
          <Field
            label="Profile"
            value={profile}
            options={[...QUALITY_PROFILES.map((p) => p.id), "custom"]}
            optionLabels={{ ...Object.fromEntries(QUALITY_PROFILES.map((p) => [p.id, `${p.name} (${p.resolutionM} m, depth ${p.maxDepth}${adaptiveWifi ? "" : ", " + (p.samplesPerTx / 1e6).toLocaleString("en") + " M rays"})`])), custom: "Custom" }}
            onChange={(id) => {
              if (id === "custom") return;
              const { patch, clamped } = profileSettings(id, caps);
              setClampNotes(adaptiveWifi ? clamped.filter((note) => !note.startsWith("Samples")) : clamped);
              if (adaptiveWifi) {
                onSettings({ resolutionM: patch.resolutionM, maxDepth: patch.maxDepth });
              } else onSettings(patch);
            }}
          />
        </div>
        <small className="hint">Profiles are starting points for the solver, not validated accuracy levels.</small>
        {clampNotes.map((n) => (
          <small key={n} className="hint warn">{n}</small>
        ))}
        {est && (
          <small className="hint">
            {est.cells.toLocaleString("en")} receiver cells ? {est.transmitters} transmitter(s) ? {adaptiveWifi
              ? "adaptive ray sampling" : (est.raySamples / 1e6).toLocaleString("en") + " M rays"} ? about{" "}
            {est.gridMemoryMb.toLocaleString("en")} MB of per-transmitter grids
          </small>
        )}
      </details>

      <details className="inspector-section" open={advanced}>
        <summary>Prediction area · {describeAreas(plan, area, floorId)}</summary>
        <FloorPicker label="Floors" floors={plan.floors || []} startWith={floorId}
          value={area.scope === "all" ? null : area.scope === "current" ? [floorId] : area.floorIds}
          onChange={(next) => setArea(next ? { scope: "selected", floorIds: next } : { scope: "all" })} />
        {adaptiveWifi && area.scope !== "all" && (
          <>
            <label className="check">
              <input type="checkbox" checked={area.includeOtherFloorAps !== false}
                onChange={(e) => setArea({ includeOtherFloorAps: e.target.checked })} />
              Include APs on other floors
            </label>
            <small className="hint">
              {area.includeOtherFloorAps !== false
                ? "On: the APs of every floor are simulated, as in the building (signal from the floor above or below comes through the slab). The AP optimiser uses the same choice."
                : "Off: only the APs on the chosen floors are simulated, to check those floors' own design. The AP optimiser uses the same choice."}
            </small>
          </>
        )}
        {advanced && floorRooms.length > 0 && (
          <details>
            <summary>Rooms on this floor (only ticked rooms are predicted; none ticked = the whole floor)</summary>
            {floorRooms.map((r) => (
              <div key={r.id} className="room-area-row">
                <label className="check">
                  <input type="checkbox" checked={area.rooms.includes(r.id)} onChange={() => setArea({ rooms: toggle(area.rooms, r.id) })} /> {r.name || r.id}
                </label>
                <label className="check">
                  <input type="checkbox" checked={area.excludeRoomIds.includes(r.id) || r.receiverGrid === "excluded"} disabled={r.receiverGrid === "excluded"}
                    onChange={() => setArea({ excludeRoomIds: toggle(area.excludeRoomIds, r.id) })} /> exclude
                </label>
              </div>
            ))}
          </details>
        )}
        {setTool && (
          <div className="button-row">
            <button type="button" onClick={() => setTool("predarea")}>Draw a region</button>
            <button type="button" onClick={() => setTool("predexclude")}>Draw an exclusion</button>
            {(area.polygons.length > 0 || area.excludePolygons.length > 0) && (
              <button type="button" onClick={() => setArea({ polygons: [], excludePolygons: [] })}>Clear drawn regions</button>
            )}
          </div>
        )}
        <small className="hint">
          {regionMode(caps) === "masked"
            ? "The prediction worker simulates each floor's full extent; rooms and regions chosen here are applied when the results are read (statistics and display), not in the simulation."
            : "The worker simulates only the chosen areas."}
        </small>
      </details>

      <details className="inspector-section" open={advanced}>
        <summary>Receivers</summary>
        <div className="inspector-fields">
          <Field label="Receiver height (m)" type="number" min={0} value={receiverHeightKey ? settings[receiverHeightKey] : settings.receiverHeightM ?? 1.5}
            onChange={(v) => receiverHeightKey && onSettings({ [receiverHeightKey]: Number(v) })} />
          <Field label="Grid step (m)" type="number" min={0.1} value={settings.resolutionM} onChange={(v) => onSettings({ resolutionM: Number(v) })} />
        </div>
        {!receiverHeightKey && <small className="hint">The Wi-Fi run uses the receiver plane height of the scene export (1.5 m above each floor).</small>}
        <small className="hint">
          {worker?.volumetric ? "Run 3D prediction to calculate coverage from floor to ceiling. These receiver settings still define the 2D map."
            : worker?.multipleReceiverHeights ? "Several receiver heights are supported." : "Several receiver heights, vertical sections and volumetric grids are not supported by the connected worker."}
        </small>
      </details>

      {advanced && (
        <details className="inspector-section">
          <summary>Solver</summary>
          <div className="inspector-fields">
            <Field label="Ray depth" type="number" min={0} value={settings.maxDepth} onChange={(v) => onSettings({ maxDepth: Number(v) })} />
            {!adaptiveWifi && (
              <Field label="Rays per transmitter" type="number" min={10000} value={settings.samplesPerTx} onChange={(v) => onSettings({ samplesPerTx: Number(v) })} />
            )}
          </div>
          <label className="check">
            <input type="checkbox" checked={Boolean(settings.diffraction)} disabled={!worker?.propagation?.diffraction} onChange={(e) => onSettings({ diffraction: e.target.checked })} /> Diffraction
          </label>
          {"refraction" in settings && (
            <label className="check">
              <input type="checkbox" checked={settings.refraction !== false} onChange={(e) => onSettings({ refraction: e.target.checked })} /> Transmission through walls (refraction)
            </label>
          )}
          <label className="check" title="Not supported by the connected worker">
            <input type="checkbox" checked={false} disabled /> Diffuse reflection (not supported by the connected worker)
          </label>
        </details>
      )}

      {!adaptiveWifi && (
        <details className="inspector-section" open={advanced}>
          <summary>Metrics</summary>
          <ul className="metric-list">
            {metrics
              .filter((m) => advanced || m.available)
              .map((m) => (
                <li key={m.id} className={m.available ? "" : "unavailable"} title={m.reason || m.id}>
                  {m.available ? "✓" : "—"} {m.name} <small>({m.unit})</small>
                  {!m.available && advanced && <small className="hint"> {m.reason}</small>}
                </li>
              ))}
          </ul>
          <small className="hint">
            Worker: {worker?.name || "none"} · capabilities {caps?.source === "service" ? "reported by the service" : "built-in (service not reporting)"}
            {caps?.compute?.known ? ` · GPU ${caps.compute.gpu ? "available" : "not available"}` : ""}
          </small>
        </details>
      )}

      {showChecks && (
        <details className="inspector-section preflight" open={counts.error > 0 || advanced}>
          <summary>
            Checks: {counts.error} error(s), {counts.warning} warning(s)
          </summary>
          <ul className="preflight-list">
            {report.findings
              .filter((f) => (!adaptiveWifi && advanced) || f.severity !== "info")
              .map((f, i) => (
                <li key={`${f.code}-${i}`} className={`preflight-${f.severity}`}>
                  <strong>{f.severity === "error" ? "Error" : f.severity === "warning" ? "Warning" : "Info"}:</strong> {f.message}
                </li>
              ))}
          </ul>
          {report.blocking && <p className="error">Fix the errors above to run the prediction.</p>}
        </details>
      )}
    </div>
  );
}
