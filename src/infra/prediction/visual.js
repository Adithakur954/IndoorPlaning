// Display of any registered metric (colours, legends), sample inspection and
// map comparison. Colours are for display only: tooltips, statistics and
// comparisons always read the simulated sample values.

import { formatMetricValue, metricById } from "./metrics.js";

const BAND_COLOURS = ["#1a9850", "#91cf60", "#d9ef8b", "#fee08b", "#fc8d59", "#d73027"];
const CATEGORY_COLOURS = ["#1f77b4", "#ff7f0e", "#2ca02c", "#d62728", "#9467bd", "#8c564b", "#e377c2", "#7f7f7f", "#bcbd22", "#17becf"];

/** Legend bands of a metric: [{ min, max, color, label }] best first. */
export function legendFor(metricId, { bands = null } = {}) {
  const m = metricById(metricId);
  if (!m || m.kind === "categorical") return [];
  const edges = bands || m.legend?.bands || [];
  const higher = (m.threshold?.better || "higher") === "higher";
  const out = [];
  for (let i = 0; i <= edges.length; i++) {
    const a = edges[i - 1],
      b = edges[i];
    const range = higher ? { min: b ?? -Infinity, max: a ?? Infinity } : { min: a ?? -Infinity, max: b ?? Infinity };
    out.push({ ...range, color: BAND_COLOURS[Math.min(i, BAND_COLOURS.length - 1)] });
  }
  return out.map((r) => ({
    ...r,
    label: !Number.isFinite(r.min) ? `below ${r.max} ${m.unit}` : !Number.isFinite(r.max) ? `${r.min} ${m.unit} and above` : `${r.min} to ${r.max} ${m.unit}`,
  }));
}

/** Display colour of a simulated value (null = no signal: transparent / hatched by the renderer). */
export function colourFor(metricId, value, legend = legendFor(metricId)) {
  if (value === null || value === undefined) return null;
  const m = metricById(metricId);
  if (m?.kind === "categorical") return CATEGORY_COLOURS[value % CATEGORY_COLOURS.length];
  const band = legend.find((r) => value >= r.min && value < r.max) || (value >= Math.max(...legend.map((r) => r.max)) ? legend[0] : legend[legend.length - 1]);
  return band?.color || null;
}

/**
 * Cells of one metric of a contract radio map for the existing 2D/3D heatmap
 * renderers ({ x, z, step, value, color, noSignal, label }). Cells outside the
 * mask (0) or excluded (2) are not drawn.
 */
export function radioMapCells(map, metricId, { mask = null, legend } = {}) {
  const m = map.metrics?.[metricId];
  if (!m) return [];
  const lg = legend || legendFor(metricId);
  const labels = m.labelSet ? map.labels?.[m.labelSet] || [] : null;
  const { nx, xCentersM, zCentersM, cellSizeM } = map.grid;
  const out = [];
  m.values.forEach((v, i) => {
    if (mask && mask[i] !== 1) return;
    out.push({
      x: xCentersM[i % nx],
      z: zCentersM[Math.floor(i / nx)],
      step: cellSizeM,
      value: v,
      noSignal: v === null,
      color: colourFor(metricId, v, lg),
      ...(labels && Number.isInteger(v) ? { label: labels[v]?.name || labels[v]?.id } : {}),
    });
  });
  return out;
}

/**
 * Every available value of the cell holding (x, z): the solver's own samples
 * (never interpolated), with labels, competing servers and provenance.
 */
export function inspectSample(map, x, z) {
  const { nx, nz, xCentersM, zCentersM, cellSizeM } = map.grid;
  const col = xCentersM.findIndex((c) => Math.abs(c - x) <= cellSizeM / 2 + 1e-9);
  const row = zCentersM.findIndex((c) => Math.abs(c - z) <= cellSizeM / 2 + 1e-9);
  if (col < 0 || row < 0 || col >= nx || row >= nz) return null;
  const i = row * nx + col;
  if (map.mask && map.mask[i] !== 1) return { outside: true };
  const values = {};
  for (const [id, m] of Object.entries(map.metrics)) {
    const v = m.values[i];
    const label = m.labelSet && Number.isInteger(v) ? map.labels?.[m.labelSet]?.[v] : null;
    values[id] = { value: v, text: formatMetricValue(id, v, label), ...(label ? { label } : {}) };
  }
  let competing = null;
  if (map.perTransmitter) {
    const labels = map.labels?.[map.perTransmitter.labelSet] || [];
    competing = map.perTransmitter.values
      .map((grid, k) => ({ id: labels[k]?.id, name: labels[k]?.name, value: grid[i] }))
      .filter((c) => c.value !== null && c.value !== undefined)
      .sort((a, b) => b.value - a.value)
      .slice(0, 3);
  }
  return {
    floorId: map.floorId,
    x: xCentersM[col],
    z: zCentersM[row],
    cellSizeM,
    receiverHeightM: map.receiverHeightM,
    technology: map.technology,
    carrierId: map.carrierId,
    frequencyMHz: map.frequencyMHz,
    values,
    competing,
    modelVersion: map.provenance?.modelVersion || null,
    interpolated: false,
  };
}

