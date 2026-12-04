// Design Plan RF inspection: the filter bar (all signals, one operator,
// carrier, BTS or radio unit; optional cable labels) and the per-signal
// details of the selected cable or component. Numbers come from the RF signal
// flow engine (infra/cellular/rfInspection.js); nothing is recalculated here.
import React from "react";
import { Badge, Checkbox, Select } from "../ui/Controls.jsx";
import { RF_FILTER_ALL, cableSignalRows, componentSignalRows } from "../../infra/cellular/rfInspection.js";

const dbm = (v) => (Number.isFinite(v) ? `${v.toFixed(1)} dBm` : "not evaluated");
const db = (v) => (Number.isFinite(v) ? `${v.toFixed(2)} dB` : "–");
const STATUS_VARIANT = { evaluated: "success", inactive: "neutral", unevaluated: "warning", unsupported: "error", invalid: "error" };

export function RfFilterBar({ options, filter, onFilter, labels, onLabels, issues }) {
  const groups = [...new Set(options.map((o) => o.group))];
  return (
    <div className="das-feed-legend" role="group" aria-label="RF signal inspection">
      <label className="flex items-center gap-1.5 text-ui-sm font-semibold text-text-secondary">
        Show signals
        <Select className="w-auto min-w-40" value={filter} onChange={(e) => onFilter(e.target.value)}>
          <option value={RF_FILTER_ALL}>All operators and carriers</option>
          {groups.map((g) => (
            <optgroup key={g} label={g}>
              {options.filter((o) => o.group === g).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      </label>
      <label className="flex items-center gap-1 text-ui-sm text-text">
        <Checkbox checked={labels} onChange={(e) => onLabels(e.target.checked)} />
        Power labels on cables
      </label>
      {issues > 0 && <Badge variant="warning">{issues} signal issue{issues === 1 ? "" : "s"}: select a part or cable for details</Badge>}
      {!options.length && <small className="text-ui-xs text-muted">No signal enters the network: assign carriers to cabled radio unit ports or enter BTS powers.</small>}
    </div>
  );
}

export function RfCableSignals({ plan, flow, cableId, filter }) {
  const rows = cableSignalRows(plan, flow, cableId, filter);
  return (
    <section className="grid gap-1" aria-label="RF signals on this cable">
      <h5 className="m-0 text-ui-sm font-bold text-text">RF signals</h5>
      {!rows.length && <p className="m-0 text-ui-sm text-muted">No signal of this selection on the cable.</p>}
      {rows.map((r) => (
        <div key={r.signalId} className="grid gap-0.5 rounded-control border border-border-soft p-1.5 text-ui-sm">
          <span className="font-semibold text-text">{r.label}</span>
          <span className="tabular-nums text-text-secondary">
            {dbm(r.inputDbm)} → {dbm(r.outputDbm)} · loss {db(r.lossDb)} at {r.freqMHz} MHz
          </span>
        </div>
      ))}
    </section>
  );
}

export function RfComponentSignals({ plan, flow, componentId, filter }) {
  const view = componentSignalRows(plan, flow, componentId, filter);
  if (view.kind === "antenna")
    return (
      <section className="grid gap-1" aria-label="RF signals at this antenna">
        <h5 className="m-0 text-ui-sm font-bold text-text">RF signals · {view.state}</h5>
        {view.ports.every((p) => !p.rows.length) && <p className="m-0 text-ui-sm text-muted">No signal of this selection reaches this antenna.</p>}
        {view.ports.filter((p) => p.rows.length).map((p) => (
          <div key={p.portId} className="grid gap-1">
            <span className="text-ui-xs font-semibold text-text-secondary">Port {p.portId}</span>
            {p.rows.map((r) => (
              <div key={r.signalId} className="grid gap-0.5 rounded-control border border-border-soft p-1.5 text-ui-sm">
                <span className="font-semibold text-text">{r.label}</span>
                <span className="tabular-nums text-text-secondary">
                  Input {dbm(r.inputDbm)} · path loss {db(r.pathLossDb)} · gain {Number.isFinite(r.gainDbi) ? `${r.gainDbi.toFixed(1)} dBi` : "unknown"} · EIRP {dbm(r.eirpDbm)}
                </span>
              </div>
            ))}
          </div>
        ))}
      </section>
    );
  return (
    <section className="grid gap-1" aria-label="RF signals through this part">
      <h5 className="m-0 text-ui-sm font-bold text-text">RF signals</h5>
      {(Number.isFinite(view.compositeInDbm) || Number.isFinite(view.compositeOutDbm)) && (
        <span className="text-ui-sm tabular-nums text-text-secondary">
          Composite {Number.isFinite(view.compositeInDbm) ? `in ${dbm(view.compositeInDbm)}` : ""}
          {Number.isFinite(view.compositeInDbm) && Number.isFinite(view.compositeOutDbm) ? " · " : ""}
          {Number.isFinite(view.compositeOutDbm) ? `out ${dbm(view.compositeOutDbm)}` : ""} (all carriers, linear sum)
        </span>
      )}
      {view.ports.filter((p) => p.rows.length).map((p) => (
        <div key={p.portId} className="grid gap-1">
          <span className="text-ui-xs font-semibold text-text-secondary">
            {p.direction === "in" ? "Input" : "Output"} {p.name}
          </span>
          {p.rows.map((r) => (
            <div key={r.signalId} className="flex items-start justify-between gap-1.5 rounded-control border border-border-soft p-1.5 text-ui-sm">
              <span className="min-w-0 text-text">{r.label}</span>
              <span className="shrink-0 tabular-nums text-text-secondary">{dbm(r.powerDbm)}</span>
              {r.status !== "evaluated" && <Badge variant={STATUS_VARIANT[r.status] || "warning"}>{r.status}</Badge>}
            </div>
          ))}
        </div>
      ))}
      {view.blocked.map((b) => (
        <small key={`${b.signalId}-${b.code}-${b.reason}`} className={`text-ui-xs ${b.code === "inactive" ? "text-muted" : "text-error-strong"}`}>
          {b.label}: {b.reason}.
        </small>
      ))}
      {view.warnings.map((w) => (
        <small key={w} className="text-ui-xs text-warning-strong">
          {w}
        </small>
      ))}
    </section>
  );
}
