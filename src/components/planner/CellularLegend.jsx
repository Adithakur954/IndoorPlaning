// Legend of the cellular map (RSRP or SINR of the best cell). Separate from the
// Wi-Fi legend so neither changes the other.
import React, { useState } from "react";
import { carrierLabel } from "../../infra/cellular/bands.js";
import { cellularMetricLabel } from "../../infra/cellular/mapStatistics.js";
import { RSRP_VIEWS, receiverLegend, receiverShare } from "../../infra/cellular/mapCells.js";
import { AREA_DISPLAYS, bandRangeLabel, formatBandArea } from "../../utils/thresholdBands.js";

// a band's own label that only repeats its range ("-80 to -75 dBm" next to "-80–-75 dBm") is not shown twice
const numbersOf = (text) => (String(text).match(/-?\d+(?:\.\d+)?/g) || []).join(",");
const sameRange = (label, range) => numbersOf(label) === numbersOf(range) && !/[a-z]{3,}/i.test(String(label).replace(/dBm?|to/gi, ""));

const AREA_KEY = "wifiLegendArea";
function useAreaDisplay() {
  const [value, setValue] = useState(() => {
    try { return localStorage.getItem(AREA_KEY) || null; } catch { return null; }
  });
  const shown = AREA_DISPLAYS.some(([id]) => id === value) ? value : "pct";
  const set = (next) => {
    setValue(next);
    try { localStorage.setItem(AREA_KEY, next); } catch { /* private mode: this session only */ }
  };
  return [shown, set];
}

// Vertical colour bar of the smooth map, highest value on top, with a tick and
// "> edge (share above it)" at every band edge, as the design tool's legend.
export function GradientBar({ ranges, share }) {
  const stops = ranges
    .filter((b) => Number.isFinite(b.min))
    .map((b) => ({ value: b.min, color: b.color }))
    .sort((a, b) => a.value - b.value);
  if (stops.length < 2) return null;
  const lo = stops[0].value,
    hi = stops[stops.length - 1].value;
  const at = (v) => (100 * (v - lo)) / (hi - lo || 1);
  const gradient = `linear-gradient(to top, ${stops.map((s) => `${s.color} ${at(s.value).toFixed(2)}%`).join(", ")})`;
  return (
    <div className="map-legend-gradient">
      <div className="map-legend-gradient-bar" style={{ background: gradient }} />
      <div className="map-legend-gradient-ticks">
        {stops.map((s) => (
          <span key={s.value} style={{ bottom: `${at(s.value)}%` }}>
            &gt;{s.value.toFixed(2)}
            {share(s.value)}
          </span>
        ))}
      </div>
    </div>
  );
}

