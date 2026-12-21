import { useEffect, useMemo, useRef, useState } from "react";
import { uid } from "../models/plan.js";
import {
  channelCenterMHz,
  getProfiles,
  sourceFieldsFromProfile,
} from "../config/apProfiles.js";
import { applyOptimization, undoOptimization } from "../utils/applyOptimization.js";
import { generateAllCandidates } from "../utils/apCandidates.js";
import { cablingInputs, withCablingReach } from "../utils/apCandidateCabling.js";
import { requestDesign } from "../infra/wifi/designClient.js";
import { mergeCatalogue } from "../infra/wifi/catalogueEdit.js";
import { buildSceneZip } from "../utils/sceneExport.js";
import { uploadScene } from "../services/simulation.js";
import { bandPlan } from "../utils/bandVariants.js";
import { DEFAULT_NOISE_FLOORS, useModelVersion } from "./useRayTracedPrediction.js";
import { areaConfig, areaFloorIds, includesOtherFloorAps } from "../infra/prediction/areas.js";

// The prediction's rays per AP when it gives none (the simulation service's default).
const PREDICTION_SAMPLES_PER_TX = 1_000_000;

// What the optimiser takes from the Wi-Fi prediction, so "before" and "after" are computed exactly as the
// prediction (A) is: the same floors, other floors' APs in or out, grid, ray depth, rays and device.
export function predictionRunSettings(plan, rt = {}) {
  const area = areaConfig(plan);
  const floorIds = areaFloorIds(plan, area, plan.selectedFloorId);
  return {
    floorIds: floorIds || (plan.floors || []).map((f) => f.id),
    allFloors: !floorIds,
    includeOtherFloorAps: !floorIds || includesOtherFloorAps(area),
    resolutionM: Number(rt.resolutionM) || 0.5,
    maxDepth: Number.isFinite(Number(rt.maxDepth)) ? Number(rt.maxDepth) : 5,
    samplesPerTx: Number(rt.samplesPerTx) || PREDICTION_SAMPLES_PER_TX,
    device: rt.device || "auto",
  };
}
import {
  isMissingResult,
  planStamp,
  bandStamp,
  buildingStamp,
  replaceSavedResult,
} from "../utils/savedResults.js";
import {
  cancelJob,
  getOptimizationMap,
  loadOptimizationComparison,
  optimizationCells,
  submitOptimization,
  waitForOptimization,
} from "../services/optimization.js";

export const ACCURACY_PRESETS = {
  fast: { samplesPerTx: 300000, maxDepth: 3, resolutionM: 2 },
  balanced: { samplesPerTx: 1000000, maxDepth: 5, resolutionM: 1 },
  accurate: { samplesPerTx: 4000000, maxDepth: 6, resolutionM: 0.5 },
};

export const THRESHOLD_PRESETS = [-67, -70, -75];

const DEFAULTS = {
  profileId: "ion4i",
  band: "5",
  bands: ["2.4", "5"], // bands taking part in a run; each is optimised separately
  thresholdDbm: -67,
  targetCoveragePct: 95,
  objective: "min-aps", // min-aps | max-coverage
  budget: 4,
  capNewAps: null, // optional limit for "fewest APs for the target" (null = no limit)
  redundancy: 1,
  existingHandling: "fixed",
  apRoles: {}, // reuse: access point id -> "fixed" | "move" | "free" (default free)
  allowNewAps: false,
  mounting: { wall: true, ceiling: false },
  wallHeightM: 2.5,
  ceilingDropM: 0.05, // ceiling APs hang this far below each room's ceiling
  wallSpacingM: 1.5,
  ceilingSpacingM: 3,
  cornerClearanceM: 0.5,
  openingClearanceM: 0.5,
  minApSeparationM: 3,
  receiverHeightM: 1.5,
  accuracy: "balanced",
  resolutionM: 1,
  device: "auto",
  includeCommonArea: true,
  roomOverrides: {}, // roomId -> { include, thresholdDbm, weight }
  excludedFloors: [],
};

// The panel choices a saved run was made with (only known keys with a value), so reopening a project shows them.
export const runChoices = (used = {}) =>
  Object.fromEntries(Object.keys(DEFAULTS)
    .filter((k) => k !== "band" && k !== "bands" && used[k] !== undefined)
    .map((k) => [k, used[k]]));

