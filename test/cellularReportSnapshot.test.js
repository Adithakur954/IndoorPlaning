import test from "node:test";
import assert from "node:assert/strict";
import { cellularReportManifest } from "../src/infra/cellular/reportExport.js";

test("cellular bundle manifest records one snapshot, prediction provenance and selected metrics", () => {
  const data = {
    name: "Warehouse",
    revision: "r7",
    snapshotKey: "s-key",
    snapshotCapturedAt: "2026-12-01T00:00:00.000Z",
    plan: { savedResults: { cellular: { runs: { lte: { jobId: "job-lte", modelVersion: "worker-3" } } } } },
    floors: [{ id: "f1", name: "Ground" }],
    coverage: [{ carrier: { id: "lte" }, run: { jobId: "job-lte" }, model: "worker-3", assumptions: ["estimated receiver height"], warnings: ["estimated route height"] }],
    budgets: [{ carrier: { id: "lte" }, warnings: ["unconnected antenna"] }],
  };
  const manifest = cellularReportManifest(data, { reports: ["coverage"], carrierIds: ["lte"] }, ["report.pdf"], "now");
  assert.equal(manifest.snapshotKey, "s-key");
  assert.deepEqual(manifest.predictions, [{ carrierId: "lte", jobId: "job-lte", modelVersion: "worker-3" }]);
  assert.deepEqual(manifest.metrics, ["rsrp"]);
  assert.deepEqual(manifest.includedFiles, ["report.pdf", "README.txt", "Report_Manifest.json"]);
  assert.equal(manifest.warnings.length, 2);
  assert.equal(manifest.assumptions.length, 1);
});