export default function CellularLegend({ cellular, floorId }) {
  const [open, setOpen] = useState(true);
  const [areaDisplay, setAreaDisplay] = useAreaDisplay();
  if (!cellular?.hasResult || !cellular.show) return null;
  const unit = cellular.metric === "sinr" ? "dB" : "dBm";
  const carrier = cellular.carriers.find((c) => c.id === cellular.carrierId);
  // as the design legend: the share of the floor at or above each band, and the average
  const { bands, sampleCount, sum } = receiverLegend(floorId ? cellular.cellsFor(floorId) : [], cellular.ranges);
  const areaStats = !cellular.comparingHistory && !cellular.comparisonView && floorId ? cellular.statsFor?.(floorId, cellular.ranges) : null;
  const areaShares = areaStats?.areaBands || null;
  const share = (min) => {
    if (areaShares) {
      const area = areaShares.bands.filter((band) => Number(band.min) >= Number(min)).reduce((total, band) => total + band.areaM2, 0);
      return areaShares.evaluatedM2 ? ` (${(100 * area / areaShares.evaluatedM2).toFixed(1)}%)` : "";
    }
    const percentage = receiverShare(bands.find((band) => band.min === min)?.countAtOrAbove, sampleCount);
    return percentage ? ` (${percentage})` : "";
  };
  // Bar (smooth) or Ranges: chosen in Settings
  const smooth = cellular.mapStyle !== "bands";
  // mean of the values in dBm (dB), as the design tool's legend gives it
  const average = sampleCount ? sum / sampleCount : null;
  return (
    <div className="map-legend" aria-label="Cellular legend">
      <button type="button" className="map-legend-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        Legend <span aria-hidden="true">{open ? "−" : "+"}</span>
      </button>
      {open && (
        <div className="map-legend-body">
          <section>
            <h4>KPI</h4>
            {/* one run gives both maps: the KPI only chooses which one is shown, as in Wi-Fi */}
            <select
              className="map-legend-kpi"
              aria-label="KPI shown on the map"
              value={cellular.metric}
              onChange={(e) => cellular.setMetric(e.target.value)}
            >
              <option value="rsrp">RSRP (dBm)</option>
              <option value="sinr">SINR (dB)</option>
            </select>
            {cellular.metric === "rsrp" && cellular.setRsrpView && (
              <div className="segmented map-legend-rsrp-view" role="group" aria-label="RSRP view">
                {RSRP_VIEWS.map(([id, label, title]) => (
                  <button key={id} type="button" title={title} data-rsrp-view={id}
                    className={cellular.rsrpView === id ? "active" : ""} aria-pressed={cellular.rsrpView === id}
                    onClick={() => cellular.setRsrpView(id)}>
                    {label}
                  </button>
                ))}
              </div>
            )}
            {carrier && (
              <small className="hint">
                {carrierLabel(carrier)}
              </small>
            )}
            {areaShares && (
              <div className="map-legend-tools">
                <select aria-label="Show in the legend" value={areaDisplay} onChange={(e) => setAreaDisplay(e.target.value)}>
                  {AREA_DISPLAYS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
              </div>
            )}
            <small className="hint" title={cellularMetricLabel(carrier, cellular.metric, cellular.result).definition}>
              {cellular.comparingHistory ? `Change of ${cellular.metric === "sinr" ? "SINR" : "RSRP"}: current minus historical run [dB]`
                : `${cellularMetricLabel(carrier, cellular.metric, cellular.result).long}${cellular.metric === "rsrp" && cellular.rsrpView ? `, ${cellular.rsrpView === "strongest-antenna" ? "best path" : "total of the cell"}` : ""} [${unit}]`}
            </small>
            {areaShares ? (
              <div className="band-shares">
                {[...areaShares.bands].reverse().map((band, i) => (
                  <div key={`${band.color}-${i}`} className="band-share">
                    <div className="band-share-head">
                      <span className="band-share-range"><i style={{ background: band.color }} /><span className="band-share-text">{bandRangeLabel(band, unit)}{band.label && !sameRange(band.label, bandRangeLabel(band, unit)) && ` · ${band.label}`}</span></span>
                      {band.name && <span className="band-share-name">{band.name}</span>}
                      <span className="band-share-value">{band.pct.toFixed(1)}%{areaDisplay !== "pct" ? ` · ${formatBandArea(band.areaM2, areaDisplay)}` : ""}</span>
                    </div>
                    <div className="band-share-bar"><span style={{ width: `${Math.min(100, band.pct)}%`, background: band.color }} /></div>
                  </div>
                ))}
                {areaShares.noSignalM2 > 0 && (
                  <div className="band-share">
                    <div className="band-share-head"><span className="band-share-range"><i style={{ background: "#828f96" }} />No signal</span><span className="band-share-value">{areaShares.noSignalPct.toFixed(1)}%{areaDisplay !== "pct" ? ` · ${formatBandArea(areaShares.noSignalM2, areaDisplay)}` : ""}</span></div>
                    <div className="band-share-bar"><span style={{ width: `${Math.min(100, areaShares.noSignalPct)}%`, background: "#828f96" }} /></div>
                  </div>
                )}
                {areaShares.invalidM2 > 0 && <small className="map-legend-note">Unavailable KPI values{areaDisplay === "pct" ? " are excluded from the evaluated total." : `: ${formatBandArea(areaShares.invalidM2, areaDisplay)}`}</small>}
                <small className="map-legend-note">Evaluated area total: {formatBandArea(areaShares.evaluatedM2, areaDisplay === "ft" ? "ft" : "m")}</small>
              </div>
            ) : smooth ? (
              <GradientBar ranges={cellular.ranges} share={share} />
            ) : (
              bands.map((band, i) => (
                <div key={`${band.color}-${i}`} className="map-legend-row">
                  <i style={{ background: band.color }} />
                  {band.label}
                  {share(band.min)}
                </div>
              ))
            )}
            {average !== null && (
              <small className="hint">
                Average: {average.toFixed(2)} {unit}
              </small>
            )}
            <small className="map-legend-note">
              Cellular prediction (Sionna RT). Target: {cellular.threshold} {unit}.
              {cellular.stale && !cellular.busy ? (cellular.autoPredict && !cellular.run?.error ? " Updating after your change…" : " Out of date: run it again.") : ""}
            </small>
          </section>
        </div>
      )}
    </div>
  );
}
