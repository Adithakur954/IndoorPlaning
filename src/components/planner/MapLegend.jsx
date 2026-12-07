import React, { useState } from "react";
import { materialColors, materialLabels } from "../../config/materialColors.js";
import { bandLabel } from "./PredictionPanel.jsx";
import { INDOOR_LOG_KPIS } from "../../utils/indoorLogKpis.js";
import { receiverLegend } from "../../infra/cellular/mapCells.js";
import { openEndedBands } from "../../utils/logOverlay.js";
import { AREA_DISPLAYS, badgeColors, bandRangeLabel, bandShares, formatBandArea } from "../../utils/thresholdBands.js";
import { useMeasurementUnit } from "../../utils/measurementUnits.jsx";
import WifiThresholdBands from "./WifiThresholdBands.jsx";

// the legend's area display (percentage / + m² / + sq ft), kept for the next session on this computer
const AREA_KEY = "wifiLegendArea";
function useAreaDisplay(projectUnit) {
  const [value, setValue] = useState(() => {
    try { return localStorage.getItem(AREA_KEY) || null; } catch { return null; }
  });
  const shown = AREA_DISPLAYS.some(([id]) => id === value) ? value : projectUnit === "ft" ? "ft" : "m";
  const set = (next) => {
    setValue(next);
    try { localStorage.setItem(AREA_KEY, next); } catch { /* private mode: this session only */ }
  };
  return [shown, set];
}

export const LEGEND_SECTIONS = [
  { id: "kpi", label: "KPI colour bands (while a prediction or logs are shown)" },
  { id: "access", label: "Access points / antennas" },
  { id: "structure", label: "Building structure" },
  { id: "measured", label: "Measured log points" },
];
export const DEFAULT_LEGEND_SECTIONS = ["kpi"];

const PROVENANCE = {
  opt: "Heatmap: Sionna RT, optimisation run (screening used coarse ray tracing, ranking only)",
  rt: "Heatmap: Sionna RT prediction",
  none: "No prediction yet. Press Run prediction.",
};