// Projects saved before the "use my existing APs" option called it "reposition".
export const handlingOf = (settings) =>
  settings.existingHandling === "reposition"
    ? "reuse"
    : settings.existingHandling;

export const AP_ROLES = [
  ["free", "Can move or be removed"],
  ["move", "Can move, must stay"],
  ["fixed", "Fixed"],
];
export const roleOf = (settings, id) => settings.apRoles?.[id] || "free";

// What the worker needs to know about each existing AP in "reuse" mode.
export function reuseSettings(plan, settings, band = settings.band) {
  const ids = plan.sources.filter((s) => s.kind === "wifi").map((s) => s.id);
  const onBand = plan.sources.some(
    (s) => s.kind === "wifi" && bandOfMHz(s.freqMHz) === String(band),
  );
  return {
    lockedApIds: ids.filter((id) => roleOf(settings, id) === "fixed"),
    keepApIds: ids.filter((id) => roleOf(settings, id) === "move"),
    // a band without any AP of yours can only be planned by adding new ones
    allowNewAps: Boolean(settings.allowNewAps) || !onBand,
  };
}

// A threshold that almost nobody needs: warn instead of refusing.
export const stringentWarning = (thresholdDbm) =>
  thresholdDbm > -50
    ? `${thresholdDbm} dBm is exceptionally strict (typical targets are −67 to −75 dBm); expect many APs.`
    : null;

const BAND_ORDER = ["2.4", "5", "6"];

// The plan one band is optimised on: all your APs on that band (bandVariants.js bandPlan).
export { bandPlan };

export const bandOfMHz = (f) =>
  Number(f) < 3000 ? "2.4" : Number(f) < 5925 ? "5" : "6";

// Start from the band and profile the project's own APs use, so the
// optimiser compares like with like instead of silently switching band.
function initialSettings(plan) {
  const aps = plan.sources.filter((s) => s.kind === "wifi");
  if (!aps.length) return DEFAULTS;
  const band = bandOfMHz(aps[0].freqMHz);
  const bands = [...new Set(aps.map((a) => bandOfMHz(a.freqMHz)))];
  const profiles = getProfiles(plan);
  const profile =
    profiles.find((p) => p.id === aps[0].profileId && p.bands[band]) ||
    profiles.find((p) => p.bands[band]);
  return profile
    ? { ...DEFAULTS, band, bands, profileId: profile.id }
    : DEFAULTS;
}

