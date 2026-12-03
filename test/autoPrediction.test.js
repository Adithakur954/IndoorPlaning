import assert from "node:assert/strict";
import test from "node:test";
import { nextAutoPrediction } from "../src/infra/cellular/autoPrediction.js";
import { cellularOf } from "../src/infra/cellular/model.js";
import { cellularStamp } from "../src/utils/savedResults.js";
import { dasDesignInput } from "../src/infra/cellular/designInput.js";
import { cellPlan } from "./fixtures/predictionPlans.js";

const withRun = (plan, id) => ({ ...plan, savedResults: { cellular: { runs: {
  ...(plan.savedResults?.cellular?.runs || {}),
  [id]: { jobId: `job-${id}`, stamp: cellularStamp(plan, dasDesignInput(plan, id, null)) } } } } });
const moveAntenna = (plan) => ({ ...plan, sources: plan.sources.map((s) => (s.id === "a1" ? { ...s, x: Number(s.x) + 2 } : s)) });

test("automatic update is on by default", () => {
  assert.equal(cellularOf(cellPlan()).settings.autoPredict, true);
});

test("nothing is run while every saved prediction matches the design", () => {
  assert.equal(nextAutoPrediction(withRun(cellPlan(), "c1"), "c1"), null);
});

test("an edit after a run makes that carrier run again, once per design state", () => {
  const plan = moveAntenna(withRun(cellPlan(), "c1"));
  const next = nextAutoPrediction(plan, "c1");
  assert.equal(next.carrierId, "c1");
  const tried = new Map([[next.carrierId, next.stamp]]);
  assert.equal(nextAutoPrediction(plan, "c1", tried), null, "a failed attempt is not retried for the same design");
  assert.equal(nextAutoPrediction(moveAntenna(plan), "c1", tried).carrierId, "c1", "a further edit tries again");
});

test("a carrier never run is not started automatically", () => {
  const plan = moveAntenna(cellPlan());
  assert.equal(nextAutoPrediction(plan, "c1"), null);
});

test("a rename or a display setting does not trigger a run", () => {
  const plan = withRun(cellPlan(), "c1");
  const renamed = { ...plan, sources: plan.sources.map((s) => (s.id === "a1" ? { ...s, name: "Renamed" } : s)) };
  assert.equal(nextAutoPrediction(renamed, "c1"), null);
  const toggled = { ...plan, cellular: { ...plan.cellular, settings: { ...(plan.cellular.settings || {}), autoPredict: false, mapStyle: "bands" } } };
  assert.equal(nextAutoPrediction(toggled, "c1"), null, "display settings and the switch itself change nothing");
});
