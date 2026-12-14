// Area-weighted statistics of a saved cellular radio map (one floor, one
// carrier). This is the one calculation the cellular panel, the report PDFs,
// the compliance workbook and the report manifest use: it delegates to the
// shared prediction statistics (src/infra/prediction/statistics.js) with the
// project's prediction area (src/infra/prediction/areas.js), so partial grid
// cells on room and boundary edges, room holes and excluded rooms or drawn
// exclusions are counted by their inside share, not by the cell centre.
//
// Labels: the cellular worker computes RSRP as the carrier power spread equally
// over 12 x resource-block subcarriers. For NR that is not SS-RSRP (no SSB
// EPRE offset is modelled), so it is never labelled SS-RSRP unless a result
// states an SSB-based reference-signal model.

import { pointsOf } from "../../utils/geometry.js";
import { areaConfig, buildAreas } from "../prediction/areas.js";
import { cellWeights, predictionStatistics } from "../prediction/statistics.js";
import { bandIndexOf } from "../../utils/thresholdBands.js";

const finite = (v) => typeof v === "number" && Number.isFinite(v);

/** The grid of one metric in a legacy cellular map (row-major arrays [z][x]). */
export const metricGrid = (map, metric) => (metric === "sinr" ? map?.bestSinrDb : map?.bestDbm) || null;

/** Samples of every cell of the map for one metric (null = no signal). */
export function cellularSamples(map, metric) {
  const grid = metricGrid(map, metric);
  if (!grid) return null;
  const out = [];
  map.zCentersM.forEach((z, iz) =>
    map.xCentersM.forEach((x, ix) => {
      const raw = grid[iz]?.[ix];
      out.push({ x, z, step: map.cellSizeM, value: raw === undefined ? null : raw });
    }),
  );
  return out;
}

/** The prediction area of one floor (include polygons with holes, exclusions). */
export function cellularFloorArea(plan, floorId) {
  return buildAreas(plan, areaConfig(plan), [floorId])[0] || { floorId, include: [], source: "floor" };
}

/** Reference-signal model of a result or map; "equalSpread" unless a worker states otherwise. */
export function rsrpModelOf(result) {
  const model = result?.referenceSignal?.model || result?.carrier?.referenceSignal?.model;
  return model === "ssbEpre" || model === "rsEpre" ? model : "equalSpread";
}

/**
 * Report and UI names of a cellular metric. { short, long, definition, unit }.
 * NR equal-spread RSRP is named "NR RSRP (equal-spread estimate)", never SS-RSRP.
 */
export function cellularMetricLabel(carrier, metric, result = null) {
  if (metric === "sinr")
    return {
      short: "SINR",
      long: "SINR of the best cell",
      unit: "dB",
      definition: "Best cell RSRP over the other cells of this carrier (fully loaded) plus thermal noise per subcarrier and the handset noise figure.",
    };
  const nr = carrier?.technology === "NR";
  const model = rsrpModelOf(result);
  if (nr && model === "ssbEpre")
    return { short: "SS-RSRP", long: "SS-RSRP (SSB EPRE model)", unit: "dBm", definition: "Received power per SSS resource element from the worker's SSB EPRE model." };
  if (!nr && model === "rsEpre")
    return { short: "RSRP", long: "RSRP (RS EPRE model)", unit: "dBm", definition: "Received reference-signal power per resource element from the worker's RS EPRE model." };
  return {
    short: nr ? "NR RSRP (equal-spread)" : "RSRP",
    long: nr ? "NR RSRP (equal-spread estimate, not SS-RSRP)" : "RSRP (equal-spread estimate)",
    unit: "dBm",
    definition:
      "Carrier power per resource element with the power spread equally over 12 x resource-block subcarriers. " +
      (nr ? "No SSB EPRE offset is modelled, so this is not a validated SS-RSRP. " : "No reference-signal boost is modelled. ") +
      "A reference-signal offset set by the operator moves it by the same amount.",
  };
}

function histogramBins(min, max, step) {
  const lo = Math.floor(min / step) * step;
  const hi = Math.max(lo + step, Math.ceil(max / step) * step);
  const out = [];
  for (let v = lo; v <= hi + 1e-9; v += step) out.push(Math.round(v * 1000) / 1000);
  return out;
}

// weights of one grid against one area, shared by every metric of that grid
const weightCache = new WeakMap();
const statisticsCache = new WeakMap();
function weightsFor(map, area, samples) {
  let perMap = weightCache.get(map);
  if (!perMap) weightCache.set(map, (perMap = new Map()));
  const key = JSON.stringify(area);
  if (!perMap.has(key)) perMap.set(key, cellWeights(samples, area));
  return perMap.get(key);
}

/**
 * Statistics of one metric of a saved map over a prediction area. Returns the
 * full shared statistics plus the summary fields older callers read
 * (cells = evaluated cells, coveredPct, median, min, max, noSignal), or null
 * when the map lacks the metric or no area is evaluated.
 */
