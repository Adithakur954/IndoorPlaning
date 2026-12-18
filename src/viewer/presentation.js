// Shared viewer mechanics. Network-specific terms and selection scopes live here;
// neither the Wi-Fi plan nor the Cellular plan is changed by these controls.
import { rangesColorFn } from "../utils/heatmapImage.js";
import { receiverShare } from "../infra/cellular/mapCells.js";

export function predictionLegend(maps) {
  const first = maps[0];
  if (!first) return null;
  const stats = maps.map((map) => map.legendStats);
  const hasArea = stats.every((row) => Number.isFinite(row?.evaluatedAreaM2));
  const sum = (key) => stats.reduce((total, row) => total + (row?.[key] || 0), 0);
  const area = hasArea ? sum("evaluatedAreaM2") : 0;
  const samples = stats.every(Boolean) ? sum("sampleCount") : 0;
  const share = (value) => `${(100 * value / area).toFixed(1)}%`;
  const rows = (first.legend || []).map((row, i) => {
    const bandArea = maps.reduce((total, map) => total + (map.legend?.[i]?.areaM2 || 0), 0);
    let coverage = "—";
    if (area && (!stats[0].cumulative || Number.isFinite(row.areaM2))) coverage = share(bandArea);
    else if (!hasArea && samples && maps.every((map) => Number.isFinite(map.legend?.[i]?.countAtOrAbove))) {
      coverage = receiverShare(maps.reduce((total, map) => total + map.legend[i].countAtOrAbove, 0), samples);
    }
    return { label: row.label, color: row.color, coverage, area: area ? bandArea : null };
  });
  const noSignal = sum("noSignalAreaM2");
  if (area && noSignal > 0) rows.push({ label: "No signal", color: "#828f96", coverage: share(noSignal), area: noSignal });
  const method = hasArea
    ? stats[0].cumulative ? "Share of evaluated area at or above the lower edge." : "Share of evaluated area in each signal band."
    : "Share of saved receiver samples at or above each threshold.";
  return { rows, area, method, samples, average: samples ? sum("sum") / samples : null, unit: stats[0]?.unit, target: stats[0]?.target, note: first.note };
}

export const metricUnit = (metric) =>
  ["rssi", "rsrp"].includes(metric) ? "dBm" : "dB";
export const designOf = (map) =>
  map?.variant === "optimised" ? "optimised" : "current";
export const vocabulary = (network) =>
  network === "wifi"
    ? {
        title: "Wi-Fi 3D viewer",
        equipment: "Wi-Fi equipment",
        frequency: "Band",
        current: "Current Wi-Fi design",
        optimised: "Optimised Wi-Fi design",
        pathway: "Wi-Fi cable risers",
        entry: "Wi-Fi riser floor entries",
        details:
          "Select an AP, rack, Ethernet cable or Wi-Fi riser for details.",
      }
    : {
        title: "Cellular / DAS 3D viewer",
        equipment: "Cellular RF equipment",
        frequency: "Carrier",
        current: "Current DAS design",
        optimised: "Proposed DAS design",
        pathway: "DAS feeder shaft paths",
        entry: "DAS shaft floor entries",
        details:
          "Select an antenna, RF device, feeder or DAS shaft for details.",
      };
export const frequencyKey = (map, network) =>
  network === "wifi" ? map?.band : map?.carrierId || map?.band;
export const frequencyLabel = (map, network) =>
  network === "wifi"
    ? `${map?.band} GHz`
    : map?.carrierLabel ||
      (map?.frequencyMHz ? `${map.frequencyMHz} MHz` : map?.label || "Carrier");
export const thresholdScope = (map) => map?.metric;
export function chooseHeatmap(maps, current, change, network) {
  const desired = {
    metric: current?.metric,
    frequency: frequencyKey(current, network),
    design: designOf(current),
    ...change,
  };
  const keep = Object.keys(change)[0];
  const value = (m, key) =>
    key === "frequency"
      ? frequencyKey(m, network)
      : key === "design"
        ? designOf(m)
        : m[key];
  return (
    maps
      .filter((m) => value(m, keep) === desired[keep])
      .map((map, index) => ({
        map,
        index,
        score:
          (map.metric === desired.metric ? 4 : 0) +
          (frequencyKey(map, network) === desired.frequency ? 2 : 0) +
          (designOf(map) === desired.design ? 1 : 0),
      }))
      .sort((a, b) => b.score - a.score || a.index - b.index)[0]?.map || null
  );
}

// Rasterise only saved samples. The nearest cell gates the mask/no-signal state;
// interpolation cannot fill a hole, an excluded cell or an unresolved receiver.
// Statistics are deliberately computed elsewhere from original cells/weights.
export function rasteriseGrid(
  grid,
  ranges,
  { surface = "smooth", colouring = "gradient", maxSide = 1536 } = {},
) {
  const nx = grid.nx,
    nz = grid.values.length / nx;
  if (!Number.isInteger(nx) || nx < 1 || !Number.isInteger(nz) || nz < 1)
    return null;
  const factor =
    surface === "grid" ? 1 : Math.min(6, maxSide / Math.max(nx, nz));
  const width = Math.max(1, Math.round(nx * factor)),
    height = Math.max(1, Math.round(nz * factor));
  const data = new Uint8ClampedArray(width * height * 4);
  const colorAt = rangesColorFn(
    ranges.map((r) => ({ ...r, smooth: colouring === "gradient" })),
  );
  const inside = (i) =>
    (grid.weights?.[i] ?? 16) > 0 && (!grid.mask || grid.mask[i]);
  const valid = (i) => inside(i) && Number.isFinite(grid.values[i]);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const fx = Math.max(0, Math.min(nx - 1, ((x + 0.5) * nx) / width - 0.5));
      const fz = Math.max(0, Math.min(nz - 1, ((y + 0.5) * nz) / height - 0.5));
      const nearest = Math.round(fz) * nx + Math.round(fx),
        pixel = (y * width + x) * 4;
      if (!inside(nearest)) continue;
      if (!valid(nearest)) {
        data.set([130, 143, 150, 215], pixel);
        continue;
      }
      let value = grid.values[nearest];
      if (surface !== "grid") {
        const x0 = Math.floor(fx),
          z0 = Math.floor(fz),
          tx = fx - x0,
          tz = fz - z0;
        let sum = 0,
          weight = 0;
        for (const [ix, iz, w] of [
          [x0, z0, (1 - tx) * (1 - tz)],
          [Math.min(x0 + 1, nx - 1), z0, tx * (1 - tz)],
          [x0, Math.min(z0 + 1, nz - 1), (1 - tx) * tz],
          [Math.min(x0 + 1, nx - 1), Math.min(z0 + 1, nz - 1), tx * tz],
        ]) {
          const i = iz * nx + ix;
          if (w > 0 && valid(i)) {
            sum += grid.values[i] * w;
            weight += w;
          }
        }
        if (weight) value = sum / weight;
      }
      data.set([...colorAt(value), 215], pixel);
    }
  return { width, height, data };
}
