// Legend of the cellular map (RSRP or SINR of the best cell). Separate from the
// Wi-Fi legend so neither changes the other.
import React, { useState } from "react";
import InfoPopover from "../ui/InfoPopover.jsx";
import { carrierLabel } from "../../infra/cellular/bands.js";
import { cellularMetricLabel } from "../../infra/cellular/mapStatistics.js";
import { RSRP_VIEWS, receiverLegend, receiverShare } from "../../infra/cellular/mapCells.js";
import { AREA_DISPLAYS, bandRangeLabel, formatBandArea } from "../../utils/thresholdBands.js";

// a band's own label that only repeats its range ("-80 to -75 dBm" next to "-80–-75 dBm") is not shown twice
const numbersOf = (text) => (String(text).match(/-?\d+(?:\.\d+)?/g) || []).join(",");
const sameRange = (label, range) => numbersOf(label) === numbersOf(range) && !/[a-z]{3,}/i.test(String(label).replace(/dBm?|to/gi, ""));

const AREA_KEY = "wifiLegendArea";
function useAreaDisplay() {
  const [saved, setSaved] = useState(() => {
    try { return localStorage.getItem(AREA_KEY); } catch { return null; }
  });
  const display = AREA_DISPLAYS.some(([id]) => id === saved) ? saved : "pct";
  const setDisplay = (next) => {
    setSaved(next);
    try { localStorage.setItem(AREA_KEY, next); } catch { /* private mode: this session only */ }
  };
  return [display, setDisplay];
}

function BandRow({ color, label, name, value }) {
  return (
    <div className="band-share-head">
      <span className="band-share-range">
        <i aria-hidden="true" style={{ background: color }} />
        <span className="band-share-text">{label}</span>
      </span>
      {name && <span className="band-share-name">{name}</span>}
      {value && <span className="band-share-value">{value}</span>}
    </div>
  );
}

export default function CellularLegend({ cellular, floorId, showingVolume = false }) {
  const [open, setOpen] = useState(true);
  const [areaDisplay, setAreaDisplay] = useAreaDisplay();
  if (!cellular?.hasResult || !cellular.show) return null;
  const isRsrp = cellular.metric === "rsrp";
  const canSelectRsrpView = isRsrp && Boolean(cellular.setRsrpView);
  const carrier = cellular.carriers.find((c) => c.id === cellular.carrierId);
  const { long, definition, unit } = cellularMetricLabel(carrier, cellular.metric, cellular.result);
  const rsrpViewLabel = RSRP_VIEWS.find(([id]) => id === cellular.rsrpView)?.[1];
  const comparisonLabel = `${isRsrp ? "RSRP" : "SINR"} change vs. historical run`;
  const { bands, sampleCount, sum } = receiverLegend(floorId ? cellular.cellsFor(floorId) : [], cellular.ranges);
  const areaStats = !cellular.comparingHistory && !cellular.comparisonView && floorId ? cellular.statsFor?.(floorId, cellular.ranges) : null;
  const areaShares = areaStats?.areaBands || null;
  const bandUnit = cellular.comparingHistory ? "dB" : unit;
  const formatShare = (pct, areaM2) => {
    const percentage = `${pct.toFixed(1)}%`;
    return areaDisplay === "pct" ? percentage : `${percentage} · ${formatBandArea(areaM2, areaDisplay)}`;
  };
  return (
    <div className="map-legend cellular-legend" aria-label="Cellular legend">
      <button type="button" className="map-legend-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        Legend <span aria-hidden="true">{open ? "−" : "+"}</span>
      </button>
      {open && (
        <div className="map-legend-body">
          <section>
            <div className="cellular-legend-heading">
              <h4>KPI</h4>
              <InfoPopover
                ariaLabel="About the cellular legend"
                title={cellular.comparingHistory ? comparisonLabel : `${long}${isRsrp && rsrpViewLabel ? ` · ${rsrpViewLabel}` : ""}`}
                description={cellular.comparingHistory ? "Current prediction minus the historical run, in dB." : definition}
                placement="left"
              >
                <div className="mt-2 grid gap-2 text-ui-xs leading-snug text-text-secondary">
                  <p>For RSRP, Best path uses the strongest single antenna and Total combines antennas from the same cell.</p>
                  <p>{areaShares ? "Percentages show the share in each band." : "Percentages show the share of samples at or above each band’s lower edge."}</p>
                  {areaShares?.invalidM2 > 0 && <p>Percentages exclude unavailable KPI values.</p>}
                  <p>Cellular prediction (Sionna RT).{!cellular.comparingHistory && ` Target ${cellular.threshold} ${unit}.`}</p>
                </div>
              </InfoPopover>
            </div>
            <div className="cellular-legend-selects">
              <select
                className="map-legend-kpi"
                aria-label="KPI shown on the map"
                value={cellular.metric}
                onChange={(e) => cellular.setMetric(e.target.value)}
              >
                <option value="rsrp">RSRP (dBm)</option>
                <option value="sinr">SINR (dB)</option>
              </select>
              <select
                className="map-legend-kpi"
                aria-label="RSRP view"
                value={isRsrp ? cellular.rsrpView : ""}
                disabled={!canSelectRsrpView}
                onChange={(e) => cellular.setRsrpView?.(e.target.value)}
              >
                {!isRsrp && <option value="">RSRP only</option>}
                {RSRP_VIEWS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </div>
            {carrier && <small className="hint">{carrierLabel(carrier)}</small>}
            {areaShares && (
              <div className="map-legend-tools">
                <select aria-label="Show in the legend" value={areaDisplay} onChange={(e) => setAreaDisplay(e.target.value)}>
                  {AREA_DISPLAYS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
              </div>
            )}
            {cellular.comparingHistory && <small className="map-legend-note">{comparisonLabel}</small>}
            {showingVolume && <small className="map-legend-note">Band statistics use the 2D receiver plane.</small>}
            <div className="band-shares">
              {areaShares ? areaShares.bands.toReversed().map((band) => {
                const range = bandRangeLabel(band, bandUnit);
                const label = band.label && !sameRange(band.label, range) ? `${range} · ${band.label}` : range;
                return <BandRow key={band.min} color={band.color} label={label} name={band.name} value={formatShare(band.pct, band.areaM2)} />;
              }) : cellular.ranges.toReversed().map((range, index) => (
                <BandRow
                  key={range.min}
                  color={range.color}
                  label={range.label || bandRangeLabel(range, bandUnit)}
                  value={receiverShare(bands[index].countAtOrAbove, sampleCount)}
                />
              ))}
              {areaShares?.noSignalM2 > 0 && <BandRow color="#828f96" label="No signal" value={formatShare(areaShares.noSignalPct, areaShares.noSignalM2)} />}
            </div>
            {sampleCount > 0 && <small className="hint">Average: {(sum / sampleCount).toFixed(2)} {bandUnit}</small>}
            {cellular.stale && !cellular.busy && (
              <small className="map-legend-note">
                {cellular.autoPredict && !cellular.run?.error ? "Updating after your change…" : "Out of date: run it again."}
              </small>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
