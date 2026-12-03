// A cellular radio map (one floor, one carrier) as heatmap cells for the
// floor's rooms. Cells outside every room, and in rooms left out of the
// receiver grid, are dropped so the statistics describe the building only.
import { inside } from "../../utils/geometry.js";
import { predictionStatistics } from "../prediction/statistics.js";

const NO_SIGNAL = { rsrp: -150, sinr: -20 };

export function cellularCells(map, areas, skip, { metric = "rsrp", threshold }) {
  const grid = metric === "sinr" ? map.bestSinrDb : map.bestDbm;
  const cells = [];
  map.zCentersM.forEach((z, iy) =>
    map.xCentersM.forEach((x, ix) => {
      if (!areas.some((a) => inside(x, z, a))) return;
      if (skip.some((a) => inside(x, z, a))) return;
      const raw = grid?.[iy]?.[ix];
      const value = raw === null || raw === undefined ? NO_SIGNAL[metric] : raw;
      cells.push({
        x,
        z,
        step: map.cellSizeM,
        dbm: value,
        hasPrediction: Number.isFinite(raw),
        thresholdDbm: threshold,
        covered: value >= threshold,
        sourceName: map.sectors?.[map.bestApIndex?.[iy]?.[ix]]?.name,
      });
    }),
  );
  return cells;
}

export function cellularPredictionCells(map, predictionArea, options) {
  const asAreas = (polygons = []) => polygons.map(({ outer, holes }) => ({ shape: "polygon", polygonPoints: outer, holes }));
  return cellularCells(map, asAreas(predictionArea.include), asAreas(predictionArea.exclude), options);
}

// The editor and exports show the cumulative share of the same receiver samples.
export function receiverLegend(cells, ranges) {
  const values = cells.map((cell) => cell.dbm).filter(Number.isFinite);
  return {
    sampleCount: values.length,
    sum: values.reduce((sum, value) => sum + value, 0),
    bands: ranges.toReversed().map(({ min, color, label }) => ({
      min, color, label,
      countAtOrAbove: Number.isFinite(min) ? values.filter((value) => value >= min).length : null,
    })),
  };
}

export const receiverShare = (count, total) => total && Number.isFinite(count) ? `${(100 * count / total).toFixed(1)}%` : "";

// The rendered heatmap blends colours across cells. The hover reads the
// original sample inside its grid square, including on a sparse grid.
export function cellularCellLookup(cells) {
  const origin = cells[0];
  if (!origin || !(origin.step > 0)) return () => undefined;
  const key = (x, z) => `${Math.round((x - origin.x) / origin.step)},${Math.round((z - origin.z) / origin.step)}`;
  const grid = new Map(cells.map((c) => [key(c.x, c.z), c]));
  return (x, z) => {
    const cell = grid.get(key(x, z));
    return cell?.hasPrediction && Math.abs(cell.x - x) <= cell.step / 2 &&
      Math.abs(cell.z - z) <= cell.step / 2 ? cell : undefined;
  };
}

// Undefined means the pointer is outside the receiver area. Null means the
// area is eligible for a prediction but this map contains no value there.
export function cellularProbe(cells, areas) {
  const lookup = cellularCellLookup(cells);
  const excluded = areas.filter((area) => area.receiverGrid === "excluded");
  return (x, z) => {
    if (!areas.some((area) => inside(x, z, area)) || excluded.some((area) => inside(x, z, area))) return undefined;
    return lookup(x, z)?.dbm ?? null;
  };
}

// Share of the cells at or above the target, and the median value.
export function cellStats(cells, metric = "rsrp") {
  if (!cells.length) return null;
  const stats = predictionStatistics(cells.map((cell) => ({ x: cell.x, z: cell.z, step: cell.step,
    value: cell.hasPrediction ? cell.dbm : null })), { metric,
    threshold: cells[0].thresholdDbm, weights: cells.map(() => ({ weight: 1, excluded: 0 })) });
  return {
    cells: stats.cells.total,
    coveredPct: stats.coveragePct ?? 0,
    median: stats.percentiles?.p50 ?? null,
    min: stats.percentiles?.min ?? null,
    max: stats.percentiles?.max ?? null,
    percentiles: stats.percentiles,
    noSignal: stats.cells.noSignal,
    evaluatedAreaM2: stats.areaM2.evaluated,
  };
}
