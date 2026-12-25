// Optimise › Fix EIRP: the fewest equipment changes that raise the weak antennas
// (or, as a choice, keep every antenna inside a range), on the existing design. Logic: infra/cellular/eirpOptimizer.js.
import React, { useEffect, useMemo, useState } from "react";
import FloorPicker from "./FloorPicker.jsx";
import Field from "../ui/Field.jsx";
import InfoPopover from "../ui/InfoPopover.jsx";
import { EIRP_CHANGE_KINDS, RAISE_MAX, applyEirpChanges, explainEirpChanges, optimizeEirp } from "../../infra/cellular/eirpOptimizer.js";
import { cellularOf } from "../../infra/cellular/model.js";
import { carrierLabel } from "../../infra/cellular/bands.js";
import { bandsFromBts } from "../../infra/cellular/radioUnitCarrierLink.js";

const fmt = (v) => (Number.isFinite(v) ? v.toFixed(1) : "–");

// cellular: the prediction hook (A/B prediction, highlights on the plan, the run kept
// while the panel is closed); onFocusItem(floorId): show the floor of a change
export default function EirpOptimizer({ plan, mutate, floorId, cellular = null, onFocusItem = null }) {
  const saved = cellularOf(plan).settings?.eirpTarget || {};
  const [min, setMin] = useState(String(saved.min ?? 10));
  // only the minimum is typed: the maximum is the minimum plus the range (5 dB unless changed)
  const [spread, setSpread] = useState(String(saved.spread ?? (Number.isFinite(saved.max - saved.min) ? saved.max - saved.min : 5)));
  const max = String(Number(min) + Number(spread));
  // the floors whose antennas are tuned (null: all floors; the shared floor drop-down)
  const [floorIds, setFloorIds] = useState(() =>
    Array.isArray(saved.floorIds) ? saved.floorIds.filter((id) => plan.floors.some((f) => f.id === id)) : saved.scope === "floor" && floorId ? [floorId] : null);
  // one range for every band, or each band its own (900 and 3500 MHz lose very differently)
  const [perBand, setPerBand] = useState(Boolean(saved.perBand));
  const [bandLimits, setBandLimits] = useState(() => saved.limits || {});
  const bts = bandsFromBts(plan);
  const bands = cellularOf(plan).carriers.filter((c) => !bts.hasRadioUnits || bts.senders.has(c.id));
  const limitOf = (id) => {
    const low = bandLimits[id]?.min ?? min;
    return { min: low, max: String(Number(low) + Number(spread)) };
  };
  const setLimit = (id, key, v) => setBandLimits((l) => ({ ...l, [id]: { ...limitOf(id), ...l[id], [key]: String(v) } }));
  // "raise": only antennas below the minimum are fixed, nothing is lowered;
  // "range": every antenna inside min..max (strong ones are lowered too)
  const [goal, setGoal] = useState(saved.goal === "range" ? "range" : "raise");
  const raise = goal === "raise";
  const [allow, setAllow] = useState(() => ({ ...Object.fromEntries(Object.keys(EIRP_CHANGE_KINDS).map((k) => [k, true])), ...(saved.allow || {}) }));
  const [localState, setLocalState] = useState(null);
  // { busy, progress } | { result, plan, floorIds } | { error } | { applied }
  const state = cellular ? cellular.eirpState : localState;
  const setState = cellular ? cellular.setEirpState : setLocalState;
  const [localActive, setLocalActive] = useState(null);
  // the change picked (in the list, or a marked part or cable on the plan)
  const active = cellular ? cellular.eirpActive : localActive;
  const setActive = cellular ? cellular.setEirpActive : setLocalActive;

  const run = async () => {
    if (floorIds && !floorIds.length) {
      setState({ error: "Tick at least one floor, or All floors." });
      return;
    }
    const target = { min: Number(min), max: Number(max) };
    const limits = perBand
      ? Object.fromEntries(bands.map((b) => [b.id, { min: Number(limitOf(b.id).min), max: Number(limitOf(b.id).max) }]))
      : undefined;
    if (!(Number(spread) >= 0 && Number(spread) <= 30)) {
      setState({ error: "Enter a range of 0 to 30 dB above the minimum." });
      return;
    }
    const bad = [["", target], ...Object.entries(limits || {})].find(([, l]) => !(Number.isFinite(l.min) && Number.isFinite(l.max)) || l.min > l.max);
    if (bad && (bad[0] || !perBand)) {
      const band = bands.find((b) => b.id === bad[0]);
      setState({ error: `${band ? `${carrierLabel(band)}: ` : ""}enter a minimum EIRP.` });
      return;
    }
    // remember the limits for the next run
    mutate((p) => {
      const c = cellularOf(p);
      return {
        ...p,
        cellular: { ...(p.cellular || {}), settings: { ...c.settings, eirpTarget: { ...target, goal, spread: Number(spread), floorIds, allow, perBand, limits: perBand ? limits : c.settings.eirpTarget?.limits } } },
      };
    });
    setState({ busy: true, progress: 0 });
    try {
      const result = await optimizeEirp(plan, {
        ...target, limits, allow, floorIds, goal,
        onProgress: (n) => setState({ busy: true, progress: n }),
      });
      setState({ result, plan, floorIds });
      cellular?.clearProposal();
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
    cellular?.clearProposal();
  };
  // why each change is there and what it touches on the plan (marked on the plan by the hook)
  const localExplain = useMemo(() => (!cellular && result && state.plan ? explainEirpChanges(state.plan, result) : []), [result]); // eslint-disable-line react-hooks/exhaustive-deps
  const explain = cellular ? cellular.eirpExplain : localExplain;
  // the change picked on the plan is shown in the list
  useEffect(() => {
    if (active) document.querySelector(`[data-eirp-change="${CSS.escape(active)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  // a change picked in the list: marked darker on the plan, its floor shown (the list stays open)
  const pick = (e) => {
    setActive(active === e.key ? null : e.key);
    onFocusItem?.(e.floorId);
  };
  // the floors the A/B prediction covers: the run's floors, else those with changes
  const abFloors = state?.floorIds?.length ? state.floorIds
    : [...new Set(explain.map((e) => e.floorId).filter(Boolean))].length ? [...new Set(explain.map((e) => e.floorId).filter(Boolean))] : floorId ? [floorId] : [];

  return (
    <div className="eirp-optimizer">
      <div className="segmented" aria-label="Goal" data-eirp-goal>
        {[["raise", "Raise weak antennas"], ["range", "Keep all in a range"]].map(([v, label]) => (
          <button type="button" key={v} className={goal === v ? "active" : undefined} aria-pressed={goal === v}
            onClick={() => { setGoal(v); setState(null); cellular?.clearProposal(); }}>{label}</button>
        ))}
      </div>
      {bands.length > 1 && (
        <label className="check" title="Low and high bands lose very differently in the same cables: give each band its own range">
          <input type="checkbox" checked={!perBand} onChange={(e) => setPerBand(!e.target.checked)} />
          Same EIRP range for every band
        </label>
      )}
      <div className="inspector-fields">
        {!perBand || bands.length < 2 ? (
          <>
            <Field label="Minimum EIRP (dBm)" type="number" value={min} onChange={(v) => setMin(String(v))} />
          </>
        ) : (
          bands.map((b) => (
            <div key={b.id} data-band-limits={b.id}>
              <Field label={`${carrierLabel(b)} minimum EIRP (dBm)`} type="number" value={limitOf(b.id).min} onChange={(v) => setLimit(b.id, "min", v)} />
            </div>
          ))
        )}
        {!raise && <Field label="Range above the minimum (dB)" type="number" min={0} value={spread} onChange={(v) => setSpread(String(v))} />}
        <p className="hint flex items-center gap-1" data-eirp-range>
          {raise
            ? `Minimum target: ${!perBand || bands.length < 2 ? min : "per band"} dBm`
            : `Target: ${!perBand || bands.length < 2
              ? `${min} to ${max} dBm`
              : bands.map((b) => `${carrierLabel(b)} ${limitOf(b.id).min} to ${limitOf(b.id).max} dBm`).join(" · ")}`}
          <InfoPopover title="EIRP target" description={raise
            ? "Antennas below the minimum EIRP are raised using the fewest equipment changes. Nothing is lowered."
            : "Antennas are adjusted to stay within the minimum and maximum EIRP range. The range is the amount above the minimum."} />
        </p>
        <FloorPicker label="Antennas on" floors={plan.floors} value={floorIds} startWith={floorId} onChange={setFloorIds}
          hint={floorIds ? "Only parts and cables on the ticked floors change; the riser feed into them stays as it is." : "Every floor and the riser can change."} />
      </div>
      <details>
        <summary className="flex items-center gap-1">Allowed changes <InfoPopover title="Allowed changes" description="Choose which equipment changes the optimiser may use. Only approved parts are used when the approved-equipment list is enabled." /></summary>
        {Object.entries(EIRP_CHANGE_KINDS).filter(([kind]) => !(raise && kind === "attenuator")).map(([kind, { label }]) => (
          <label className="check" key={kind}>
            <input type="checkbox" checked={allow[kind] !== false} onChange={(e) => setAllow((a) => ({ ...a, [kind]: e.target.checked }))} />
            {label}
          </label>
        ))}
      </details>
      <button type="button" className="primary" disabled={state?.busy} onClick={run}>
        {state?.busy ? `Optimising… ${state.progress ? `(${state.progress} designs checked)` : ""}` : "Run optimise"}
      </button>
      {state?.error && <p className="error">{state.error}</p>}
      {state?.applied != null && <p className="hint">{state.applied} change{state.applied === 1 ? "" : "s"} applied. Use Undo to go back.</p>}

      {result && (
        <EirpResult result={result} sameDesign={sameDesign} onApply={apply} raise={raise}
          onDiscard={() => { setState(null); cellular?.clearProposal(); }}
          explain={explain} active={active} onPick={pick}
          ab={cellular && result.changes?.length > 0 && (
            <EirpAB cellular={cellular} result={result} sameDesign={sameDesign} floors={abFloors} plan={plan} />
          )} />
      )}
    </div>
  );
}

/** The result of one run: what is wrong, what to change, before and after, and what cannot be reached. */
export function EirpResult({ result, sameDesign, onApply, onDiscard, explain = [], active = null, onPick = null, ab = null, raise = false }) {
  const afterByKey = new Map((result.after || []).map((r) => [r.key, r]));
  const [allRows, setAllRows] = useState(false);
  const rangeText = (l) => (l.max >= RAISE_MAX ? `≥ ${l.min}` : `${l.min} to ${l.max}`);
  const minText = result.target ? `${result.target.min} dBm` : "the minimum";
  const out = (e, carrierId) => {
    const l = result.limits?.[carrierId] || result.target;
    return Number.isFinite(e) && (e < l.min - 1e-6 || e > l.max + 1e-6);
  };
  // the table shows the antennas the changes move (and those still out of range); all on request
  const moved = (b) => {
    const a = afterByKey.get(b.key);
    return (a && Math.abs(a.eirpDbm - b.eirpDbm) > 0.05) || out(a?.eirpDbm ?? b.eirpDbm, b.carrierId);
  };
  const rows = (result.before || []).filter((b) => allRows || moved(b));
  return (
    <div className="eirp-result" role="status">
      {result.status === "blocked" && (
        <>
          <p className="error">The network cannot be calculated yet, so nothing was optimised. Fix these first:</p>
          <ul className="warn-list">{result.problems.map((p) => <li key={p}>{p}</li>)}</ul>
        </>
      )}
      {result.status === "in-range" && <p className="hint">{raise ? `No antenna is below ${minText}. Nothing to change.` : "Every antenna is already within its band's EIRP range. Nothing to change."}</p>}
      {result.status === "fixed" && (
        <p className="hint"><strong>{raise
          ? `Every antenna reaches ${minText} with ${result.changes.length} change${result.changes.length === 1 ? "" : "s"}.`
          : `Every antenna is within range with ${result.changes.length} change${result.changes.length === 1 ? "" : "s"}.`}</strong></p>
      )}
      {result.status === "partial" && (
        <p className="warn">
          {result.changes.length
            ? `Best found with ${result.changes.length} change${result.changes.length === 1 ? "" : "s"}: ${result.unmet.length} antenna band${result.unmet.length === 1 ? "" : "s"} still outside the range (see below).`
            : "No allowed change brings an antenna closer to the range without making another worse."}
        </p>
      )}

      {result.feeds?.length > 0 && (
        <details>
          <summary>Power into the ticked floors (fixed)</summary>
          <ul className="hint">
            {result.feeds.map((f) => (
              <li key={`${f.into}|${f.from}|${f.band}`}>
                {f.from} → {f.into} · {f.band}: {Number.isFinite(f.dbm) ? `${f.dbm.toFixed(1)} dBm` : "not calculated"}
              </li>
            ))}
          </ul>
          <small className="hint">Only parts and cables on the ticked floors are changed; other floors stay exactly as they are.</small>
        </details>
      )}
      {result.checks?.length > 0 && (
        <details open={result.checks.some((c) => c.level === "error")}>
          <summary>Connection checks ({result.checks.length})</summary>
          <ul className="warn-list eirp-connection-checks">
            {result.checks.map((c) => <li key={c.text} className={c.level === "error" ? "error" : "warn"}>{c.text}</li>)}
          </ul>
        </details>
      )}

      {result.changes?.length > 0 && (
        <>
          <h5>Changes</h5>
          {explain.length > 0 && <small className="hint">Click a change to show it on the plan.</small>}
          <ol className="eirp-changes">{result.changes.map((c) => {
            const e = explain.find((x) => x.key === c.key);
            return (
              <li key={c.key + c.text} data-eirp-change={c.key} className={active === c.key ? "active" : undefined}>
                {e && onPick ? (
                  <button type="button" className="link-button" onClick={() => onPick(e)} title={e.why}>{c.text}</button>
                ) : c.text}
                {e && (e.raised || e.lowered) && (
                  <div className="eirp-why">
                    {e.raised && <small className="up">▲ {e.raised}</small>}
                    {e.lowered && <small className="down">▼ {e.lowered}</small>}
                  </div>
                )}
              </li>
            );
          })}</ol>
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
      {ab}

      {result.before?.length > 0 && (
        <details open={result.status !== "in-range"}>
          <summary>EIRP per antenna (dBm)</summary>
          <div className="segmented" aria-label="Antennas shown" data-eirp-rows>
            {[[false, "Changed only"], [true, `All (${result.before.length})`]].map(([v, label]) => (
              <button type="button" key={String(v)} className={allRows === v ? "active" : undefined} aria-pressed={allRows === v} onClick={() => setAllRows(v)}>{label}</button>
            ))}
          </div>
          {rows.length === 0 ? <p className="hint">No antenna changes.</p> : (
            <table className="mini-table">
              <thead><tr><th>Antenna</th><th>Band</th><th>Target</th><th>Now</th><th>After</th></tr></thead>
              <tbody>
                {rows.map((b) => {
                  const a = afterByKey.get(b.key);
                  return (
                    <tr key={b.key}>
                      <th>{b.name}</th>
                      <td>{b.band}</td>
                      <td>{rangeText(result.limits?.[b.carrierId] || result.target)}</td>
                      <td className={out(b.eirpDbm, b.carrierId) ? "eirp-out" : undefined}>{fmt(b.eirpDbm)}</td>
                      <td className={out(a?.eirpDbm, b.carrierId) ? "eirp-out" : undefined}>{fmt(a?.eirpDbm)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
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

const pct = (v) => (Number.isFinite(v) ? `${v.toFixed(1)} %` : "–");
const delta = (b, a, unit = "") => (Number.isFinite(a) && Number.isFinite(b) ? `${b - a >= 0 ? "+" : "−"}${Math.abs(b - a).toFixed(1)}${unit}` : "–");

/**
 * Coverage before and after: A is the saved prediction of the current design,
 * B a prediction of the design with the changes, made on a copy (nothing is
 * changed until Apply). Both for the band shown and the floors of the run.
 */
export function EirpAB({ cellular, result, sameDesign, floors, plan }) {
  const p = cellular.proposal;
  const running = Boolean(p && !p.maps && !p.error && p.phase);
  const valid = cellular.proposalValid;
  const missingA = floors.filter((id) => !cellular.hasSavedMap(id));
  const floorName = (id) => plan.floors.find((f) => f.id === id)?.name || id;
  const band = cellular.carriers.find((c) => c.id === cellular.carrierId);
  const unit = cellular.metric === "sinr" ? "dB" : "dBm";
  const runA = () => cellular.runPrediction({ floorIds: floors });
  const runB = () => cellular.runProposal({ plan: result.plan, floorIds: floors });
  const better = (b, a) => (Number.isFinite(a) && Number.isFinite(b) ? (b - a > 0.05 ? "up" : b - a < -0.05 ? "down" : undefined) : undefined);
  return (
    <section className="eirp-ab" data-eirp-ab>
      <h5>Coverage: Current vs Optimised</h5>
      <p className="hint">{band ? carrierLabel(band) : ""} · {floors.map(floorName).join(", ")}. Nothing in the project changes until Apply.</p>
      {(missingA.length > 0 || cellular.savedStale) && (
        <p className="warn" data-eirp-a-missing>
          {missingA.length > 0 ? `No current prediction on ${missingA.map(floorName).join(", ")} yet.` : "The current prediction is out of date."}
          {" "}
          <button type="button" disabled={cellular.busy || running} onClick={runA}>Predict current</button>
        </p>
      )}
      {!valid && (
        <div className="button-row">
          <button type="button" className="primary" disabled={!sameDesign || cellular.busy || running} onClick={runB}
            title={sameDesign ? undefined : "The design changed since this run: run optimise again"}>
            {running ? `Predicting optimised… (${p.phase})` : "Show optimised coverage"}
          </button>
          {running && <button type="button" onClick={cellular.cancelProposal}>Cancel</button>}
        </div>
      )}
      {p?.error && <p className="error">The optimised design could not be predicted: {p.error}</p>}
      {valid && (
        <>
          <div className="segmented" aria-label="Heat map shows" data-eirp-ab-view>
            {[["current", "Current"], ["proposal", "Optimised"]].map(([v, label]) => (
              <button type="button" key={v} className={cellular.proposalView === v ? "active" : undefined}
                aria-pressed={cellular.proposalView === v} onClick={() => cellular.setProposalView(v)}>
                {label} heat map
              </button>
            ))}
          </div>
          <div data-eirp-ab-table>
            {floors.map((id) => {
              const c = cellular.proposalCompare(id);
              if (!c?.a || !c?.b)
                return <p key={id} className="hint"><strong>{floorName(id)}</strong>: {!c?.a ? "no current prediction" : "no optimised prediction"} on this floor.</p>;
              const d = c.difference?.compatible ? c.difference : null;
              const row = (label, a, b, fmtv, unitD) => (
                <tr><th>{label}</th><td>{fmtv(a)}</td><td className={better(b, a)}>{fmtv(b)}</td><td className={better(b, a)}>{delta(b, a, unitD)}</td></tr>
              );
              return (
                <div key={id} className="eirp-ab-floor">
                  {floors.length > 1 && <h6>{floorName(id)}</h6>}
                  <table className="mini-table">
                    <thead><tr><th></th><th>Current</th><th>Optimised</th><th>Change</th></tr></thead>
                    <tbody>
                      {row(`Area ≥ ${cellular.threshold} ${unit}`, c.a.coveredPct, c.b.coveredPct, pct, " pts")}
                      {row(`Average (${unit})`, c.averageA, c.averageB, fmt, " dB")}
                    </tbody>
                  </table>
                  {d && <small className="hint">Better: {fmt(d.areaM2.improved)} m² · Worse: {fmt(d.areaM2.degraded)} m²</small>}
                </div>
              );
            })}
          </div>
          <div className="button-row">
            <button type="button" disabled={!sameDesign || cellular.busy || running} onClick={runB}>Predict optimised again</button>
          </div>
        </>
      )}
    </section>
  );
}
