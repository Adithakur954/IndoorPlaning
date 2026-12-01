import { canonical, hash53 } from "../prediction/jobs.js";

export const REPORT_SNAPSHOT_VERSION = 1;

function clone(value) {
  if (value === undefined || value === null) return value;
  return structuredClone(value);
}

function freeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freeze(child);
  return Object.freeze(value);
}

function predictionReference(run) {
  if (!run?.jobId) return null;
  return {
    jobId: run.jobId,
    finishedAt: run.finishedAt || null,
    inputKey: run.inputKey || null,
    modelVersion: run.modelVersion || null,
    stamp: run.stamp || run.planStamp || null,
    carrierId: run.carrierId || null,
  };
}

/** Freeze one project revision and the prediction references selected for an export. */
export function createReportSnapshot({ project, wifiRun = null, optimizerRun = null, reportConfig = null, capturedAt = new Date().toISOString() }) {
  if (!project || typeof project !== "object" || !project.plan)
    throw Error("A saved project with a plan is required to create a report snapshot.");
  const projectCopy = clone(project);
  const cellularRuns = Object.fromEntries(Object.entries(projectCopy.plan.savedResults?.cellular?.runs || {})
    .map(([carrierId, run]) => [carrierId, predictionReference({ ...run, carrierId })]).filter(([, run]) => run));
  const predictions = {
    wifi: predictionReference(wifiRun || projectCopy.plan.savedResults?.prediction),
    wifiRun: wifiRun ? clone({ jobId: wifiRun.jobId, finishedAt: wifiRun.finishedAt || null, result: wifiRun.result || null }) : null,
    cellular: cellularRuns,
    optimizer: optimizerRun ? clone(optimizerRun) : null,
  };
  const content = {
    version: REPORT_SNAPSHOT_VERSION,
    projectId: projectCopy.id || null,
    projectName: projectCopy.name || "Indoor plan",
    revision: projectCopy.updatedAt || null,
    plan: projectCopy.plan,
    predictions,
    reportConfig: reportConfig ? clone(reportConfig) : null,
  };
  const snapshotKey = hash53(canonical(content));
  return freeze({ version: REPORT_SNAPSHOT_VERSION, capturedAt, snapshotKey, project: projectCopy, predictions, reportConfig: content.reportConfig });
}

export function isReportSnapshot(value) {
  return Boolean(value?.version === REPORT_SNAPSHOT_VERSION && typeof value.snapshotKey === "string" && value.project?.plan);
}
