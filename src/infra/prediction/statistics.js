// Prediction statistics: the one calculation the panels, reports and exports
// use. Inputs are SIMULATED samples (cell centres of a radio map); nothing is
// interpolated.
//
// Policy (also stated in every result's `policy`):
// - Area weighting: each cell counts with the share of its square that lies in
//   the prediction area (include polygons, less holes and exclusions),
//   estimated on a sub x sub point lattice, so partial boundary cells and holes
//   count only their inside part.
// - Categories: valid (a finite value), no signal (null: the solver found no
//   path), excluded (inside an exclusion), outside (not in any area) and
//   invalid (a non-finite number). Evaluated area = valid + no signal.
// - Coverage = area with value >= threshold (or <= for "lower is better")
//   over the EVALUATED area: no-signal cells count as evaluated and uncovered.
// - Percentiles and medians are area-weighted over VALID samples only.
// - dB / dBm quantities have no arithmetic mean; for powers (dBm) a linear
//   (mW) area-weighted mean is given separately and labelled as such.

import { inside } from "../../utils/geometry.js";
import { metricById } from "./metrics.js";

const inPoly = (x, z, poly) =>
  inside(x, z, { shape: "polygon", polygonPoints: poly.outer, ...(poly.holes?.length ? { holes: poly.holes } : {}) });

/**
 * Samples of a list of cells or a contract radio map metric:
 * [{ x, z, step, value (number | null), label? }].
 */
export function samplesFromRadioMap(map, metricId) {
  const m = map.metrics?.[metricId];
  if (!m) return [];
  const { nx, xCentersM, zCentersM, cellSizeM } = map.grid;
  const labels = m.labelSet ? map.labels?.[m.labelSet] || [] : null;
  return m.values.map((v, i) => ({
    x: xCentersM[i % nx],
    z: zCentersM[Math.floor(i / nx)],
    step: cellSizeM,
    value: v,
    ...(labels && Number.isInteger(v) ? { label: labels[v] } : {}),
  }));
}

/** Samples from the panels' cell lists (mapToCells): `noSignal` cells are null. */
export const samplesFromCells = (cells, key = "dbm") =>
  cells.map((c) => ({ x: c.x, z: c.z, step: c.step, value: c.noSignal ? null : c[key] ?? null }));

// x-intervals of a set of polygons (each with holes, even-odd within a
// polygon, union across polygons) along the line z: sorted [a, b] spans
export function spansAt(polys, z) {
  const spans = [];
  for (const p of polys) {
    const xs = [];
    for (const ring of [p.outer, ...(p.holes || [])])
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i],
          b = ring[j];
        if (a.z > z !== b.z > z) xs.push(a.x + ((z - a.z) * (b.x - a.x)) / (b.z - a.z));
      }
    xs.sort((u, v) => u - v);
    for (let k = 0; k + 1 < xs.length; k += 2) spans.push([xs[k], xs[k + 1]]);
  }
  spans.sort((u, v) => u[0] - v[0]);
  const merged = [];
  for (const sp of spans) {
    const last = merged[merged.length - 1];
    if (last && sp[0] <= last[1]) last[1] = Math.max(last[1], sp[1]);
    else merged.push([...sp]);
  }
  return merged;
}
export const inSpans = (spans, x) => {
  let lo = 0,
    hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (x < spans[mid][0]) hi = mid - 1;
    else if (x >= spans[mid][1]) lo = mid + 1;
    else return true;
  }
  return false;
};

/**
 * Share (0..1) of each cell inside the area, and its excluded share, on a
 * sub x sub point lattice per cell. Scanline: the polygons' x-intervals are
 * found once per lattice line, then each point is a binary search.
 */
export function cellWeights(samples, area, sub = 4) {
  if (!area) return samples.map(() => ({ weight: 1, excluded: 0 }));
  const inc = area.include || [],
    exc = area.exclude || [];
  const lines = new Map(); // z -> { inc, exc }
  const line = (z) => {
    const key = z.toFixed(9);
    if (!lines.has(key)) lines.set(key, { inc: spansAt(inc, z), exc: spansAt(exc, z) });
    return lines.get(key);
  };
  return samples.map((s) => {
    let inn = 0,
      ex = 0;
    for (let b = 0; b < sub; b++) {
      const L = line(s.z - s.step / 2 + ((b + 0.5) * s.step) / sub);
      if (!L.inc.length) continue;
      for (let a = 0; a < sub; a++) {
        const x = s.x - s.step / 2 + ((a + 0.5) * s.step) / sub;
        if (!inSpans(L.inc, x)) continue;
        if (L.exc.length && inSpans(L.exc, x)) ex++;
        else inn++;
      }
    }
    return { weight: inn / (sub * sub), excluded: ex / (sub * sub) };
  });
}

