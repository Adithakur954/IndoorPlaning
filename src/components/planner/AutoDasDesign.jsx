// Optimise › Automatic DAS Design: the user types what the floor must reach, the
// engine places the antennas, splitters, couplers and cables. Nothing in the plan
// changes until "Add to plan". Logic: infra/cellular/autoDesign.js.
// Separate from Fix EIRP (EirpOptimizer.jsx), which tunes an existing design.
import React, { useMemo, useState } from "react";
import Field from "../ui/Field.jsx";
import { DESIGN_STARTS, autoDesign, cablesOnly, cancelAutoDesign, chosenFeeds, defaultStart, designBase, designEquipment, designRequirements, feedOptions, panelRoomChoices, panelRoomIds, predictedResult, readRequirements } from "../../infra/cellular/autoDesign.js";
import { withRsrpView } from "../../infra/cellular/mapCells.js";
import { antennaModels, cellularOf } from "../../infra/cellular/model.js";
import { carrierLabel } from "../../infra/cellular/bands.js";
import { isOmni } from "../../infra/cellular/antennaPattern.js";
import { dasCatalogue } from "../../infra/cellular/das.js";
import { diagnoseFloor, feedWeakness } from "../../infra/cellular/dasDiagnosis.js";

const one = (v) => (Number.isFinite(v) ? v.toFixed(1) : "–");
const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// what the result says first: [class, text]
function headline(r) {
  const { values: v, design: d } = r;
  if (r.status === "covered") return ["hint", `This floor already has ${one(r.coveragePct)} % coverage. Nothing to add.`];
  if (r.status === "route") return ["error", "No way for a cable from the chosen output to the antennas."];
  if (r.status === "length") return ["error", `No antenna can be reached with ${v.maxRunM} m of cable.`];
  if (r.status === "power" && !Number.isFinite(r.shortDb)) return ["warn", `The ticked equipment cannot feed ${count(r.wantedAntennas, "antenna")} with ${v.minEirpDbm} dBm.${d ? " This is the best it can do:" : " Tick more splitters, couplers or cables."}`];
  if (r.status === "power") return ["warn", `Not enough power for ${v.minEirpDbm} dBm on ${count(r.wantedAntennas, "antenna")}${Number.isFinite(r.shortDb) ? `: ${one(Math.max(0.1, r.shortDb))} dB short` : ""}.${r.feedCause ? ` The output it starts from (${r.feeds?.[0]?.label}) is weak: ${r.feedCause}.` : ""}${d ? " This is the best it can do:" : ""}`];
  if (r.status === "coverage" && cablesOnly(v.start)) return ["warn", d ? `Every antenna is fed, but the antennas where they stand do not reach ${v.coveragePct} % coverage. To reach it, add antennas afterwards (start “Keep what is there, add what is missing”).` : "No antenna can be cabled with these limits."];
  if (r.status === "coverage") return ["warn", d ? `${v.coveragePct} % coverage is not reached with these limits. Best found:` : "No antenna can be placed with these limits."];
  if (v.maxEirpDbm != null && r.maxEirpDbm > v.maxEirpDbm + 0.05) return ["warn", `Some antennas are above ${v.maxEirpDbm} dBm. Tick more couplers or attenuators.`];
  return ["hint", "Every requirement is met."];
}

const GROUPS = [["splitters", "Splitters"], ["couplers", "Couplers"], ["cables", "Cables"], ["attenuators", "Attenuators"]];

/** One tick list: All / Imported / None and a box per item; what cannot be used says why. */
function TickList({ label, items, ticked, onChange, hint = null, open = false }) {
  const usable = items.filter((x) => !x.problem);
  const on = usable.filter((x) => ticked.includes(x.id));
  const imported = usable.filter((x) => x.imported);
  return (
    <details className="auto-das-list" open={open || undefined} data-auto-list={label}>
      <summary>{label} ({on.length} of {usable.length})</summary>
      <div className="auto-das-quick">
        <button type="button" onClick={() => onChange(usable.map((x) => x.id))}>All</button>
        {imported.length > 0 && <button type="button" onClick={() => onChange(imported.map((x) => x.id))}>Imported</button>}
        <button type="button" onClick={() => onChange([])}>None</button>
      </div>
      {hint && <small>{hint}</small>}
      {items.map((x) => (
        <label className="check" key={x.id} title={x.problem || undefined}>
          <input type="checkbox" disabled={Boolean(x.problem)} checked={!x.problem && ticked.includes(x.id)}
            onChange={(e) => onChange(e.target.checked ? [...on.map((y) => y.id), x.id] : on.map((y) => y.id).filter((id) => id !== x.id))} />
          <span>{x.name}{x.imported && <em> imported</em>}{x.problem && <small> {x.problem}</small>}</span>
        </label>
      ))}
    </details>
  );
}

