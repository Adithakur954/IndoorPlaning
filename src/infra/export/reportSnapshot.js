import { canonical, hash53 } from "../prediction/jobs.js";
import { validate } from "../prediction/schemaValidator.js";
import { REPORT_SNAPSHOT_SCHEMA } from "./reportSnapshotSchema.js";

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
    jobId: String(run.jobId),
    finishedAt: run.finishedAt || null,
    inputKey: run.inputKey || null,
    modelVersion: run.modelVersion || null,
    stamp: typeof (run.stamp || run.planStamp) === "string" ? run.stamp || run.planStamp : null,
    carrierId: run.carrierId || null,
  };
}

// The content that defines a snapshot's identity. The capture time is not part
// of it: the same project revision, prediction selection and report
// configuration always give the same key.
const identityOf = (snapshot) => ({
  version: snapshot.version,
  projectId: snapshot.project.id || null,
  projectName: snapshot.project.name || "Indoor plan",
  revision: snapshot.project.updatedAt || null,
  plan: snapshot.project.plan,
  predictions: snapshot.predictions,
  reportConfig: snapshot.reportConfig ?? null,
});

/** Deterministic content identity of a snapshot (canonical JSON, cyrb53). */
export const snapshotContentKey = (snapshot) => hash53(canonical(identityOf(snapshot)));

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
  const draft = { version: REPORT_SNAPSHOT_VERSION, capturedAt, project: projectCopy, predictions, reportConfig: reportConfig ? clone(reportConfig) : null };
  return freeze({ ...draft, snapshotKey: snapshotContentKey(draft) });
}

export function isReportSnapshot(value) {
  return Boolean(value?.version === REPORT_SNAPSHOT_VERSION && typeof value.snapshotKey === "string" && value.project?.plan);
}

/**
 * Check a snapshot completely before an export: its structure against the
 * report snapshot schema and its content identity (the key recomputed from
 * the content). Returns { valid, errors }.
 */
export function validateReportSnapshot(snapshot) {
  let errors;
  try {
    errors = validate(REPORT_SNAPSHOT_SCHEMA, snapshot).map((e) => `${e.path} ${e.message}`);
  } catch (error) {
    errors = [error.message];
  }
  if (!errors.length && snapshotContentKey(snapshot) !== snapshot.snapshotKey)
    errors.push("The snapshot key does not match its content: the project or prediction selection changed after capture.");
  if (!errors.length && !Object.isFrozen(snapshot)) errors.push("The snapshot is not frozen.");
  return { valid: errors.length === 0, errors };
}

export function assertReportSnapshot(snapshot) {
  const { valid, errors } = validateReportSnapshot(snapshot);
  if (!valid) throw Error(`The report snapshot is invalid: ${errors.slice(0, 4).join("; ")}`);
  return snapshot;
}
