// Threshold bands of a Wi-Fi KPI map ({ min, max, color, name? }, lowest first) and what each band covers:
// its share of the evaluated area and the area itself, in m² or ft². One implementation for the editor legend
// (2D and 3D), the report package and the offline 3D viewer, so the same map gives the same numbers everywhere.

// Default SNR bands (dB): the usual Wi-Fi quality grades. Two shades per grade pair, so neighbouring bands stay
// apart on the map.
export const DEFAULT_SNR_BANDS = Object.freeze([
  { min: -Infinity, max: 15, color: "#dc2626", name: "Critical" },
  { min: 15, max: 20, color: "#ea580c", name: "Poor" },
  { min: 20, max: 25, color: "#f59e0b", name: "Fair" },
  { min: 25, max: 30, color: "#22c55e", name: "Good" },
  { min: 30, max: Infinity, color: "#15803d", name: "Excellent" },
].map(Object.freeze));

const SQFT_PER_M2 = 1 / (0.3048 * 0.3048);

// How the legend shows a band's share: the percentage alone, or with the area in m² or ft².
export const AREA_DISPLAYS = Object.freeze([
  ["pct", "Percentage"],
  ["m", "% + area (m²)"],
  ["ft", "% + area (sq ft)"],
]);

export function formatBandArea(m2, unit) {
  if (!Number.isFinite(m2)) return "";
  const value = unit === "ft" ? m2 * SQFT_PER_M2 : m2;
  const digits = value >= 100 ? 0 : 1;
  return `${value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${unit === "ft" ? "sq ft" : "m²"}`;
}

const num = (v) => String(Number(Number(v).toFixed(2)));
// "≥ 30 dB", "25–30 dB", "< 15 dB" (a band holds its lower edge, not its upper one)
export function bandRangeLabel({ min, max }, unit = "") {
  const u = unit ? ` ${unit}` : "";
  if (!Number.isFinite(min) && !Number.isFinite(max)) return `All${u ? ` (${unit})` : ""}`;
  if (!Number.isFinite(min)) return `< ${num(max)}${u}`;
  if (!Number.isFinite(max)) return `≥ ${num(min)}${u}`;
  return `${num(min)}–${num(max)}${u}`;
}

// The band a value falls in (the lowest band is open below, the highest open above), or -1.
export function bandIndexOf(value, ranges) {
  if (!Number.isFinite(value)) return -1;
  for (let i = ranges.length - 1; i >= 0; i--) {
    const lo = i === 0 ? -Infinity : Number(ranges[i].min);
    if (value >= lo) return i;
  }
  return 0;
}

/**
 * Share of the evaluated area in each band, lowest band first.
 * samples: [{ value, areaM2 }] — value null / NaN = no signal there (counted apart, in the evaluated area).
 * Returns { bands: [{ ...range, areaM2, pct }], noSignalM2, noSignalPct, evaluatedM2 }.
 */
export function bandShares(samples, ranges) {
  const sorted = [...ranges].sort((a, b) => Number(a.min ?? -Infinity) - Number(b.min ?? -Infinity));
  const area = sorted.map(() => 0);
  let noSignal = 0, evaluated = 0;
  for (const s of samples) {
    const a = Number(s.areaM2) || 0;
    if (a <= 0) continue;
    evaluated += a;
    const i = bandIndexOf(Number(s.value ?? NaN), sorted);
    if (i < 0) noSignal += a;
    else area[i] += a;
  }
  const pct = (a) => (evaluated > 0 ? (100 * a) / evaluated : 0);
  return {
    bands: sorted.map((r, i) => ({ ...r, areaM2: area[i], pct: pct(area[i]) })),
    noSignalM2: noSignal,
    noSignalPct: pct(noSignal),
    evaluatedM2: evaluated,
  };
}

// A readable text colour and a pale badge background for a band colour.
export function badgeColors(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
  if (!m) return { background: "#eef2f1", color: "#334155" };
  const n = parseInt(m[1], 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255];
  const mix = (c) => Math.round(c + (255 - c) * 0.84);
  const dark = (c) => Math.round(c * 0.62);
  return { background: `rgb(${mix(r)},${mix(g)},${mix(b)})`, color: `rgb(${dark(r)},${dark(g)},${dark(b)})` };
}