export function cellularMapStatistics(map, area, { metric = "rsrp", threshold = null, histogramStepDb = 5, weights = null, ranges = null } = {}) {
  if (!map) return null;
  const cacheKey = JSON.stringify({ metric, threshold, histogramStepDb, ranges, area });
  let cached = statisticsCache.get(map);
  if (!weights && cached?.has(cacheKey)) return cached.get(cacheKey);
  const samples = cellularSamples(map, metric);
  if (!samples) return null;
  const w = weights || weightsFor(map, area, samples);
  const values = samples.filter((s, i) => w[i].weight > 0 && finite(s.value)).map((s) => s.value);
  const bins = values.length ? histogramBins(Math.min(...values), Math.max(...values), histogramStepDb) : null;
  const stats = predictionStatistics(samples, { metric, threshold, weights: w, bins });
  if (!(stats.areaM2.evaluated > 0)) return null;
  if (ranges?.length) {
    const ordered = [...ranges].sort((a, b) => Number(a.min ?? -Infinity) - Number(b.min ?? -Infinity));
    const areas = ordered.map(() => 0);
    let noSignalM2 = 0;
    samples.forEach((sample, i) => {
      const a = (sample.step * sample.step) * w[i].weight;
      if (!(a > 0)) return;
      const missing = sample.value === null || sample.value === undefined;
      if (!missing && (typeof sample.value !== "number" || !Number.isFinite(sample.value))) return;
      const index = missing ? -1 : bandIndexOf(sample.value, ordered);
      if (index < 0) noSignalM2 += a;
      else areas[index] += a;
    });
    stats.areaBands = {
      bands: ordered.map((range, i) => ({ ...range, areaM2: areas[i], pct: 100 * areas[i] / stats.areaM2.evaluated })),
      noSignalM2,
      noSignalPct: 100 * noSignalM2 / stats.areaM2.evaluated,
      invalidM2: stats.areaM2.invalid,
      evaluatedM2: stats.areaM2.evaluated,
    };
  }
  const result = summarise(stats);
  if (!weights) {
    if (!cached) statisticsCache.set(map, (cached = new Map()));
    if (cached.size > 64) cached.clear();
    cached.set(cacheKey, result);
  }
  return result;
}

const summarise = (stats) => ({
  ...stats,
  cellCounts: stats.cells,
  cells: stats.cells.valid + stats.cells.noSignal,
  coveredPct: stats.coveragePct ?? 0,
  median: stats.percentiles?.p50 ?? null,
  min: stats.percentiles?.min ?? null,
  max: stats.percentiles?.max ?? null,
  noSignal: stats.cells.noSignal,
});

const roomRing = (room) => pointsOf(room).map((p) => ({ x: Number(p.x), z: Number(p.z) }));

/**
 * Per-room statistics on one map. Each room is its own area (its holes kept),
 * less the floor's exclusions; only cells near the room are weighted.
 */
export function cellularRoomStatistics(map, rooms, floorArea, { metric = "rsrp", threshold = null } = {}) {
  const samples = cellularSamples(map, metric);
  if (!samples) return [];
  const half = (map.cellSizeM || 0) / 2;
  return rooms
    .filter((room) => room.receiverGrid !== "excluded")
    .map((room) => {
      const outer = roomRing(room);
      if (outer.length < 3) return null;
      const xs = outer.map((p) => p.x),
        zs = outer.map((p) => p.z);
      const [x0, x1, z0, z1] = [Math.min(...xs) - half, Math.max(...xs) + half, Math.min(...zs) - half, Math.max(...zs) + half];
      const near = samples.filter((s) => s.x >= x0 && s.x <= x1 && s.z >= z0 && s.z <= z1);
      const area = {
        include: [{ outer, ...(room.holes?.length ? { holes: room.holes.map((h) => h.map((p) => ({ x: Number(p.x), z: Number(p.z) }))) } : {}) }],
        ...(floorArea?.exclude?.length ? { exclude: floorArea.exclude } : {}),
      };
      const stats = predictionStatistics(near, { metric, threshold, area });
      return { roomId: room.id, name: room.name || room.id, floorId: room.floorId, ...(stats.areaM2.evaluated > 0 ? summarise(stats) : { empty: true }) };
    })
    .filter(Boolean);
}

/**
 * Whole-building statistics from per-floor maps: every floor's samples with
 * their own area weights, so percentiles are area-weighted across floors.
 * floors = [{ map, area }].
 */
export function cellularBuildingStatistics(floors, { metric = "rsrp", threshold = null, histogramStepDb = 5 } = {}) {
  const samples = [],
    weights = [];
  for (const { map, area } of floors) {
    const s = cellularSamples(map, metric);
    if (!s) continue;
    const w = weightsFor(map, area, s);
    samples.push(...s);
    weights.push(...w);
  }
  if (!samples.length) return null;
  const values = samples.filter((s, i) => weights[i].weight > 0 && finite(s.value)).map((s) => s.value);
  const bins = values.length ? histogramBins(Math.min(...values), Math.max(...values), histogramStepDb) : null;
  const stats = predictionStatistics(samples, { metric, threshold, weights, bins });
  return stats.areaM2.evaluated > 0 ? summarise(stats) : null;
}

const close = (a, b, eps = 1e-6) => Math.abs(Number(a) - Number(b)) <= eps;

