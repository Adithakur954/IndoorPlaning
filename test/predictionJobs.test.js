// Milestone 5: cache keys and invalidation, result status, progress, run guard,
// cancellation, refresh recovery and history.
import test from "node:test";
import assert from "node:assert/strict";
import {
  HISTORY_LIMIT,
  cancelJob,
  canonical,
  createRunGuard,
  forgetRunningJob,
  hash53,
  historyEntry,
  predictionCacheKey,
  progressOf,
  rememberRunningJob,
  resultStatus,
  runningJob,
  withHistoryEntry,
} from "../src/infra/prediction/jobs.js";
import { cellularContractRequest, wifiContractRequest } from "../src/infra/prediction/adapters.js";
import { buildCellularRequest } from "../src/infra/cellular/request.js";
import { cellPlan, wifiWorkerResult } from "./fixtures/predictionPlans.js";

const SETTINGS = { resolutionM: 1, maxDepth: 5, samplesPerTx: 1e6, noiseFloor5Dbm: -88 };
const wifiKey = (plan, settings = SETTINGS) => predictionCacheKey(wifiContractRequest(plan, settings, { requestId: "x" }), plan, "m1");
const lteKey = (plan) => predictionCacheKey(cellularContractRequest(plan, buildCellularRequest(plan, "c1").request, { requestId: "y" }), plan, "m1");

test("keys: canonical (order-free) and deterministic", () => {
  assert.equal(canonical({ b: 1, a: [2, { d: 3, c: 4 }] }), canonical({ a: [2, { c: 4, d: 3 }], b: 1 }));
  assert.equal(hash53("abc"), hash53("abc"));
  assert.notEqual(hash53("abc"), hash53("abd"));
  assert.equal(wifiKey(cellPlan()), wifiKey(cellPlan()));
  // the request id and creation time are not inputs
  const plan = cellPlan();
  const a = wifiContractRequest(plan, SETTINGS, { requestId: "one" });
  const b = { ...wifiContractRequest(plan, SETTINGS, { requestId: "two" }), createdAt: "later" };
  assert.equal(predictionCacheKey(a, plan, "m1"), predictionCacheKey(b, plan, "m1"));
});

test("engineering inputs change the key; display settings do not", () => {
  const base = cellPlan();
  const k = wifiKey(base);
  const display = { ...cellPlan(), preferences: { heatmapOpacity: 0.3, legendSections: ["x"], hiddenLayers: ["grid"] } };
  assert.equal(wifiKey(display), k, "colours, opacity, layers");
  const changed = (mutate) => {
    const p = cellPlan();
    mutate(p);
    return wifiKey(p);
  };
  assert.notEqual(changed((p) => (p.rooms[0].material = "glass")), k, "material");
  assert.notEqual(changed((p) => (p.floors[0].elevation = 1)), k, "floor elevation");
  assert.notEqual(changed((p) => (p.sources[0].x = 6)), k, "antenna location");
  assert.notEqual(changed((p) => (p.sources[0].heightM = 3)), k, "mounting height");
  assert.notEqual(changed((p) => (p.sources[0].txPowerDbm = 18)), k, "transmit power");
  assert.notEqual(changed((p) => (p.materialOverrides = { concrete: { lossDb: 10 } })), k, "material override");
  assert.notEqual(wifiKey(base, { ...SETTINGS, maxDepth: 6 }), k, "propagation settings");
  assert.notEqual(predictionCacheKey(wifiContractRequest(base, SETTINGS, { requestId: "x" }), base, "m2"), k, "model version");
  // cellular: carrier, pattern, DAS-fed power
  const l = lteKey(cellPlan());
  const p2 = cellPlan();
  p2.cellular.carriers[0].bandwidthMHz = 10;
  assert.notEqual(lteKey(p2), l, "carrier settings");
  const p3 = cellPlan();
  p3.sources.find((s) => s.id === "a1").inputPowerDbm = 13;
  assert.notEqual(lteKey(p3), l, "antenna port power");
});

