import { askConfirm } from "../ui/confirmDialog.jsx";
import React from "react";
import Field from "../ui/Field.jsx";
import InfoPopover from "../ui/InfoPopover.jsx";
import { timeLabel } from "../../utils/savedResults.js";
import NoiseSettings from "./NoiseSettings.jsx";
import { formatArea, useMeasurementUnit } from "../../utils/measurementUnits.jsx";
import PredictionWorkspace from "./PredictionWorkspace.jsx";
import { usePredictionPreflight } from "../../hooks/usePredictionPreflight.js";
import { wifiContractRequest } from "../../infra/prediction/adapters.js";
import { areaConfig, areaFloorIds, buildAreas } from "../../infra/prediction/areas.js";
import { samplesFromCells } from "../../infra/prediction/statistics.js";
import { statisticsAsync } from "../../infra/prediction/statisticsClient.js";
import { predictionCacheKey, resultStatus } from "../../infra/prediction/jobs.js";
import { calibrationRequest, logsFromTable, measurementsFromLogs, parseMeasurementFile, predictedVsMeasured } from "../../infra/prediction/measurements.js";
import { throughputAvailability } from "../../infra/prediction/capacityBridge.js";
import { downloadBlob } from "../../utils/sceneExport.js";
import RunBlockers from "./RunBlockers.jsx";

const open = (v) =>
  v === null || v === undefined || !Number.isFinite(Number(v));
export const bandLabel = ({ min, max }, unit = "dBm") => {
  const u = unit ? ` ${unit}` : "";
  return open(min)
    ? `below ${max}${u}`
    : open(max)
      ? `${min}${u} and above`
      : `${min} to ${max}${u}`;
};