/**
 * Can two radio maps be compared cell by cell? Floor, receiver height, grid
 * size and alignment, metric presence / unit / definition, coordinate system,
 * evaluated mask and (unless sameCarrier is false) carrier and frequency.
 * Returns { compatible, reasons }.
 */
export function compatibleMaps(a, b, metricId, { sameCarrier = true } = {}) {
  const reasons = [];
  if (a.floorId !== b.floorId) reasons.push("different floors");
  if (Math.abs(a.receiverHeightM - b.receiverHeightM) > 1e-6) reasons.push("different receiver heights");
  const ga = a.grid,
    gb = b.grid;
  if (ga.nx !== gb.nx || ga.nz !== gb.nz || Math.abs(ga.cellSizeM - gb.cellSizeM) > 1e-9) reasons.push("different grids");
  else if (ga.xCentersM.some((v, i) => Math.abs(v - gb.xCentersM[i]) > 1e-6) || ga.zCentersM.some((v, i) => Math.abs(v - gb.zCentersM[i]) > 1e-6))
    reasons.push("grids are offset");
  if (!a.metrics?.[metricId] || !b.metrics?.[metricId]) reasons.push(`metric ${metricId} missing in one map`);
  else if (a.metrics[metricId].unit !== b.metrics[metricId].unit) reasons.push("different metric units");
  if (metricById(metricId)?.kind === "categorical") reasons.push("categorical metrics are compared by change, not difference");
  // same carrier and frequency (history / difference of one network), unless the caller compares carriers on purpose
  if (sameCarrier) {
    if ((a.carrierId ?? null) !== (b.carrierId ?? null)) reasons.push("different carriers");
    if (Number.isFinite(a.frequencyMHz) && Number.isFinite(b.frequencyMHz) && Math.abs(a.frequencyMHz - b.frequencyMHz) > 1e-6) reasons.push("different frequencies");
  }
  const defA = a.definitions?.[metricId] ?? null,
    defB = b.definitions?.[metricId] ?? null;
  if (defA && defB && defA !== defB) reasons.push("different metric definitions");
  if (JSON.stringify(a.coordinateSystem ?? null) !== JSON.stringify(b.coordinateSystem ?? null)) reasons.push("different coordinate systems");
  if (JSON.stringify(a.mask ?? null) !== JSON.stringify(b.mask ?? null)) reasons.push("different evaluated masks");
  return { compatible: reasons.length === 0, reasons };
}

/**
 * Difference map (b - a) of one metric on identical grids: a radio map whose
 * metric "difference" holds dB differences, null where either sample is no
 * signal; plus counts of improved / degraded / gained / lost cells.
 * Throws when the maps are not compatible (no silent resampling).
 */
export function differenceMap(a, b, metricId, { significantDb = 1 } = {}) {
  const { compatible, reasons } = compatibleMaps(a, b, metricId);
  if (!compatible) throw new Error(`These maps cannot be compared cell by cell: ${reasons.join(", ")}.`);
  const va = a.metrics[metricId].values,
    vb = b.metrics[metricId].values;
  const counts = { improved: 0, degraded: 0, unchanged: 0, gained: 0, lost: 0, neither: 0 };
  const values = va.map((x, i) => {
    const y = vb[i];
    const has = (v) => typeof v === "number" && Number.isFinite(v);
    if (!has(x) && !has(y)) {
      counts.neither++;
      return null;
    }
    if (!has(x)) {
      counts.gained++;
      return null;
    }
    if (!has(y)) {
      counts.lost++;
      return null;
    }
    const d = y - x;
    if (d >= significantDb) counts.improved++;
    else if (d <= -significantDb) counts.degraded++;
    else counts.unchanged++;
    return Math.round(d * 100) / 100;
  });
  return {
    ...b,
    metrics: { difference: { unit: "dB", kind: "continuous", values } },
    definitions: { difference: `${metricId} of the second map minus the first (dB); null where either has no signal.` },
    comparison: { metric: metricId, counts, significantDb },
  };
}