export function useApOptimization({ plan, mutate, setHeatmap, rtActiveOff,
  noiseSettings = DEFAULT_NOISE_FLOORS, setNoiseSettings }) {
  const [chosen, setSettings] = useState({}); // only what the user changed
  // Until the user picks, follow the project's own APs (same band, same
  // profile). This also holds when the project loads after this hook starts.
  const settings = useMemo(
    () => ({
      ...DEFAULTS,
      ...initialSettings(plan),
      ...chosen,
      // An empty network always plans new APs, even after the last AP is removed.
      ...(!plan.sources.some((s) => s.kind === "wifi")
        ? { existingHandling: "ignore" }
        : {}),
    }),
    [plan.sources, plan.apProfiles, chosen], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const [run, setRun] = useState(null); // { phase, fraction, message, jobId, error }
  const [opt, setOpt] = useState(null); // { result, maps, jobId }
  const [show, setShow] = useState("off"); // off | after | before
  const [view, setView] = useState("signal"); // signal | coverage
  const [previewOn, setPreviewOn] = useState(false);
  const abort = useRef(null);
  const [fresh, setFresh] = useState(false); // ignore saved results and caches
  const [restoreNote, setRestoreNote] = useState(null);
  const latestPlan = useRef(plan);
  latestPlan.current = plan;
  const saved = plan.savedResults?.optimization;

  const patch = (changes) => setSettings((s) => ({ ...s, ...changes }));
  const profiles = getProfiles(plan);
  const profile =
    profiles.find((p) => p.id === settings.profileId) || profiles[0];
  const radio = profile.bands[settings.band];

  // the prediction's floors and accuracy (the "Prediction" panel decides them for both A and B)
  const predicted = predictionRunSettings(plan, noiseSettings);
  const floorIds = predicted.floorIds;
  const candidateOptions = useMemo(
    () => ({
      mounting: ["wall", "ceiling"].filter((m) => settings.mounting[m]),
      wallHeightM: settings.wallHeightM,
      ceilingDropM: settings.ceilingDropM,
      wallSpacingM: settings.wallSpacingM,
      ceilingSpacingM: settings.ceilingSpacingM,
      cornerClearanceM: settings.cornerClearanceM,
      openingClearanceM: settings.openingClearanceM,
    }),
    [settings],
  );
  const candidates = useMemo(
    () =>
      previewOn || run?.phase
        ? withCablingReach(plan, generateAllCandidates(plan, floorIds, candidateOptions))
        : null,
    // plan geometry and exclusions decide candidates
    [
      previewOn,
      run?.phase,
      plan.rooms,
      plan.boundaries,
      plan.interiorWalls,
      plan.doors,
      plan.windows,
      plan.furniture,
      plan.wallMountable,
      plan.cabling,
      floorIds.join(),
      candidateOptions,
    ],
  );

  const simulationSettings = (band = settings.band, onPlan = plan) => {
    return {
      device: predicted.device,
      noiseFloor24Dbm: noiseSettings.noiseFloor24Dbm,
      noiseFloor5Dbm: noiseSettings.noiseFloor5Dbm,
      noiseFloor6Dbm: noiseSettings.noiseFloor6Dbm,
      band,
      thresholdDbm: settings.thresholdDbm,
      targetCoveragePct:
        settings.objective === "max-coverage"
          ? null
          : settings.targetCoveragePct,
      // "best with AP budget": the budget is required; "fewest APs for the target": an optional cap (empty = the
      // optimiser decides how many the target needs)
      budget:
        settings.objective === "max-coverage"
          ? settings.budget
          : settings.capNewAps ?? undefined,
      redundancy: settings.redundancy,
      existingHandling: handlingOf(settings),
      ...(handlingOf(settings) === "reuse"
        ? reuseSettings(onPlan, settings, band)
        : {}),
      // the receiver plane of the scene export, as the prediction uses (no receiverHeightM)
      resolutionM: predicted.resolutionM,
      samplesPerTx: predicted.samplesPerTx,
      maxDepth: predicted.maxDepth,
      screeningResolutionM: Math.max(2, predicted.resolutionM),
      ...(predicted.includeOtherFloorAps ? {} : { includeOtherFloorAps: false }),
      minApSeparationM: settings.minApSeparationM,
      includeCommonArea: settings.includeCommonArea,
      receiverGainDbi: Number(plan.rf?.rxGainDbi) || 0,
      floorIds,
      // rooms marked "not a receiver area" are left out of the coverage target
      roomOverrides: {
        ...Object.fromEntries(
          plan.rooms
            .filter((r) => r.receiverGrid === "excluded")
            .map((r) => [r.id, { include: false }]),
        ),
        ...settings.roomOverrides,
      },
    };
  };

  const [recommendedBand, setRecommendedBand] = useState(null);
  const [altRuns, setAltRuns] = useState({}); // band -> run, from the last multi-band run

  // Runs the optimiser for one band with that band's own radio settings.
  const runBand = async (band, ctx) => {
    const bandProfile =
      profiles.find((p) => p.id === settings.profileId && p.bands[band]) ||
      profiles.find((p) => p.bands[band]);
    if (!bandProfile) throw Error(`No AP profile has a ${band} GHz radio.`);
    const bandRadio = bandProfile.bands[band];
    const config = {
      txPowerDbm: Number(bandRadio.txPowerDbm),
      gainDbi: Number(bandRadio.gainDbi || 0),
      freqMHz: channelCenterMHz(band, bandRadio.channel),
      bandwidthMHz: Number(bandRadio.widthMHz) || 20,
    };
    const label = `${band} GHz`;
    const job = await submitOptimization(
      ctx.sceneIds[band],
      simulationSettings(band, ctx.plans[band]),
      config,
      ctx.candidates,
      fresh,
    );
    setRun({ phase: `${label}: queued`, fraction: 0.03, jobId: job.id });
    const status = await waitForOptimization(job.id, {
      signal: ctx.controller.signal,
      onProgress: (p, state) =>
        setRun({
          phase: state === "queued" ? `${label}: queued` : `${label}: ${p.message}`,
          fraction: p.fraction,
          stage: p.stage,
          jobId: job.id,
        }),
    });
    const maps = {};
    for (const m of status.result.maps)
      maps[m.floorId] = await getOptimizationMap(job.id, m.file.split("/").pop());
    return {
      result: status.result,
      maps,
      jobId: job.id,
      finishedAt: new Date().toISOString(),
      threshold: settings.thresholdDbm,
      settingsUsed: { ...settings, band, profileId: bandProfile.id, predictionUsed: predicted,
        noiseFloor24Dbm: noiseSettings.noiseFloor24Dbm,
        noiseFloor5Dbm: noiseSettings.noiseFloor5Dbm,
        noiseFloor6Dbm: noiseSettings.noiseFloor6Dbm,
      },
      profileUsed: { name: bandProfile.name, band, channel: bandRadio.channel, ...config },
      cached: job.cached,
      cablingReach: ctx.cabling, // which positions were left out as too far from a rack
      planStamp: ctx.stamp,
      bandStamp: ctx.bandStamps?.[band],
      buildingStamp: ctx.buildingStamp,
    };
  };

  // Better run: reaches more coverage, then needs fewer APs.
  const score = (r) => [
    Math.round((r.result.after?.coveragePct ?? 0) * 10) / 10,
    -(r.result.outcome?.finalApCount ?? 99),
  ];
  // A band you already use wins unless another band is clearly better (1 %).
  const better = (a, b) => {
    const [ac, an] = score(a);
    const [bc, bn] = score(b);
    const aOwn = a.result.outcome?.existingApCount > 0;
    const bOwn = b.result.outcome?.existingApCount > 0;
    if (aOwn !== bOwn) {
      const [own, other] = aOwn ? [ac, bc] : [bc, ac];
      if (own >= other - 1) return aOwn;
    }
    return ac !== bc ? ac > bc : an > bn;
  };

  // Out of date, per band: a change to the building, or to the existing APs of THIS band. Another band's APs,
  // and the APs this result's own Apply added, do not count. Older saved results (no band stamp) compare the
  // whole plan, as before.
  const isStale = (r, p) => {
    const wasApplied = p.optimizationApplied?.[r.settingsUsed.band] === r.jobId;
    return wasApplied && r.buildingStamp
      ? r.buildingStamp !== buildingStamp(p)
      : r.bandStamp
        ? r.bandStamp !== bandStamp(bandPlan(p, r.settingsUsed.band), r.settingsUsed.band)
        : r.planStamp !== planStamp(p);
  };

  const referenceFor = (run) => ({
    jobId: run.jobId,
    finishedAt: run.finishedAt,
    planStamp: run.planStamp,
    bandStamp: run.bandStamp,
    buildingStamp: run.buildingStamp,
    modelVersion: run.result.model?.modelVersion,
    threshold: run.threshold,
    settingsUsed: run.settingsUsed,
    profileUsed: run.profileUsed,
  });

  const showRun = (best, runs, recommendation) => {
    setOpt(best);
    patch({ band: best.settingsUsed.band, profileId: best.settingsUsed.profileId });
    replaceSavedResult(
      mutate,
      "optimization",
      {
        ...referenceFor(best),
        runs: Object.fromEntries(Object.entries(runs).map(([band, r]) => [band, referenceFor(r)])),
        recommendedBand: recommendation,
      },
      latestPlan.current.savedResults?.optimization,
    );
  };

  const start = async () => {
    if (run?.phase) return;
    const controller = new AbortController();
    abort.current = controller;
    setRun({ phase: "Preparing", fraction: 0 });
    const stamp = planStamp(plan);
    try {
      const bands = BAND_ORDER.filter((b) => settings.bands.includes(b));
      if (!bands.length) throw Error("Choose at least one band.");
      // only positions that can be cabled: within the link limit of a placed rack (when racks are placed)
      const generated = withCablingReach(plan, generateAllCandidates(plan, floorIds, candidateOptions));
      if (!generated.valid.length)
        throw Error(generated.cabling.checked && generated.cabling.beyond
          ? `No AP position is within ${generated.cabling.limitM} m of cable from a rack. Add a rack (IDF) on these floors, or a riser to a rack, in the Cabling tab.`
          : "No valid AP mounting positions. Check the mounting type, clearances and excluded rooms.");
      // one scene per band: your APs on that band (see bandPlan)
      const plans = Object.fromEntries(bands.map((b) => [b, bandPlan(plan, b)]));
      const sceneIds = {};
      for (const b of bands) {
        setRun({ phase: `Uploading scene (${b} GHz)`, fraction: 0.02 });
        const { blob } = await buildSceneZip(plans[b], {});
        sceneIds[b] = (await uploadScene(blob)).sceneId;
      }
      const ctx = {
        sceneIds, plans, candidates: generated.valid, cabling: generated.cabling, controller, stamp,
        buildingStamp: buildingStamp(plan),
        bandStamps: Object.fromEntries(bands.map((b) => [b, bandStamp(plans[b], b)])),
      };
      const runs = {};
      for (const band of bands) runs[band] = await runBand(band, ctx);
      // a band left out of this run keeps its earlier result while that is still current for the plan
      // (running 5 GHz alone after 2.4 GHz leaves the 2.4 GHz result in the comparison)
      for (const [band, earlier] of Object.entries(altRuns))
        if (!runs[band] && !isStale(earlier, latestPlan.current)) runs[band] = earlier;
      const best = Object.values(runs).reduce((a, b) => (better(b, a) ? b : a));
      setAltRuns(runs);
      setRecommendedBand(best.settingsUsed.band);
      // Initially show the user's current band when it was part of this run, else the band that was run (not an
      // earlier result kept for another band). The recommendation is a hint; applying is always the user's choice.
      showRun(runs[bands.includes(settings.band) ? settings.band : bands[0]], runs, best.settingsUsed.band);
      setRestoreNote(null);
      setFresh(false);
      setShow("after");
      setHeatmap(true);
      rtActiveOff?.();
      setRun(null);
    } catch (error) {
      setRun(error.message === "Cancelled" ? null : { error: error.message });
    } finally {
      abort.current = null;
    }
  };

  // Look at another band's result from the same run.
  // switching band shows that band's map straight away (no separate heatmap switch)
  const chooseBand = (band) => {
    if (!altRuns[band]) return;
    showRun(altRuns[band], altRuns, recommendedBand);
    setShow((s) => (s === "off" ? "after" : s));
  };

  const cancel = async () => {
    abort.current?.abort();
    if (run?.jobId) await cancelJob(run.jobId).catch(() => {});
    setRun(null);
  };

  // ---- applying the recommendation ---------------------------------------
  // the radio fields of the APs a run proposes: its own band, AP model and radio settings
  const fieldsForRun = (run) => {
    const band = run.settingsUsed.band;
    const runProfile =
      profiles.find((p) => p.id === run.settingsUsed.profileId && p.bands[band]) ||
      (profile.bands[band] ? profile : profiles.find((p) => p.bands[band]));
    const fields = sourceFieldsFromProfile(runProfile, band);
    fields.profileId = run.settingsUsed.profileId;
    const used = run.profileUsed;
    if (used) Object.assign(fields, {
      txPowerDbm: used.txPowerDbm, antennaGainDbi: used.gainDbi,
      freqMHz: used.freqMHz,
      ...(used.channel != null ? { channel: Number(used.channel) } : {}),
      ...(used.bandwidthMHz != null ? { bandwidthMHz: used.bandwidthMHz } : {}),
    });
    return fields;
  };
  // The plan as it would be after applying one band's result, WITHOUT changing the project: what the reports
  // describe when you ask for the optimised design (exactly what Apply would produce). null without a result.
  const optimisedPlan = (band) => {
    const run = altRuns[band] || (opt?.settingsUsed.band === band ? opt : null);
    if (!run) return null;
    const { optimizationBackup: _b, ...withoutBackup } = applyOptimization(plan, run.result, fieldsForRun(run)); // eslint-disable-line no-unused-vars
    return withoutBackup;
  };

  const applyRecommendations = () => {
    if (!opt) return;
    const fields = fieldsForRun(opt);
    // the map keeps showing the result (and the band switch stays); the band is marked as applied, so its result
    // does not turn "out of date" just because its own APs are now in the plan
    const band = opt.settingsUsed.band;
    mutate((p) => ({
      ...applyOptimization(p, opt.result, fields),
      optimizationApplied: { ...(p.optimizationApplied || {}), [band]: opt.jobId },
    }));
  };

  // Puts the APs back as they were before Apply.
  const undoApply = () => mutate(undoOptimization);
  const hasApplyBackup = Boolean(plan.optimizationBackup);

  const removeOptimizedAps = () =>
    mutate((p) => ({
      ...p,
      sources: p.sources.filter((s) => s.origin !== "optimized"),
      optimizationApplied: undefined,
    }));

  // ---- profile editing (stored in the project) ----------------------------
  const saveProfiles = (list) => mutate((p) => ({ ...p, apProfiles: list }));
  const updateRadio = (changes) =>
    saveProfiles(
      profiles.map((p) =>
        p.id === profile.id
          ? {
              ...p,
              bands: {
                ...p.bands,
                [settings.band]: { ...p.bands[settings.band], ...changes },
              },
            }
          : p,
      ),
    );
  const updateProfile = (changes) =>
    saveProfiles(
      profiles.map((p) => (p.id === profile.id ? { ...p, ...changes } : p)),
    );
  const duplicateProfile = () => {
    const copy = {
      ...structuredClone(profile),
      id: uid(),
      name: `${profile.name} (copy)`,
    };
    saveProfiles([...profiles, copy]);
    patch({ profileId: copy.id });
  };
  // new models (manual entry or a file); the first one becomes the chosen model
  const addProfiles = (models) => {
    if (!models.length) return;
    const added = models.map((m) => ({ ...m, id: uid() }));
    saveProfiles([...profiles, ...added]);
    const first = added[0];
    patch({
      profileId: first.id,
      band: first.bands[settings.band] ? settings.band : Object.keys(first.bands)[0],
    });
  };
  const addBand = (band) =>
    saveProfiles(
      profiles.map((p) =>
        p.id === profile.id
          ? {
              ...p,
              bands: {
                ...p.bands,
                [band]: {
                  txPowerDbm: 20,
                  maxTxPowerDbm: null,
                  gainDbi: 3,
                  channel: band === "6" ? 5 : 36,
                  widthMHz: 20,
                },
              },
            }
          : p,
      ),
    );
  const applyProfileToExisting = () => {
    const fields = sourceFieldsFromProfile(profile, settings.band);
    mutate((p) => ({
      ...p,
      sources: p.sources.map((s) =>
        s.kind === "wifi" && s.origin !== "optimized" ? { ...s, ...fields } : s,
      ),
    }));
  };

  const applied = Boolean(opt) && plan.optimizationApplied?.[opt.settingsUsed.band] === opt.jobId;
  const stale = Boolean(opt) && isStale(opt, plan);
  const modelNow = useModelVersion(opt?.jobId);
  const modelOutdated =
    Boolean(opt) &&
    Boolean(modelNow) &&
    opt.result.model?.modelVersion !== modelNow;

  // The recommended layout through the Wi-Fi cabling design (the same one the Cabling tab runs), as if applied:
  // per new or moved AP its rack, cable length and PoE at the AP, and the racks' own problems (space, power).
  // null without racks or a result; { busy } while it runs.
  const [cablingCheck, setCablingCheck] = useState(null);
  useEffect(() => {
    const { racks, risers, pathway, rules } = cablingInputs(plan);
    const recs = opt?.result?.recommendations || [];
    if (!opt || !racks.length || !recs.length) { setCablingCheck(null); return undefined; }
    let alive = true;
    setCablingCheck({ busy: true });
    let applied;
    try { applied = applyOptimization(plan, opt.result, fieldsForRun(opt)); }
    catch (error) { setCablingCheck({ error: error.message }); return undefined; }
    const before = new Set(plan.sources.map((s) => s.id));
    const near = (s, r) => s.floorId === r.floorId && Math.hypot(s.x - r.planX, s.z - r.planZ) < 0.05;
    requestDesign({ plan: applied, racks, risers, pathway, rules, catalogue: mergeCatalogue(plan.cabling?.catalogue) },
      { channel: "optimiser-cabling" })
      .then(({ design, stale }) => {
        if (!alive || stale || !design) return;
        const rackName = new Map(racks.map((r) => [r.id, r.name || r.id]));
        const aps = recs.map((r) => {
          const source = r.existingId
            ? applied.sources.find((s) => s.id === r.existingId)
            : applied.sources.find((s) => !before.has(s.id) && near(s, r));
          const run = source && design.runs.find((x) => x.apId === source.id);
          return {
            rank: r.rank, action: r.action, floorId: r.floorId,
            rack: run ? rackName.get(run.rackId) || run.rackId : null,
            permanentLinkM: run?.permanentLinkM ?? null,
            pdVoltageV: run?.pdVoltageV ?? null,
            ok: Boolean(run) && run.check !== "too long" && run.check !== "PoE",
            check: run ? run.check : "no route to a rack",
          };
        });
        const rackProblems = (design.violations || [])
          .filter((v) => v.severity === "error" && racks.some((r) => (r.name || r.id) === v.item))
          .map((v) => `${v.item}: ${v.message}`);
        setCablingCheck({ aps, rackProblems, limitM: design.rules?.maxPermanentLinkM ?? rules.maxPermanentLinkM });
      })
      .catch((error) => alive && setCablingCheck({ error: error.message }));
    return () => { alive = false; };
  }, [opt?.jobId, plan.cabling, plan.sources]); // eslint-disable-line react-hooks/exhaustive-deps

  // Show the saved result when a project is opened (and drop it when the
  // project has none, e.g. after opening another project).
  useEffect(() => {
    if (!saved?.jobId) {
      if (opt?.jobId) setOpt(null);
      setAltRuns({});
      setRecommendedBand(null);
      setRestoreNote(null);
      return undefined;
    }
    if (opt?.jobId === saved.jobId) return undefined;
    setOpt(null);
    setAltRuns({});
    setRecommendedBand(null);
    let off = false;
    (async () => {
      try {
        const { runs, selected, partial } = await loadOptimizationComparison(saved);
        if (off) return;
        setOpt(selected);
        setAltRuns(runs);
        setRecommendedBand(saved.recommendedBand || null);
        // the panel shows the choices of the run on screen (existing APs, floors, target ...), not the defaults
        patch({ ...runChoices(selected.settingsUsed), band: selected.settingsUsed.band, profileId: selected.settingsUsed.profileId });
        const noise = Object.fromEntries(Object.keys(DEFAULT_NOISE_FLOORS)
          .filter((k) => Number.isFinite(selected.settingsUsed[k]))
          .map((k) => [k, selected.settingsUsed[k]]));
        if (setNoiseSettings && Object.keys(noise).length)
          setNoiseSettings((s) => ({ ...s, ...noise }));
        setShow("after");
        setRestoreNote(partial
          ? "Some saved bands could not be loaded. Run optimisation again to compare all bands." : null);
      } catch (error) {
        if (!off)
          setRestoreNote(
            isMissingResult(error)
              ? "The saved optimisation is no longer available. Run it again."
              : `Could not load the saved optimisation: ${error.message}`,
          );
      }
    })();
    return () => {
      off = true;
    };
  }, [saved?.jobId]); // eslint-disable-line react-hooks/exhaustive-deps

  // heat cells for the selected floor, or null
  const heatCells = (floorId, display = {}) => {
    if (!opt || show === "off" || !opt.maps[floorId]) return null;
    return optimizationCells(opt.maps[floorId], show, {
      coverage: view === "coverage",
      referenceDbm: opt.threshold,
      ...display,
    });
  };

  return {
    settings,
    noiseSettings,
    setNoiseSettings,
    patch,
    setSettings,
    predicted, // the prediction settings a run uses (floors, other floors' APs, grid, rays, device)
    cablingCheck, // the recommended layout through the cabling design: rack, cable and PoE per AP
    profiles,
    profile,
    radio,
    run,
    busy: Boolean(run?.phase),
    start,
    cancel,
    altRuns,
    recommendedBand,
    chooseBand,
    candidates,
    previewOn,
    setPreviewOn,
    opt,
    stale,
    applied,
    appliedBands: Object.keys(plan.optimizationApplied || {}).filter(
      (b) => altRuns[b] && plan.optimizationApplied[b] === altRuns[b].jobId,
    ),
    modelOutdated,
    fresh,
    setFresh,
    restoreNote,
    show,
    setShow,
    view,
    setView,
    heatCells,
    applyRecommendations,
    optimisedPlan,
    undoApply,
    hasApplyBackup,
    removeOptimizedAps,
    updateRadio,
    updateProfile,
    duplicateProfile,
    addProfiles,
    addBand,
    applyProfileToExisting,
    simulationSettings,
  };
}
