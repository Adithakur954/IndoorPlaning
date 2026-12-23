import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import React from "react";
import { renderToString } from "react-dom/server";
import { dasDesignInput } from "../src/infra/cellular/designInput.js";
import { rememberRunningJob, runningJob } from "../src/infra/prediction/jobs.js";
import { cellularStamp } from "../src/utils/savedResults.js";
import { cellPlan } from "./fixtures/predictionPlans.js";

let effects;
mock.module("react", {
  exports: {
    ...React,
    default: React,
    useEffect: (effect) => effects.push(effect),
  },
});
const { useCellularPrediction } = await import("../src/hooks/useCellularPrediction.js");

async function mountPrediction(plan, projectId, mutate) {
  effects = [];
  function Harness() {
    useCellularPrediction({ plan, projectId, mutate, floorId: "f0" });
    return null;
  }
  renderToString(React.createElement(Harness));
  const cleanups = effects.map((effect) => effect());
  await setImmediate();
  for (const cleanup of cleanups) cleanup?.();
}

test("cellular recovery waits for the loaded project and skips stale or unrelated jobs", async (t) => {
  const stored = new Map();
  const session = { getItem: (key) => stored.get(key), setItem: (key, value) => stored.set(key, value) };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: session });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "sessionStorage", previous);
    else delete globalThis.sessionStorage;
  });

  const polls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === "/api/license/status") return Response.json({ features: [] });
    polls.push(url);
    return Response.json({ status: "done", result: { floors: [] } });
  });
  const plan = cellPlan();
  const withoutCarrier = { ...plan, cellular: { ...plan.cellular, carriers: [] } };
  const job = { jobId: "pending", carrierId: "c1", stamp: cellularStamp(plan, dasDesignInput(plan, "c1", null)) };
  const updates = [];
  const mutate = (update) => updates.push(update(plan));

  // Old jobs stored before project IDs were recorded can still be recovered.
  rememberRunningJob("cellular", job);
  await mountPrediction(withoutCarrier, null, mutate);
  assert.deepEqual(runningJob("cellular"), job);
  assert.deepEqual(polls, []);
  await mountPrediction(plan, "project-one", mutate);
  assert.deepEqual(polls, ["/api/simulations/pending"]);
  assert.equal(updates[0].savedResults.cellular.runs.c1.jobId, job.jobId);
  assert.equal(runningJob("cellular"), null);

  const scopedJob = { ...job, projectId: "project-one" };
  rememberRunningJob("cellular", scopedJob);
  await mountPrediction(plan, "project-two", mutate);
  assert.deepEqual(runningJob("cellular"), scopedJob);
  await mountPrediction(withoutCarrier, "project-one", mutate);
  assert.equal(runningJob("cellular"), null);
  assert.equal(polls.length, 1);
  assert.equal(updates.length, 1);
});