test("result status: current, stale (inputs changed), incompatible (model or contract)", () => {
  const saved = { inputKey: "k1", modelVersion: "m1", contractMajor: "1" };
  assert.equal(resultStatus(saved, { key: "k1", modelVersion: "m1" }), "current");
  assert.equal(resultStatus(saved, { key: "k2", modelVersion: "m1" }), "stale");
  assert.equal(resultStatus(saved, { key: "k1", modelVersion: "m2" }), "incompatible");
  assert.equal(resultStatus({ ...saved, contractMajor: "0" }, { key: "k1", modelVersion: "m1" }), "incompatible");
  assert.equal(resultStatus(null, { key: "k1" }), "none");
  // a saved result from before keys existed is not called stale on a guess
  assert.equal(resultStatus({ modelVersion: "m1" }, { key: "k1", modelVersion: "m1" }), "current");
});

test("progress: service phases and worker progress in the contract form", () => {
  assert.deepEqual(progressOf("j", { status: "running", progress: { done: 1, total: 4, stage: "Ground" } }), {
    jobId: "j", phase: "running", stage: "Ground", done: 1, total: 4, fraction: 0.25, floorId: null, transmitterIndex: null, message: null, updatedAt: null,
  });
  assert.equal(progressOf("j", { status: "failed", error: "worker crashed" }).message, "worker crashed");
  assert.equal(progressOf("j", null, { phase: "uploading" }).phase, "uploading");
});

test("run guard: an older run never replaces a newer one; a cancel drops the running one", () => {
  const g = createRunGuard();
  const first = g.begin();
  const second = g.begin();
  assert.equal(g.isCurrent(first), false);
  assert.equal(g.isCurrent(second), true);
  g.invalidate();
  assert.equal(g.isCurrent(second), false);
});

test("cancel goes to the service and is only called confirmed when the service says so", async () => {
  const calls = [];
  const fake = (status, ok = true) => async (url, init) => {
    calls.push([url, init?.method || "GET"]);
    if (url.includes("/cancel")) return { ok };
    return { ok: true, json: async () => ({ status }) };
  };
  assert.deepEqual(await cancelJob("j1", { fetchImpl: fake("cancelled") }), { requested: true, confirmed: true, status: "cancelled" });
  assert.deepEqual(calls[0], ["/api/jobs/j1/cancel", "POST"]);
  assert.equal((await cancelJob("j1", { fetchImpl: fake("running") })).confirmed, false);
  assert.equal((await cancelJob("j1", { fetchImpl: async () => { throw new Error("down"); } })).requested, false);
});

test("refresh recovery remembers the running job per tab; history keeps the newest summaries", () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  rememberRunningJob("wifi", { jobId: "j9" }, storage);
  assert.deepEqual(runningJob("wifi", storage), { jobId: "j9" });
  forgetRunningJob("wifi", storage);
  assert.equal(runningJob("wifi", storage), null);
  let plan = { predictionHistory: [] };
  for (let i = 0; i < HISTORY_LIMIT + 3; i++)
    plan = withHistoryEntry(plan, historyEntry({ id: `r${i}`, network: "wifi", jobId: `r${i}`, result: wifiWorkerResult(), inputKey: "k", finishedAt: `t${i}` }));
  assert.equal(plan.predictionHistory.length, HISTORY_LIMIT);
  assert.equal(plan.predictionHistory[0].id, `r${HISTORY_LIMIT + 2}`);
  const e = plan.predictionHistory[0];
  assert.equal(e.modelVersion, "fixture000000000");
  assert.deepEqual(e.floors[0], { floorId: "f0", frequencyMHz: 5180, cells: 6, weakFraction: 0, median: -52.3 });
  let limited = { rf: { predictionHistoryLimit: 2 }, predictionHistory: [] };
  for (let i = 0; i < 4; i++) limited = withHistoryEntry(limited, { id: `c${i}`, network: "cellular", jobId: `c${i}` });
  assert.deepEqual(limited.predictionHistory.map((item) => item.id), ["c3", "c2"]);
});
