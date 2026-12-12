// Optimise › Fix EIRP: the fewest equipment changes that bring every antenna's
// EIRP inside the range, on the existing design. Logic: infra/cellular/eirpOptimizer.js.
import React, { useState } from "react";
import Field from "../ui/Field.jsx";
import { EIRP_CHANGE_KINDS, applyEirpChanges, optimizeEirp } from "../../infra/cellular/eirpOptimizer.js";
import { cellularOf } from "../../infra/cellular/model.js";

const fmt = (v) => (Number.isFinite(v) ? v.toFixed(1) : "–");

export default function EirpOptimizer({ plan, mutate, floorId }) {
  const saved = cellularOf(plan).settings?.eirpTarget || {};
  const [min, setMin] = useState(String(saved.min ?? 10));
  const [max, setMax] = useState(String(saved.max ?? 15));
  const [scope, setScope] = useState(saved.scope || "all");
  const [allow, setAllow] = useState(() => ({ ...Object.fromEntries(Object.keys(EIRP_CHANGE_KINDS).map((k) => [k, true])), ...(saved.allow || {}) }));
  const [state, setState] = useState(null); // { busy, progress } | { result, plan } | { error }
  const floorName = plan.floors.find((f) => f.id === floorId)?.name || "this floor";

  const run = async () => {
    const target = { min: Number(min), max: Number(max) };
    if (!(Number.isFinite(target.min) && Number.isFinite(target.max)) || target.min > target.max) {
      setState({ error: "Enter a minimum EIRP at or below the maximum." });
      return;
    }
    // remember the limits for the next run
    mutate((p) => {
      const c = cellularOf(p);
      return { ...p, cellular: { ...(p.cellular || {}), settings: { ...c.settings, eirpTarget: { ...target, scope, allow } } } };
    });
    setState({ busy: true, progress: 0 });
    try {
      const result = await optimizeEirp(plan, {
        ...target, allow, floorIds: scope === "floor" ? [floorId] : null,
        onProgress: (n) => setState({ busy: true, progress: n }),
      });
      setState({ result, plan: plan });
    } catch (error) {
      setState({ error: error.message });
    }
  };
  const result = state?.result;
  // the design changed since the run (the limits saved by Run do not count)
  const sameDesign = result && state.plan.sources === plan.sources && state.plan.cellular?.cables === plan.cellular?.cables;
  const apply = () => {
    mutate((p) => applyEirpChanges(p, result.changes));
    setState({ applied: result.changes.length });
  };

  return (
    <div className="eirp-optimizer">
      <p className="hint">
        Finds the fewest equipment changes that bring every antenna&apos;s EIRP inside the range, for every band the BTS
        sends. Locked parts and cables are kept; no antenna is made worse.
      </p>
      <div className="inspector-fields">
        <Field label="Minimum EIRP (dBm)" type="number" value={min} onChange={(v) => setMin(String(v))} />
        <Field label="Maximum EIRP (dBm)" type="number" value={max} onChange={(v) => setMax(String(v))} />
        <Field
          label="Antennas"
          value={scope}
          options={["all", "floor"]}
          optionLabels={{ all: "All floors (riser and floors can change)", floor: `Only ${floorName} (the riser feed stays as it is)` }}
          onChange={setScope}
        />
      </div>
      <details>
        <summary>Allowed changes</summary>
        {Object.entries(EIRP_CHANGE_KINDS).map(([kind, { label }]) => (
          <label className="check" key={kind}>
            <input type="checkbox" checked={allow[kind] !== false} onChange={(e) => setAllow((a) => ({ ...a, [kind]: e.target.checked }))} />
            {label}
          </label>
        ))}
        <small className="hint">Only approved parts are used when the approved-equipment list is switched on.</small>
      </details>
      <button type="button" className="primary" disabled={state?.busy} onClick={run}>
        {state?.busy ? `Optimising… ${state.progress ? `(${state.progress} designs checked)` : ""}` : "Run optimise"}
      </button>
      {state?.error && <p className="error">{state.error}</p>}
      {state?.applied != null && <p className="hint">{state.applied} change{state.applied === 1 ? "" : "s"} applied. Use Undo to go back.</p>}

      {result && (
        <EirpResult result={result} sameDesign={sameDesign} onApply={apply} onDiscard={() => setState(null)} />
      )}
    </div>
  );
}

