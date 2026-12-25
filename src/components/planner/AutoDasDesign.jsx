// Optimise › Automatic DAS Design: the user types what the floor must reach, the
// engine places the antennas, splitters, couplers and cables. Nothing in the plan
// changes until "Add to plan". Logic: infra/cellular/autoDesign.js.
// Separate from Fix EIRP (EirpOptimizer.jsx), which tunes an existing design.
import React, { useEffect, useMemo, useRef, useState } from "react";
import Field from "../ui/Field.jsx";
import { BUILDING_STARTS, DESIGN_STARTS, autoDesign, designFloors, cablesOnly, cancelAutoDesign, chosenFeeds, defaultStart, designBase, designEquipment, designRequirements, feedOptions, panelRoomChoices, panelRoomIds, predictedResult, readRequirements, upstreamDiagnosis } from "../../infra/cellular/autoDesign.js";
import { withRsrpView } from "../../infra/cellular/mapCells.js";
import { restartDasNumbers } from "../../infra/cellular/equipmentNames.js";
import { LEVEL_NAMES, REPAIR_ASSUMPTIONS, repairFloors } from "../../infra/cellular/dasRepair.js";
import { optimiserRecordJson, optimiserReportCsv } from "../../infra/cellular/dasOptimiserReport.js";
import { downloadBlob } from "../../utils/sceneExport.js";
import { antennaModels, cellularOf } from "../../infra/cellular/model.js";
import { carrierLabel } from "../../infra/cellular/bands.js";
import { isOmni } from "../../infra/cellular/antennaPattern.js";
import { dasCatalogue } from "../../infra/cellular/das.js";
import { diagnoseFloor, feedWeakness } from "../../infra/cellular/dasDiagnosis.js";
import { IMPROVEMENT_KINDS, issueFixes } from "../../infra/cellular/issueFixes.js";
import IssueFixes from "./IssueFixes.jsx";
import { designChanges, hasAntennaMaps, reduceAntennas } from "../../infra/cellular/antennaReduction.js";
import { eirpRows } from "../../infra/cellular/eirpOptimizer.js";
import { compareLayouts } from "../../infra/cellular/layoutOptions.js";
import { liveScenario, saveScenario, scenariosOf } from "../../infra/cellular/scenarios.js";
import { applyDesignedFloor } from "../../infra/cellular/designFloorApply.js";

