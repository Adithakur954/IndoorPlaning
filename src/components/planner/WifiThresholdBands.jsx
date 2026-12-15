import React, { useState } from "react";
import { splitDraftBand, thresholdDraft, validateThresholdDraft } from "../../infra/wifi/thresholdDraft.js";
import { getMetricRanges } from "../../utils/logOverlay.js";

// The colour bands of a Wi-Fi KPI (RSSI or SNR): colour, name and the thresholds between them. Rows run from the
// highest band down, as in the legend. "+" splits a band in two (the new band takes its upper part), "×" removes one;
// the thresholds stay shared between neighbours, so there are never gaps or overlaps. Used by the Wi-Fi profile editor.
// and in the map legend (2D and 3D); a change re-colours the map at once, without a new prediction.
export default function WifiThresholdBands({ ranges, metric, plan, mutate, compact = false, onDone = null }) {
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState("");
  const current = draft || thresholdDraft(ranges);
  const names = current.names || current.colors.map(() => "");
  const unit = metric === "rssi" ? "dBm" : "dB";
  const update = (next) => {
    setDraft({ ...current, ...next });
    setError("");
  };
  const apply = (event) => {
    event.preventDefault();
    if (!draft && !current.gaps) return;
    try {
      const bands = validateThresholdDraft(current);
      mutate((p) => ({ ...p, thresholds: { ...p.thresholds, [metric]: bands } }));
      setDraft(null);
      setError("");
      onDone?.();
    } catch (err) {
      setError(err.message);
    }
  };
  const edgeField = (index, label) => index < 0 || index >= current.edges.length
    ? <input disabled aria-label={label} value="" placeholder={index < 0 ? "−∞" : "+∞"} />
    : <input
        aria-label={label}
        type="text"
        inputMode="decimal"
        value={current.edges[index]}
        onChange={(event) => update({ edges: current.edges.map((edge, i) => i === index ? event.target.value : edge) })}
      />;
  const order = current.colors.map((_, i) => i).reverse(); // highest band first

  return (
    <form onSubmit={apply} aria-label="Wi-Fi threshold bands" className={compact ? "threshold-bands compact" : "threshold-bands"}>
      {current.gaps && <p className="warn" role="status">Saved bands have gaps or overlaps. Review the shared thresholds below, then apply the changes.</p>}
      <div className="threshold threshold-head" aria-hidden="true">
        <span>Colour</span><span>Name</span><span>From ({unit})</span><span />
        <span>To ({unit})</span><span />
      </div>
      {order.map((i) => (
        <div className="threshold" key={i}>
          <input type="color" aria-label={"Band " + (i + 1) + " colour"} value={current.colors[i]}
            onChange={(event) => update({ colors: current.colors.map((value, j) => j === i ? event.target.value : value) })} />
          <input className="threshold-name" type="text" maxLength={24} placeholder="Name" aria-label={"Band " + (i + 1) + " name"} value={names[i]}
            onChange={(event) => update({ names: names.map((value, j) => j === i ? event.target.value : value) })} />
          {edgeField(i - 1, "Band " + (i + 1) + " lower threshold")}
          <span>to</span>
          {edgeField(i, "Band " + (i + 1) + " upper threshold")}
          <span className="threshold-actions">
            <button className="threshold-add" type="button" title="Add a band: splits this one, the new band takes its upper part"
              aria-label={"Add a band above band " + (i + 1)} onClick={() => update(splitDraftBand({ ...current, names }, i))}>+</button>
            <button className="threshold-remove" type="button" aria-label={"Remove band " + (i + 1)}
              disabled={current.colors.length <= 2}
              onClick={() => update({
                colors: current.colors.filter((_, j) => j !== i),
                names: names.filter((_, j) => j !== i),
                edges: current.edges.filter((_, j) => j !== Math.min(i, current.edges.length - 1)),
              })}>&times;</button>
          </span>
        </div>
      ))}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="button-row">
        <button type="button" onClick={() => {
          const thresholds = { ...plan.thresholds };
          delete thresholds[metric];
          setDraft(thresholdDraft(getMetricRanges({ ...plan, thresholds }, metric)));
          setError("");
        }}>Load defaults</button>
        {draft && <button type="button" onClick={() => { setDraft(null); setError(""); }}>Discard edits</button>}
        {onDone && !draft && <button type="button" onClick={onDone}>Close</button>}
        <button type="submit" disabled={!draft && !current.gaps}>Apply thresholds</button>
      </div>
    </form>
  );
}
