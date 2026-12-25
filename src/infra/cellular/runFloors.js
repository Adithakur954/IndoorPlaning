// Which floors a band's saved prediction has a map for, and where each map is.
//
// A run may cover some floors only ("Floors to predict"). Its maps are added to
// the band's saved result: the other floors keep the maps of the earlier run when
// the design is the same (otherwise they are dropped as out of date). The saved
// run lists them as floors: [{ floorId, jobId, file }]; runs saved before this
// list existed cover the floors their request asked for (all when none).
import { cellularStampMatches } from "../../utils/savedResults.js";

const fileName = (file) => String(file || "").split("/").pop();

/** The floor maps of a job result, as saved run floors. */
export function jobFloors(jobId, result) {
  return (result?.floors || []).filter((f) => f.file).map((f) => ({ floorId: f.floorId, jobId, file: fileName(f.file) }));
}

/**
 * The floor maps of a saved run: its list, else every floor of its own job
 * (read from the job result when given).
 */
export function runFloorMaps(run, result = null) {
  if (Array.isArray(run?.floors)) return run.floors;
  return run?.jobId && result ? jobFloors(run.jobId, result) : [];
}

/** The floor ids a saved run has maps for, without loading it. */
export function coveredFloorIds(plan, run) {
  if (!run?.jobId) return [];
  if (Array.isArray(run.floors)) return run.floors.map((f) => f.floorId);
  let asked = null;
  try {
    asked = JSON.parse(run.stamp)?.[1]?.floorIds ?? null;
  } catch {
    asked = null;
  }
  const all = (plan.floors || []).map((f) => f.id);
  return Array.isArray(asked) && asked.length ? all.filter((id) => asked.includes(id)) : all;
}

/**
 * The saved floors after a run: the new job's maps, plus the earlier run's maps
 * of the floors it did not predict when the design is the same.
 */
export function mergedRunFloors(previous, previousFloors, stamp, jobId, result) {
  const now = jobFloors(jobId, result);
  if (!previous?.jobId || !cellularStampMatches(previous.stamp, stamp)) return now;
  const done = new Set(now.map((f) => f.floorId));
  return [...previousFloors.filter((f) => !done.has(f.floorId)), ...now];
}

/** Every job a saved run's maps live in (none may be deleted while it is kept). */
export function runJobIds(run) {
  return [...new Set([run?.jobId, ...(run?.floors || []).map((f) => f.jobId)].filter(Boolean))];
}

// The saved cellular results after clearing some floors of some bands
// (Properties › floor › Clear prediction). saved: savedResults.cellular;
// carrierIds: the bands to clear (null: every band); lists: floor lists of runs
// saved before runs listed their floors. A chosen band keeps its other floors and
// is dropped when none is left; other bands are untouched. When the band shown is
// dropped, the latest band left is shown. Returns null when no band is left.
export function clearBandFloors(saved, floorIds, carrierIds = null, lists = {}) {
  if (!saved?.runs) return saved ?? null;
  const gone = new Set(floorIds);
  const chosen = new Set(carrierIds || Object.keys(saved.runs));
  const runs = {};
  for (const [id, r] of Object.entries(saved.runs)) {
    if (!chosen.has(id)) { runs[id] = r; continue; }
    const floors = (Array.isArray(r.floors) ? r.floors : lists[id] || []).filter((f) => !gone.has(f.floorId));
    if (floors.length) runs[id] = { ...r, floors };
  }
  if (!Object.keys(runs).length) return null;
  if (runs[saved.carrierId]) return { ...saved, runs };
  const [carrierId, latest] = Object.entries(runs).sort((x, y) => String(y[1].finishedAt || "").localeCompare(String(x[1].finishedAt || "")))[0];
  return { ...saved, runs, carrierId, jobId: latest.jobId };
}