// cellular: the prediction hook (heat map of the design; keeps this panel's state while it is closed)
export default function AutoDasDesign({ plan, mutate, floorId, cellular }) {
  const [form, setForm] = useState(() => designRequirements(plan));
  const [starts, setStarts] = useState({}); // floorId -> start, when the user chose one
  const start = starts[floorId] || defaultStart(plan, floorId);
  const set = (key) => (v) => setForm((f) => ({ ...f, [key]: v }));
  const state = cellular.panelUi?.autoDesign || null;
  const setState = (v) => cellular.setPanelUi((u) => ({ ...u, autoDesign: typeof v === "function" ? v(u.autoDesign) : v }));
  const base = useMemo(() => designBase(plan, floorId, start).plan, [plan.sources, plan.cellular?.cables, floorId, start]); // eslint-disable-line react-hooks/exhaustive-deps
  const outputs = useMemo(() => feedOptions(base, floorId), [base, floorId]);
  const [ticked, setTicked] = useState(null); // output keys, null: the suggested ones
  const used = chosenFeeds(outputs, floorId, ticked).map((f) => f.key);
  const equipment = useMemo(() => designEquipment(plan), [plan]);
  // a ticked model that is gone or has no data is not used
  const antennas = form.antennaModelIds.filter((id) => equipment.antennas.some((a) => a.id === id && !a.problem));
  const kinds = equipment.antennas.filter((a) => antennas.includes(a.id)).map((a) => a.omni);
  const mixed = kinds.includes(true) && kinds.includes(false);
  const panelRooms = useMemo(() => panelRoomChoices(plan, floorId).rooms, [plan, floorId]);
  const keptRooms = panelRoomIds(plan, floorId, form);
  const tick = (group) => (ids) => setForm((f) => ({ ...f, without: { ...f.without, [group]: equipment[group].map((x) => x.id).filter((id) => !ids.includes(id)) } }));
  const floorName = plan.floors.find((f) => f.id === floorId)?.name || "this floor";

  const stop = () => {
    cancelAutoDesign();
    setState(null);
  };
  // marginDb: signal added to the target after a real prediction came out too low
  const run = async (patch = {}, marginDb = 0) => {
    const typed = { ...form, ...patch, start: patch.start || start, antennaModelIds: antennas };
    delete typed.antennaModelId; // one model only: how it was kept before
    const { values, problem } = readRequirements(typed);
    if (problem) return setState({ floorId, error: problem });
    setForm(typed);
    // remembered for the next run; no prediction depends on it
    const { start: _start, ...keep } = typed; // eslint-disable-line no-unused-vars
    mutate((p) => ({ ...p, cellular: { ...(p.cellular || {}), settings: { ...cellularOf(p).settings, autoDesign: keep } } }));
    cellular.clearProposal();
    setState({ floorId, busy: true });
    try {
      const onProgress = (n) => setState((s) => (s?.busy ? { ...s, progress: n } : s));
      const result = await autoDesign(plan, { floorId, values, marginDb, feedKeys: ticked || patch.start ? (patch.start ? null : used) : null, onProgress });
      // not enough power from the existing network: say why, and try fixing its cabling (antennas kept)
      if (!result.problem && result.status === "power" && !["rebuild", "new"].includes(values.start)) {
        result.feedCause = feedWeakness(plan, result.feeds?.[0]?.componentId);
        if (plan.sources.some((s) => s.kind === "cellular" && s.floorId === floorId)) {
          const better = await autoDesign(plan, { floorId, values: { ...values, start: "rebuild" }, onProgress }).catch(() => null);
          if (better?.design && !better.problem && (!result.design || better.minEirpDbm > (result.minEirpDbm ?? -Infinity) + 0.05)) result.better = better;
        }
      }
      setState(result.problem ? { floorId, error: result.problem } : { floorId, result, sources: plan.sources, cables: plan.cellular?.cables });
    } catch (error) {
      if (error.name !== "AbortError") setState({ floorId, error: error.message });
    }
  };
  const result = state?.floorId === floorId ? state.result : null;
  const same = result && state.sources === plan.sources && state.cables === plan.cellular?.cables;
  // the plan and its heat map show one design at a time: the one there now, or the new one
  const showView = (view) => {
    setState((s) => ({ ...s, view }));
    cellular.setProposalView(view === "new" ? "proposal" : "current");
  };
  const put = (p, sources, cables) => ({ ...p, sources, cellular: { ...(p.cellular || {}), cables } });
  const apply = () => {
    mutate((p) => put(p, result.plan.sources, cellularOf(result.plan).cables));
    cellular.clearProposal();
    setState({ floorId, applied: { sources: plan.sources, cables: cellularOf(plan).cables, ids: [...result.added.antennas, ...result.added.parts], text: `${count(result.design.antennas.length, "antenna")} on ${floorName}` } });
  };
  const applied = state?.floorId === floorId ? state.applied : null;
  const undo = () => {
    mutate((p) => put(p, applied.sources, applied.cables));
    setState(null);
  };

  const check = useMemo(() => {
    try {
      return diagnoseFloor(plan, floorId, { minEirpDbm: Number(form.minEirpDbm) });
    } catch {
      return null;
    }
  }, [plan, floorId, form.minEirpDbm]);
  const fixCabling = () => {
    setStarts((s) => ({ ...s, [floorId]: "rebuild" }));
    setTicked(null);
    run({ start: "rebuild" });
  };

  return (
    <div className="auto-das" data-auto-das>
      <NetworkCheck check={check} floorName={floorName} busy={state?.busy} onFix={fixCabling} />
      <div className="inspector-fields">
        <Field label={`Start (${floorName})`} value={start} options={Object.keys(DESIGN_STARTS)} optionLabels={DESIGN_STARTS}
          onChange={(v) => { setStarts((s) => ({ ...s, [floorId]: v })); setTicked(null); }} />
        {outputs.length > 0 ? (
          <div className="auto-das-feeds" data-auto-feeds>
            <span>Power from</span>
            {outputs.map((o) => (
              <label className="check" key={o.key} title={o.problem || undefined}>
                <input type="checkbox" disabled={Boolean(o.problem)} checked={used.includes(o.key)}
                  onChange={(e) => setTicked(e.target.checked ? [...used, o.key] : used.filter((k) => k !== o.key))} />
                {o.label}{o.problem ? " (no power)" : ""}
              </label>
            ))}
          </div>
        ) : <p className="warn">No free output. Place a BTS or riser here{start === "new" ? "" : ", or choose “New design”"}.</p>}
        <Field label="Minimum EIRP (dBm)" type="number" value={form.minEirpDbm} onChange={set("minEirpDbm")} />
        <Field label="Maximum EIRP (dBm)" type="number" value={form.maxEirpDbm} allowEmpty placeholder="No limit" onChange={(v) => setForm((f) => ({ ...f, maxEirpDbm: v, maxEirpTyped: true }))} />
        <Field label="Coverage (%)" type="number" min={1} value={form.coveragePct} onChange={set("coveragePct")} />
        <Field label="Signal level (dBm)" type="number" value={form.rsrpDbm} onChange={set("rsrpDbm")} description="RSRP that counts as covered, for every band." />
        {!cablesOnly(start) && (
          <Field label="Minimum distance between antennas (m)" type="number" min={0} value={form.minSpacingM} onChange={set("minSpacingM")} />
        )}
      </div>
      <h4 className="auto-das-head">Equipment to use</h4>
      {!cablesOnly(start) && (
        <>
          <TickList label="Antennas" items={equipment.antennas} ticked={antennas} onChange={set("antennaModelIds")} open />
          {mixed && (
            <div className="inspector-fields" data-auto-panels>
              <Field label="Panels go" value={keptRooms ? "rooms" : "auto"} options={["rooms", "auto"]}
                optionLabels={{ rooms: "In the rooms I tick", auto: "Where they save antennas" }} onChange={set("panelUse")}
                description="Omnis go on the ceiling, panels on a wall facing the room. For the same EIRP an omni covers more, so “Where they save antennas” often gives omnis only." />
            </div>
          )}
          {mixed && keptRooms && (
            <TickList label="Panel rooms" items={panelRooms.map((r) => ({ id: r.id, name: r.name || "Room" }))} ticked={keptRooms}
              onChange={(ids) => setForm((f) => ({ ...f, panelRooms: { ...f.panelRooms, [floorId]: ids } }))} />
          )}
        </>
      )}
      {GROUPS.map(([group, label]) => equipment[group].length > 0 && (
        <TickList key={group} label={label} items={equipment[group]} onChange={tick(group)}
          ticked={equipment[group].map((x) => x.id).filter((id) => !(form.without[group] || []).includes(id))} />
      ))}
      <details>
        <summary>More limits</summary>
        <div className="inspector-fields">
          {!cablesOnly(start) && (
            <>
              <Field label="Distance from walls (m)" type="number" min={0} value={form.wallClearanceM} onChange={set("wallClearanceM")} />
              <Field label="Most antennas" type="number" min={1} value={form.maxAntennas} allowEmpty placeholder="No limit" onChange={set("maxAntennas")} />
            </>
          )}
          <Field label="Mounting height (m)" type="number" min={1} value={form.heightM} onChange={set("heightM")} />
          <Field label="Longest cable run (m)" type="number" min={1} value={form.maxRunM} allowEmpty placeholder="No limit" onChange={set("maxRunM")} />
        </div>
      </details>
      <div className="button-row">
        <button type="button" className="primary" disabled={state?.busy || !used.length} onClick={() => run()} data-auto-run>
          {state?.busy ? "Designing…" : "Design this floor"}
        </button>
        {state?.busy && <button type="button" onClick={stop}>Stop</button>}
      </div>
      {state?.floorId === floorId && state.error && <p className="error">{state.error}</p>}
      {applied && (
        <p className="hint" data-auto-applied>
          {applied.text} added.{" "}
          {applied.ids.every((id) => plan.sources.some((s) => s.id === id)) && <button type="button" onClick={undo}>Undo</button>}
        </p>
      )}
      {result && (
        <AutoDasResult plan={plan} floorId={floorId} result={result} same={same} cellular={cellular} onApply={apply} view={state.view || "new"} onView={showView}
          onDiscard={() => { cellular.clearProposal(); setState(null); }}
          onAlternative={(minEirpDbm) => run({ minEirpDbm })}
          onBetter={() => { setStarts((s) => ({ ...s, [floorId]: "rebuild" })); setState((st) => ({ ...st, result: result.better, view: "new" })); }}
          onImprove={(db) => run({}, result.marginDb + db)} />
      )}
    </div>
  );
}

