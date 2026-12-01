// The prediction metric registry: every RF metric the application knows how to
// show, with its unit, display, statistics and report rules. A metric is
// AVAILABLE only when the connected worker's capabilities list it for the
// technology (capabilities.js); otherwise it stays disabled with the reason.
// Nothing here computes RF values.
//
// statistics.averaging:
//   "median"  logarithmic quantities (dBm, dB): percentiles and median only;
//             a mean is not meaningful in dB and is never reported
//   "linear"  powers averaged in mW and converted back (used only where a mean is asked)
//   "none"    categorical (counts and shares only)
// missing: null in a map = no signal reached the cell ("noSignal"): it counts
// as evaluated and uncovered in coverage statistics, never as a value.

import { supportsMetric } from "./capabilities.js";

const dbm = (v) => `${v.toFixed(1)} dBm`;
const db = (v) => `${v.toFixed(1)} dB`;
const mbps = (v) => `${v.toFixed(1)} Mbps`;
const pct = (v) => `${v.toFixed(0)} %`;

const DEFAULT_BANDS = {
  rssi: [-50, -60, -67, -75, -85],
  rsrp: [-80, -90, -100, -110, -120],
  snr: [40, 30, 25, 15, 5],
  sinr: [20, 13, 5, 0, -3],
  rsrq: [-8, -10, -12, -15, -19],
};

const metric = (m) =>
  Object.freeze({
    kind: "continuous",
    missing: "noSignal",
    statistics: { averaging: m.unit === "dBm" || m.unit === "dB" ? "median" : m.kind === "categorical" ? "none" : "linear" },
    reportDigits: 1,
    ...m,
  });