// Legend in the top corner of the editor workspace: the colour bands, where each
// layer comes from (measured, approximate or ray traced) and the building and
// AP symbols.
export default function MapLegend({
  heatmap,
  predictionMetric,
  predictionRanges,
  predictions = [],
  hasBoundary,
  overlay,
  provenance = "none",
  hasLogs = false,
  // a prediction heatmap or log points are on the map: only then do the KPI
  // colour bands mean anything, so only then is the KPI section shown
  kpiOnMap = false,
  sections = DEFAULT_LEGEND_SECTIONS,
  metric = "rsrp",
  setMetric,
  kpiOptions = INDOOR_LOG_KPIS,
  metricRanges = [],
  optimization,
  workspace = "wifi",
  // Wi-Fi prediction band switch: { current: "5" | "2.4" | "2.4+5", options: [{ band, ready }], onSwitch }
  wifiBand = null,
  // the plan and its update: the threshold editor in the legend (Wi-Fi RSSI / SNR) saves the bands to the plan
  plan = null,
  mutate = null,
}) {
  const [open, setOpen] = useState(true);
  const [editing, setEditing] = useState(false);
  const [areaDisplay, setAreaDisplay] = useAreaDisplay(useMeasurementUnit());
  const isCellular = workspace === "cellular";
  const coverageView = optimization?.view === "coverage" && provenance === "opt";
  const show = (id) =>
    sections.includes(id) && (id !== "kpi" || kpiOnMap) && (id !== "measured" || hasLogs);
  // the predicted heatmap's KPIs: RSSI (dBm) and SNR (dB) for Wi-Fi, RSRP (dBm)
  // and SINR (dB) for cellular; the others are log colours only
  const mapKpis = isCellular ? ["rsrp", "sinr"] : ["rssi", "snr"];
  const dbmKpi = mapKpis.includes(metric);
  const kpi = INDOOR_LOG_KPIS.find((k) => k.key === metric);
  const bands = React.useMemo(() => openEndedBands(dbmKpi ? predictionRanges : metricRanges), [dbmKpi, predictionRanges, metricRanges]);
  const showWifiStats = !isCellular && heatmap && dbmKpi && !coverageView && predictions.length > 0;
  const stats = React.useMemo(() => {
    if (!showWifiStats) return null;
    const measured = predictions.filter((cell) => !cell.noSignal && (metric !== "snr" || Number.isFinite(cell.snr)));
    return { ...receiverLegend(measured, predictionRanges), total: predictions.length, unresolved: predictions.length - measured.length };
  }, [showWifiStats, predictions, predictionRanges, metric]);
  // the share of the evaluated area in each band, and the area itself (cell area = grid step²)
  const shares = React.useMemo(() => {
    if (!showWifiStats) return null;
    const samples = predictions.map((cell) => ({
      value: cell.noSignal ? NaN : Number(cell.dbm),
      areaM2: (Number(cell.step) || 1) ** 2,
    }));
    return bandShares(samples, bands);
  }, [showWifiStats, predictions, bands]);
  const canEdit = showWifiStats && plan && mutate && !coverageView && provenance !== "none";
  if (!LEGEND_SECTIONS.some((s) => show(s.id)) && !(provenance === "opt" && optimization?.opt))
    return null;
  return (
    <div className="map-legend" aria-label="Legend">
      <button
        type="button"
        className="map-legend-toggle"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        Legend <span aria-hidden="true">{open ? "\u2212" : "+"}</span>
      </button>
      {open && (
        <div className="map-legend-body">
          {provenance === "opt" && optimization?.opt && (
            <section aria-label="Displayed optimisation band">
              <strong>Viewing: {optimization.opt.settingsUsed.band} GHz</strong>
              <small className="hint">{optimization.opt.profileUsed?.freqMHz} MHz</small>
              {metric === "snr" && !coverageView && !Object.values(optimization.opt.maps).every((m) => m.afterSnrDb) && (
                <small className="warn">SNR unavailable in this older result. Run optimisation again.</small>
              )}
            </section>
          )}
          {!isCellular && provenance === "rt" && wifiBand?.options.length > 0 && (
            <section aria-label="Wi-Fi band of the prediction">
              <h4>Band</h4>
              <div className="map-legend-bands" role="group" aria-label="Show the prediction for band">
                {wifiBand.options.map(({ band, ready }) => (
                  <button
                    key={band}
                    type="button"
                    className={wifiBand.current === band ? "active" : ""}
                    aria-pressed={wifiBand.current === band}
                    title={wifiBand.current === band
                      ? `All access points are on ${band} GHz`
                      : ready
                        ? `Moves every access point to ${band} GHz; its saved prediction is shown at once`
                        : `Moves every access point to ${band} GHz and runs the prediction for it`}
                    onClick={() => wifiBand.current !== band && wifiBand.onSwitch(band)}
                  >
                    {band} GHz{wifiBand.current !== band && ready ? " ✓" : ""}
                  </button>
                ))}
              </div>
              {wifiBand.current.includes("+") && (
                <small className="hint">The access points are on mixed bands ({wifiBand.current.replace("+", " + ")} GHz).</small>
              )}
            </section>
          )}
          {show("kpi") && (
            <section>
              <h4>{coverageView ? "Coverage at target" : "KPI"}</h4>
              {setMetric && !coverageView && (
                <select
                  className="map-legend-kpi"
                  aria-label="KPI shown in the legend"
                  value={metric}
                  onChange={(e) => setMetric(e.target.value)}
                >
                  {kpiOptions.map((k) => (
                    <option key={k.key} value={k.key}>
                      {k.label}
                      {k.unit ? ` (${k.unit})` : ""}
                    </option>
                  ))}
                </select>
              )}
              {shares ? (
                <>
                  <div className="map-legend-tools">
                    <select aria-label="Show in the legend" value={areaDisplay} onChange={(e) => setAreaDisplay(e.target.value)}>
                      {AREA_DISPLAYS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                    </select>
                    {canEdit && (
                      <button type="button" className={editing ? "active" : ""} aria-expanded={editing} onClick={() => setEditing(!editing)}>
                        Edit thresholds
                      </button>
                    )}
                  </div>
                  {editing && canEdit ? (
                    <WifiThresholdBands key={metric} compact plan={plan} mutate={mutate} ranges={bands} metric={metric} onDone={() => setEditing(false)} />
                  ) : (
                    <div className="band-shares">
                      {[...shares.bands].reverse().map((band, i) => (
                        <div key={`${band.color}-${i}`} className="band-share">
                          <div className="band-share-head">
                            <span className="band-share-range">
                              <i style={{ background: band.color }} />
                              {bandRangeLabel(band, metric === "snr" ? "dB" : "dBm")}
                            </span>
                            {band.name && <span className="band-share-name" style={badgeColors(band.color)}>{band.name}</span>}
                            <span className="band-share-value">
                              {band.pct.toFixed(1)}%{areaDisplay !== "pct" ? ` · ${formatBandArea(band.areaM2, areaDisplay)}` : ""}
                            </span>
                          </div>
                          <div className="band-share-bar"><span style={{ width: `${Math.min(100, band.pct)}%`, background: band.color }} /></div>
                        </div>
                      ))}
                      {shares.noSignalM2 > 0 && (
                        <div className="band-share">
                          <div className="band-share-head">
                            <span className="band-share-range"><i style={{ background: "#828f96" }} />No signal</span>
                            <span className="band-share-value">
                              {shares.noSignalPct.toFixed(1)}%{areaDisplay !== "pct" ? ` · ${formatBandArea(shares.noSignalM2, areaDisplay)}` : ""}
                            </span>
                          </div>
                          <div className="band-share-bar"><span style={{ width: `${Math.min(100, shares.noSignalPct)}%`, background: "#828f96" }} /></div>
                        </div>
                      )}
                      <small className="map-legend-note">
                        Share of the predicted area in each band; total {formatBandArea(shares.evaluatedM2, areaDisplay === "ft" ? "ft" : "m")}.
                      </small>
                    </div>
                  )}
                </>
              ) : [...bands].reverse().map((band, i) => (
                <div key={`${band.color}-${i}`} className="map-legend-row">
                  <i style={{ background: band.color }} />
                  {coverageView
                    ? i === 0
                      ? "Covered"
                      : "Not covered"
                    : dbmKpi
                      ? bandLabel(band, metric === "snr" || metric === "sinr" ? "dB" : "dBm")
                      : bandLabel(band, kpi?.unit)}{band.name ? ` · ${band.name}` : ""}
                </div>
              ))}

              {stats?.sampleCount > 0 && (
                <small className="map-legend-note">
                  Sample average {(stats.sum / stats.sampleCount).toFixed(2)} {kpi?.unit}
                </small>
              )}
              {heatmap && (
                <small className="map-legend-note">
                  {dbmKpi || coverageView
                    ? PROVENANCE[provenance]
                    : `${kpi?.label || metric}: colours for measured logs. The predicted heatmap is only available for ${isCellular ? "RSRP and SINR" : "RSSI and SNR"}.`}
                  {!isCellular && metric === "snr" && !coverageView && (
                    <> SNR = strongest AP's signal minus the channel's noise floor (no interference).</>
                  )}
                </small>
              )}
            </section>
          )}
          {show("measured") && (
            <section>
              <h4>Measured</h4>
              <div className="map-legend-row">
                <i className="dot ring" style={{ background: "#16a34a" }} />
                Log points (drive / walk test), coloured by the same bands
              </div>
            </section>
          )}
          {show("access") && (
          <section>
            <h4>{isCellular ? "Antennas" : "Access points"}</h4>
            <div className="map-legend-row">
              <i className="dot" style={{ background: isCellular ? "#0e7490" : "#7c3aed" }} />
              {isCellular ? "Cellular antenna" : "Existing / manual AP"}
            </div>
            {overlay?.recommended?.length > 0 && (
              <div className="map-legend-row">
                <i
                  className="dot ring"
                  style={{ background: "#fff", borderColor: "#e8790a" }}
                />
                Recommended AP (proposed, numbered)
              </div>
            )}
            {overlay?.candidates && (
              <>
                <div className="map-legend-row">
                  <i
                    className="dot"
                    style={{ background: "#16a34a", width: 7, height: 7 }}
                  />
                  Valid mounting position
                </div>
                <div className="map-legend-row">
                  <i className="cross" />
                  Rejected position (reason on hover)
                </div>
              </>
            )}
            {overlay?.weakZones?.length > 0 && (
              <div className="map-legend-row">
                <i className="dash" />
                Largest uncovered zone
              </div>
            )}
          </section>
          )}
          {show("structure") && (
          <section>
            <h4>Building structure</h4>
            <div className="map-legend-row">
              <i className="line boundary" />
              Exterior walls: dark outline, core in the wall material
              {hasBoundary ? "" : " (draw with Boundary)"}
            </div>
            <small className="map-legend-note">
              Wall colour on the plan = its material
            </small>
            {Object.entries(materialLabels).map(([key, label]) => (
              <div key={key} className="map-legend-row">
                <i
                  className="line"
                  style={{ background: materialColors[key] }}
                />
                {label}
              </div>
            ))}
            <div className="map-legend-row">
              <i className="line" style={{ background: "#b45309" }} />
              Door
            </div>
            <div className="map-legend-row">
              <i className="line" style={{ background: "#0ea5e9" }} />
              Window
            </div>
          </section>
          )}
        </div>
      )}
    </div>
  );
}
