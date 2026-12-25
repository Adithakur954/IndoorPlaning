// Cellular (IBS/DAS) prediction: its own runs, results and map, separate from
// the Wi-Fi prediction (useRayTracedPrediction) and optimiser. The project
// keeps the latest run of each carrier in plan.savedResults.cellular, so
// switching carriers shows its map without simulating again.
import { useEffect, useMemo, useRef, useState } from "react";
import { buildSceneZip } from "../utils/sceneExport.js";
import { getMap, getSimulation, uploadScene, waitForSimulation } from "../services/simulation.js";
import { deleteJob } from "../services/maintenance.js";
import { evaluateDasBudget, licensedFeatures, submitDasDesign } from "../services/cellular.js";
import { cellularStamp, cellularStampMatches, isMissingResult } from "../utils/savedResults.js";
import { dasBudgetInput, dasDesignInput } from "../infra/cellular/designInput.js";
import { cellularCoverageThreshold, cellularOf, mapRanges } from "../infra/cellular/model.js";
import { cellularPredictionCells, withRsrpView } from "../infra/cellular/mapCells.js";
import { DIFFERENCE_RANGES, cellularDifference, cellularFloorArea, cellularMapStatistics } from "../infra/cellular/mapStatistics.js";
import { useDasComparison } from "./useDasComparison.js";
import { carrierLabel } from "../infra/cellular/bands.js";
import { bandsFromBts } from "../infra/cellular/radioUnitCarrierLink.js";
import {
  cancelJob,
  createRunGuard,
  forgetRunningJob,
  historyEntry,
  predictionCacheKey,
  rememberRunningJob,
  runningJob,
  withHistoryEntry,
} from "../infra/prediction/jobs.js";
import { cellularContractRequest } from "../infra/prediction/adapters.js";
import { buildCellularRequest } from "../infra/cellular/request.js";
import { nextAutoPrediction } from "../infra/cellular/autoPrediction.js";
import { rfReadiness } from "../infra/cellular/physicalPorts.js";
import { cellularRunProblems, portAwareBudget, usesPortAwareRf } from "../infra/cellular/rfSignals.js";
import { scenarioJobIds } from "../infra/cellular/scenarios.js";
import { unavailableBudget } from "../infra/cellular/das.js";
import { pendingPatternChoices, runPatterns, withPatternChoices } from "../infra/cellular/patternUpload.js";
import { clearBandFloors, jobFloors, mergedRunFloors, runFloorMaps, runJobIds } from "../infra/cellular/runFloors.js";
import { flushSync } from "react-dom";
import { explainEirpChanges } from "../infra/cellular/eirpOptimizer.js";

// What a carrier's result depends on: the building and the cellular job inputs.
export { cellularStamp } from "../utils/savedResults.js";

function withVolumeCoverage(request, volumeCoverage) {
  if (!volumeCoverage) return request;
  return { ...request, profile: { ...request.profile, settings: { ...request.profile.settings, volumeCoverage } } };
}

