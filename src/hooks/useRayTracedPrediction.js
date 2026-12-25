import { useEffect, useMemo, useRef, useState } from "react";
import { wifiApLabels } from "../utils/wifiApNames.js";
import { wifiBandKey } from "../utils/bandVariants.js";
import { boundaryAreas } from "../utils/geometry.js";
import { buildSceneZip } from "../utils/sceneExport.js";
import { areaConfig, areaFloorIds, buildAreas, includesOtherFloorAps } from "../infra/prediction/areas.js";
import { wifiContractRequest } from "../infra/prediction/adapters.js";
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
import {
  getMap,
  getSimulation,
  mapToCells,
  mergeChannelMaps,
  submitSimulation,
  uploadScene,
  waitForSimulation,
} from "../services/simulation.js";
import { deleteJob, getModelVersion } from "../services/maintenance.js";
import {
  isMissingResult,
  planStamp,
  replaceSavedResult,
  savedJobIds,
} from "../utils/savedResults.js";

// Noise floor (dBm) of a 20 MHz channel, per band, for the SNR map. These are
// planning assumptions for the RF environment, not measurements; a wider
// channel adds 3 dB per doubling (done by the worker).
export const NOISE_PRESETS = [
  { id: "quiet", label: "Quiet office", noiseFloor24Dbm: -95, noiseFloor5Dbm: -97 },
  { id: "typical", label: "Typical office", noiseFloor24Dbm: -90, noiseFloor5Dbm: -92 },
  { id: "default", label: "Fairly noisy office (default)", noiseFloor24Dbm: -86, noiseFloor5Dbm: -88 },
  { id: "busy", label: "Busy office", noiseFloor24Dbm: -85, noiseFloor5Dbm: -87 },
  { id: "noisy", label: "Very noisy environment", noiseFloor24Dbm: -80, noiseFloor5Dbm: -82 },
];
export const DEFAULT_NOISE_FLOORS = {
  noiseFloor24Dbm: -86,
  noiseFloor5Dbm: -88,
  noiseFloor6Dbm: -88,
};
export const noisePresetOf = (s) =>
  NOISE_PRESETS.find(
    (p) =>
      p.noiseFloor24Dbm === Number(s.noiseFloor24Dbm) &&
      p.noiseFloor5Dbm === Number(s.noiseFloor5Dbm),
  )?.id || "custom";

// Version of the simulation model the service would use now (null until known).
export function useModelVersion(...triggers) {
  const [version, setVersion] = useState(null);
  useEffect(() => {
    let off = false;
    getModelVersion()
      .then((v) => !off && setVersion(v))
      .catch(() => {});
    return () => {
      off = true;
    };
  }, triggers); // eslint-disable-line react-hooks/exhaustive-deps
  return version;
}

