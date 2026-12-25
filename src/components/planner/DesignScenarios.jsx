// Optimise › Design scenarios: the DAS network saved at each stage of a project
// (optimised design, as-built after the site survey, re-optimised), compared
// side by side and made live again. Logic: infra/cellular/scenarios.js.
import React, { useMemo, useState } from "react";
import Field from "../ui/Field.jsx";
import InfoPopover from "../ui/InfoPopover.jsx";
import { carrierLabel } from "../../infra/cellular/bands.js";
import { cellularOf } from "../../infra/cellular/model.js";
import {
  SCENARIO_KINDS, deleteScenario, liveScenario, makeLive, saveScenario, scenarioChanges, scenarioFigures, scenariosOf, updateScenario,
} from "../../infra/cellular/scenarios.js";

const dbm = (v) => (v == null ? "–" : `${v.toFixed(1)} dBm`);
const pct = (v) => (v == null ? "–" : `${v.toFixed(1)} %`);
const when = (iso) => {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "";
  const two = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
// the lowest predicted coverage of any band on a floor (or in all)
const lowest = (coverage) => {
  const v = Object.values(coverage || {}).filter(Number.isFinite);
  return v.length ? Math.min(...v) : null;
};
const coverageOf = (figures) => {
  const v = (figures?.floors || []).map((f) => lowest(f.coverage)).filter(Number.isFinite);
  return v.length ? Math.min(...v) : null;
};

export default function DesignScenarios({ plan, mutate, cellular = null }) {
  const scenarios = scenariosOf(plan);
  const live = liveScenario(plan);
  const [name, setName] = useState("");
  const [kind, setKind] = useState(scenarios.length ? "asBuilt" : "optimised");
  const [compare, setCompare] = useState(null); // { a, b } scenario ids
  const [confirm, setConfirm] = useState(null);
  const [note, setNote] = useState(null);
  const carriers = cellularOf(plan).carriers || [];
  const bandName = (id) => carrierLabel(carriers.find((c) => c.id === id) || {}) || id;
  // the live network's figures, for the "Live now" row when it is not saved
  const liveFigures = useMemo(() => (live ? null : scenarioFigures(plan)), [plan, live]);

  const save = () => {
    let result = null;
    mutate((p) => {
      result = saveScenario(p, { name: name || SCENARIO_KINDS[kind], kind });
      return result.plan;
    });
    setNote(result?.existing ? `This network is already saved as “${result.scenario.name}”.` : null);
    setName("");
  };
  const showLive = (id) => {
    mutate((p) => {
      const r = makeLive(p, id);
      return r.plan || p;
    });
    cellular?.predictNewDesign?.();
    setNote(live ? null : "The changes that were not saved are kept as their own scenario.");
  };
  const byId = (id) => (id === "__live" ? { id, name: "Live now (not saved)", network: { sources: plan.sources.filter((s) => s.kind === "cellular" || s.kind === "das"), cables: cellularOf(plan).cables }, figures: liveFigures, runs: {} } : scenarios.find((s) => s.id === id));
  const pair = compare && byId(compare.a) && byId(compare.b) ? [byId(compare.a), byId(compare.b)] : null;
  const changes = useMemo(() => (pair ? scenarioChanges(plan, pair[0], pair[1]) : []), [plan, pair?.[0]?.id, pair?.[1]?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const choices = [...(live ? [] : [["__live", "Live now (not saved)"]]), ...scenarios.map((s) => [s.id, s.name])];

  return (
    <section className="inspector-section" data-design-scenarios>
      <h4 className="flex items-center gap-1">Design scenarios <InfoPopover title="Design scenarios" maxWidth={320} description="Save the design at each stage: the optimised design, the as-built design after a site survey, or a re-optimised design. Saving never overwrites a scenario. You can make any scenario live again or compare two designs." /></h4>
      <p className={live ? "hint" : "warn"} data-scenario-live={live ? live.id : "unsaved"}>
        {live ? <>Live: <strong>{live.name}</strong> · {SCENARIO_KINDS[live.kind]}</> : scenarios.length ? "The live design has changes that are not saved in any scenario." : "No scenario saved yet."}
      </p>
      {!live && (
        <div className="inspector-fields" data-scenario-save>
          <Field label="Save the live design as" value={kind} options={Object.keys(SCENARIO_KINDS)} optionLabels={SCENARIO_KINDS} onChange={setKind} />
          <Field label="Name" value={name} placeholder={SCENARIO_KINDS[kind]} onChange={setName} />
          <button type="button" className="primary" onClick={save} data-scenario-save-button>Save scenario</button>
        </div>
      )}
      {note && <p className="hint">{note}</p>}

      {(scenarios.length > 0 || liveFigures) && (
        <ul className="design-cards" data-scenario-list>
          {scenarios.map((s) => (
            <li key={s.id} data-scenario={s.id} className={`design-card${live?.id === s.id ? " current" : ""}`}>
              <div className="design-card-head">
                <strong>{s.name}</strong>
                {live?.id === s.id && <span className="design-card-badge">Live</span>}
              </div>
              <div className="design-card-meta">{SCENARIO_KINDS[s.kind]} · {when(s.savedAt)}</div>
              <dl className="design-card-stats">
                <div><dt>Antennas</dt><dd>{s.figures?.antennas ?? "–"}</dd></div>
                <div><dt>Parts</dt><dd>{s.figures?.parts ?? "–"}</dd></div>
                <div><dt>Cable</dt><dd>{s.figures ? `${s.figures.cableM} m` : "–"}</dd></div>
                <div><dt>Lowest EIRP</dt><dd>{dbm(s.figures?.minEirpDbm)}</dd></div>
                <div><dt>Coverage</dt><dd>{s.figures?.predicted ? pct(coverageOf(s.figures)) : "not predicted"}</dd></div>
              </dl>
              <div className="design-card-actions">
                {live?.id !== s.id && <button type="button" onClick={() => showLive(s.id)} data-scenario-live-button>Make live</button>}
                <button type="button" onClick={() => setCompare({ a: live?.id || (scenarios.length ? "__live" : s.id), b: s.id })}>Compare</button>
                {cellular && Object.entries(s.runs || {}).map(([carrierId, run]) => (
                  <button type="button" key={carrierId} title={`Show the heat map predicted for this scenario (${bandName(carrierId)})`}
                    onClick={() => cellular.loadHistorySnapshot?.({ id: run.jobId, jobId: run.jobId, carrierId })}>Heat map {bandName(carrierId)}</button>
                ))}
                {cellular && live?.id !== s.id && Object.entries(s.runs || {}).filter(([carrierId]) => live?.runs?.[carrierId]).map(([carrierId, run]) => (
                  <button type="button" key={`d-${carrierId}`} title="The live prediction minus this scenario's, on the map"
                    onClick={() => cellular.compareHistorySnapshot?.({ id: run.jobId, jobId: run.jobId, carrierId })}>Difference map</button>
                ))}
                {confirm === s.id
                  ? <>
                      <button type="button" className="danger-text" onClick={() => { mutate((p) => deleteScenario(p, s.id)); setConfirm(null); }} data-scenario-delete>Delete for good</button>
                      <button type="button" onClick={() => setConfirm(null)}>Cancel</button>
                    </>
                  : <button type="button" onClick={() => setConfirm(s.id)}>Delete</button>}
              </div>
            </li>
          ))}
          {liveFigures && scenarios.length > 0 && (
            <li data-scenario="__live" className="design-card unsaved">
              <div className="design-card-head"><strong>Live now (not saved)</strong></div>
              <dl className="design-card-stats">
                <div><dt>Antennas</dt><dd>{liveFigures.antennas}</dd></div>
                <div><dt>Parts</dt><dd>{liveFigures.parts}</dd></div>
                <div><dt>Cable</dt><dd>{liveFigures.cableM} m</dd></div>
                <div><dt>Lowest EIRP</dt><dd>{dbm(liveFigures.minEirpDbm)}</dd></div>
                <div><dt>Coverage</dt><dd>{liveFigures.predicted ? pct(coverageOf(liveFigures)) : "not predicted"}</dd></div>
              </dl>
            </li>
          )}
        </ul>
      )}
      {live && (
        <details data-scenario-edit>
          <summary>Rename “{live.name}”</summary>
          <div className="inspector-fields">
            <Field label="Name" value={live.name} onChange={(v) => mutate((p) => updateScenario(p, live.id, { name: v }))} />
            <Field label="Stage" value={live.kind} options={Object.keys(SCENARIO_KINDS)} optionLabels={SCENARIO_KINDS} onChange={(v) => mutate((p) => updateScenario(p, live.id, { kind: v }))} />
          </div>
        </details>
      )}

      {compare && pair && (
        <div className="inspector-fields" data-scenario-compare>
          <h4>Compare</h4>
          <Field label="A" value={compare.a} options={choices.map(([id]) => id)} optionLabels={Object.fromEntries(choices)} onChange={(a) => setCompare((c) => ({ ...c, a }))} />
          <Field label="B" value={compare.b} options={choices.map(([id]) => id)} optionLabels={Object.fromEntries(choices)} onChange={(b) => setCompare((c) => ({ ...c, b }))} />
          <table className="mini-table">
            <thead><tr><th>Floor</th><th>Antennas A → B</th><th>Lowest EIRP A → B</th><th>Coverage A → B</th></tr></thead>
            <tbody>
              {[...new Set([...(pair[0].figures?.floors || []), ...(pair[1].figures?.floors || [])].map((f) => f.floorId))].map((floorId) => {
                const [fa, fb] = pair.map((s) => s.figures?.floors?.find((f) => f.floorId === floorId));
                return (
                  <tr key={floorId}>
                    <td>{(fa || fb).name}</td>
                    <td>{fa?.antennas ?? 0} → {fb?.antennas ?? 0}</td>
                    <td>{dbm(fa?.minEirpDbm)} → {dbm(fb?.minEirpDbm)}</td>
                    <td>{pct(lowest(fa?.coverage))} → {pct(lowest(fb?.coverage))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="hint">{changes.length ? `What changed from A to B (${changes.length}):` : "A and B are the same network."}</p>
          {changes.length > 0 && <ul data-scenario-changes>{changes.slice(0, 40).map((c, i) => <li key={i} className={`change-${c.kind}`}>{c.text}</li>)}{changes.length > 40 && <li>… {changes.length - 40} more</li>}</ul>}
          <button type="button" onClick={() => setCompare(null)}>Close</button>
        </div>
      )}
    </section>
  );
}
