import React from "react";
import { INDOOR_LOG_KPIS } from "../../utils/indoorLogKpis.js";
import { num } from "../../utils/number.js";
import { rsrpLogCarrier } from "../../utils/logOverlay.js";
import { carrierLabel } from "../../infra/cellular/bands.js";
import WifiThresholdBands from "../planner/WifiThresholdBands.jsx";

export default function LegendThresholdSettings({ workspace, plan, mutate, metric, metricRanges }) {
  if (workspace === "wifi")
    return <WifiThresholdBands key={metric} plan={plan} mutate={mutate} ranges={metricRanges} metric={metric} />;

  const own = Boolean(plan.thresholds?.rsrp);
  const carrier = rsrpLogCarrier(plan);
  const source = carrier ? `the cellular RSRP legend of ${carrierLabel(carrier)}` : "the 3.5 GHz NR RSRP legend";
  const patchRanges = (update) => mutate((p) => ({
    ...p,
    thresholds: {
      ...p.thresholds,
      [metric]: metricRanges.map((range, index) => update(range, index)),
    },
  }));

  return (
    <div className="legend-threshold-settings">
      {metric === "rsrp" && (
        <small className="hint">
          {own ? (
            <>Your own bands. By default RSRP logs use {source}.{" "}
              <button type="button" onClick={() => mutate((p) => {
                const { rsrp, ...thresholds } = p.thresholds || {};
                return { ...p, thresholds };
              })}>Use cellular legend</button>
            </>
          ) : <>Same bands and colours as {source}. Changes to that legend apply here too.</>}
        </small>
      )}
      {metricRanges.map((range, index) => (
        <div className="threshold" key={`${metric}-${index}`}>
          <input
            type="color"
            aria-label={`Band ${index + 1} colour`}
            value={range.color}
            onChange={(event) => patchRanges((item, i) => i === index ? { ...item, color: event.target.value } : item)}
          />
          <input
            type="number"
            aria-label={`Band ${index + 1} minimum`}
            value={Number.isFinite(range.min) ? range.min : ""}
            placeholder="−∞"
            onChange={(event) => patchRanges((item, i) => i === index
              ? { ...item, min: event.target.value === "" ? -Infinity : num(event.target.value) }
              : item)}
          />
          <span>to</span>
          <input
            type="number"
            aria-label={`Band ${index + 1} maximum`}
            value={Number.isFinite(range.max) ? range.max : ""}
            placeholder="+∞"
            onChange={(event) => patchRanges((item, i) => i === index
              ? { ...item, max: event.target.value === "" ? Infinity : num(event.target.value) }
              : item)}
          />
          <button
            type="button"
            className="threshold-remove"
            aria-label={`Remove band ${index + 1}`}
            title="Remove this band"
            disabled={metricRanges.length <= 2}
            onClick={() => mutate((p) => ({
              ...p,
              thresholds: { ...p.thresholds, [metric]: metricRanges.filter((_, i) => i !== index) },
            }))}
          >
            ×
          </button>
        </div>
      ))}
      <button
        type="button"
        className="threshold-add"
        onClick={() => mutate((p) => {
          const bands = [...metricRanges];
          const last = bands[bands.length - 1];
          const unit = INDOOR_LOG_KPIS.find((kpi) => kpi.key === metric)?.unit;
          let start = Number.isFinite(Number(last?.max)) ? Number(last.max) : null;
          if (start === null) {
            start = (Number.isFinite(Number(last?.min)) ? Number(last.min) : 0) + 10;
            bands[bands.length - 1] = { ...last, max: start };
          }
          const end = start + 10;
          bands.push({ min: start, max: end, color: "#2563eb", label: `${start} to ${end}${unit ? ` ${unit}` : ""}` });
          return { ...p, thresholds: { ...p.thresholds, [metric]: bands } };
        })}
      >
        + Add row
      </button>
    </div>
  );
}