// Settings, run state and the run action for the Sionna RT prediction. It is
// shared by the editor's right sidebar. The project
// keeps only the latest run (plan.savedResults.prediction); it is loaded again
// whenever the project is opened.
export function useRayTracedPrediction({
  plan,
  mutate,
  rt,
  setRt,
  setHeatmap,
  heatmap,
  editing = false,
  showOnMap, // switches the map to the prediction (not the optimiser result)
  weakBelowDbm,
}) {
  const [rtSettings, setRtSettings] = useState({
    device: "auto",
    resolutionM: 0.5,
    maxDepth: 5,
    ...DEFAULT_NOISE_FLOORS, // noise floor per band (20 MHz channel) for the SNR map
  });
  const [run, setRun] = useState(null);
  const [fresh, setFresh] = useState(false); // ignore saved results and caches
  const [restoreNote, setRestoreNote] = useState(null);
  const stamp = useMemo(() => planStamp(plan), [plan]);
  const saved = plan.savedResults?.prediction;
  const latestPlan = useRef(plan);
  latestPlan.current = plan;
  const latestRt = useRef(rt);
  latestRt.current = rt;
  const modelNow = useModelVersion(rt.jobId);
  const stale = Boolean(rt.result) && rt.planStamp !== stamp;
  const modelOutdated =
    Boolean(rt.result) &&
    Boolean(modelNow) &&
    rt.result.model?.modelVersion !== modelNow;
  const busy = Boolean(run?.phase);
  const bandResults = useMemo(
    () => Object.fromEntries(Object.entries(rt.library || {}).map(([b, e]) => [b, e.planStamp])),
    [rt.library],
  );

  // skip: floors whose map was cleared (Properties › floor › Clear prediction)
  const loadMaps = async (jobId, result, currentPlan, skip = []) => {
    const maps = {};
    const names = wifiApLabels(currentPlan.sources);
    // 5 GHz APs on different channels give several maps per floor: show them as one
    const files = Map.groupBy(result.floors.filter((f) => !skip.includes(f.floorId)), (f) => f.floorId);
    for (const [id, entries] of files) {
      const floor = { floorId: id };
      const map = mergeChannelMaps(await Promise.all(entries.map((f) => getMap(jobId, f.file.split("/").pop()))));
      map.accessPoints = (map.accessPoints || []).map((ap) => ({ ...ap, name: names.get(ap.id) || ap.name }));
      const areas = [
        ...currentPlan.rooms.filter((r) => r.floorId === floor.floorId),
        ...boundaryAreas(currentPlan, floor.floorId),
      ];
      const skip = currentPlan.rooms.filter(
        (r) => r.floorId === floor.floorId && r.receiverGrid === "excluded",
      );
      maps[floor.floorId] = mapToCells(map, areas, weakBelowDbm, skip);
    }
    return maps;
  };

  // One result is kept per band (rt.library: "2.4", "5", "2.4+5" for mixed APs -> the run). Moving the APs
  // to a band whose result is still current for the plan shows that result at once, without a new run.
  const entryOf = (r) => ({ maps: r.maps, result: r.result, planStamp: r.planStamp, jobId: r.jobId, finishedAt: r.finishedAt, cached: r.cached, band: r.band });
  const refOf = (e) => ({ jobId: e.jobId, finishedAt: e.finishedAt, planStamp: e.planStamp, modelVersion: e.result?.model?.modelVersion, band: e.band });

  // Show the saved result(s) when a project is opened (or clear them when the
  // project has none, e.g. after opening another project).
  useEffect(() => {
    if (!saved?.jobId) {
      if (rt.jobId) setRt({ maps: {}, active: false, library: {} });
      setRestoreNote(null);
      return undefined;
    }
    if (rt.jobId === saved.jobId || rt.library?.[saved.band]?.jobId === saved.jobId) return undefined;
    let off = false;
    (async () => {
      // older projects keep one run without a band: it is the band of the APs now
      const refs = saved.runs || { [saved.band || wifiBandKey(latestPlan.current)]: { ...saved, band: saved.band || wifiBandKey(latestPlan.current) } };
      const library = {};
      let failure = null;
      for (const [band, ref] of Object.entries(refs)) {
        try {
          const status = await getSimulation(ref.jobId);
          if (status.status !== "done") throw Error("no longer available");
          const maps = await loadMaps(ref.jobId, status.result, latestPlan.current, saved.clearedFloors || []);
          library[band] = { maps, result: status.result, planStamp: ref.planStamp, jobId: ref.jobId, finishedAt: ref.finishedAt, cached: true, band };
        } catch (error) {
          if (ref.jobId === saved.jobId) failure = error;
        }
      }
      if (off) return;
      // the result that fits the plan as it is now, else the latest run
      const now = planStamp(latestPlan.current);
      const shown = Object.values(library).find((e) => e.planStamp === now) || Object.values(library).find((e) => e.jobId === saved.jobId) || Object.values(library)[0];
      if (shown) {
        setRt({ ...shown, active: true, library });
        setRestoreNote(failure ? "The latest saved prediction could not be loaded; an older band's result is shown." : null);
      } else {
        const error = failure || Error("no longer available");
        setRestoreNote(
          isMissingResult(error)
            ? "The saved prediction is no longer available. Run it again."
            : `Could not load the saved prediction: ${error.message}`,
        );
      }
    })();
    return () => {
      off = true;
    };
  }, [saved?.jobId]); // eslint-disable-line react-hooks/exhaustive-deps

  // only the newest run may apply its result; a cancelled or replaced run is dropped
  const guard = useRef(createRunGuard());
  const active = useRef(null); // { jobId, abort }
  const runPrediction = async (options = {}) => {
    const auto = options?.auto === true;
    if (busy || active.current) return;
    if (!auto) showOnMap?.();
    setRun({ phase: "Building scene" });
    const stampAtStart = planStamp(plan);
    const bandAtStart = wifiBandKey(plan);
    const token = guard.current.begin();
    const abort = new AbortController();
    active.current = { jobId: null, abort, auto };
    const area = areaConfig(plan);
    const runFloors = areaFloorIds(plan, area, plan.selectedFloorId);
    const receiverAreas = buildAreas(plan, area, runFloors);
    // a run on some floors without the other floors' APs (sent only when off: on is the service default)
    const ownFloorApsOnly = Boolean(runFloors) && !includesOtherFloorAps(area);
    const inputKey = predictionCacheKey(
      wifiContractRequest(plan, { ...rtSettings, receiverGainDbi: Number(plan.rf?.rxGainDbi) || 0 }, { floorIds: runFloors, requestId: "key", areas: receiverAreas }),
      plan,
      null,
    ) + (ownFloorApsOnly ? "|own-floor-aps" : "");
    try {
      const { blob, warnings } = await buildSceneZip(plan, { wifiReceiverAreas: receiverAreas });
      if (!guard.current.isCurrent(token)) return;
      setRun({ phase: "Uploading scene", warnings });
      const { sceneId } = await uploadScene(blob);
      if (!guard.current.isCurrent(token)) return;
      const job = await submitSimulation(
        sceneId,
        {
          ...rtSettings,
          receiverGainDbi: Number(plan.rf?.rxGainDbi) || 0,
          ...(runFloors ? { floorIds: runFloors } : {}),
          ...(ownFloorApsOnly ? { includeOtherFloorAps: false } : {}),
        },
        fresh,
      );
      if (!guard.current.isCurrent(token)) {
        if (!job.cached) void cancelJob(job.id).catch(() => {});
        return;
      }
      active.current = { jobId: job.id, abort, auto };
      rememberRunningJob("wifi", { jobId: job.id, planStamp: stampAtStart, startedAt: new Date().toISOString() });
      const status = await waitForSimulation(job.id, {
        signal: abort.signal,
        onStatus: (phase, progress) =>
          guard.current.isCurrent(token) &&
          setRun({
            phase: job.cached ? "Loading saved result" : progress?.stage ? `${phase}: ${progress.stage}` : phase,
            warnings,
            jobId: job.id,
          }),
      });
      if (!guard.current.isCurrent(token)) return; // a newer run (or a cancel) took over
      forgetRunningJob("wifi");
      const maps = await loadMaps(job.id, status.result, plan);
      if (!guard.current.isCurrent(token)) return;
      const finishedAt = new Date().toISOString();
      const entry = { maps, result: status.result, planStamp: stampAtStart, jobId: job.id, finishedAt, cached: job.cached, band: bandAtStart };
      // this band's result replaces only this band's earlier one; the other bands' results are kept
      const library = { ...(latestRt.current.library || {}), [bandAtStart]: entry };
      // the plan moved on while it ran (e.g. switched back to a band that has a current result): keep this
      // result for its band and leave the one that fits the plan on the map
      const nowStamp = planStamp(latestPlan.current);
      const fits = Object.values(library).find((e) => e.planStamp === nowStamp);
      setRt(fits && fits !== entry ? { ...latestRt.current, library } : { ...entry, active: true, library });
      // the project points at every band's latest run; the replaced run of this band is deleted
      replaceSavedResult(
        mutate,
        "prediction",
        {
          jobId: job.id,
          finishedAt,
          planStamp: stampAtStart,
          modelVersion: status.result.model?.modelVersion,
          settings: rtSettings,
          inputKey,
          band: bandAtStart,
          runs: Object.fromEntries(Object.entries(library).map(([b, e]) => [b, refOf(e)])),
        },
        latestPlan.current.savedResults?.prediction,
      );
      // the run in the project's history (summaries; the replaced run's map files are deleted)
      mutate((p) =>
        withHistoryEntry(
          p,
          historyEntry({ id: job.id, network: "wifi", jobId: job.id, result: status.result, inputKey, finishedAt, settings: rtSettings, warnings }),
        ),
      );
      // the run in the project's history (summaries; the replaced run's map files are deleted)
      mutate((p) =>
        withHistoryEntry(
          p,
          historyEntry({ id: job.id, network: "wifi", jobId: job.id, result: status.result, inputKey, finishedAt, settings: rtSettings, warnings }),
        ),
      );
      setRestoreNote(null);
      setFresh(false);
      if (!auto) setHeatmap(true);
      setRun({ warnings });
    } catch (error) {
      if (!guard.current.isCurrent(token)) return;
      forgetRunningJob("wifi");
      setRun({ error: error.message });
    } finally {
      if (active.current?.abort === abort) active.current = null;
    }
  };

  // Cancel the running prediction: the service is asked to stop the worker
  // (it kills the worker process); polling stops and the run's result is dropped.
  const cancelPrediction = async ({ forEdit = false } = {}) => {
    const current = active.current;
    if (!current) return;
    guard.current.invalidate();
    current.abort.abort();
    active.current = null;
    forgetRunningJob("wifi");
    if (!current.jobId) {
      setRun(forEdit ? null : { cancelled: true, error: "Cancelled before the job was submitted." });
      return;
    }
    const r = await cancelJob(current.jobId);
    if (forEdit && r.confirmed) {
      setRun(null);
      return;
    }
    setRun({
      cancelled: true,
      error: r.confirmed
        ? "Cancelled: the simulation service stopped the worker."
        : r.requested
          ? "Cancel requested: the service stops the worker; its status was not confirmed yet."
          : "The cancel request did not reach the simulation service; the job may still be running there.",
    });
  };

  // after a page refresh: a run that was still going is picked up again
  useEffect(() => {
    const pending = runningJob("wifi");
    if (!pending || busy || rt.jobId === pending.jobId) return;
    const token = guard.current.begin();
    const abort = new AbortController();
    active.current = { jobId: pending.jobId, abort };
    setRun({ phase: "Reconnecting to the running job", jobId: pending.jobId });
    waitForSimulation(pending.jobId, { signal: abort.signal, onStatus: (phase) => guard.current.isCurrent(token) && setRun({ phase, jobId: pending.jobId }) })
      .then(async (status) => {
        forgetRunningJob("wifi");
        if (!guard.current.isCurrent(token)) return;
        const maps = await loadMaps(pending.jobId, status.result, latestPlan.current);
        if (!guard.current.isCurrent(token)) return;
        const band = wifiBandKey(latestPlan.current);
        const entry = { maps, result: status.result, planStamp: pending.planStamp, jobId: pending.jobId, finishedAt: new Date().toISOString(), band };
        setRt({ ...entry, active: true, library: { ...(latestRt.current.library || {}), [band]: entry } });
        setRun({ warnings: ["Picked up the run that was going before the page was reloaded (not saved to the project until the next run)."] });
      })
      .catch((e) => {
        forgetRunningJob("wifi");
        if (guard.current.isCurrent(token)) setRun({ error: e.message });
      })
      .finally(() => {
        if (active.current?.abort === abort) active.current = null;
      });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Hides the heatmap so only the building is shown. The run stays loaded and
  // saved: "Show heatmap" brings it back without simulating again.
  const clearPrediction = () => setHeatmap(false);
  // Really clears it: the project forgets the prediction and the service deletes its files. Nothing comes back
  // until the prediction is run again.
  const deletePrediction = () => {
    const old = latestPlan.current.savedResults?.prediction;
    mutate((p) => {
      const { prediction: _gone, ...rest } = p.savedResults || {}; // eslint-disable-line no-unused-vars
      return { ...p, savedResults: rest };
    });
    for (const id of savedJobIds(old)) deleteJob(id).catch(() => {});
    setRt({ maps: {}, active: false, library: {} });
    setHeatmap(false);
    setRun(null);
  };
  // Clears the maps of some floors only; every floor: deletePrediction. The run
  // stays saved for the other floors and remembers which floors were cleared
  // (a new run, which predicts them again, replaces that list).
  const deleteFloorPredictions = (floorIds) => {
    const all = (latestPlan.current.floors || []).map((f) => f.id);
    if (all.every((id) => floorIds.includes(id))) return deletePrediction();
    const gone = new Set(floorIds);
    const strip = (maps) => Object.fromEntries(Object.entries(maps || {}).filter(([id]) => !gone.has(id)));
    setRt((r) => ({ ...r, maps: strip(r.maps),
      library: Object.fromEntries(Object.entries(r.library || {}).map(([band, entry]) => [band, { ...entry, maps: strip(entry.maps) }])) }));
    mutate((p) => {
      const cur = p.savedResults?.prediction;
      if (!cur) return p;
      const clearedFloors = [...new Set([...(cur.clearedFloors || []), ...floorIds])];
      return { ...p, savedResults: { ...p.savedResults, prediction: { ...cur, clearedFloors } } };
    });
    return undefined;
  };
  const showPrediction = () => {
    showOnMap?.();
    setHeatmap(true);
  };

  // APs added by "apply recommendations" are ordinary APs of the plan and are part
  // of every prediction; this takes them out again.
  const removeOptimizedAps = () =>
    mutate((p) => ({
      ...p,
      sources: p.sources.filter((s) => s.origin !== "optimized"),
      optimizationApplied: undefined,
    }));

  // One model: after the plan changes (an AP moved, a wall edited, ...) the
  // ray-traced prediction is run again a moment after the last edit. It only
  // follows a run that already exists, and it tries once per plan state, so a
  // stopped simulation service cannot cause a retry loop.
  const autoTried = useRef(null);
  const hasWifi = plan.sources.some((s) => s.kind === "wifi");
  // With no access point left, the old prediction describes APs that are gone: the map leaves its cells out
  // (only the prediction's; the optimiser's map is not affected). It is not deleted: the next run replaces it.
  const noApsLeft = Boolean(rt.result) && !hasWifi;
  useEffect(() => {
    if (editing) {
      if (active.current?.auto) {
        autoTried.current = null;
        void cancelPrediction({ forEdit: true });
      }
      return undefined;
    }
    // a band (or plan state) that already has its result: show it, nothing to run
    const ready = stale && Object.values(rt.library || {}).find((e) => e.planStamp === stamp);
    if (ready) {
      if (active.current?.auto) {
        autoTried.current = null;
        void cancelPrediction({ forEdit: true });
      }
      setRt((r) => ({ ...ready, active: true, library: r.library }));
      return undefined;
    }
    if (!rt.jobId || !stale || busy || !hasWifi) return undefined;
    if (autoTried.current === stamp) return undefined;
    const timer = setTimeout(() => {
      autoTried.current = stamp;
      runPrediction({ auto: true });
    }, 1500);
    return () => clearTimeout(timer);
  }, [stamp, stale, busy, rt.jobId, rt.library, hasWifi, editing]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    rtSettings,
    cancelPrediction,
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
    deleteFloorPredictions,
    showPrediction,
    noApsLeft,
    // band -> plan stamp of its kept result (for the band switch: which band shows without a run)
    bandResults,
    heatmapOn: Boolean(heatmap),
    removeOptimizedAps,
  };
}