export function useCellularPrediction({ plan, projectId = null, mutate, showOnMap, floorId, metric = "rsrp", setMetric }) {
  const [licensed, setLicensed] = useState(null); // null until known
  const [carrierId, setCarrierId] = useState(null);
  const [show, setShow] = useState(true);
  const [run, setRun] = useState(null);
  const [fresh, setFresh] = useState(false);
  const [loaded, setLoaded] = useState({}); // carrierId -> { jobId, result, maps: floorId -> raw map }
  const [historySnapshot, setHistorySnapshot] = useState(null);
  // a historical run compared with the saved current run of the same carrier (difference view)
  const [historyDiff, setHistoryDiff] = useState(null);
  const [note, setNote] = useState(null);
  const [budgetResult, setBudgetResult] = useState(null);
  // Fix EIRP: a prediction of the suggested changes on a copy of the design (B),
  // never saved, shown against the saved run (A) until the design changes
  const [proposal, setProposal] = useState(null); // { carrierId, baseStamp, floorIds, phase | error | maps }
  const [proposalView, setProposalView] = useState("current"); // "current" (A) | "proposal" (B)
  const proposalAbort = useRef(null);
  // the last Fix EIRP run ({ result, plan, floorIds } | { busy } | { error }), kept while the panel is closed
  const [eirpState, setEirpState] = useState(null);
  const [eirpActive, setEirpActive] = useState(null); // the change picked in the list or on the plan
  // the cellular panel's tab and optimisation, kept while a part's properties are open
  const [panelUi, setPanelUi] = useState({ view: "prediction", optimise: "eirp" });
  const latestPlan = useRef(plan);
  const guard = useRef(createRunGuard());
  const active = useRef(null);
  latestPlan.current = plan;

  useEffect(() => {
    let off = false;
    licensedFeatures().then((f) => !off && setLicensed(f.includes("cellular")));
    return () => {
      off = true;
    };
  }, []);

  const c = cellularOf(plan);
  const saved = plan.savedResults?.cellular;
  const carriers = c.carriers;
  // the chosen carrier, else the last one run, else the first
  const activeId = carriers.some((x) => x.id === carrierId)
    ? carrierId
    : carriers.some((x) => x.id === saved?.carrierId)
      ? saved.carrierId
      : carriers[0]?.id || null;
  const comparison = useDasComparison(plan, activeId, () => {
    setShow(true);
    showOnMap?.();
  }, floorId);
  const comparisonMap = comparison.run?.floorId === floorId ? comparison.run?.[comparison.view] : null;
  const problems = useMemo(() => activeId ? cellularRunProblems(plan, activeId) : [], [plan, activeId]);
  const request = useMemo(() => activeId && !problems.length ? dasDesignInput(plan, activeId, null) : null,
    [plan, activeId, problems]);
  const stamp = useMemo(() => cellularStamp(plan, request), [plan, request]);
  const savedRun = activeId ? saved?.runs?.[activeId] : null;
  const current = activeId && savedRun && loaded[activeId]?.jobId === savedRun.jobId ? loaded[activeId] : null;
  const snapshot = historySnapshot?.carrierId === activeId ? historySnapshot : null;
  const stale = Boolean(current && !cellularStampMatches(savedRun.stamp, stamp));
  const busy = Boolean(run?.phase);
  // a network the RF engine cannot evaluate is never sent: lengths and reasons only
  const unsupportedBudget = useMemo(() => {
    if (licensed !== true || !plan.sources.some((item) => item.kind === "das") || rfReadiness(plan).ready) return null;
    return unavailableBudget(plan, cellularOf(plan).carriers.find((item) => item.id === activeId));
  }, [plan, activeId, licensed]);
  // radio unit ports or multi-input equipment: the port-aware engine (memoised per plan)
  const signalBudget = useMemo(() => {
    if (licensed !== true || unsupportedBudget || !plan.sources.some((item) => item.kind === "das") || !usesPortAwareRf(plan)) return null;
    return portAwareBudget(plan, cellularOf(plan).carriers.find((item) => item.id === activeId));
  }, [plan, activeId, licensed, unsupportedBudget]);
  const budgetInput = useMemo(() => {
    const carrier = cellularOf(plan).carriers.find((item) => item.id === activeId);
    if (licensed !== true || !plan.sources.some((item) => item.kind === "das") || unsupportedBudget || signalBudget) return null;
    return JSON.stringify(dasBudgetInput(plan, carrier));
  }, [plan, activeId, licensed, unsupportedBudget, signalBudget]);
  const budget = unsupportedBudget || signalBudget || (budgetInput && budgetResult?.input === budgetInput ? budgetResult.value : null);
  const budgetError = budgetInput && budgetResult?.input === budgetInput ? budgetResult.error : null;
  useEffect(() => {
    if (!budgetInput) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      try {
        const value = await evaluateDasBudget(budgetInput, signal);
        if (!signal.aborted) setBudgetResult({ input: budgetInput, value });
      } catch (error) {
        if (!signal.aborted) setBudgetResult({ input: budgetInput, error: error.message });
      }
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [budgetInput]);

  // load a carrier's saved run when it is shown and not loaded yet
  useEffect(() => {
    if (!savedRun?.jobId || loaded[activeId]?.jobId === savedRun.jobId) return undefined;
    let off = false;
    (async () => {
      try {
        const status = await getSimulation(savedRun.jobId);
        if (status.status !== "done") throw Error("no longer available");
        // every floor's map, also those an earlier run of the same design made
        const maps = {};
        for (const f of runFloorMaps(savedRun, status.result)) maps[f.floorId] = await getMap(f.jobId, f.file);
        if (!off) {
          setLoaded((l) => ({ ...l, [activeId]: { jobId: savedRun.jobId, result: status.result, maps } }));
          setNote(null);
        }
      } catch (error) {
        if (!off)
          setNote(
            isMissingResult(error)
              ? "The saved cellular prediction is no longer available. Run it again."
              : `Could not load the saved cellular prediction: ${error.message}`,
          );
      }
    })();
    return () => {
      off = true;
    };
  }, [savedRun?.jobId, activeId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reattach to a job that was running when this tab refreshed. Only recover
  // it into the project if the carrier and engineering inputs still match.
  useEffect(() => {
    const pending = runningJob("cellular");
    if (!pending?.jobId || !pending.carrierId) return undefined;
    if (pending.projectId && projectId && pending.projectId !== projectId) return undefined;
    // A project can be fully loaded while its carrier list is empty (or has
    // changed since this tab stored a running job). Do not build a design
    // request with that stale carrier ID. With no projectId yet the project
    // may still be loading, so leave recovery pending for the next render.
    if (!cellularOf(plan).carriers.some((carrier) => carrier.id === pending.carrierId)) {
      if (projectId) forgetRunningJob("cellular");
      return undefined;
    }
    const expected = cellularStamp(plan, dasDesignInput(plan, pending.carrierId, null));
    if (pending.stamp !== expected) {
      forgetRunningJob("cellular");
      return undefined;
    }
    const token = guard.current.begin();
    const controller = new AbortController();
    let disposed = false;
    const recoveredRequest = dasDesignInput(plan, pending.carrierId, null);
    const recoveredBuild = buildCellularRequest(plan, pending.carrierId);
    const baseKey = recoveredBuild.request
      ? predictionCacheKey(cellularContractRequest(plan, recoveredBuild.request), plan, null)
      : null;
    (async () => {
      try {
        setRun({ phase: "Reconnecting to prediction", jobId: pending.jobId });
        const status = await waitForSimulation(pending.jobId, {
          signal: controller.signal,
          onStatus: (phase, progress) => !disposed && setRun({ phase: progress?.stage || phase, jobId: pending.jobId }),
        });
        if (disposed || !guard.current.isCurrent(token)) return;
        if (pending.volume && !status.result.volumeCoverage) throw Error("The connected worker did not return 3D coverage. Update the cellular worker and run again.");
        if (cellularStamp(latestPlan.current, dasDesignInput(latestPlan.current, pending.carrierId, null)) !== pending.stamp) {
          forgetRunningJob("cellular");
          return;
        }
        const maps = {};
        for (const floor of status.result.floors) maps[floor.floorId] = await getMap(pending.jobId, floor.file.split("/").pop());
        if (disposed || !guard.current.isCurrent(token)) return;
        if (cellularStamp(latestPlan.current, dasDesignInput(latestPlan.current, pending.carrierId, null)) !== pending.stamp) {
          forgetRunningJob("cellular");
          return;
        }
        const finishedAt = new Date().toISOString();
        const volumeCoverage = status.result.volumeCoverage === true;
        const recoveredKey = baseKey && (volumeCoverage ? `${baseKey}-volume` : baseKey);
        const entry = historyEntry({ id: pending.jobId, network: "cellular", jobId: pending.jobId, carrierId: pending.carrierId,
          result: status.result, inputKey: recoveredKey, finishedAt, settings: { request: withVolumeCoverage(recoveredRequest, volumeCoverage) } });
        mutate((p) => {
          const old = p.savedResults?.cellular || {};
          return { ...withHistoryEntry(p, entry), savedResults: { ...(p.savedResults || {}), cellular: {
            ...old, carrierId: pending.carrierId, jobId: pending.jobId,
            runs: { ...(old.runs || {}), [pending.carrierId]: { jobId: pending.jobId, finishedAt, stamp: pending.stamp, inputKey: recoveredKey, modelVersion: status.result.model?.modelVersion, ...(volumeCoverage && { volumeCoverage }) } },
          } } };
        });
        setLoaded((value) => ({ ...value, [pending.carrierId]: { jobId: pending.jobId, result: status.result, maps } }));
        setRun(null);
        forgetRunningJob("cellular");
      } catch (error) {
        if (!disposed) setRun({ error: `Could not recover the cellular prediction: ${error.message}` });
      }
    })();
    return () => { disposed = true; controller.abort(); };
  }, [activeId]); // eslint-disable-line react-hooks/exhaustive-deps

  // carrierId: the carrier to run (the one shown when not given); auto: started by
  // the automatic update after an edit (no map switching, no error for problems);
  // background: one band of "Run all bands" that is not the band shown (the map
  // shown is kept); step: "Band 1 of 2 · " before the progress.
  // Returns { ok } | { error } | { cancelled }.
  // floorIds: predict these floors (the export's missing floors) instead of "Floors to predict".
  const runPrediction = async ({ auto = false, background = false, step = "", carrierId: target = activeId, floorIds = null, volume = false } = {}) => {
    if (busy || active.current || !target) return { error: "A prediction is already running." };
    const planShown = latestPlan.current;
    const volumeCoverage = volume || (auto && planShown.savedResults?.cellular?.runs?.[target]?.volumeCoverage === true);
    const planNow = floorIds?.length
      ? { ...planShown, cellular: { ...planShown.cellular, settings: { ...(planShown.cellular?.settings || {}), predictionFloorIds: floorIds } } }
      : planShown;
    if (!auto && !background) {
      showOnMap?.({ volume });
      comparison.setView(null);
      setHistorySnapshot(null);
    }
    const targetProblems = cellularRunProblems(planNow, target);
    if (targetProblems.length) {
      if (!auto && !background) setRun({ error: targetProblems.join(" ") });
      return { error: targetProblems.join(" ") };
    }
    const request = dasDesignInput(planNow, target, null);
    const built = buildCellularRequest(planNow, target);
    const baseKey = built.request ? predictionCacheKey(cellularContractRequest(planNow, built.request), planNow, null) : null;
    const cacheKey = baseKey && (volumeCoverage ? `${baseKey}-volume` : baseKey);
    const notes = auto ? ["Updated automatically after the design changed."] : [];
    const stampAtStart = cellularStamp(planNow, request);
    const patternsAtStart = runPatterns(planNow, request.profile?.patterns);
    const carrierAtStart = target;
    const token = guard.current.begin();
    const abort = new AbortController();
    active.current = { jobId: null, abort };
    try {
      setRun({ phase: `${step}Building scene`, notes });
      const { blob, warnings } = await buildSceneZip(planNow, { sources: "none", volumeCoverage });
      if (!guard.current.isCurrent(token)) return { cancelled: true };
      setRun({ phase: `${step}Uploading scene`, notes, warnings });
      const { sceneId } = await uploadScene(blob);
      if (!guard.current.isCurrent(token)) return { cancelled: true };
      const design = withVolumeCoverage(request, volumeCoverage);
      const job = await submitDasDesign("predict", design, sceneId, auto ? false : fresh);
      if (!guard.current.isCurrent(token)) {
        await cancelJob(job.id, { statusUrl: (id) => `/api/simulations/${id}` });
        return { cancelled: true };
      }
      active.current = { jobId: job.id, abort };
      rememberRunningJob("cellular", { jobId: job.id, carrierId: carrierAtStart, stamp: stampAtStart, volume: volumeCoverage, startedAt: new Date().toISOString() });
      const status = await waitForSimulation(job.id, {
        signal: abort.signal,
        onStatus: (phase, progress) => guard.current.isCurrent(token) && setRun({
          phase: step + (job.cached ? "Loading saved result" : progress?.stage ? `${phase}: ${progress.stage}` : phase),
          progress: progress || null,
          notes,
          warnings,
          jobId: job.id,
        }),
      });
      forgetRunningJob("cellular");
      if (!guard.current.isCurrent(token)) return { cancelled: true };
      if (volumeCoverage && !status.result.volumeCoverage) throw Error("The connected worker did not return 3D coverage. Update the cellular worker and run again.");
      // the floors this run did not predict keep the earlier run's maps (same design only)
      const previousRun = latestPlan.current.savedResults?.cellular?.runs?.[carrierAtStart];
      let previousFloors = runFloorMaps(previousRun);
      if (previousRun?.jobId && !Array.isArray(previousRun.floors)) {
        try {
          const old = await getSimulation(previousRun.jobId);
          if (old.status === "done") previousFloors = jobFloors(previousRun.jobId, old.result);
        } catch { /* the earlier run is gone: only this run's floors */ }
      }
      const floors = mergedRunFloors(previousRun, previousFloors, stampAtStart, job.id, status.result);
      const maps = {};
      const loadedBefore = loaded[carrierAtStart];
      for (const f of floors)
        maps[f.floorId] = f.jobId === loadedBefore?.jobId && loadedBefore.maps?.[f.floorId] && f.jobId !== job.id
          ? loadedBefore.maps[f.floorId] : await getMap(f.jobId, f.file);
      if (!guard.current.isCurrent(token)) return { cancelled: true };
      setLoaded((l) => ({ ...l, [carrierAtStart]: { jobId: job.id, result: status.result, maps } }));
      const finishedAt = new Date().toISOString();
      const modelVersion = status.result.model?.modelVersion;
      let evicted = [];
      // Export captures the project as soon as this promise resolves. Commit the
      // references now so the planner's current plan includes every new map.
      flushSync(() => mutate((p) => {
        const old = p.savedResults?.cellular || {};
        const runs = {
          ...(old.runs || {}),
          // the antenna pattern of each model this run used (uploaded file or datasheet), kept with the run
          [carrierAtStart]: { jobId: job.id, finishedAt, stamp: stampAtStart, modelVersion, inputKey: cacheKey, patterns: patternsAtStart, floors, ...(volumeCoverage && { volumeCoverage }) },
        };
        const previousRun = old.runs?.[carrierAtStart];
        const previousEntry = previousRun?.jobId && previousRun.jobId !== job.id ? {
          id: previousRun.jobId, network: "cellular", jobId: previousRun.jobId, carrierId: carrierAtStart,
          inputKey: previousRun.inputKey || null, modelVersion: previousRun.modelVersion || null,
          contractMajor: "1", finishedAt: previousRun.finishedAt || null, floors: [],
        } : null;
        const entry = historyEntry({ id: job.id, network: "cellular", jobId: job.id, carrierId: carrierAtStart, result: status.result, inputKey: cacheKey, finishedAt, settings: { request: design }, warnings });
        const withPrevious = previousEntry ? withHistoryEntry(p, previousEntry) : p;
        const next = withHistoryEntry(withPrevious, entry);
        const before = p.predictionHistory || [];
        evicted = before.filter((item) => item.network === "cellular" && !next.predictionHistory.some((keep) => keep.id === item.id));
        // an automatic run of another carrier does not change the carrier shown
        const shown = (auto || background) && old.carrierId && old.carrierId !== carrierAtStart ? { carrierId: old.carrierId, jobId: old.jobId } : { carrierId: carrierAtStart, jobId: job.id };
        return { ...next, savedResults: { ...(p.savedResults || {}), cellular: { ...shown, runs } } };
      }));
      // Historical maps remain available while referenced by predictionHistory.
      // Remove only entries evicted by the shared bounded history.
      const keptIds = new Set([
        ...(latestPlan.current.predictionHistory || []).map((item) => item.jobId),
        ...Object.values(latestPlan.current.savedResults?.cellular?.runs || {}).flatMap(runJobIds),
        // the predictions saved design scenarios refer to
        ...scenarioJobIds(latestPlan.current),
      ]);
      for (const item of evicted) if (item.jobId && !keptIds.has(item.jobId)) deleteJob(item.jobId).catch(() => {});
      setNote(null);
      setFresh(false);
      setShow(true);
      setRun({ notes, warnings, cached: job.cached });
      return { ok: true };
    } catch (error) {
      forgetRunningJob("cellular");
      if (guard.current.isCurrent(token)) {
        setRun({ error: error.message });
        return { error: error.message };
      }
      return { cancelled: true };
    } finally {
      if (active.current?.abort === abort) active.current = null;
    }
  };

  // Automatic update (default on, like Wi-Fi): a moment after the last edit,
  // every carrier whose saved prediction is out of date is run again, the one
  // shown first, one at a time. It only follows runs that exist and tries once
  // per design state, so a stopped simulation service cannot cause a retry loop.
  const autoPredict = c.settings.autoPredict !== false;
  const setAutoPredict = (on) =>
    mutate((p) => {
      const cur = p.cellular || {};
      return { ...p, cellular: { ...cur, settings: { ...(cur.settings || {}), autoPredict: Boolean(on) } } };
    });
  const autoTried = useRef(new Map()); // carrierId -> design stamp already tried
  useEffect(() => {
    if (!autoPredict || licensed !== true || busy || !saved?.runs) return undefined;
    const timer = setTimeout(() => {
      // an uploaded antenna pattern waits for the user's choice (Uploaded or Default) at Run
      if (active.current || pendingPatternChoices(latestPlan.current).length) return;
      const next = nextAutoPrediction(latestPlan.current, activeId, autoTried.current);
      if (!next) return;
      autoTried.current.set(next.carrierId, next.stamp);
      runPrediction({ auto: true, carrierId: next.carrierId });
    }, 1500);
    return () => clearTimeout(timer);
  }, [plan, autoPredict, licensed, busy]); // eslint-disable-line react-hooks/exhaustive-deps

  // Every band the project sends, one after another; the band shown runs last so
  // its map is the one on screen at the end. Stops when the user cancels.
  const runAllStopped = useRef(false);
  const runAllPredictions = async () => {
    if (busy || active.current) return;
    // with a BTS: the bands its radio units send (a band no unit sends is not predicted)
    const bts = bandsFromBts(latestPlan.current);
    const ids = (c.carriers || []).map((x) => x.id).filter((id) => !bts.hasRadioUnits || bts.senders.has(id));
    const order = [...ids.filter((id) => id !== activeId), ...ids.filter((id) => id === activeId)];
    runAllStopped.current = false;
    const failed = [];
    for (const [i, id] of order.entries()) {
      if (runAllStopped.current) return;
      const carrier = c.carriers.find((x) => x.id === id);
      const name = carrier ? carrierLabel(carrier) : id;
      const out = await runPrediction({ carrierId: id, background: id !== activeId, step: order.length > 1 ? `${name} (${i + 1} of ${order.length}) · ` : "" });
      if (out?.cancelled) return;
      if (out?.error) failed.push(`${name}: ${out.error}`);
    }
    if (failed.length) setRun({ error: `Not predicted: ${failed.join(" · ")}` });
  };

  // Run pressed while an antenna model has uploaded pattern files and no choice
  // yet: the panel asks, the choice is saved, then the run starts with it
  const [queuedRun, setQueuedRun] = useState(null);
  const pendingPatterns = useMemo(() => pendingPatternChoices(plan), [plan]);
  const choosePatternsAndRun = (choices, kind) => {
    mutate((p) => withPatternChoices(p, choices));
    setQueuedRun(kind || "one");
  };
  useEffect(() => {
    if (!queuedRun || pendingPatterns.length || busy) return;
    const kind = queuedRun;
    setQueuedRun(null);
    if (kind === "all") runAllPredictions();
    else runPrediction({ volume: kind === "volume" });
  }, [queuedRun, pendingPatterns, busy]); // eslint-disable-line react-hooks/exhaustive-deps
  const setPatternChoice = (modelId, choice) => mutate((p) => withPatternChoices(p, { [modelId]: choice }));
  // A new design put on the plan (an optimised design applied, a scenario made live):
  // with the automatic update on, every band is predicted again as "Run all bands",
  // so the map shows the new design without pressing Run, also when no band had a
  // saved run (cleared before). Queued: it starts once the plan shows the new design.
  const predictNewDesign = () => {
    if (autoPredict && licensed === true) setQueuedRun("all");
  };

  const cancelPrediction = async () => {
    runAllStopped.current = true;
    const current = active.current;
    if (!current) return;
    guard.current.invalidate();
    current.abort.abort();
    active.current = null;
    forgetRunningJob("cellular");
    if (!current.jobId) {
      setRun({ cancelled: true, error: "Cancelled before the job was submitted." });
      return;
    }
    const result = await cancelJob(current.jobId, { statusUrl: (id) => `/api/simulations/${id}` });
    setRun({ cancelled: true, error: result.confirmed ? "Prediction cancelled." : "Cancellation requested; the service has not confirmed it yet." });
  };

  const loadHistorySnapshot = async (entry) => {
    if (!entry?.jobId || !entry.carrierId) return;
    setNote(null);
    try {
      const status = await getSimulation(entry.jobId);
      if (status.status !== "done") throw Error("This saved prediction is no longer available.");
      const maps = {};
      for (const floor of status.result.floors) maps[floor.floorId] = await getMap(entry.jobId, floor.file.split("/").pop());
      setCarrierId(entry.carrierId);
      setHistorySnapshot({ carrierId: entry.carrierId, jobId: entry.jobId, result: status.result, maps, entry });
      setShow(true);
      showOnMap?.();
    } catch (error) {
      setNote(`Could not load this historical prediction: ${error.message}`);
    }
  };

  const compareHistorySnapshot = async (entry) => {
    if (!entry?.jobId || !entry.carrierId) return;
    setNote(null);
    try {
      const status = await getSimulation(entry.jobId);
      if (status.status !== "done") throw Error("This saved prediction is no longer available.");
      const maps = {};
      for (const floor of status.result.floors) maps[floor.floorId] = await getMap(entry.jobId, floor.file.split("/").pop());
      setCarrierId(entry.carrierId);
      setHistorySnapshot(null);
      setHistoryDiff({ carrierId: entry.carrierId, jobId: entry.jobId, maps, entry });
      setShow(true);
      showOnMap?.();
    } catch (error) {
      setNote(`Could not load this historical prediction: ${error.message}`);
    }
  };
  // what the saved run (A) is checked against: the design's stamp as the run saw it
  const designStamp = (p, carrierId) => cellularStamp(p, cellularRunProblems(p, carrierId).length ? null : dasDesignInput(p, carrierId, null));
  const proposalValid = Boolean(proposal?.maps && proposal.carrierId === activeId && proposal.baseStamp === stamp);
  const showingProposal = proposalValid && proposalView === "proposal";
  // Predict the design with changes (B) on the given floors. Nothing is saved to the project.
  // perAntenna: the maps also keep each antenna's own map (antenna reduction on the real prediction)
  const runProposal = async ({ plan: changed, floorIds = null, carrierId: target = activeId, label = "With suggested changes", perAntenna = false } = {}) => {
    if (!changed || !target) return { error: "Nothing to predict." };
    if (busy || active.current || proposalAbort.current) return { error: "A prediction is already running." };
    const baseStamp = designStamp(latestPlan.current, target);
    const planB = floorIds?.length
      ? { ...changed, cellular: { ...changed.cellular, settings: { ...(changed.cellular?.settings || {}), predictionFloorIds: floorIds } } }
      : changed;
    const head = { carrierId: target, baseStamp, floorIds, label };
    const bad = cellularRunProblems(planB, target);
    if (bad.length) {
      setProposal({ ...head, error: bad.join(" ") });
      return { error: bad.join(" ") };
    }
    const abort = new AbortController();
    proposalAbort.current = abort;
    const live = () => proposalAbort.current === abort && !abort.signal.aborted;
    try {
      setProposal({ ...head, phase: "Building scene" });
      const { blob } = await buildSceneZip(planB, { sources: "none" });
      if (!live()) return { cancelled: true };
      setProposal({ ...head, phase: "Uploading scene" });
      const { sceneId } = await uploadScene(blob);
      if (!live()) return { cancelled: true };
      const input = dasDesignInput(planB, target, null);
      if (perAntenna) input.profile.settings.perAntennaMaps = true;
      const job = await submitDasDesign("predict", input, sceneId, false);
      if (!live()) {
        await cancelJob(job.id, { statusUrl: (id) => `/api/simulations/${id}` });
        return { cancelled: true };
      }
      setProposal({ ...head, phase: "Queued", jobId: job.id });
      const status = await waitForSimulation(job.id, {
        signal: abort.signal,
        onStatus: (phase, progress) => live() && setProposal({
          ...head, jobId: job.id, progress: progress || null,
          phase: job.cached ? "Loading saved result" : progress?.stage ? `${phase}: ${progress.stage}` : phase,
        }),
      });
      if (!live()) return { cancelled: true };
      const maps = {};
      for (const f of status.result.floors) maps[f.floorId] = await getMap(job.id, f.file.split("/").pop());
      if (!live()) return { cancelled: true };
      setProposal({ ...head, jobId: job.id, result: status.result, maps });
      setProposalView("proposal");
      comparison.setView(null);
      setHistorySnapshot(null);
      setShow(true);
      showOnMap?.();
      return { ok: true };
    } catch (error) {
      if (live()) setProposal({ ...head, error: error.message });
      return { error: error.message };
    } finally {
      if (proposalAbort.current === abort) proposalAbort.current = null;
    }
  };
  const cancelProposal = async () => {
    const ctl = proposalAbort.current;
    proposalAbort.current = null;
    ctl?.abort();
    if (proposal?.jobId && !proposal.maps) await cancelJob(proposal.jobId, { statusUrl: (id) => `/api/simulations/${id}` }).catch(() => {});
    setProposal(null);
  };
  const clearProposal = () => {
    proposalAbort.current?.abort();
    proposalAbort.current = null;
    setProposal(null);
    setProposalView("current");
  };
  // A (saved run) against B (the changes) on one floor: statistics of both and the cell-by-cell change
  const meanOf = (cells) => {
    const v = cells.map((c) => c.dbm).filter(Number.isFinite);
    return v.length ? v.reduce((t, x) => t + x, 0) / v.length : null;
  };
  const proposalCompare = (floorId) => {
    if (!proposalValid) return null;
    const area = cellularFloorArea(plan, floorId);
    const rawA = current?.maps?.[floorId] || null, rawB = proposal.maps[floorId] || null;
    const a = rawA ? withRsrpView(rawA, rsrpView) : null, b = rawB ? withRsrpView(rawB, rsrpView) : null;
    return {
      a: a ? cellularMapStatistics(a, area, { metric, threshold }) : null,
      b: b ? cellularMapStatistics(b, area, { metric, threshold }) : null,
      difference: a && b ? cellularDifference(rawA, rawB, area, { metric }) : null,
      // the mean over the floor, as the legend gives it
      averageA: a ? meanOf(cellularPredictionCells(a, area, { metric, threshold })) : null,
      averageB: b ? meanOf(cellularPredictionCells(b, area, { metric, threshold })) : null,
      aStale: stale,
    };
  };
  // Fix EIRP: why each change is there, and the parts and cables it touches marked on
  // the plan while the design is still the one the run saw
  const eirpExplain = useMemo(() => (eirpState?.result && eirpState.plan ? explainEirpChanges(eirpState.plan, eirpState.result) : []), [eirpState]);
  const eirpSame = Boolean(eirpState?.plan && eirpState.plan.sources === plan.sources && eirpState.plan.cellular?.cables === plan.cellular?.cables);
  const eirpMarks = useMemo(() => {
    if (!eirpExplain.length || !eirpSame) return null;
    const sources = new Map(), cables = new Map(), affected = new Set();
    for (const e of eirpExplain) {
      for (const id of e.sources) sources.set(id, e.key);
      for (const id of e.cables) cables.set(id, e.key);
      for (const x of e.effects) affected.add(x.antennaId);
    }
    return { sources, cables, affected, active: eirpActive };
  }, [eirpExplain, eirpSame, eirpActive]);
  // the change of a part or cable picked on the plan, with its text
  const eirpChangeFor = (item) => {
    if (!eirpMarks || !item) return null;
    const key = item.type === "dascable" ? eirpMarks.cables.get(item.id) : item.type === "source" ? eirpMarks.sources.get(item.id) : null;
    if (!key) return null;
    const e = eirpExplain.find((x) => x.key === key);
    const change = eirpState.result.changes.find((x) => x.key === key);
    return e && change ? { ...e, text: change.text } : null;
  };
  const diff = historyDiff?.carrierId === activeId && current ? historyDiff : null;
  // newer (saved current) minus older (historical) on one floor; null when not comparing
  const differenceFor = (floorId) => {
    if (!diff) return null;
    const older = diff.maps[floorId], newer = current?.maps?.[floorId];
    if (!older || !newer) return { compatible: false, reasons: ["this floor is missing in one of the runs"] };
    return cellularDifference(older, newer, cellularFloorArea(plan, floorId), { metric });
  };

  const deleteHistorySnapshot = (entry) => {
    if (!entry?.jobId) return;
    mutate((p) => {
      const predictionHistory = (p.predictionHistory || []).filter((item) => item.id !== entry.id);
      const old = p.savedResults?.cellular;
      if (!old) return { ...p, predictionHistory };
      // a run made of that job goes; another run keeps its other floors' maps
      const runs = Object.fromEntries(Object.entries(old.runs || {}).filter(([, item]) => item.jobId !== entry.jobId)
        .map(([id, item]) => [id, Array.isArray(item.floors) ? { ...item, floors: item.floors.filter((f) => f.jobId !== entry.jobId) } : item]));
      const savedResults = { ...p.savedResults };
      if (Object.keys(runs).length) {
        const latest = Object.entries(runs).sort((a, b) => String(b[1].finishedAt || "").localeCompare(String(a[1].finishedAt || "")))[0];
        savedResults.cellular = { ...old, runs, carrierId: latest[0], jobId: latest[1].jobId };
      }
      else delete savedResults.cellular;
      return { ...p, predictionHistory, savedResults };
    });
    if (historySnapshot?.jobId === entry.jobId) setHistorySnapshot(null);
    // a design scenario still shows this prediction: its maps stay
    if (!scenarioJobIds(latestPlan.current).includes(entry.jobId)) deleteJob(entry.jobId).catch(() => {});
  };

  // Forget every cellular result of the project (their files are deleted too).
  const deleteResults = () => {
    const old = latestPlan.current.savedResults?.cellular;
    mutate((p) => {
      const { cellular: _gone, ...rest } = p.savedResults || {}; // eslint-disable-line no-unused-vars
      return { ...p, savedResults: rest };
    });
    const historical = (latestPlan.current.predictionHistory || []).filter((item) => item.network === "cellular");
    // the predictions of saved design scenarios stay (delete the scenario to let them go)
    const inScenarios = new Set(scenarioJobIds(latestPlan.current));
    for (const r of Object.values(old?.runs || {})) for (const id of runJobIds(r)) if (!inScenarios.has(id)) deleteJob(id).catch(() => {});
    for (const item of historical) if (item.jobId && !inScenarios.has(item.jobId)) deleteJob(item.jobId).catch(() => {});
    mutate((p) => ({ ...p, predictionHistory: (p.predictionHistory || []).filter((item) => item.network !== "cellular") }));
    setLoaded({});
    setRun(null);
  };

  // Forget the maps of some floors (Properties › floor › Clear prediction) of the
  // chosen bands (carrierIds; null: every band). Every floor of every band: the same
  // as deleteResults. Otherwise each chosen band's run keeps its other floors (the
  // job files stay, as those floors still use them); a band left with no floor is
  // forgotten, and the other bands keep their maps.
  const deleteFloorResults = async (floorIds, carrierIds = null) => {
    const all = (latestPlan.current.floors || []).map((f) => f.id);
    const old = latestPlan.current.savedResults?.cellular;
    const withRuns = Object.keys(old?.runs || {});
    const chosen = new Set(carrierIds || withRuns);
    const everyBand = withRuns.every((id) => chosen.has(id));
    if (everyBand && all.every((id) => floorIds.includes(id))) return deleteResults();
    const gone = new Set(floorIds);
    if (!old?.runs) return undefined;
    // runs saved before runs listed their floors: the list comes from the job
    const lists = {};
    for (const [id, r] of Object.entries(old.runs)) {
      if (!chosen.has(id) || Array.isArray(r.floors)) continue;
      try {
        const status = await getSimulation(r.jobId);
        lists[id] = status.status === "done" ? jobFloors(r.jobId, status.result) : [];
      } catch {
        lists[id] = [];
      }
    }
    const after = clearBandFloors(old, floorIds, carrierIds, lists);
    const emptied = new Set(Object.keys(old.runs).filter((id) => !after?.runs?.[id]));
    mutate((p) => {
      const cur = p.savedResults?.cellular;
      if (!cur?.runs) return p;
      const next = clearBandFloors(cur, floorIds, carrierIds, lists);
      const savedResults = { ...p.savedResults };
      if (next) savedResults.cellular = next;
      else delete savedResults.cellular;
      return { ...p, savedResults };
    });
    setLoaded((l) => Object.fromEntries(Object.entries(l).filter(([id]) => !emptied.has(id)).map(([id, entry]) => [id, chosen.has(id) && entry?.maps
      ? { ...entry, maps: Object.fromEntries(Object.entries(entry.maps).filter(([floorId]) => !gone.has(floorId))) }
      : entry])));
    return undefined;
  };

  const ranges = useMemo(() => mapRanges(plan, metric, activeId), [plan, metric, activeId]);
  const threshold = cellularCoverageThreshold(c.settings, metric);
  // display only (not part of the run request): smooth gradient or flat bands
  const mapStyle = c.settings.mapStyle === "bands" ? "bands" : "smooth";
  const setMapStyle = (style) =>
    mutate((p) => {
      const cur = p.cellular || {};
      return { ...p, cellular: { ...cur, settings: { ...(cur.settings || {}), mapStyle: style } } };
    });

  // display only: Best path (strongest antenna) or Total (the cell's antennas
  // added); every run carries both, so switching needs no new run
  const rsrpView = c.settings.rsrpCombining === "strongest-antenna" ? "strongest-antenna" : "sector-sum";
  const setRsrpView = (view) =>
    mutate((p) => {
      const cur = p.cellular || {};
      return { ...p, cellular: { ...cur, settings: { ...(cur.settings || {}), rsrpCombining: view } } };
    });
  // the map shown on a floor: a comparison view, a history snapshot or the saved result
  const mapFor = (floorId) => withRsrpView(comparison.run?.floorId === floorId && comparison.view
    ? comparison.run[comparison.view].map : (showingProposal && proposal.maps[floorId]) || snapshot?.maps?.[floorId] || current?.maps?.[floorId] || null, rsrpView);
  // heatmap cells of one floor for the map (empty when nothing is loaded)
  const cellsFor = (floorId) => {
    const d = differenceFor(floorId);
    if (d?.compatible) {
      const base = withRsrpView(current.maps[floorId], rsrpView);
      return cellularPredictionCells({ ...base, bestDbm: d.grid, bestSinrDb: d.grid }, cellularFloorArea(plan, floorId), { metric, threshold: 0 }).map((cell) => ({ ...cell, ranges: DIFFERENCE_RANGES }));
    }
    const map = mapFor(floorId);
    if (!map) return [];
    return cellularPredictionCells(map, cellularFloorArea(plan, floorId), { metric, threshold }).map((cell) => ({ ...cell, ranges }));
  };
  // the same area-weighted statistics as the reports (src/infra/cellular/mapStatistics.js)
  const statsFor = (floorId, ranges = null) => {
    const map = mapFor(floorId);
    return map ? cellularMapStatistics(map, cellularFloorArea(plan, floorId), { metric, threshold, ranges }) : null;
  };

  return {
    licensed,
    carriers,
    carrierId: activeId,
    setCarrierId,
    metric,
    setMetric,
    show,
    setShow,
    run,
    fresh,
    setFresh,
    note,
    busy,
    stale: comparisonMap || showingProposal ? false : stale,
    problems,
    budget,
    budgetError,
    result: comparisonMap?.result || snapshot?.result || current?.result || null,
    hasResult: Boolean(comparisonMap || snapshot || current || showingProposal),
    proposal,
    proposalValid,
    proposalView: showingProposal ? "proposal" : "current",
    setProposalView,
    runProposal,
    cancelProposal,
    clearProposal,
    proposalCompare,
    hasSavedMap: (floorId) => Boolean(current?.maps?.[floorId]),
    eirpMarks,
    eirpExplain,
    eirpChangeFor,
    eirpActive,
    setEirpActive,
    eirpState,
    setEirpState,
    panelUi,
    setPanelUi,
    savedStale: stale,
    hasSavedResult: Boolean(current),
    comparison,
    comparisonView: comparisonMap ? comparison.view : null,
    finishedAt: snapshot?.entry?.finishedAt || savedRun?.finishedAt || null,
    // the antenna patterns of the run shown (older runs: read from the request they kept)
    patternsUsed: snapshot
      ? runPatterns(plan, snapshot.entry?.settings?.request?.profile?.patterns)
      : savedRun?.patterns || null,
    pendingPatterns,
    choosePatternsAndRun,
    setPatternChoice,
    ranges: diff ? DIFFERENCE_RANGES : ranges,
    threshold,
    mapStyle,
    setMapStyle,
    rsrpView,
    setRsrpView,
    cellsFor,
    volumeFor: (id) => diff || comparisonMap || showingProposal ? null : mapFor(id)?.volume ?? null,
    statsFor,
    runPrediction,
    runAllPredictions,
    predictNewDesign,
    cancelPrediction,
    autoPredict,
    setAutoPredict,
    history: (plan.predictionHistory || []).filter((item) => item.network === "cellular"),
    loadHistorySnapshot,
    compareHistorySnapshot,
    differenceFor,
    comparingHistory: diff ? diff.entry : null,
    stopHistoryComparison: () => setHistoryDiff(null),
    deleteHistorySnapshot,
    showingHistory: Boolean(snapshot),
    deleteResults,
    deleteFloorResults,
  };
}