/**
 * Can two saved cellular maps be compared cell by cell or side by side?
 * Checks floor, receiver height, metric presence/definition/unit, coordinate
 * system, grid size/alignment and the evaluated mask (area). With
 * sameCarrier, the carrier and frequency must match too (history and
 * difference views); a cross-carrier comparison records that they differ.
 */
export function cellularMapsComparable(a, b, { metric = "rsrp", sameCarrier = false, areaA = null, areaB = null } = {}) {
  const reasons = [];
  if (!a || !b) return { compatible: false, reasons: ["a map is missing"] };
  if (a.floorId !== b.floorId) reasons.push("different floors");
  if (!close(a.planeHeightM ?? NaN, b.planeHeightM ?? NaN)) reasons.push("different receiver heights");
  if (sameCarrier) {
    if ((a.carrier?.id ?? null) !== (b.carrier?.id ?? null)) reasons.push("different carriers");
    if (!close(a.frequencyMHz, b.frequencyMHz)) reasons.push("different carrier frequencies");
  }
  if (!metricGrid(a, metric) || !metricGrid(b, metric)) reasons.push(`${metric.toUpperCase()} missing in one map`);
  if (metric === "rsrp" && (a.rsrpCombining ?? null) !== (b.rsrpCombining ?? null)) reasons.push("different RSRP definitions (sector sum vs strongest antenna)");
  if (metric === "rsrp" && rsrpModelOf(a) !== rsrpModelOf(b)) reasons.push("different reference-signal models");
  if ((a.coordinateSystem ?? "building-xz") !== (b.coordinateSystem ?? "building-xz")) reasons.push("different coordinate systems");
  if (!close(a.cellSizeM, b.cellSizeM, 1e-9) || a.xCentersM?.length !== b.xCentersM?.length || a.zCentersM?.length !== b.zCentersM?.length)
    reasons.push("different grids");
  else if (a.xCentersM.some((v, i) => !close(v, b.xCentersM[i])) || a.zCentersM.some((v, i) => !close(v, b.zCentersM[i])))
    reasons.push("grids are offset");
  if ((areaA || areaB) && JSON.stringify(areaA) !== JSON.stringify(areaB)) reasons.push("different prediction areas (masks)");
  if (a.mask || b.mask) {
    const ma = JSON.stringify(a.mask ?? null),
      mb = JSON.stringify(b.mask ?? null);
    if (ma !== mb) reasons.push("different worker masks");
  }
  return { compatible: reasons.length === 0, reasons };
}

/** Diverging colours of a difference map (dB): worse red, unchanged white, better blue. */
export const DIFFERENCE_RANGES = Object.freeze([
  { min: -Infinity, max: -6, color: "#b2182b" },
  { min: -6, max: -1, color: "#ef8a62" },
  { min: -1, max: 1, color: "#f7f7f7" },
  { min: 1, max: 6, color: "#67a9cf" },
  { min: 6, max: Infinity, color: "#2166ac" },
]);

/**
 * Cell-by-cell difference (newer minus older) of one metric of two saved maps
 * of the same floor and carrier. Refuses incompatible maps (no resampling).
 * Areas are area-weighted over the prediction area: improved / degraded by at
 * least significantDb, unchanged, gained (signal only in the newer map), lost.
 */
export function cellularDifference(older, newer, area, { metric = "rsrp", significantDb = 1 } = {}) {
  const { compatible, reasons } = cellularMapsComparable(older, newer, { metric, sameCarrier: true });
  if (!compatible) return { compatible, reasons };
  const a = metricGrid(older, metric),
    b = metricGrid(newer, metric);
  const grid = newer.zCentersM.map((_, iz) =>
    newer.xCentersM.map((_, ix) => {
      const x = a[iz]?.[ix],
        y = b[iz]?.[ix];
      return finite(x) && finite(y) ? Math.round((y - x) * 100) / 100 : null;
    }),
  );
  const samples = cellularSamples(newer, metric);
  const weights = cellWeights(samples, area);
  const areaM2 = { improved: 0, degraded: 0, unchanged: 0, gained: 0, lost: 0, neither: 0 };
  samples.forEach((s, i) => {
    const w = weights[i].weight * s.step * s.step;
    if (w <= 0) return;
    const iz = Math.floor(i / newer.xCentersM.length),
      ix = i % newer.xCentersM.length;
    const x = a[iz]?.[ix],
      y = b[iz]?.[ix];
    if (!finite(x) && !finite(y)) areaM2.neither += w;
    else if (!finite(x)) areaM2.gained += w;
    else if (!finite(y)) areaM2.lost += w;
    else if (y - x >= significantDb) areaM2.improved += w;
    else if (y - x <= -significantDb) areaM2.degraded += w;
    else areaM2.unchanged += w;
  });
  const diffStats = predictionStatistics(grid.flat().map((v, i) => ({ ...samples[i], value: v })), { metric: "difference", weights });
  return { compatible, reasons, grid, areaM2, median: diffStats.percentiles?.p50 ?? null, p10: diffStats.percentiles?.p10 ?? null, p90: diffStats.percentiles?.p90 ?? null, significantDb };
}
