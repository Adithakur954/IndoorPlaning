// Settings › Network logs: how measured logs show on the plan, the sessions
// they load from, and the logs of each floor. (Importing a log file is
// Home › Import; the legend bands are Settings › KPI display.)
import { askConfirm } from "../ui/confirmDialog.jsx";
import React from "react";
import Field from "../ui/Field.jsx";
import LogManager from "../planner/LogManager.jsx";
import { formatArea, useMeasurementUnit } from "../../utils/measurementUnits.jsx";

export default function NetworkLogSettings({
  plan,
  mutate,
  floorId,
  metric,
  kpiOptions = [],
  logsVisible,
  setLogsVisible,
  logGrid,
  setLogGrid,
  gridSize,
  setGridSize,
  aggregation,
  setAggregation,
  currentLogs = [],
  sampledCells = 0,
  sampledArea = 0,
  totalArea = 0,
  sessionInput = "",
  setSessionInput,
  loadSession,
  browseSessions,
  availableSessions = [],
}) {
  const unit = useMeasurementUnit();
  return (
    <div className="grid gap-3" data-network-log-settings>
      <section className="grid gap-2">
        <label className="check">
          <input type="checkbox" checked={Boolean(logsVisible)} onChange={(e) => setLogsVisible?.(e.target.checked)} /> Show logs
        </label>
        <label className="check">
          <input type="checkbox" checked={Boolean(logGrid)} onChange={(e) => setLogGrid?.(e.target.checked)} /> Aggregate to grid
        </label>
        <div className="form-grid">
          <Field label="Grid size (m)" type="number" value={gridSize} onChange={setGridSize} />
          <Field label="Aggregation" value={aggregation} options={["mean", "median", "min", "max"]} onChange={setAggregation} />
        </div>
        <div className="stat-row">
          <div><strong>{currentLogs.length}</strong><small>Floor samples</small></div>
          <div><strong>{sampledCells}</strong><small>Sampled cells</small></div>
          <div><strong>{formatArea(sampledArea, unit)}</strong><small>Measured area</small></div>
          <div><strong>{formatArea(Math.max(0, totalArea - sampledArea), unit)}</strong><small>Unmeasured area</small></div>
        </div>
      </section>

      {loadSession && (
        <section className="grid gap-2">
          <h3 className="settings-dialog-subheading">Sessions</h3>
          <div className="row">
            <input placeholder="Session ID" value={sessionInput} onChange={(e) => setSessionInput?.(e.target.value)} />
            <button type="button" onClick={loadSession}>Load session</button>
            <button type="button" onClick={browseSessions}>Browse</button>
          </div>
          {availableSessions.length > 0 && (
            <select aria-label="Available sessions" value="" onChange={(e) => setSessionInput?.(e.target.value)}>
              <option value="">Choose available session</option>
              {availableSessions.map((s) => <option key={s.id} value={s.id}>{s.id}</option>)}
            </select>
          )}
          <small className="hint">Sessions load from the Node service’s data/sessions folder.</small>
        </section>
      )}

      <section className="grid gap-2">
        <h3 className="settings-dialog-subheading">Logs on this floor</h3>
        <LogManager plan={plan} mutate={mutate} floorId={floorId} metric={metric} kpiOptions={kpiOptions} />
        <button
          type="button"
          className="danger-text justify-self-start"
          disabled={!plan.logs?.length}
          onClick={async () => {
            if (await askConfirm("Clear every network log of this project (all floors)?"))
              mutate((p) => ({ ...p, logs: [] }));
          }}
        >
          Clear logs
        </button>
      </section>
    </div>
  );
}