// Settings, run button and results of the ray-traced prediction, shown in the
// editor's right sidebar.
export default function PredictionPanel({
  plan,
  rt,
  setRt,
  prediction,
  predictionMetric,
  predictionRanges,
  weakBelowDbm,
  mutate,
  setTool,
  floorId,
  onShowItem = null,
}) {
  const unit = useMeasurementUnit();
  const {
    rtSettings,
    setRtSettings,
    run,
    busy,
    stale,
    modelOutdated,
    fresh,
    setFresh,
    restoreNote,
    runPrediction,
    clearPrediction,
    deletePrediction,
    noApsLeft,
    showPrediction,
    heatmapOn,
    removeOptimizedAps,
  } = prediction;
  const optimizedAps = plan.sources.filter((s) => s.origin === "optimized");
  // the run as a contract request, for the checks before it is submitted
  const area = areaConfig(plan);
  const runFloors = areaFloorIds(plan, area, floorId || plan.selectedFloorId);
  const request = React.useMemo(
    () =>
      plan.sources.some((s) => s.kind !== "cellular" && s.kind !== "das")
        ? wifiContractRequest(plan, { ...rtSettings, receiverGainDbi: Number(plan.rf?.rxGainDbi) || 0 }, {
            floorIds: runFloors,
            requestId: "preview",
            areas: buildAreas(plan, area, runFloors),
          })
        : null,
    [plan, rtSettings], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const { caps, report } = usePredictionPreflight(plan, request);
  const inputKey = React.useMemo(() => (request ? predictionCacheKey(request, plan, null) : null), [request, plan]);
  const history = (plan.predictionHistory || []).filter((h) => h.network === "wifi");
  const currentEntry = history.find((h) => h.jobId === rt.jobId) || null;
  const statusText = { current: "current", stale: "inputs changed since", incompatible: "other model version", none: "" };
  // measurements: the project's logs; compared with this floor's simulated cells
  const measureFloor = floorId || plan.selectedFloorId;
  const [calFraction, setCalFraction] = React.useState(0.5);
  const [importNote, setImportNote] = React.useState(null);
  const measurements = React.useMemo(() => measurementsFromLogs(plan, { floorIds: [measureFloor], fraction: calFraction }), [plan, measureFloor, calFraction]);
  const comparison = React.useMemo(() => {
    const cells = rt.maps?.[measureFloor];
    if (!cells?.length || !measurements.some((m) => m.rssiDbm !== null)) return null;
    const at = (fid, x, z) => {
      if (fid !== measureFloor) return undefined;
      const c = cells.find((q) => Math.abs(q.x - x) <= q.step / 2 + 1e-9 && Math.abs(q.z - z) <= q.step / 2 + 1e-9);
      return c ? (c.noSignal ? null : c.dbm) : undefined;
    };
    return predictedVsMeasured(measurements, at, "rssi");
  }, [rt.maps, measureFloor, measurements]);
  const importMeasurements = async (file) => {
    if (!file) return;
    try {
      const table = await parseMeasurementFile(file);
      const { logs, errors } = logsFromTable(table, { floorId: measureFloor, floors: plan.floors, idPrefix: `m${Date.now().toString(36)}-` });
      if (logs.length) mutate((p) => ({ ...p, logs: [...(p.logs || []), ...logs] }));
      setImportNote(`${logs.length} measurement point(s) added${errors.length ? `; ${errors.length} row(s) skipped (${errors[0].row ? `row ${errors[0].row}: ` : ""}${errors[0].message})` : ""}.`);
    } catch (error) {
      setImportNote(`Could not import ${file.name}: ${error.message}`);
    }
  };
  const throughput = throughputAvailability(caps, "wifi");
  // the authoritative statistics of this floor's simulated samples (statistics.js)
  const statsFloor = floorId || plan.selectedFloorId;
  // computed in a Web Worker for large floors (statisticsClient.js); the same function as inline
  const [floorStats, setFloorStats] = React.useState(null);
  React.useEffect(() => {
    const cells = rt.maps?.[statsFloor];
    if (!cells?.length) return setFloorStats(null);
    let alive = true;
    const [floorArea] = buildAreas(plan, area, [statsFloor]);
    const opts = { area: floorArea, bins: [-120, -90, -80, -75, -70, -67, -60, -50, -20] };
    Promise.all([
      statisticsAsync(samplesFromCells(cells, "dbm"), { metric: "rssi", threshold: weakBelowDbm, ...opts }),
      cells.some((c) => Number.isFinite(c.snr)) ? statisticsAsync(samplesFromCells(cells, "snr"), { metric: "snr", threshold: 25, area: floorArea }) : null,
    ])
      .then(([rssi, snr]) => alive && setFloorStats({ rssi, snr }))
      .catch(() => alive && setFloorStats(null));
    return () => {
      alive = false;
    };
  }, [rt.maps, statsFloor, plan.rooms, plan.boundaries, plan.rf, weakBelowDbm]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div className="inspector-fields">
        <h4 className="flex items-center gap-1">Ray tracing settings<InfoPopover title="Ray tracing settings" description="Wi-Fi chooses the ray count from the receiver grid, adds passes, and checks unresolved cells at their receiver positions." /></h4>
        <Field
          label="Device"
          value={rtSettings.device}
          options={["auto", "gpu", "cpu"]}
          onChange={(v) => setRtSettings((s) => ({ ...s, device: v }))}
        />
        {[
          ["resolutionM", "Resolution (m)"],
          ["maxDepth", "Ray depth"],
        ].map(([key, label]) => (
          <Field
            key={key}
            label={label}
            type="number"
            value={rtSettings[key]}
            onChange={(v) => setRtSettings((s) => ({ ...s, [key]: Number(v) }))}
          />
        ))}
      </div>
      <NoiseSettings settings={rtSettings} setSettings={setRtSettings} />
      {mutate && (
        <PredictionWorkspace
          plan={plan}
          mutate={mutate}
          technology="wifi"
          settings={rtSettings}
          onSettings={(patch) => setRtSettings((s) => ({ ...s, ...patch }))}
          caps={caps}
          report={report}
          floorId={floorId || plan.selectedFloorId}
          setTool={setTool}
        />
      )}
      <button
        className="primary"
        type="button"
        onClick={runPrediction}
        disabled={busy || !plan.sources.length || Boolean(report?.blocking)}
        title={report?.blocking ? "Fix the errors in the checks first" : undefined}
      >
        {busy ? `${run.phase}…` : "Run prediction"}
      </button>
      <RunBlockers plan={plan} report={report} mutate={mutate} busy={busy} onShow={onShowItem} onRun={plan.sources.length ? runPrediction : null} />
      {busy && prediction.cancelPrediction && (
        <button type="button" onClick={prediction.cancelPrediction}>
          Cancel run
        </button>
      )}
      <button
        type="button"
        onClick={heatmapOn ? clearPrediction : showPrediction}
        disabled={busy || !rt.jobId}
        title={
          heatmapOn
            ? "Hide the heatmap to see only the building (the prediction stays saved)"
            : "Show the saved prediction again without running it"
        }
      >
        {heatmapOn ? "Hide heatmap" : "Show heatmap"}
      </button>
      <button
        type="button"
        onClick={async () => {
          if (await askConfirm("Clear the prediction? It is deleted from this project; run it again to get a new one."))
            deletePrediction();
        }}
        disabled={busy || !rt.jobId}
        title="Delete the saved prediction (it does not come back until you run it again)"
      >
        Clear prediction
      </button>
      {optimizedAps.length > 0 && (
        <p className="panel-note">
          {optimizedAps.length} optimised AP
          {optimizedAps.length === 1 ? "" : "s"} (
          {optimizedAps.map((s) => s.name).join(", ")}) from an applied
          recommendation {optimizedAps.length === 1 ? "is" : "are"} part of the
          plan, so {optimizedAps.length === 1 ? "it is" : "they are"} included
          in this prediction.{" "}
          <button type="button" onClick={removeOptimizedAps}>
            Remove optimised APs
          </button>
        </p>
      )}
      <label
        className="check"
        title="Ignore any saved result and cache and simulate everything again"
      >
        <input
          type="checkbox"
          checked={fresh}
          onChange={(e) => setFresh(e.target.checked)}
        />
        Recompute everything (ignore saved results)
      </label>
      {restoreNote && <p className="error">{restoreNote}</p>}
      {!plan.sources.length && (
        <p className="panel-note">Place a Wi-Fi access point first.</p>
      )}
      {run?.error && <p className="error">{run.error}</p>}
      {run?.warnings?.map((w) => (
        <small key={w} style={{ display: "block" }}>
          ⚠ {w}
        </small>
      ))}
      {history.length > 0 && (
        <details className="inspector-section prediction-history">
          <summary className="flex items-center gap-1">Prediction history ({history.length}) <InfoPopover title="Prediction history" description="History keeps run summaries. Older map files may be deleted when a run is replaced, so cell by cell comparison requires both maps on the same grid." /></summary>
          <ul className="history-list">
            {history.map((h) => {
              const st = resultStatus(h, { key: inputKey, modelVersion: rt.result?.model?.modelVersion || null });
              const base = currentEntry && h !== currentEntry ? currentEntry : null;
              return (
                <li key={h.id}>
                  <strong>{timeLabel ? timeLabel(h.finishedAt) : h.finishedAt}</strong> · {statusText[st]}
                  {h.jobId === rt.jobId ? " · shown" : ""}
                  <br />
                  {h.floors.map((f) => {
                    const b = base?.floors.find((x) => x.floorId === f.floorId && x.frequencyMHz === f.frequencyMHz);
                    const cov = f.weakFraction !== undefined ? 100 * (1 - f.weakFraction) : null;
                    const bcov = b?.weakFraction !== undefined ? 100 * (1 - b.weakFraction) : null;
                    return (
                      <small key={`${f.floorId}-${f.frequencyMHz}`} style={{ display: "block" }}>
                        {plan.floors.find((x) => x.id === f.floorId)?.name || f.floorId} {f.frequencyMHz ? `${f.frequencyMHz} MHz` : ""}:
                        {cov !== null ? ` ${cov.toFixed(1)} % above the weak threshold` : ""}
                        {f.median !== null ? ` · median ${f.median.toFixed(1)} dBm` : ""}
                        {b && bcov !== null && cov !== null ? ` (shown run: ${bcov >= cov ? "+" : ""}${(bcov - cov).toFixed(1)} points)` : ""}
                      </small>
                    );
                  })}
                </li>
              );
            })}
          </ul>
        </details>
      )}
      {mutate && (
        <details className="inspector-section prediction-measurements">
          <summary className="flex items-center gap-1">Measurements and calibration ({measurements.length} on this floor) <InfoPopover title="Measurements and calibration" description="Import measured points to compare RSSI with the prediction. Calibration points fit corrections; the remaining validation points check them. Calibration requests can be sent to the RF worker." /></summary>
          <label className="file-button">
            Import measurements (CSV or Excel: x, z in plan metres, floor, RSSI / SNR …)
            <input type="file" accept=".csv,.txt,.xlsx" onChange={(e) => importMeasurements(e.target.files?.[0])} />
          </label>
          {importNote && <small className="hint">{importNote}</small>}
          <Field label="Share used for calibration (rest validates)" type="number" min={0} value={calFraction}
            onChange={(v) => setCalFraction(Math.min(1, Math.max(0, Number(v))))} />
          {comparison?.all ? (
            <div className="mini-stat">
              <strong>Predicted − measured RSSI</strong> ({comparison.counts.compared} of {comparison.counts.measurements} points)
              {[["All", comparison.all], ["Calibration", comparison.calibration], ["Validation", comparison.validation]]
                .filter(([, v]) => v)
                .map(([name, v]) => (
                  <small key={name} style={{ display: "block" }}>
                    {name}: n {v.n} · mean error {v.meanError.toFixed(1)} dB · MAE {v.mae.toFixed(1)} · RMSE {v.rmse.toFixed(1)} · P90 |error| {v.p90AbsError.toFixed(1)} dB
                  </small>
                ))}
              <small className="hint">{comparison.definition}. Not compared: {comparison.counts.noMeasurement} without RSSI, {comparison.counts.noPrediction} outside the prediction, {comparison.counts.noSignal} where no signal was predicted.</small>
            </div>
          ) : (
            <small className="hint">Run a prediction and import measurements with RSSI on this floor to compare them.</small>
          )}
          <button type="button" disabled={!measurements.length}
            onClick={() =>
              downloadBlob(
                new Blob([JSON.stringify(calibrationRequest(measurements, { file: "project logs" }), null, 2)], { type: "application/json" }),
                "calibration-request.json",
              )
            }>
            Download calibration request (for the RF worker)
          </button>
          <small className="hint">Throughput: {throughput.available ? throughput.label : "Unavailable"}. <InfoPopover title="Throughput estimate" description={throughput.caveats.join(" ")} /></small>
        </details>
      )}
      {(rt.result?.floors || []).filter((entry) => entry.floorId === statsFloor && entry.sampling).map((entry) => (
        <p className="panel-note" key={entry.file}>
          {entry.frequencyMHz} MHz ? {entry.sampling.samplesPerAp.toLocaleString()} rays per AP
          {entry.sampling.pointChecks > 0 ? " ? " + entry.sampling.pointChecks.toLocaleString() + " point checks" : ""}
          {" ? "}{entry.sampling.unresolvedCells.toLocaleString()} of {entry.sampling.receiverCells.toLocaleString()} cells unresolved
        </p>
      ))}
      {floorStats && !busy && (
        <details className="inspector-section prediction-stats">
          <summary className="flex items-center gap-1">Statistics of this floor (simulated samples) <InfoPopover title="Prediction statistics" description={floorStats.rssi.policy} /></summary>
          {[["RSSI", floorStats.rssi, "dBm"], ["SNR", floorStats.snr, "dB"]].filter(([, s]) => s).map(([name, s, u]) => (
            <div key={name} className="mini-stat">
              <strong>{name}</strong>
              {s.threshold !== null && ` · ${s.coveragePct?.toFixed(1)} % of the evaluated area at ${s.threshold} ${u} or better`}
              {s.percentiles && ` · P10 ${s.percentiles.p10.toFixed(1)} · median ${s.percentiles.p50.toFixed(1)} · P90 ${s.percentiles.p90.toFixed(1)} ${u}`}
              <br />
              <small>
                Evaluated {formatArea(s.areaM2.evaluated, unit, 1)} · no signal {s.noSignalPct?.toFixed(1)} %
                {s.areaM2.excluded > 0 ? ` · excluded ${formatArea(s.areaM2.excluded, unit, 1)}` : ""}
              </small>
            </div>
          ))}
        </details>
      )}
      {/* the previous run's notes and figures are not shown while a new run is on */}
      {rt.result && !busy && (
        <>
          {noApsLeft && (
            <p className="warn">
              No Wi-Fi access points are in the plan any more: the old prediction no longer applies, so it is hidden.
              Place an AP and run the prediction again.
            </p>
          )}
          {stale && !noApsLeft && !busy && !run?.error && (
            <p className="panel-note">
              Out of date: updating automatically.
            </p>
          )}
          {predictionMetric === "snr" &&
            Object.values(rt.maps).some((cells) => cells[0]?.hasSnrMap === false) && (
              <p className="error">
                This run has no SNR map. Run the prediction again to get SNR.
              </p>
            )}
          {modelOutdated && (
            <p className="error">
              The simulation model was updated after this run. Run it again to
              get results from the current model.
            </p>
          )}
          {rt.finishedAt && (
            <small className="hint">
              Latest run: {timeLabel(rt.finishedAt)}
            </small>
          )}
          {Object.entries(rt.maps).map(([id, cells]) => {
            const weak = cells.filter((c) => c.dbm < weakBelowDbm);
            const area = (list) => list.reduce((a, c) => a + c.step ** 2, 0);
            return (
              <div key={id} className="metric-row">
                <strong>
                  {plan.floors.find((f) => f.id === id)?.name || id}
                </strong>
                <small>
                  weak {formatArea(area(weak), unit)} of {formatArea(area(cells), unit)}
                  (
                  {cells.length
                    ? ((100 * weak.length) / cells.length).toFixed(0)
                    : 0}
                  %)
                </small>
              </div>
            );
          })}
        </>
      )}
    </>
  );
}