/** The result of one run: what is wrong, what to change, before and after, and what cannot be reached. */
export function EirpResult({ result, sameDesign, onApply, onDiscard }) {
  const afterByKey = new Map((result.after || []).map((r) => [r.key, r]));
  const out = (e) => Number.isFinite(e) && (e < result.target.min - 1e-6 || e > result.target.max + 1e-6);
  return (
    <div className="eirp-result" role="status">
      {result.status === "blocked" && (
        <>
          <p className="error">The network cannot be calculated yet, so nothing was optimised. Fix these first:</p>
          <ul className="warn-list">{result.problems.map((p) => <li key={p}>{p}</li>)}</ul>
        </>
      )}
      {result.status === "in-range" && <p className="hint">Every antenna is already within {result.target.min} to {result.target.max} dBm. Nothing to change.</p>}
      {result.status === "fixed" && (
        <p className="hint"><strong>Every antenna is within range with {result.changes.length} change{result.changes.length === 1 ? "" : "s"}.</strong></p>
      )}
      {result.status === "partial" && (
        <p className="warn">
          {result.changes.length
            ? `Best found with ${result.changes.length} change${result.changes.length === 1 ? "" : "s"}: ${result.unmet.length} antenna band${result.unmet.length === 1 ? "" : "s"} still outside the range (see below).`
            : "No allowed change brings an antenna closer to the range without making another worse."}
        </p>
      )}

      {result.feeds?.length > 0 && (
        <details open>
          <summary>Power into this floor (fixed)</summary>
          <ul className="hint">
            {result.feeds.map((f) => (
              <li key={`${f.into}|${f.from}|${f.band}`}>
                {f.from} → {f.into} · {f.band}: {Number.isFinite(f.dbm) ? `${f.dbm.toFixed(1)} dBm` : "not calculated"}
              </li>
            ))}
          </ul>
          <small className="hint">Only parts and cables on this floor are changed; other floors stay exactly as they are.</small>
        </details>
      )}
      {result.checks?.length > 0 && (
        <details open={result.checks.some((c) => c.level === "error")}>
          <summary>Connection checks ({result.checks.length})</summary>
          <ul className="warn-list">
            {result.checks.map((c) => <li key={c.text} className={c.level === "error" ? "error" : "warn"}>{c.text}</li>)}
          </ul>
        </details>
      )}

      {result.changes?.length > 0 && (
        <>
          <h5>Changes</h5>
          <ol className="eirp-changes">{result.changes.map((c) => <li key={c.key + c.text}>{c.text}</li>)}</ol>
          <div className="button-row">
            <button type="button" className="primary" disabled={!sameDesign} onClick={onApply}
              title={sameDesign ? undefined : "The design changed since this run: run optimise again"}>
              Apply {result.changes.length} change{result.changes.length === 1 ? "" : "s"}
            </button>
            <button type="button" onClick={onDiscard}>Discard</button>
          </div>
          {!sameDesign && <small className="warn">The design changed since this run: run optimise again.</small>}
        </>
      )}

      {result.before?.length > 0 && (
        <details open={result.status !== "in-range"}>
          <summary>EIRP per antenna (dBm)</summary>
          <table className="mini-table">
            <thead><tr><th>Antenna</th><th>Band</th><th>Before</th><th>After</th></tr></thead>
            <tbody>
              {result.before.map((b) => {
                const a = afterByKey.get(b.key);
                return (
                  <tr key={b.key}>
                    <th>{b.name}</th>
                    <td>{b.band}</td>
                    <td className={out(b.eirpDbm) ? "warn" : undefined}>{fmt(b.eirpDbm)}</td>
                    <td className={out(a?.eirpDbm) ? "warn" : undefined}>{fmt(a?.eirpDbm)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </details>
      )}

      {result.unmet?.length > 0 && (
        <details open>
          <summary>Not reachable with the allowed changes ({result.unmet.length})</summary>
          <ul className="warn-list">
            {result.unmet.map((u) => <li key={u.key}><strong>{u.name}</strong> · {u.band}: {fmt(u.eirpDbm)} dBm. {u.advice}</li>)}
          </ul>
        </details>
      )}
    </div>
  );
}