/** What the design reaches against what was asked, and what it needs. */
/** What is wrong with this floor's network now: the causes, worst first, each with what fixes it. */
export function NetworkCheck({ check, floorName, busy, onFix }) {
  if (!check || (!check.causes.length && !check.antennas.length)) return null;
  const fixable = check.causes.some((c) => c.fix === "rebuild");
  return (
    <section className="auto-das-check" data-auto-check aria-label="Network check">
      <h4 className="auto-das-head">Network check · {floorName}</h4>
      {check.causes.length ? (
        <ul className="m-0 pl-4">
          {check.causes.map((c) => <li key={c.text} className={c.level === "error" ? "error" : "warn"}>{c.text}</li>)}
        </ul>
      ) : <p className="hint">No problem found: every antenna is fed and meets the minimum EIRP.</p>}
      {fixable && (
        <div className="button-row">
          <button type="button" className="primary" disabled={busy} onClick={onFix} data-auto-fix
            title="Keeps every antenna where it is; removes this floor's splitters, couplers and cables and designs new ones from the strongest output (through the shaft when there is one)">
            Fix the cabling (keep antennas)
          </button>
        </div>
      )}
    </section>
  );
}

// each antenna's EIRP now and with the design (the weakest band)
function BeforeAfter({ plan, result }) {
  const rows = useMemo(() => {
    try {
      const now = new Map(diagnoseFloor(plan, result.floorId).antennas.map((a) => [a.id, a.eirpDbm]));
      return diagnoseFloor(result.plan, result.floorId).antennas.filter((a) => now.has(a.id)).map((a) => ({ ...a, now: now.get(a.id) }));
    } catch {
      return [];
    }
  }, [plan, result]);
  if (!rows.length) return null;
  const min = result.values.minEirpDbm;
  return (
    <table className="mini-table" aria-label="EIRP per antenna, now and with the design">
      <thead><tr><th>Antenna</th><th>Now</th><th>With design</th></tr></thead>
      <tbody>
        {rows.map((a) => (
          <tr key={a.id}>
            <th>{a.name}</th>
            <td className={a.now < min - 0.05 ? "bad" : "good"}>{one(a.now)} dBm</td>
            <td className={a.eirpDbm < min - 0.05 ? "bad" : "good"}>{one(a.eirpDbm)} dBm</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function AutoDasResult({ plan, floorId, result: r, same, cellular, view = "new", onView = () => {}, onApply, onDiscard, onAlternative, onImprove, onBetter = () => {} }) {
  const { design: d, values: v } = r;
  const [tone, text] = headline(r);
  const catalogue = dasCatalogue(plan);
  const models = antennaModels(plan);
  const antennas = {};
  const kinds = { omni: 0, panel: 0 };
  for (const a of d?.antennas || []) {
    const model = models[r.modelIds[a.model]];
    const name = model?.name || r.modelIds[a.model];
    antennas[name] = (antennas[name] || 0) + 1;
    kinds[isOmni(model) ? "omni" : "panel"] += 1;
  }
  const parts = {};
  for (const p of d?.parts || []) {
    const group = { splitter: "splitters", coupler: "couplers", attenuator: "inline" }[p.type];
    const name = catalogue[group]?.[p.partId]?.name || p.partId;
    parts[name] = (parts[name] || 0) + 1;
  }
  const cables = {};
  for (const c of d?.cables || []) {
    const name = catalogue.cables[c.cableId]?.name || c.cableId;
    cables[name] = (cables[name] || 0) + c.lengthM;
  }
  const low = r.minEirpDbm < v.minEirpDbm - 0.05;
  const high = v.maxEirpDbm != null && r.maxEirpDbm > v.maxEirpDbm + 0.05;
  const row = (label, want, got, bad) => <tr><th>{label}</th><td>{want}</td><td className={bad ? "bad" : "good"}>{got}</td></tr>;
  return (
    <section className="auto-das-result" role="status" data-auto-result={r.status}>
      <p className={tone}><strong>{text}</strong></p>
      {r.better && (
        <p className="hint" data-auto-better>
          Fixing this floor's cabling instead (antennas kept, new splitters/couplers and cables from {r.better.feeds?.[0]?.label}) gives every antenna at least {one(r.better.minEirpDbm)} dBm.{" "}
          <button type="button" className="primary" onClick={onBetter}>Use the fixed cabling</button>
        </p>
      )}
      {r.alternative && (
        <p className="hint">
          With a minimum of {one(r.alternative.minEirpDbm)} dBm the whole floor works with {count(r.alternative.antennas, "antenna")}.{" "}
          <button type="button" onClick={() => onAlternative(Math.round(r.alternative.minEirpDbm * 10) / 10)} data-auto-alternative>Use {one(r.alternative.minEirpDbm)} dBm</button>
        </p>
      )}
      {d && (
        <>
          <table className="mini-table">
            <thead><tr><th></th><th>Asked</th><th>Design</th></tr></thead>
            <tbody>
              {row(r.marginDb > 0 ? `Coverage (estimate, ${one(r.marginDb)} dB stricter)` : "Coverage (estimate)", `≥ ${v.coveragePct} %`, `${one(d.coveragePct)} %`, d.coveragePct < v.coveragePct - 0.05)}
              {row("Lowest EIRP", `≥ ${v.minEirpDbm} dBm`, `${one(r.minEirpDbm)} dBm`, low)}
              {row("Highest EIRP", v.maxEirpDbm == null ? "–" : `≤ ${v.maxEirpDbm} dBm`, `${one(r.maxEirpDbm)} dBm`, high)}
              {row("Antennas", v.maxAntennas == null ? "–" : `≤ ${v.maxAntennas}`, kinds.panel > 0 ? `${d.antennas.length} (${kinds.omni} omni, ${kinds.panel} panel)` : d.antennas.length, false)}
              {row("Longest cable run", v.maxRunM == null ? "–" : `≤ ${v.maxRunM} m`, `${one(d.longestRunM)} m`, false)}
            </tbody>
          </table>
          <details>
            <summary>{count(d.parts.length, "part")}, {one(d.cableM)} m of cable</summary>
            <ul className="hint">
              {Object.entries(antennas).map(([name, n]) => <li key={name}>{n} × {name}</li>)}
              {Object.entries(parts).map(([name, n]) => <li key={name}>{n} × {name}</li>)}
              {Object.entries(cables).map(([name, m]) => <li key={name}>{one(m)} m {name}</li>)}
            </ul>
          </details>
          {cablesOnly(v.start) && <BeforeAfter plan={plan} result={r} />}
          {r.compared?.length > 1 && (
            <details data-auto-compared>
              <summary>Chosen: {r.chosen} (of {r.compared.length} designs compared)</summary>
              <table className="mini-table">
                <thead><tr><th>Design</th><th>Coverage</th><th>Lowest EIRP</th><th>Cable</th></tr></thead>
                <tbody>
                  {r.compared.map((x) => (
                    <tr key={x.name} className={x.name === r.chosen ? "selected" : undefined}>
                      <th>{x.name}{x.name === r.chosen ? " ✓" : ""}</th>
                      <td className={x.coveragePct < v.coveragePct - 0.05 ? "bad" : "good"}>{one(x.coveragePct)} %</td>
                      <td>{one(x.minEirpDbm)} dBm</td>
                      <td>{one(x.cableM)} m</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <small className="hint">Every requirement met first, then higher coverage, then the stronger weakest antenna, then less cable.</small>
            </details>
          )}
          {r.shafts?.length > 0 && <ul className="hint">{r.shafts.map((t) => <li key={t}>{t}</li>)}</ul>}
          {r.removed.length > 0 && v.start === "rebuild" && <p className="warn">Removes this floor's {count(r.removed.length, "splitter/coupler")} and their cables; the antennas stay where they are.</p>}
          {r.removed.length > 0 && v.start !== "rebuild" && <p className="warn">Replaces {count(r.removed.length, "antenna and part").replace("antenna and parts", "antennas and parts")} now on this floor.</p>}
          <div className="segmented" aria-label="Plan shows" data-auto-view>
            {[["old", "Now"], ["new", "New design"]].map(([id, label]) => (
              <button type="button" key={id} className={view === id ? "active" : undefined} aria-pressed={view === id} disabled={!same}
                onClick={() => onView(id)}>{label}</button>
            ))}
          </div>
          {!same && <p className="warn">The plan changed since this design. Design again.</p>}
          <DesignHeatMap plan={plan} floorId={floorId} result={r} same={same} cellular={cellular} onImprove={onImprove} onRun={() => onView("new")} />
          <div className="button-row">
            <button type="button" className="primary" disabled={!same} onClick={onApply} data-auto-apply>Add to plan</button>
            <button type="button" onClick={onDiscard}>Discard</button>
          </div>
        </>
      )}
    </section>
  );
}

// the real prediction of the design, on the plan, before it is added
function DesignHeatMap({ plan, floorId, result, same, cellular, onImprove, onRun }) {
  const p = cellular.proposal;
  const running = Boolean(p && !p.maps && !p.error);
  const map = cellular.proposalValid ? p.maps?.[floorId] : null;
  const shown = Boolean(map);
  const { carrier, values } = result; // the band that arrives weakest
  const stats = useMemo(() => (map ? predictedResult(plan, floorId, withRsrpView(map, cellular.rsrpView), values) : null), [map, cellular.rsrpView, floorId, values]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = () => {
    onRun();
    if (cellular.carrierId !== carrier.id) cellular.setCarrierId(carrier.id);
    cellular.runProposal({ plan: result.plan, floorIds: [floorId], carrierId: carrier.id, label: "Automatic DAS design" });
  };
  return (
    <div data-auto-heat>
      <div className="button-row">
        <button type="button" disabled={!same || running || cellular.busy} onClick={run}>
          {running ? `Predicting… (${p.phase})` : shown ? "Predict again" : "Show heat map"}
        </button>
        {running && <button type="button" onClick={cellular.cancelProposal}>Cancel</button>}
      </div>
      {p?.error && <p className="error">{p.error}</p>}
      {stats && (
        <p className={stats.shortDb > 0 ? "warn" : "hint"} data-auto-predicted>
          <strong>New design predicted: {one(stats.coveredPct)} % ≥ {values.rsrpDbm} dBm</strong> ({carrierLabel(carrier)}){" "}
          {stats.shortDb > 0 && result.status === "ok" && <button type="button" onClick={() => onImprove(stats.shortDb)} data-auto-improve>Improve to {values.coveragePct} %</button>}
        </p>
      )}
    </div>
  );
}
