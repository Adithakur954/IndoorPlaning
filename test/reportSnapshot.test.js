import test from "node:test";
import assert from "node:assert/strict";
import { createReportSnapshot, isReportSnapshot } from "../src/infra/export/reportSnapshot.js";

const project = () => ({
  id: "project-1",
  name: "Warehouse",
  updatedAt: "revision-7",
  plan: {
    floors: [{ id: "f1", name: "Ground", elevation: 0 }],
    rooms: [{ id: "r1", name: "Loading", floorId: "f1" }],
    savedResults: { prediction: { jobId: "wifi-8", finishedAt: "2026-12-01", modelVersion: "wifi-v2" } },
  },
});

test("report snapshots freeze an isolated project copy and stable prediction references", () => {
  const source = project();
  const wifiRun = { jobId: "wifi-8", finishedAt: "2026-12-01", result: { model: { modelVersion: "wifi-v2" }, floors: [{ floorId: "f1" }] } };
  const first = createReportSnapshot({ project: source, wifiRun, capturedAt: "2026-12-01T00:00:00.000Z" });
  const second = createReportSnapshot({ project: project(), wifiRun, capturedAt: "2026-12-02T00:00:00.000Z" });
  assert.equal(isReportSnapshot(first), true);
  assert.equal(first.snapshotKey, second.snapshotKey, "capture time does not change the content identity");
  assert.equal(first.predictions.wifi.jobId, "wifi-8");
  assert.equal(first.predictions.wifiRun.result.model.modelVersion, "wifi-v2");
  assert.equal(Object.isFrozen(first.predictions.wifiRun.result), true);
  assert.equal(Object.isFrozen(first), true);
  assert.equal(first.reportConfig, null, "no separate report configuration was captured");
  assert.equal(Object.isFrozen(first.project.plan.rooms[0]), true);
  source.plan.rooms[0].name = "Changed after capture";
  assert.equal(first.project.plan.rooms[0].name, "Loading");
});

test("report snapshot key changes with plan revision or selected prediction run", () => {
  const baseline = createReportSnapshot({ project: project() });
  const changedPlan = project();
  changedPlan.plan.rooms[0].name = "Storage";
  const changedRun = createReportSnapshot({ project: project(), wifiRun: { jobId: "wifi-9", finishedAt: "later" } });
  const configured = createReportSnapshot({ project: project(), reportConfig: { reports: ["coverage"], thresholdDbm: -67 } });
  assert.notEqual(createReportSnapshot({ project: changedPlan }).snapshotKey, baseline.snapshotKey);
  assert.notEqual(changedRun.snapshotKey, baseline.snapshotKey);
  assert.notEqual(configured.snapshotKey, baseline.snapshotKey);
  assert.equal(Object.isFrozen(configured.reportConfig), true);
});