/** The same weights by testing every lattice point against the polygons (reference for tests). */
export function cellWeightsSampled(samples, area, sub = 4) {
  return samples.map((s) => {
    if (!area) return { weight: 1, excluded: 0 };
    let inn = 0,
      ex = 0;
    for (let a = 0; a < sub; a++)
      for (let b = 0; b < sub; b++) {
        const x = s.x - s.step / 2 + ((a + 0.5) * s.step) / sub,
          z = s.z - s.step / 2 + ((b + 0.5) * s.step) / sub;
        if (!area.include.some((p) => inPoly(x, z, p))) continue;
        if ((area.exclude || []).some((p) => inPoly(x, z, p))) ex++;
        else inn++;
      }
    return { weight: inn / (sub * sub), excluded: ex / (sub * sub) };
  });
}

// Weighted percentile; when the cumulative weight lands exactly on the target
// between two samples, their midpoint (so equal weights give the classical
// median of an even count).
function weightedPercentile(sorted, total, q) {
  if (!sorted.length) return null;
  const target = q * total;
  let acc = 0;
  for (let i = 0; i < sorted.length; i++) {
    acc += sorted[i].w;
    if (Math.abs(acc - target) <= 1e-9 * Math.max(1, total) && i + 1 < sorted.length) return (sorted[i].v + sorted[i + 1].v) / 2;
    if (acc >= target - 1e-12) return sorted[i].v;
  }
  return sorted[sorted.length - 1].v;
}

/**
 * Statistics of one metric. options: { metric (registry id), threshold,
 * better ("higher" | "lower"), area (contract area of the floor) or weights,
 * bins (histogram edges) }.
 */
export function predictionStatistics(samples, { metric, threshold = null, better, area = null, weights = null, bins = null } = {}) {
  const def = metricById(metric);
  const dir = better || def?.threshold?.better || "higher";
  const w = weights || cellWeights(samples, area);
  const cells = { total: samples.length, valid: 0, noSignal: 0, excluded: 0, outside: 0, invalid: 0 };
  const areaM2 = { evaluated: 0, valid: 0, noSignal: 0, covered: 0, uncovered: 0, excluded: 0, invalid: 0 };
  const valid = [];
  let linearSum = 0;
  samples.forEach((s, i) => {
    const cellArea = s.step * s.step;
    const { weight, excluded } = w[i];
    areaM2.excluded += excluded * cellArea;
    if (weight <= 0) {
      if (excluded > 0) cells.excluded++;
      else cells.outside++;
      return;
    }
    const a = weight * cellArea;
    if (s.value === null || s.value === undefined) {
      cells.noSignal++;
      areaM2.noSignal += a;
      areaM2.evaluated += a;
      areaM2.uncovered += a;
      return;
    }
    if (typeof s.value !== "number" || !Number.isFinite(s.value)) {
      cells.invalid++;
      areaM2.invalid += a;
      return;
    }
    cells.valid++;
    areaM2.valid += a;
    areaM2.evaluated += a;
    valid.push({ v: s.value, w: a });
    if (def?.unit === "dBm") linearSum += a * 10 ** (s.value / 10);
    if (threshold !== null) {
      const ok = dir === "lower" ? s.value <= threshold : s.value >= threshold;
      if (ok) areaM2.covered += a;
      else areaM2.uncovered += a;
    }
  });
  valid.sort((p, q) => p.v - q.v);
  const total = areaM2.valid;
  const pct = (x) => (areaM2.evaluated > 0 ? (100 * x) / areaM2.evaluated : null);
  const percentiles = valid.length
    ? {
        min: valid[0].v,
        p5: weightedPercentile(valid, total, 0.05),
        p10: weightedPercentile(valid, total, 0.1),
        p50: weightedPercentile(valid, total, 0.5),
        p90: weightedPercentile(valid, total, 0.9),
        p95: weightedPercentile(valid, total, 0.95),
        max: valid[valid.length - 1].v,
      }
    : null;
  let histogram = null;
  if (bins?.length >= 2 && valid.length) {
    histogram = bins.slice(0, -1).map((from, k) => {
      const to = bins[k + 1];
      const last = k === bins.length - 2;
      const a = valid.filter((s) => s.v >= from && (last ? s.v <= to : s.v < to)).reduce((t, s) => t + s.w, 0);
      return { from, to, areaM2: a, pct: total ? (100 * a) / total : 0 };
    });
  }
  const cdf = [];
  let acc = 0;
  for (const s of valid) {
    acc += s.w;
    if (!cdf.length || cdf[cdf.length - 1].value !== s.v) cdf.push({ value: s.v, pct: (100 * acc) / total });
    else cdf[cdf.length - 1].pct = (100 * acc) / total;
  }
  return {
    metric,
    unit: def?.unit || null,
    threshold,
    better: dir,
    cells,
    areaM2,
    coveragePct: threshold === null ? null : pct(areaM2.covered),
    validPct: pct(areaM2.valid),
    noSignalPct: pct(areaM2.noSignal),
    missingPct: areaM2.evaluated + areaM2.invalid > 0 ? (100 * areaM2.invalid) / (areaM2.evaluated + areaM2.invalid) : null,
    percentiles,
    median: percentiles?.p50 ?? null,
    linearMeanDbm: def?.unit === "dBm" && total > 0 ? 10 * Math.log10(linearSum / total) : null,
    histogram,
    cdf,
    policy:
      "Area-weighted over the prediction area (partial cells and holes count their inside share). Coverage is over the evaluated area; cells the signal does not reach count as evaluated and uncovered. Percentiles use valid samples only; dB quantities are not averaged.",
  };
}