// the DAS network as a comparable key (names left out: the editor may renumber them)
const networkKey = (p) => JSON.stringify([
  (p.sources || []).filter((s) => s.kind === "cellular" || s.kind === "das").map((s) => [s.id, s.floorId, s.dasType, s.partId, s.x, s.z, s.heightM, s.antennaModelId]),
  (cellularOf(p).cables || []).map((c) => [c.id, c.from, c.to, c.port, c.toPort, c.cableId]),
]);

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
  const shortRooms = (r.rooms || []).filter((x) => x.short);
  if (r.status === "coverage" && d && shortRooms.length && d.coveragePct >= v.coveragePct - 0.05)
    return ["warn", `${count(shortRooms.length, "room")} below ${v.roomMinPct} %: ${shortRooms.slice(0, 5).map((x) => `${x.name} ${one(x.coveredPct)} %`).join(", ")}${shortRooms.length > 5 ? ", …" : ""}.${cablesOnly(v.start) ? " Add antennas there afterwards." : " Best found:"}`];
  if (r.status === "coverage" && cablesOnly(v.start)) return ["warn", d ? `Every antenna is fed, but the antennas where they stand do not reach ${v.coveragePct} % coverage. To reach it, add antennas afterwards (start “Keep what is there, add what is missing”).` : "No antenna can be cabled with these limits."];
  if (r.status === "coverage") return ["warn", d ? `${v.coveragePct} % coverage is not reached with these limits. Best found:` : "No antenna can be placed with these limits."];
  if (v.maxEirpDbm != null && r.maxEirpDbm > v.maxEirpDbm + 0.05) return ["warn", `Some antennas are above ${v.maxEirpDbm} dBm. Tick more couplers or attenuators.`];
  if (r.network && !r.network.verified) return ["warn", `The estimate meets every requirement, but the network check fails: ${r.network.problems[0]}`];
  return ["hint", "Every requirement is met in the estimate. Confirm it with the checks below."];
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
export default function AutoDasDesign({ plan, mutate, floorId, cellular, onShowItem }) {
  const [form, setForm] = useState(() => designRequirements(plan));
  const [starts, setStarts] = useState({}); // floorId -> start, when the user chose one
  const [buildingStart, setBuildingStart] = useState("auto"); // several floors: one start for all
  const start = starts[floorId] || defaultStart(plan, floorId);
  const set = (key) => (v) => setForm((f) => ({ ...f, [key]: v }));
  const [coverageTyped, setCoverageTyped] = useState(false); // the warning shows when the user types a high target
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

  // what was typed is remembered for the next time (every kind of run); no prediction depends on it
  const remember = (typed) => {
    const { start: _start, ...keep } = typed; // eslint-disable-line no-unused-vars
    mutate((p) => ({ ...p, cellular: { ...(p.cellular || {}), settings: { ...cellularOf(p).settings, autoDesign: keep } } }));
  };
  const stop = () => {
    cancelAutoDesign();
    setState(null);
  };
  // several floors: one design with one power budget
  const runFloors = async () => {
    const { values, problem } = readRequirements({ ...form, start: "add", antennaModelIds: antennas });
    if (problem) return setState({ floorId, error: problem });
    remember({ ...form, antennaModelIds: antennas });
    cellular.clearProposal();
    setState({ floorId, busy: true });
    try {
      const onProgress = (n) => setState((s) => (s?.busy ? { ...s, progress: n } : s));
      const building = await designFloors(plan, scopeIds, { values, onProgress, start: buildingStart });
      setState(building.problem ? { floorId, error: building.problem } : { floorId, building, sources: plan.sources, cables: plan.cellular?.cables, baseKey: networkKey(plan), appliedFloors: [] });
    } catch (error) {
      if (error.name !== "AbortError") setState({ floorId, error: error.message });
    }
  };
  // marginDb: signal added to the target after a real prediction came out too low
  const run = async (patch = {}, marginDb = 0) => {
    const typed = { ...form, ...patch, start: patch.start || start, antennaModelIds: antennas };
    delete typed.antennaModelId; // one model only: how it was kept before
    const { values, problem } = readRequirements(typed);
    if (problem) return setState({ floorId, error: problem });
    setForm(typed);
    remember(typed);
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
  // an optimised design added to the plan is saved as a scenario; the network it replaces too, when it was not saved.
  // A design that replaced antennas keeps its own numbering (A1… when the old design was removed).
  const addAsScenario = (p, designed, what) => {
    const before = !p.sources.some((s) => s.kind === "cellular") || liveScenario(p) ? p : saveScenario(p, { name: "Before optimisation", kind: scenariosOf(p).length ? "asBuilt" : "other" }).plan;
    let next = put(before, designed.sources, cellularOf(designed).cables);
    if (designed.equipmentSequenceRestart) next = restartDasNumbers(next);
    return saveScenario(next, { name: `Optimised · ${what}`, kind: "optimised" }).plan;
  };
  const apply = () => {
    mutate((p) => addAsScenario(p, result.plan, floorName));
    cellular.clearProposal();
    cellular.predictNewDesign?.();
    setState({ floorId, applied: { sources: plan.sources, cables: cellularOf(plan).cables, ids: [...result.added.antennas, ...result.added.parts], text: `${count(result.design.antennas.length, "antenna")} on ${floorName}` } });
  };
  const applied = state?.floorId === floorId ? state.applied : null;
  const undo = () => {
    mutate((p) => put(p, applied.sources, applied.cables));
    cellular?.predictNewDesign?.();
    setState(null);
  };

  const check = useMemo(() => {
    try {
      return diagnoseFloor(plan, floorId, { minEirpDbm: Number(form.minEirpDbm) });
    } catch {
      return null;
    }
  }, [plan, floorId, form.minEirpDbm]);
  // problems the user can resolve with one choice (feeds, connectors, wall materials)
  const fixes = useMemo(() => {
    try {
      return issueFixes(plan, { floorId });
    } catch {
      return [];
    }
  }, [plan, floorId]);
  // savings the network does not need: each with its options, never applied by itself
  const improvements = useMemo(() => {
    try {
      return issueFixes(plan, { floorId, kinds: IMPROVEMENT_KINDS });
    } catch {
      return [];
    }
  }, [plan, floorId]);
  const fixCabling = () => {
    setStarts((s) => ({ ...s, [floorId]: "rebuild" }));
    setTicked(null);
    run({ start: "rebuild" });
  };
  // repair scope: this floor, the ticked floors, or the whole building
  const [scope, setScope] = useState({ kind: "floor", floorIds: [] });
  const scopeIds = scope.kind === "all" ? plan.floors.map((f) => f.id) : scope.kind === "chosen" ? plan.floors.map((f) => f.id).filter((id) => id === floorId || scope.floorIds.includes(id)) : [floorId];
  // repair the network as it is: the fewest changes; when that cannot pass, the rebuild is designed to compare
  const repair = async () => {
    const { values, problem } = readRequirements({ ...form, start: "rebuild", antennaModelIds: antennas });
    if (problem) return setState({ floorId, error: problem });
    remember({ ...form, antennaModelIds: antennas });
    cellular.clearProposal();
    setState({ floorId, busy: true });
    try {
      const onProgress = (n) => setState((s) => (s?.busy ? { ...s, progress: n } : s));
      const fixed = await repairFloors(plan, scopeIds, values, { onProgress });
      if ((fixed.status === "partial" || fixed.status === "needs-design") && scopeIds.length === 1) {
        const rebuilt = await autoDesign(plan, { floorId, values: { ...values, start: "rebuild" }, onProgress }).catch(() => null);
        if (rebuilt?.design && !rebuilt.problem) fixed.rebuild = rebuilt;
      }
      setState({ floorId, repair: fixed, sources: plan.sources, cables: plan.cellular?.cables });
    } catch (error) {
      if (error.name !== "AbortError") setState({ floorId, error: error.message });
    }
  };
  const repaired = state?.floorId === floorId ? state.repair : null;
  const building = state?.floorId === floorId ? state.building : null;
  const planKey = useMemo(() => (building ? networkKey(plan) : null), [building, plan.sources, plan.cellular?.cables]); // eslint-disable-line react-hooks/exhaustive-deps
  const buildingSame = building && (state.baseKey ? planKey === state.baseKey : state.sources === plan.sources && state.cables === plan.cellular?.cables);
  const repairSame = repaired && state.sources === plan.sources && state.cables === plan.cellular?.cables;
  // fewer antennas, checked on the design's real prediction (one antenna at a time; a new prediction confirms it)
  const [reducing, setReducing] = useState(null); // { text } while it runs, { done } after
  const reduceStop = useRef(null);
  const reduce = async () => {
    const target = building || result;
    const floors = building ? building.floorIds : [floorId];
    const maps = cellular.proposal?.maps;
    if (!target || !hasAntennaMaps(maps, floors)) return;
    const combining = (cellular.rsrpView || maps[floors[0]].rsrpCombining) === "strongest-antenna" ? "max" : "sum";
    const ctl = new AbortController();
    reduceStop.current = ctl;
    setReducing({ text: "Checking which antennas each floor needs…" });
    try {
      const out = await reduceAntennas(target.plan, maps, {
        floorIds: floors, values: target.values, carrier: target.carrier, combining, signal: ctl.signal,
        onProgress: (x) => setReducing({ text: `Trying without ${x.trying} (${count(x.removed, "antenna")} taken out so far)…` }),
      });
      if (!out.removed.length) return setReducing({ done: "No antenna can be taken out: each one is needed for the coverage, a room's minimum or the EIRP limits." });
      const changes = designChanges(plan, out.plan);
      const reduced = { removed: out.removed, floors: out.floors, original: target };
      cellular.clearProposal(); // the reduced design is predicted again by itself, to confirm it
      if (building) {
        const floorsNow = building.floors.map((f) => {
          const r = out.floors.find((x) => x.floorId === f.floorId);
          if (!r || r.after === r.before) return f;
          const rows = eirpRows(out.plan, { floorIds: [f.floorId] }).rows.filter((x) => Number.isFinite(x.eirpDbm));
          const mine = (id) => out.plan.sources.find((x) => x.id === id)?.floorId === f.floorId;
          return { ...f, antennas: changes.added.antennas.filter(mine).length, total: r.after, coveragePct: r.coveredPct, minEirpDbm: rows.length ? Math.min(...rows.map((x) => x.eirpDbm)) : f.minEirpDbm };
        });
        setState((st) => ({ ...st, building: { ...building, plan: out.plan, floors: floorsNow, reduced } }));
      } else {
        const last = out.designs[floorId];
        setState((st) => ({ ...st, result: { ...result, ...last, values: result.values, carrier: result.carrier, marginDb: result.marginDb,
          plan: out.plan, added: changes.added, removed: changes.removed, reduced } }));
      }
      setReducing(null);
    } catch (error) {
      setReducing(error.name === "AbortError" ? null : { done: error.message });
    } finally {
      reduceStop.current = null;
    }
  };
  const undoReduce = (target) => {
    cellular.clearProposal();
    PREDICTED.delete(target.reduced.original); // predicted again (the service keeps that result: quick)
    setState((st) => (building ? { ...st, building: target.reduced.original } : { ...st, result: target.reduced.original }));
  };
  // the same floors as other layouts (coupler chains, splitter tree), side by side; the user picks one
  const [layouts, setLayouts] = useState(null); // { busy, text } | { rows } | { error }
  const compare = async () => {
    const target = building || result;
    if (!target) return;
    setLayouts({ busy: true, text: "Designing the other layouts…" });
    try {
      const rows = await compareLayouts(plan, {
        current: target, floorIds: building ? building.floorIds : [floorId], values: target.values, start: building?.start, building: Boolean(building),
        marginDb: result?.marginDb || 0, onProgress: (label) => setLayouts({ busy: true, text: `Designing: ${label}…` }),
      });
      setLayouts({ rows });
    } catch (error) {
      setLayouts(error.name === "AbortError" ? null : { error: error.message });
    }
  };
  const useLayout = (row) => {
    cellular.clearProposal(); // the chosen layout is predicted by itself
    setState((st) => (building ? { ...st, building: row.result } : { ...st, result: row.result }));
  };
  const shownTarget = building || result;
  const layoutRows = layouts?.rows?.some((r) => r.result === shownTarget) ? layouts : layouts?.busy || layouts?.error ? layouts : null;
  const reduceProps = { reducing, onReduce: reduce, onStopReduce: () => reduceStop.current?.abort(), onUndoReduce: undoReduce,
    layouts: layoutRows, onCompare: compare, onUseLayout: useLayout };
  const applyRepair = () => {
    mutate((p) => put(p, repaired.plan.sources, cellularOf(repaired.plan).cables));
    cellular?.predictNewDesign?.();
    const where = repaired.floorIds.length > 1 ? count(repaired.floorIds.length, "floor") : floorName;
    setState({ floorId, applied: { sources: plan.sources, cables: cellularOf(plan).cables, ids: [], text: `${count(repaired.changes.length, "change")} on ${where}` } });
  };

  return (
    <div className="auto-das" data-auto-das>
      {plan.floors.length > 1 && (
        <div className="inspector-fields" data-auto-scope>
          <Field label="Floors" value={scope.kind} options={Object.keys(SCOPES)} optionLabels={SCOPES} onChange={(kind) => setScope((s) => ({ ...s, kind }))}
            description="Design and Repair work on these floors together, with one power budget: a part on one floor may change for antennas on another." />
          {scope.kind === "chosen" && (
            <div className="auto-das-feeds" data-auto-scope-floors>
              {plan.floors.map((f) => (
                <label className="check" key={f.id}>
                  <input type="checkbox" disabled={f.id === floorId} checked={f.id === floorId || scope.floorIds.includes(f.id)}
                    onChange={(e) => setScope((s) => ({ ...s, floorIds: e.target.checked ? [...s.floorIds, f.id] : s.floorIds.filter((id) => id !== f.id) }))} />
                  <span>{f.name || f.id}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      )}
      <NetworkCheck check={check} floorName={floorName} busy={state?.busy} onFix={fixCabling} onRepair={repair} minEirpDbm={Number(form.minEirpDbm)}
        onLocate={onShowItem && ((item) => onShowItem(floorId, item))} />
      <IssueFixes plan={plan} issues={fixes} mutate={mutate} title={`Resolve before designing · ${floorName}`} />
      <IssueFixes plan={plan} issues={improvements} mutate={mutate} title={`Optional improvements · ${floorName}`} folded />
      {building && (
        <BuildingResult plan={plan} b={building} same={buildingSame} floorId={floorId} cellular={cellular} view={state.view || "new"} onView={showView} {...reduceProps}
          onApply={() => {
            mutate((p) => addAsScenario(p, building.plan, count(building.floorIds.length, "floor")));
            cellular?.clearProposal?.();
            cellular?.predictNewDesign?.();
            setState({ floorId, applied: { sources: plan.sources, cables: cellularOf(plan).cables, ids: [], text: `Design of ${count(building.floorIds.length, "floor")}` } });
          }}
          appliedFloors={state.appliedFloors || []}
          onApplyFloor={(fId) => {
            // one floor (and what feeds it) from the design; the other floors stay and can be added after
            const { plan: withFloor, upstreamChanged } = applyDesignedFloor(plan, building.plan, fId);
            const name = plan.floors.find((f) => f.id === fId)?.name || "floor";
            const next = addAsScenario(plan, withFloor, name);
            mutate(() => next);
            cellular?.clearProposal?.();
            cellular?.predictNewDesign?.();
            const others = [...new Set(upstreamChanged.map((s) => plan.floors.find((f) => f.id === s.floorId)?.name).filter(Boolean))];
            setState((st) => ({
              ...st,
              baseKey: networkKey(next),
              appliedFloors: [...(st.appliedFloors || []), fId],
              floorNote: `${name} added.${upstreamChanged.length ? ` ${count(upstreamChanged.length, "part")} feeding it changed too (${others.join(", ")}).` : ""}`,
            }));
          }}
          floorNote={state.floorNote}
          onDiscard={() => setState(null)} />
      )}
      {repaired && (
        <RepairResult plan={plan} r={repaired} same={repairSame} onApply={applyRepair} onDiscard={() => setState(null)}
          onRebuild={() => { setStarts((s) => ({ ...s, [floorId]: "rebuild" })); setState((st) => ({ ...st, repair: null, result: repaired.rebuild, view: "new" })); }} />
      )}
      <div className="inspector-fields">
        {scopeIds.length > 1 ? (
          <Field label={`Start (${scopeIds.length} floors)`} value={buildingStart} options={Object.keys(BUILDING_STARTS)} optionLabels={BUILDING_STARTS}
            onChange={setBuildingStart}
            description="Each floor is fed through its own riser or shaft; a cable never changes floor outside a shaft. “Rebuild” redoes every floor's splitters and cables with the antennas kept." />
        ) : (
          <Field label={`Start (${floorName})`} value={start} options={Object.keys(DESIGN_STARTS)} optionLabels={DESIGN_STARTS}
            onChange={(v) => { setStarts((s) => ({ ...s, [floorId]: v })); setTicked(null); }} />
        )}
        {scopeIds.length > 1 ? null : outputs.length > 0 ? (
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
        <Field label="Coverage (%)" type="number" min={1} value={form.coveragePct} onChange={(v) => { setCoverageTyped(true); set("coveragePct")(v); }}
          description="Share of the floor area at or above the signal level. 95 % is a common design target; above 98 % the last corners (toilets, small rooms behind concrete) need many more antennas." />
        <Field label="Every room at least (%)" type="number" min={1} value={form.roomMinPct ?? ""} allowEmpty placeholder="No minimum" onChange={set("roomMinPct")}
          description="Optional: no room may have less coverage than this." />
        <Field label="EIRP balance window (dB)" type="number" min={0} value={form.balanceDb ?? ""} allowEmpty placeholder="No limit" onChange={set("balanceDb")}
          description="Optional: preferred most difference between the strongest and weakest antenna." />
        <Field label="Signal level (dBm)" type="number" value={form.rsrpDbm} onChange={set("rsrpDbm")} description="RSRP that counts as covered, for every band." />
        {!cablesOnly(start) && (
          <Field label="Minimum distance between antennas (m)" type="number" min={0} value={form.minSpacingM} onChange={set("minSpacingM")} />
        )}
        <Field label="Minimum distance between splitters and couplers (m)" type="number" min={0} value={form.partSpacingM ?? ""} onChange={set("partSpacingM")}
          description="A layout choice for new parts (not a standard). Parts joined at one junction and parts at a riser may stand closer." />
      </div>
      {coverageTyped && Number(form.coveragePct) > 98 && (
        <p className="warn" data-auto-coverage-cost>
          {Number(form.coveragePct)} % coverage: every corner must be covered, which can take up to twice the antennas of a 95 % design.
          Use it only when the client asks for it; “Every room at least” keeps rooms covered with fewer antennas.
        </p>
      )}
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
          <Field label="SINR at least (dB)" type="number" value={form.sinrDb ?? ""} allowEmpty placeholder="Not checked" onChange={set("sinrDb")}
            description="Optional: checked on the real prediction (interference from the other cells it knows), on the asked coverage share." />
          <Field label="Leakage outside at most (dBm)" type="number" value={form.leakDbm ?? ""} allowEmpty placeholder="Not checked" onChange={set("leakDbm")}
            description="Optional: the strongest RSRP the prediction gives outside the building outline." />
          <Field label="Phone power (dBm)" type="number" value={form.uePowerDbm} onChange={set("uePowerDbm")} description="Uplink check: 23 dBm = power class 3 (3GPP TS 36.101 / 38.101-1)." />
          <Field label="BTS noise figure (dB)" type="number" value={form.btsNoiseFigureDb} onChange={set("btsNoiseFigureDb")} description="Uplink check: from the BTS datasheet; 5 dB is a planning assumption." />
          <Field label="Uplink SINR needed (dB)" type="number" value={form.ulSinrDb} onChange={set("ulSinrDb")} description="Uplink check: SINR the BTS needs at the cell edge (one resource block); a planning assumption." />
          <Field label="Longest cable run (m)" type="number" min={1} value={form.maxRunM} allowEmpty placeholder="No limit" onChange={set("maxRunM")} />
        </div>
      </details>
      <div className="button-row">
        {scopeIds.length > 1 ? (
          <button type="button" className="primary" disabled={state?.busy} onClick={runFloors} data-auto-run-floors>
            {state?.busy ? "Designing…" : `Design ${scopeIds.length} floors`}
          </button>
        ) : (
          <button type="button" className="primary" disabled={state?.busy || !used.length} onClick={() => run()} data-auto-run>
            {state?.busy ? "Designing…" : "Design this floor"}
          </button>
        )}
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
        <AutoDasResult plan={plan} floorId={floorId} result={result} same={same} cellular={cellular} onApply={apply} view={state.view || "new"} onView={showView} {...reduceProps}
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
const SCOPES = { floor: "This floor", chosen: "Ticked floors", all: "Whole building" };

export function NetworkCheck({ check, floorName, busy, onFix, onRepair, onLocate, minEirpDbm = null, scope = { kind: "floor", floorIds: [] }, onScope = () => {}, floors = [], floorId }) {
  if (!check || (!check.causes.length && !check.antennas.length)) return null;
  // optional savings are listed with their options below (Optional improvements), not as faults
  const shown = check.causes.filter((c) => c.level !== "improve");
  const fixable = shown.some((c) => c.fix === "rebuild" || c.level === "error" || c.level === "warn");
  const met = !fixable && check.antennas.length > 0;
  return (
    <section className="auto-das-check" data-auto-check={met ? "met" : "problems"} aria-label="Network check">
      <h4 className="auto-das-head">Network check · {floorName}</h4>
      {met && (
        <p className="hint" data-auto-check-met>
          <strong>✓ Requirements met</strong>: every antenna on {floorName} is fed and at or above the {minEirpDbm ?? "minimum"}{minEirpDbm != null ? " dBm" : ""} EIRP. Nothing needs repairing.
        </p>
      )}
      {shown.length > 0 && (
        <ul className="m-0 pl-4">
          {shown.map((c) => <li key={c.text} className={c.level === "info" ? "hint" : c.level === "error" ? "error" : "warn"}>
            {c.text}{onLocate && c.locate && <button type="button" onClick={() => onLocate(c.locate)}>Locate</button>}
          </li>)}
        </ul>
      )}
      {fixable && !check.antennas.length && (
        // Repair and Rebuild work on antennas that are already placed
        <p className="hint" data-auto-check-empty>No antennas on {floorName} yet, so there is nothing to repair: use <strong>Design this floor</strong> below to make the network.</p>
      )}
      {fixable && check.antennas.length > 0 && (
        <>
          <div className="button-row">
          {onRepair && (
            <button type="button" className="primary" disabled={busy} onClick={onRepair} data-auto-repair
              title="Keeps the network as it is and changes as few parts as possible: coupler values, splitter sizes, splitter ↔ coupler, cable types, moving a branch to a free output, taking out parts that only cost loss">
              Repair (simplest changes first)
            </button>
          )}
          <button type="button" disabled={busy} onClick={onFix} data-auto-fix
            title="Keeps every antenna where it is; removes this floor's splitters, couplers and cables and designs new ones from the strongest output (through the shaft when there is one)">
            Rebuild the cabling (keep antennas)
          </button>
          </div>
        </>
      )}
    </section>
  );
}

/** The traceable record of a result, as CSV. */
function RecordButton({ plan, result, kind }) {
  const save = () => downloadBlob(new Blob([optimiserReportCsv(plan, result, kind)], { type: "text/csv" }), `das-${kind}-record.csv`);
  const full = () => downloadBlob(new Blob([JSON.stringify(optimiserRecordJson(plan, result, kind, { assumptions: REPAIR_ASSUMPTIONS }), null, 1)], { type: "application/json" }), `das-${kind}-record.json`);
  return (
    <>
      <button type="button" onClick={save} data-auto-record title="What was asked, every change, each antenna before and after, and the checks">Download record (CSV)</button>
      <button type="button" onClick={full} data-auto-record-json title="Input network, catalogue, engine, assumptions, every edit and the checks: enough to reproduce this result">Download full record (JSON)</button>
    </>
  );
}

/** The uplink check: ✓ or how much shorter the uplink reaches. */
function UplinkVerified({ uplink }) {
  if (!uplink?.rows?.length) return null;
  const a = uplink.assumptions;
  return (
    <div className={uplink.verified ? "hint" : "warn"} data-auto-uplink={uplink.verified ? "verified" : "failed"}>
      <strong>{uplink.verified ? "✓ Uplink balanced" : "✗ Uplink is the limit"}</strong>
      {uplink.verified
        ? ` — a phone at the coverage edge reaches the BTS with ${one(Math.min(...uplink.rows.map((r) => r.marginDb)))} dB to spare (${a.uePowerDbm} dBm phone, BTS noise figure ${a.btsNoiseFigureDb} dB, ${a.ulSinrDb} dB SINR).`
        : <ul>{uplink.problems.slice(0, 6).map((t) => <li key={t}>{t}</li>)}</ul>}
    </div>
  );
}

/** The link-budget check of a design or repair: ✓ or the reasons it fails. */
function NetworkVerified({ network, uplink }) {
  if (!network) return null;
  return (<>
    <UplinkVerified uplink={uplink} />
    <div className={network.verified ? "hint" : "warn"} data-auto-network={network.verified ? "verified" : "failed"}>
      <strong>{network.verified ? "✓ Network verified" : "✗ Network not verified"}</strong>
      {network.verified
        ? ` — link budget of ${count(network.bands, "band")}: every antenna between the minimum and maximum EIRP, no wiring errors, no part above its power rating.`
        : <ul>{network.problems.slice(0, 8).map((t) => <li key={t}>{t}</li>)}{network.problems.length > 8 && <li>… {network.problems.length - 8} more</li>}</ul>}
    </div>
  </>);
}

// the weakest band of each antenna
const worstByAntenna = (rows) => {
  const m = new Map();
  for (const r of rows || []) if (r.eirpDbm != null && (!m.has(r.antennaId) || r.eirpDbm < m.get(r.antennaId).eirpDbm)) m.set(r.antennaId, r);
  return m;
};

const FLOOR_HOW = { add: "Antennas added", placed: "Placed antennas cabled", rebuild: "Cabling rebuilt", new: "New design", kept: "Kept as it is" };

/** A design of several floors: each floor, the backbone, the balancing changes and the checks. */
export function BuildingResult({ plan, b, same, onApply, onDiscard, onApplyFloor = null, appliedFloors = [], floorNote = null, floorId = null, cellular = null, view = "new", onView = () => {}, ...reduceProps }) {
  const v = b.values;
  // the real prediction of each floor (once it is done), else the design estimate
  const maps = cellular?.proposalValid && cellular.proposal?.maps;
  const real = useMemo(() => {
    const out = {};
    if (maps) for (const f of b.floors) if (maps[f.floorId]) out[f.floorId] = predictedResult(plan, f.floorId, withRsrpView(maps[f.floorId], cellular.rsrpView), v);
    return out;
  }, [maps, cellular?.rsrpView, b]); // eslint-disable-line react-hooks/exhaustive-deps
  const metOf = (f) => {
    const r = real[f.floorId];
    if (!r) return f.met;
    return !f.problem && r.verified && !(f.minEirpDbm != null && f.minEirpDbm < v.minEirpDbm - 0.05);
  };
  const allReal = b.floors.every((f) => real[f.floorId]);
  const ok = b.floors.every(metOf) && b.network.verified;
  return (
    <section className="auto-das-result" role="status" data-auto-building={ok ? "ok" : "short"}>
      <p className={ok ? "hint" : "warn"}><strong>{ok ? `Every floor meets the requirements (${count(b.floorIds.length, "floor")}, one power budget${allReal ? ", real prediction" : ""}).` : "Not every floor meets the requirements: see below."}</strong></p>
      {b.backbone && <p className="hint">{b.backbone}</p>}
      <ul className="design-cards" aria-label="Each floor of the design" data-auto-building-floors>
        {b.floors.map((f) => {
          const added = appliedFloors.includes(f.floorId);
          const lowCov = f.coveragePct != null && f.coveragePct < v.coveragePct - 0.05;
          return (
            <li key={f.floorId} className={`design-card${metOf(f) ? "" : " short"}`} data-auto-building-floor={f.floorId}>
              <div className="design-card-head">
                <strong>{metOf(f) ? "✓" : "✗"} {f.name}</strong>
                {added && <span className="design-card-badge">Added</span>}
              </div>
              <div className="design-card-meta" title={f.note || undefined}>{FLOOR_HOW[f.start] || "–"}{f.note ? " *" : ""}{f.feed ? ` · fed from ${f.feed}` : ""}</div>
              <dl className="design-card-stats">
                <div><dt>Antennas</dt><dd>{f.total != null && f.total !== (f.antennas ?? 0) ? `${f.total} (${f.antennas ?? 0} new)` : `${f.antennas ?? 0} new`}</dd></div>
                <div><dt>Coverage (estimate)</dt><dd className={f.coveragePct == null ? undefined : lowCov ? "bad" : "good"}>{f.coveragePct == null ? "–" : `${one(f.coveragePct)} %`}</dd></div>
                <div><dt>Coverage (real)</dt><dd className={real[f.floorId] ? (real[f.floorId].verified ? "good" : "bad") : undefined} title={real[f.floorId]?.problems.join(" ") || undefined} data-auto-real={f.floorId}>
                  {real[f.floorId] ? `${one(real[f.floorId].coveredPct)} %` : "–"}</dd></div>
                <div><dt>Lowest EIRP</dt><dd>{f.problem || (f.minEirpDbm == null ? "–" : `${one(f.minEirpDbm)} dBm`)}</dd></div>
              </dl>
              {onApplyFloor && (
                <div className="design-card-actions">
                  <button type="button" disabled={!same || added} onClick={() => onApplyFloor(f.floorId)} data-auto-building-apply-floor={f.floorId}
                    title="Adds this floor's antennas, parts and cables, and the parts that feed it, as designed. The other floors stay as they are.">
                    {added ? "✓ Added" : "Add this floor"}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {floorNote && <p className="hint" data-auto-floor-note>{floorNote}</p>}
      {b.floors.filter((f) => f.note).map((f) => <p className="hint" key={`n-${f.floorId}`}>* {f.name}: {f.note}</p>)}
      {b.audit && (
        <div className={b.audit.ok ? "hint" : "warn"} data-auto-install={b.audit.ok ? "ok" : "failed"}>
          <strong>{b.audit.ok ? "✓ Installation rules met" : "✗ Installation rules not met"}</strong>
          {b.audit.ok
            ? " — every cable changes floor only through a riser or shaft, thin cable only for drops (≤ 20 m), few bends, splitters and couplers spread out."
            : <ul>{b.audit.problems.slice(0, 8).map((t) => <li key={t}>{t}</li>)}{b.audit.problems.length > 8 && <li>… {b.audit.problems.length - 8} more</li>}</ul>}
        </div>
      )}
      {b.audit?.existing?.length > 0 && (
        <details className="warn" data-auto-install-existing>
          <summary>Already in the plan before this design: {count(b.audit.existing.length, "installation problem")}</summary>
          <ul>{b.audit.existing.slice(0, 8).map((t) => <li key={t}>{t}</li>)}{b.audit.existing.length > 8 && <li>… {b.audit.existing.length - 8} more</li>}</ul>
          <p className="hint">Choose “Rebuild every floor's cabling” to redo them, or fix them by hand.</p>
        </details>
      )}
      {b.repair?.changes?.length > 0 && (
        <details data-auto-building-repair>
          <summary>Balanced together: {count(b.repair.changes.length, "change")} across the floors</summary>
          <ol className="hint">{b.repair.changes.map((c) => <li key={c.key}>{c.text}</li>)}</ol>
        </details>
      )}
      <NetworkVerified network={b.network} uplink={b.uplink} />
      <small className="hint">{allReal ? "✓ and ✗ follow the real prediction of each floor (the weakest band); the estimate is the design engine’s quick check." : "The real prediction of every designed floor runs by itself; until it is done, ✓ and ✗ follow the design estimate."}</small>
      <div className="segmented" aria-label="Plan shows" data-auto-view>
        {[["old", "Now"], ["new", "New design"]].map(([id, label]) => (
          <button type="button" key={id} className={view === id ? "active" : undefined} aria-pressed={view === id} disabled={!same}
            onClick={() => onView(id)}>{label}</button>
        ))}
      </div>
      {!same && <p className="warn">The plan changed since this design. Design again.</p>}
      {cellular && b.carrier && floorId && b.floorIds.includes(floorId) && (
        <DesignHeatMap plan={plan} floorId={floorId} floorIds={b.floorIds} result={b} same={same} cellular={cellular} onRun={() => onView("new")} {...reduceProps} />
      )}
      <div className="button-row">
        <button type="button" className="primary" disabled={!same || appliedFloors.length === b.floors.length} onClick={onApply} data-auto-building-apply>{appliedFloors.length ? "Add the other floors" : "Add all floors"}</button>
        <RecordButton plan={plan} result={b} kind="building" />
        <button type="button" onClick={onDiscard}>Discard</button>
      </div>
    </section>
  );
}

/** A repair: what it changes, in order, each antenna before and after, and the check. */
export function RepairResult({ plan, r, same, onApply, onDiscard, onRebuild }) {
  const v = r.values;
  if (r.status === "blocked") return <section className="auto-das-result" data-auto-repair-result="blocked"><p className="error">Cannot repair: {r.problems.join(" ")}</p></section>;
  if (r.status === "empty" || r.status === "needs-design")
    return (
      <section className="auto-das-result" role="status" data-auto-repair-result={r.status}>
        <p className="warn"><strong>{r.problems.join(" ")}</strong></p>
        {r.rebuild && (
          <p className="hint" data-auto-rebuild>
            Level 4, full redesign (needs your approval): a new cabling design gives every antenna at least {one(r.rebuild.minEirpDbm)} dBm. Nothing is changed until you apply it.{" "}
            <button type="button" onClick={onRebuild}>Review the full redesign</button>
          </p>
        )}
        {!r.rebuild && <p className="hint">Use Design below to make the network for {r.floorIds.length > 1 ? "these floors" : "this floor"}.</p>}
        <div className="button-row"><button type="button" onClick={onDiscard}>Close</button></div>
      </section>
    );
  const before = worstByAntenna(r.before);
  const after = worstByAntenna(r.after);
  const short = r.unmet.filter((u) => u.low);
  const text = r.status === "in-range"
    ? "Nothing to repair: every antenna is already inside the EIRP window."
    : r.status === "fixed"
      ? `Repaired with ${count(r.changes.length, "change")}: every antenna on every band meets the requirements.`
      : `Best repair: ${count(r.changes.length, "change")}, but ${count(new Set(r.unmet.map((u) => u.antennaId)).size, "antenna")} still ${short.length ? `short (${[...new Map(short.map((u) => [u.antennaId, u])).values()].slice(0, 4).map((u) => (u.unfed ? `${u.name} no cable` : `${u.name} ${u.gapDb} dB`)).join(", ")})` : "outside the window"}${v.balanceDb != null && r.spreadDb > v.balanceDb + 0.05 ? `; EIRP spread ${one(r.spreadDb)} dB` : ""}. Changing parts of this network cannot reach it.`;
  const plainRows = [...before.values()].map((b) => ({ ...b, after: after.get(b.antennaId)?.eirpDbm }));
  const floorName = (id) => plan.floors.find((f) => f.id === id)?.name || "";
  const many = (r.floorIds || []).length > 1;
  const min = v.minEirpDbm;
  return (
    <section className="auto-das-result" role="status" data-auto-repair-result={r.status}>
      <p className={r.status === "partial" ? "warn" : "hint"}><strong>{text}</strong></p>
      {r.status === "partial" && short.some((u) => !u.unfed) && (() => {
        const gap = Math.max(...short.filter((u) => !u.unfed).map((u) => u.gapDb));
        return (
          <ul className="hint" data-auto-repair-options>
            <li>Every antenna passes with {one(gap)} dB more at the source: raise the radio unit power by {one(gap)} dB if it has that headroom.</li>
            <li>Or lower the minimum EIRP to {one(v.minEirpDbm - gap)} dBm and check the coverage with the prediction.</li>
            <li>Or feed the short antennas from a point nearer the source, or add antennas so each needs less power.</li>
            {(r.floorIds || []).length === 1 && plan.floors.length > 1 && <li>A part on another floor (the riser feeding this floor) may need to change: set Floors to Whole building and repair again.</li>}
          </ul>
        );
      })()}
      {r.status === "partial" && r.rebuild && (
        <p className="hint" data-auto-rebuild>
          Level 4, full redesign (needs your approval): no local repair passes. Rebuilding this floor's cabling (antennas kept) gives every antenna at least {one(r.rebuild.minEirpDbm)} dBm,
          but replaces {count(r.rebuild.removed.length, "splitter/coupler")} and their cables. Nothing is changed until you apply it.{" "}
          <button type="button" onClick={onRebuild}>Review the full redesign</button>
        </p>
      )}
      {r.levels?.length > 0 && r.status !== "in-range" && (
        <p className="hint" data-auto-repair-levels>
          {r.levels.map((l) => `Level ${l.level} (${l.name}): ${l.status === "fixed" ? "passes" : l.status === "blocked" ? "could not run" : l.status === "nothing to try" ? "no local change possible" : `${count(l.unmet, "antenna/band")} short`}`).join(" · ")}
          {r.status === "fixed" && r.level > 1 ? ` — level ${r.level} used because the simpler levels fall short.` : ""}
        </p>
      )}
      {r.changes.length > 0 && [1, 2, 3].filter((n) => r.changes.some((c) => (c.level ?? 1) === n)).map((n) => (
        <div key={n} data-auto-repair-level={n}>
          <strong className="hint">Level {n}: {LEVEL_NAMES[n]}</strong>
          <ol className="hint" data-auto-repair-changes>{r.changes.filter((c) => (c.level ?? 1) === n).map((c) => <li key={c.key}>{c.text}</li>)}</ol>
        </div>
      ))}
      {r.status !== "in-range" && plainRows.length > 0 && (
        <table className="mini-table" aria-label="EIRP per antenna before and after the repair">
          <thead><tr><th>Antenna</th>{many && <th>Floor</th>}<th>Now</th><th>Repaired</th></tr></thead>
          <tbody>
            {plainRows.map((a) => (
              <tr key={a.antennaId}>
                <th>{a.name}</th>
                {many && <td>{floorName(a.floorId)}</td>}
                <td className={a.eirpDbm < min - 0.05 ? "bad" : "good"}>{one(a.eirpDbm)} dBm</td>
                <td className={!(a.after >= min - 0.05) ? "bad" : "good"}>{one(a.after)} dBm</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {r.status !== "in-range" && <NetworkVerified network={r.network} uplink={r.uplink} />}
      {r.changes.length > 0 && <small className="hint">The coverage is not re-checked here: after applying, run the prediction to confirm (RF check).</small>}
      {!same && <p className="warn">The plan changed since this repair. Repair again.</p>}
      <div className="button-row">
        {r.changes.length > 0 && <button type="button" className={r.status === "fixed" ? "primary" : undefined} disabled={!same} onClick={onApply} data-auto-repair-apply>Apply {count(r.changes.length, "change")}</button>}
        {r.changes.length > 0 && <RecordButton plan={plan} result={r} kind="repair" />}
        <button type="button" onClick={onDiscard}>Discard</button>
      </div>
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

export function AutoDasResult({ plan, floorId, result: r, same, cellular, view = "new", onView = () => {}, onApply, onDiscard, onAlternative, onImprove, onBetter = () => {}, ...reduceProps }) {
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
  const weakest = (r.rooms || []).reduce((w, x) => (!w || x.coveredPct < w.coveredPct ? x : w), null);
  const high = v.maxEirpDbm != null && r.maxEirpDbm > v.maxEirpDbm + 0.05;
  // short of power on one floor: how much, and the part before it to change
  const feedHere = r.status === "power" && r.plan && Number.isFinite(r.shortDb)
    ? [...(r.feeds || [])].sort((x, y) => Math.max(...Object.values(y.power)) - Math.max(...Object.values(x.power)))[0] : null;
  const upstream = feedHere ? upstreamDiagnosis(r.plan, { floorId: r.floorId, feedId: feedHere.componentId, feedPort: feedHere.portId }, v, r.shortDb) : null;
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
      {upstream && (
        <p className="hint" data-auto-upstream>
          {upstream} Designing this floor alone never changes other floors: run it for the whole building to re-tune the backbone (every floor's result is shown before anything is added).
        </p>
      )}
      {d && (
        <>
          <table className="mini-table">
            <thead><tr><th></th><th>Asked</th><th>Design</th></tr></thead>
            <tbody>
              {row(r.marginDb > 0 ? `Coverage (estimate, ${one(r.marginDb)} dB stricter)` : "Coverage (estimate)", `≥ ${v.coveragePct} %`, `${one(d.coveragePct)} %`, d.coveragePct < v.coveragePct - 0.05)}
              {v.roomMinPct != null && row("Weakest room (estimate)", `≥ ${v.roomMinPct} %`, weakest ? `${one(weakest.coveredPct)} % (${weakest.name})` : "–", Boolean(weakest?.short))}
              {row("Lowest EIRP", `≥ ${v.minEirpDbm} dBm`, `${one(r.minEirpDbm)} dBm`, low)}
              {v.balanceDb != null && row("EIRP spread", `≤ ${v.balanceDb} dB`, `${one(r.maxEirpDbm - r.minEirpDbm)} dB`, r.maxEirpDbm - r.minEirpDbm > v.balanceDb + 0.05)}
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
          <NetworkVerified network={r.network} uplink={r.uplink} />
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
          <DesignHeatMap plan={plan} floorId={floorId} result={r} same={same} cellular={cellular} onImprove={onImprove} onRun={() => onView("new")} {...reduceProps} />
          <div className="button-row">
            <button type="button" className="primary" disabled={!same} onClick={onApply} data-auto-apply>Add to plan</button>
            <RecordButton plan={plan} result={r} kind="design" />
            <button type="button" onClick={onDiscard}>Discard</button>
          </div>
        </>
      )}
    </section>
  );
}

// the current design next to the other layouts: what each needs, its lowest EIRP and coverage
function LayoutTable({ result, layouts, onCompare, onUse }) {
  if (!layouts) return <button type="button" onClick={onCompare} data-auto-compare>Compare layouts (coupler chains, splitter tree)</button>;
  if (layouts.busy) return <p className="hint" data-auto-compare>{layouts.text}</p>;
  if (layouts.error) return <p className="error" data-auto-compare>{layouts.error}</p>;
  return (
    <div data-auto-compare>
      <table className="mini-table" aria-label="Layouts compared">
        <thead><tr><th>Layout</th><th>Antennas</th><th>Splitters</th><th>Couplers</th><th>New cable</th><th>Lowest EIRP</th><th>Coverage (estimate)</th><th>Longest coupler chain</th><th></th></tr></thead>
        <tbody>
          {layouts.rows.map((row) => (
            <tr key={row.layout} className={row.result === result ? "active" : undefined}>
              <th>{row.met ? "✓" : row.problem ? "–" : "✗"} {row.label}</th>
              {row.problem ? <td colSpan={7}>{row.problem}</td> : (<>
                <td>{row.figures.antennas}</td>
                <td>{row.figures.splitters}</td>
                <td>{row.figures.couplers}</td>
                <td>{one(row.figures.cableM)} m</td>
                <td>{row.figures.minEirpDbm == null ? "–" : `${one(row.figures.minEirpDbm)} dBm`}</td>
                <td>{row.coveragePct == null ? "–" : `${one(row.coveragePct)} %`}</td>
                <td className={row.figures.longestChain > 6 ? "bad" : undefined}>{row.figures.longestChain}</td>
              </>)}
              <td>{row.result === result ? "Shown" : row.result ? <button type="button" onClick={() => onUse(row)}>Use</button> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <small className="hint">Each layout is designed for the same requirements; “Use” shows it on the plan and runs its real prediction. More than about 6 couplers in a row is marked: each adds loss, and one fault darkens everything after it.</small>
    </div>
  );
}

// the designs whose real prediction was started (so closing the panel does not start it again)
const PREDICTED = new WeakSet();
// the real prediction of the design, on the plan, before it is added
function DesignHeatMap({ plan, floorId, floorIds = null, result, same, cellular, onImprove = null, onRun, reducing = null, onReduce = null, onStopReduce = () => {}, onUndoReduce = () => {},
  layouts = null, onCompare = null, onUseLayout = () => {} }) {
  const p = cellular.proposal;
  const running = Boolean(p && !p.maps && !p.error);
  const map = cellular.proposalValid ? p.maps?.[floorId] : null;
  const shown = Boolean(map);
  const { carrier, values } = result; // the band that arrives weakest
  const stats = useMemo(() => (map ? predictedResult(plan, floorId, withRsrpView(map, cellular.rsrpView), values) : null), [map, cellular.rsrpView, floorId, values]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = () => {
    onRun();
    if (cellular.carrierId !== carrier.id) cellular.setCarrierId(carrier.id);
    cellular.runProposal({ plan: result.plan, floorIds: floorIds || [floorId], carrierId: carrier.id, label: "Automatic DAS design", perAntenna: true });
  };
  // a new design: its real prediction starts by itself (once; "Predict again" runs it again)
  useEffect(() => {
    if (!same || p || cellular.busy || PREDICTED.has(result)) return;
    PREDICTED.add(result);
    run();
  }, [result, same, p, cellular.busy]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div data-auto-heat>
      <div className="button-row">
        <button type="button" disabled={!same || running || cellular.busy} onClick={run}>
          {running ? `Predicting… (${p.phase})` : shown ? "Predict again" : "Show heat map"}
        </button>
        {running && <button type="button" onClick={cellular.cancelProposal}>Cancel</button>}
      </div>
      {p?.error && <p className="error">{p.error}</p>}
      {result.reduced && (
        <p className="hint" data-auto-reduced>
          <strong>{count(result.reduced.removed.length, "antenna")} taken out</strong> ({result.reduced.removed.slice(0, 8).map((x) => x.name).join(", ")}{result.reduced.removed.length > 8 ? ", …" : ""}):{" "}
          {result.reduced.floors.filter((f) => f.after !== f.before).map((f) => `${plan.floors.find((x) => x.id === f.floorId)?.name || f.floorId} ${f.before} → ${f.after}`).join(", ")}.
          Each one was checked on the real prediction (coverage, every room, EIRP on every band); the new prediction {running ? "is confirming it now" : "confirms it below"}.{" "}
          <button type="button" onClick={() => onUndoReduce(result)} data-auto-reduce-undo>Undo</button>
        </p>
      )}
      {onReduce && !running && same && cellular.proposalValid && (
        <div data-auto-reduce>
          {reducing?.text
            ? <p className="hint">{reducing.text} <button type="button" onClick={onStopReduce}>Stop</button></p>
            : hasAntennaMaps(p?.maps, floorIds || [floorId])
              ? <button type="button" onClick={onReduce} data-auto-reduce-run>Remove extra antennas (checked on this prediction)</button>
              : <p className="hint">Predict again to check which antennas could be taken out (this prediction has no map per antenna).</p>}
          {reducing?.done && <p className="hint">{reducing.done}</p>}
        </div>
      )}
      {onCompare && same && <LayoutTable result={result} layouts={layouts} onCompare={onCompare} onUse={onUseLayout} />}
      {!stats && !running && <p className="hint" data-auto-rf="unchecked"><strong>RF not verified yet</strong> — the coverage above is an estimate. The real prediction ({carrierLabel(carrier)}, the band that arrives weakest) starts by itself; “Show heat map” runs it again.</p>}
      {stats && (
        <div className={stats.verified ? "hint" : "warn"} data-auto-rf={stats.verified ? "verified" : "failed"}>
          <p data-auto-predicted>
            <strong>{stats.verified ? "✓ RF verified" : "✗ RF not verified"}: {one(stats.coveredPct)} % ≥ {values.rsrpDbm} dBm</strong> (real prediction, {carrierLabel(carrier)}){" "}
            {stats.shortDb > 0 && result.status === "ok" && onImprove && <button type="button" onClick={() => onImprove(stats.shortDb)} data-auto-improve>Improve to {values.coveragePct} %</button>}
          </p>
          {stats.verified && (stats.sinrPct != null || stats.leakDbm != null) && (
            <small>{stats.sinrPct != null && `SINR ≥ ${values.sinrDb} dB on ${one(stats.sinrPct)} %. `}{stats.leakDbm != null && `Strongest signal outside: ${one(stats.leakDbm)} dBm.`}</small>
          )}
          {!stats.verified && <ul>{stats.problems.map((t) => <li key={t}>{t}</li>)}</ul>}
        </div>
      )}
    </div>
  );
}
