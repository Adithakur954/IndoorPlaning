// Prediction job management: deterministic cache keys of the engineering
// inputs, result status (current / stale / incompatible), service phases in
// the contract's progress form, a guard so an older run never replaces a
// newer one, cancellation that reaches the service, refresh recovery and the
// project's run history.

import { CONTRACT_VERSION } from "./adapters.js";
import { buildingStamp } from "../../utils/savedResults.js";

// canonical JSON: keys sorted, so equal inputs give equal text
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

// 53-bit string hash (cyrb53), deterministic across runs and platforms
export function hash53(text, seed = 0) {
  let h1 = 0xdeadbeef ^ seed,
    h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

/**
 * The cache key of a run: every engineering input that changes its result.
 * The contract request (carriers, transmitters, power, antennas, patterns,
 * receivers, areas, solver, metrics, materials, calibration), the building
 * geometry and materials (buildingStamp: floors and elevations, rooms, walls,
 * openings, boundaries, wall types and thickness, material overrides), the
 * model version and the contract version. Display settings (colours, opacity,
 * legends, layers) are not inputs.
 */
export function predictionCacheKey(request, plan, modelVersion) {
  const { requestId: _r, createdAt: _c, warnings: _w, project: _p, ...inputs } = request;
  return hash53(canonical({ inputs, building: buildingStamp(plan), modelVersion: modelVersion || null, contract: CONTRACT_VERSION.split(".")[0] }));
}

/** current | stale (an input changed) | incompatible (other model or contract version) | none */
export function resultStatus(saved, { key, modelVersion }) {
  if (!saved) return "none";
  if ((saved.contractMajor ?? "1") !== CONTRACT_VERSION.split(".")[0]) return "incompatible";
  if (saved.modelVersion && modelVersion && saved.modelVersion !== modelVersion) return "incompatible";
  if (saved.inputKey && key && saved.inputKey !== key) return "stale";
  return "current";
}

/** A service job status in the contract's progress form. */
export function progressOf(jobId, status, { phase = null } = {}) {
  const map = { queued: "queued", running: "running", done: "done", failed: "failed", cancelled: "cancelled" };
  const p = status?.progress || {};
  const done = Number.isInteger(p.done) ? p.done : null,
    total = Number.isInteger(p.total) ? p.total : null;
  return {
    jobId,
    phase: phase || map[status?.status] || "running",
    stage: p.stage ?? null,
    done,
    total,
    fraction: done !== null && total ? Math.min(1, done / total) : null,
    floorId: p.floorId ?? null,
    transmitterIndex: p.transmitterIndex ?? null,
    message: status?.error ?? null,
    updatedAt: null,
  };
}

/**
 * Runs that may finish out of order: only the newest started run may apply
 * its result. begin() returns a token; isCurrent(token) says whether it is
 * still the newest.
 */
export function createRunGuard() {
  let latest = 0;
  return {
    begin: () => ++latest,
    isCurrent: (token) => token === latest,
    invalidate: () => ++latest,
  };
}

/**
 * Ask the service to cancel a job. The service kills the worker process
 * (cancellation "process-kill"); stopping the browser's polling alone would
 * not stop the solver. Returns { requested, confirmed, status }.
 */
export async function cancelJob(jobId, { fetchImpl = globalThis.fetch, statusUrl = (id) => `/api/simulations/${id}` } = {}) {
  let requested = false;
  try {
    const r = await fetchImpl(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" });
    requested = r.ok;
  } catch {
    requested = false;
  }
  let status = null;
  try {
    const r = await fetchImpl(statusUrl(jobId));
    if (r.ok) status = (await r.json()).status;
  } catch {
    /* unknown */
  }
  return { requested, confirmed: status === "cancelled", status };
}

// ---- refresh recovery (per browser tab) --------------------------------------------
const RUNNING_KEY = "prediction-running-jobs";
const read = (storage) => {
  try {
    return JSON.parse(storage?.getItem(RUNNING_KEY) || "{}");
  } catch {
    return {};
  }
};
const write = (storage, v) => {
  try {
    storage?.setItem(RUNNING_KEY, JSON.stringify(v));
  } catch {
    /* recovery is a convenience */
  }
};
const session = () => (typeof sessionStorage === "undefined" ? null : sessionStorage);
export function rememberRunningJob(slot, job, storage = session()) {
  write(storage, { ...read(storage), [slot]: job });
}
export function forgetRunningJob(slot, storage = session()) {
  const all = read(storage);
  delete all[slot];
  write(storage, all);
}
export const runningJob = (slot, storage = session()) => read(storage)[slot] || null;

// ---- history -----------------------------------------------------------------------------
export const HISTORY_LIMIT = 20;
export const historyLimitOf = (plan) => {
  const raw = Number(plan?.rf?.predictionHistoryLimit ?? HISTORY_LIMIT);
  return Number.isFinite(raw) ? Math.max(1, Math.min(100, Math.round(raw))) : HISTORY_LIMIT;
};

/** The project's run history with one more entry (newest first, limited). */
export function withHistoryEntry(plan, entry, limit = historyLimitOf(plan)) {
  if (!entry) return plan;
  const list = [entry, ...(plan.predictionHistory || []).filter((e) => e.id !== entry.id)].slice(0, limit);
  return { ...plan, predictionHistory: list };
}

/** A history entry from a finished run (summaries only: map files of replaced runs are deleted by the service). */
export function historyEntry({ id, network, jobId, carrierId = null, result, inputKey, finishedAt, settings, warnings = [] }) {
  return {
    id,
    network,
    jobId,
    carrierId,
    inputKey,
    modelVersion: result?.model?.modelVersion || null,
    contractMajor: CONTRACT_VERSION.split(".")[0],
    finishedAt,
    settings,
    warnings,
    floors: (result?.floors || []).map((f) => ({
      floorId: f.floorId,
      frequencyMHz: f.frequencyMHz ?? null,
      cells: f.cells,
      ...(f.weakFraction !== undefined ? { weakFraction: f.weakFraction } : {}),
      median: f.bestDbmMedian ?? f.rsrpMedianDbm ?? null,
    })),
  };
}