/**
 * Share of the evaluated area meeting every threshold at once:
 * metrics = { id: { samples, threshold, better? } } on the same grid.
 */
export function jointCompliance(metrics, { area = null } = {}) {
  const ids = Object.keys(metrics);
  const base = metrics[ids[0]].samples;
  const weights = cellWeights(base, area);
  let evaluated = 0,
    ok = 0;
  base.forEach((s, i) => {
    const a = weights[i].weight * s.step * s.step;
    if (a <= 0) return;
    evaluated += a;
    const pass = ids.every((id) => {
      const m = metrics[id];
      const v = m.samples[i]?.value;
      if (typeof v !== "number" || !Number.isFinite(v)) return false;
      const dir = m.better || metricById(id)?.threshold?.better || "higher";
      return dir === "lower" ? v <= m.threshold : v >= m.threshold;
    });
    if (pass) ok += a;
  });
  return { evaluatedM2: evaluated, compliantM2: ok, pct: evaluated ? (100 * ok) / evaluated : null };
}

/** Statistics per room (each room as its own area, holes honoured). */
export function perRoomStatistics(samples, rooms, options = {}) {
  return rooms.map((r) => {
    const outer = (r.shape === "polygon" ? r.polygonPoints : null) || [
      { x: +r.x, z: +r.z },
      { x: +r.x + +r.width, z: +r.z },
      { x: +r.x + +r.width, z: +r.z + +r.depth },
      { x: +r.x, z: +r.z + +r.depth },
    ];
    const area = { include: [{ outer, ...(r.holes?.length ? { holes: r.holes } : {}) }] };
    return { roomId: r.id, name: r.name || r.id, ...predictionStatistics(samples, { ...options, area }) };
  });
}

/** Combine per-floor statistics into building totals (areas add; percentiles are not combined). */
export function combineStatistics(list) {
  const sum = (k) => list.reduce((t, s) => t + (s.areaM2[k] || 0), 0);
  const areaM2 = Object.fromEntries(["evaluated", "valid", "noSignal", "covered", "uncovered", "excluded", "invalid"].map((k) => [k, sum(k)]));
  return {
    areaM2,
    coveragePct: list.some((s) => s.threshold !== null) && areaM2.evaluated ? (100 * areaM2.covered) / areaM2.evaluated : null,
    noSignalPct: areaM2.evaluated ? (100 * areaM2.noSignal) / areaM2.evaluated : null,
  };
}