export const METRICS = Object.freeze([
  // ---- cellular ------------------------------------------------------------------
  metric({ id: "rsrp", name: "RSRP", unit: "dBm", technologies: ["lte", "nr"], range: [-140, -44], legend: { bands: DEFAULT_BANDS.rsrp }, threshold: { default: -105, better: "higher" }, format: dbm }),
  metric({ id: "rsrq", name: "RSRQ", unit: "dB", technologies: ["lte", "nr"], range: [-20, -3], legend: { bands: DEFAULT_BANDS.rsrq }, threshold: { default: -12, better: "higher" }, format: db }),
  metric({ id: "rssiCarrier", name: "Carrier RSSI", unit: "dBm", technologies: ["lte", "nr"], range: [-120, -20], legend: { bands: [-50, -60, -70, -80, -90] }, threshold: null, format: dbm }),
  metric({ id: "sinr", name: "SINR", unit: "dB", technologies: ["lte", "nr", "wifi"], range: [-20, 50], legend: { bands: DEFAULT_BANDS.sinr }, threshold: { default: 0, better: "higher" }, format: db }),
  metric({ id: "bestServer", name: "Best server", unit: "index", kind: "categorical", labelSet: "sectors", technologies: ["lte", "nr"], threshold: null, format: (v, label) => label?.name || `#${v}` }),
  metric({ id: "bestAntenna", name: "Best antenna", unit: "index", kind: "categorical", labelSet: "antennas", technologies: ["lte", "nr"], threshold: null, format: (v, label) => label?.name || `#${v}` }),
  metric({ id: "dominance", name: "Dominance (best − second)", unit: "dB", technologies: ["lte", "nr", "wifi"], range: [0, 40], legend: { bands: [15, 10, 6, 3, 0] }, threshold: { default: 6, better: "higher" }, format: db }),
  metric({ id: "overlap", name: "Coverage overlap (servers within margin)", unit: "count", technologies: ["lte", "nr", "wifi"], range: [0, 8], legend: { bands: [1, 2, 3, 4, 5] }, threshold: { default: 3, better: "lower" }, format: (v) => `${v} servers`, reportDigits: 0 }),
  metric({ id: "pathLoss", name: "Path loss", unit: "dB", technologies: ["lte", "nr", "wifi"], range: [20, 180], legend: { bands: [60, 80, 100, 120, 140] }, threshold: null, format: db }),
  metric({ id: "throughputDl", name: "Downlink throughput", unit: "Mbps", technologies: ["lte", "nr", "wifi"], range: [0, 10000], legend: { bands: [500, 200, 100, 50, 10] }, threshold: { default: 10, better: "higher" }, format: mbps }),
  metric({ id: "throughputUl", name: "Uplink throughput", unit: "Mbps", technologies: ["lte", "nr"], range: [0, 2000], legend: { bands: [100, 50, 20, 5, 1] }, threshold: { default: 2, better: "higher" }, format: mbps }),
  metric({ id: "cqi", name: "CQI", unit: "index", technologies: ["lte", "nr"], range: [0, 15], legend: { bands: [13, 10, 7, 4, 1] }, threshold: { default: 7, better: "higher" }, format: (v) => `CQI ${v}`, reportDigits: 0 }),
  metric({ id: "delaySpread", name: "RMS delay spread", unit: "s", technologies: ["lte", "nr", "wifi"], range: [0, 1e-6], legend: { bands: [5e-8, 1e-7, 2e-7, 4e-7, 8e-7] }, threshold: null, format: (v) => `${(v * 1e9).toFixed(0)} ns`, statistics: { averaging: "linear" } }),
  metric({ id: "mimoRank", name: "MIMO rank", unit: "count", technologies: ["lte", "nr", "wifi"], range: [1, 8], legend: { bands: [4, 3, 2, 1] }, threshold: null, format: (v) => `rank ${v}`, reportDigits: 0 }),
  // ---- Wi-Fi ---------------------------------------------------------------------
  metric({ id: "rssi", name: "RSSI (predicted)", unit: "dBm", technologies: ["wifi"], range: [-110, -20], legend: { bands: DEFAULT_BANDS.rssi }, threshold: { default: -67, better: "higher" }, format: dbm }),
  metric({ id: "snr", name: "SNR", unit: "dB", technologies: ["wifi"], range: [-10, 70], legend: { bands: DEFAULT_BANDS.snr }, threshold: { default: 25, better: "higher" }, format: db }),
  metric({ id: "bestAp", name: "Best AP", unit: "index", kind: "categorical", labelSet: "accessPoints", technologies: ["wifi"], threshold: null, format: (v, label) => label?.name || `#${v}` }),
  metric({ id: "totalPower", name: "Total received power", unit: "dBm", technologies: ["wifi"], range: [-110, -20], legend: { bands: DEFAULT_BANDS.rssi }, threshold: null, format: dbm }),
  metric({ id: "secondaryCoverage", name: "Secondary AP coverage", unit: "dBm", technologies: ["wifi"], range: [-110, -20], legend: { bands: DEFAULT_BANDS.rssi }, threshold: { default: -70, better: "higher" }, format: dbm }),
  metric({ id: "cci", name: "Co-channel interference", unit: "dBm", technologies: ["wifi"], range: [-120, -30], legend: { bands: [-95, -85, -75, -65, -55] }, threshold: { default: -82, better: "lower" }, format: dbm }),
  metric({ id: "aci", name: "Adjacent-channel interference", unit: "dBm", technologies: ["wifi"], range: [-120, -30], legend: { bands: [-95, -85, -75, -65, -55] }, threshold: { default: -82, better: "lower" }, format: dbm }),
  metric({ id: "channelOverlap", name: "Channel overlap (APs heard per channel)", unit: "count", technologies: ["wifi"], range: [0, 10], legend: { bands: [1, 2, 3, 4, 5] }, threshold: { default: 2, better: "lower" }, format: (v) => `${v} APs`, reportDigits: 0 }),
  metric({ id: "roaming", name: "Roaming coverage", unit: "count", technologies: ["wifi"], range: [0, 8], legend: { bands: [1, 2, 3] }, threshold: { default: 2, better: "higher" }, format: (v) => `${v} APs above threshold`, reportDigits: 0 }),
  metric({ id: "phyRate", name: "PHY rate estimate", unit: "Mbps", technologies: ["wifi"], range: [0, 10000], legend: { bands: [1200, 600, 300, 100, 20] }, threshold: null, format: mbps }),
  metric({ id: "airtime", name: "Airtime utilisation", unit: "percent", technologies: ["wifi"], range: [0, 100], legend: { bands: [20, 40, 60, 80, 100] }, threshold: { default: 50, better: "lower" }, format: pct, reportDigits: 0 }),
  metric({ id: "capacity", name: "Capacity", unit: "Mbps", technologies: ["wifi", "lte", "nr"], range: [0, 10000], legend: { bands: [1000, 500, 200, 100, 20] }, threshold: null, format: mbps }),
]);

const byId = new Map(METRICS.map((m) => [m.id, m]));
export const metricById = (id) => byId.get(id) || null;

/**
 * Is a metric available for a technology with these worker capabilities?
 * Returns { available, reason } — the reason is shown where the metric is disabled.
 */
export function metricAvailability(id, caps, technology) {
  const m = byId.get(id);
  if (!m) return { available: false, reason: `Unknown metric "${id}".` };
  if (!m.technologies.includes(technology))
    return { available: false, reason: `${m.name} does not apply to ${technology === "wifi" ? "Wi-Fi" : technology.toUpperCase()}.` };
  if (!supportsMetric(caps, id, technology))
    return {
      available: false,
      reason: `${m.name} is not computed by the connected prediction worker${caps?.source === "legacy-builtin" ? " (current worker)" : ""}. It stays off until the worker reports it.`,
    };
  return { available: true, reason: null };
}

/** The metrics of a technology, each with its availability. */
export const metricsFor = (technology, caps) =>
  METRICS.filter((m) => m.technologies.includes(technology)).map((m) => ({ ...m, ...metricAvailability(m.id, caps, technology) }));

/** Tooltip / report text of one simulated value (null = no signal). */
export function formatMetricValue(id, value, label = null) {
  const m = byId.get(id);
  if (value === null || value === undefined) return "no signal";
  if (!m) return String(value);
  return m.format(value, label);
}
