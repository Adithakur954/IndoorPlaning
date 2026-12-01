// Interface between propagation predictions and capacity estimates.
//
// The prediction gives signal quality per cell (SNR or SINR) and the serving
// cell / AP. Capacity needs, on top: radio technology and channel width,
// demand and traffic distribution, utilisation, and a spectral-efficiency or
// MCS table. The capacity engine (capacity/, Rust/WASM) maps Wi-Fi SNR to a
// nominal MCS rate with ILLUSTRATIVE thresholds; it has no cellular model.
//
// Rules:
// - throughput is never derived from RSSI / RSRP alone;
// - a capacity figure is an ESTIMATE, labelled with its model and what it
//   leaves out (Wi-Fi SNR has no interference, so it is an upper bound);
// - a worker-reported throughput metric (capabilities) takes precedence.

import { supportsMetric } from "./capabilities.js";

/** Can throughput be shown, and how is it labelled? */
export function throughputAvailability(caps, technology, { capacityEngine = true } = {}) {
  if (supportsMetric(caps, "throughputDl", technology))
    return { available: true, source: "worker", label: "Downlink throughput (prediction worker)", caveats: [] };
  if (technology === "wifi" && capacityEngine && supportsMetric(caps, "snr", "wifi"))
    return {
      available: true,
      source: "capacity-engine",
      label: "Throughput estimate (SNR to nominal MCS rate)",
      caveats: [
        "Upper bound: the SNR includes no interference from other APs (Wi-Fi SINR is not computed by the current worker).",
        "MCS thresholds are typical figures, not a validated receiver model.",
        "Airtime sharing and demand come from the capacity settings, not from the prediction.",
      ],
    };
  return {
    available: false,
    source: null,
    label: null,
    caveats: [
      technology === "wifi"
        ? "No SNR or SINR is available for Wi-Fi from the connected worker."
        : "No validated cellular throughput model is connected (the capacity engine models Wi-Fi only).",
    ],
  };
}

/**
 * Per-cell capacity inputs from a contract radio map: signal quality (SINR,
 * else SNR) and the serving index, with no-signal cells kept as null.
 */
export function capacityInputsFromRadioMap(map) {
  const quality = map.metrics.sinr ? "sinr" : map.metrics.snr ? "snr" : null;
  if (!quality) return { error: "The map has neither SINR nor SNR: throughput cannot be estimated from received power alone." };
  const server = map.metrics.bestServer ? "bestServer" : map.metrics.bestAp ? "bestAp" : null;
  const { nx, xCentersM, zCentersM, cellSizeM } = map.grid;
  return {
    technology: map.technology,
    frequencyMHz: map.frequencyMHz,
    quality,
    servers: server ? map.labels?.[map.metrics[server].labelSet] || [] : [],
    cells: map.metrics[quality].values.map((v, i) => ({
      x: xCentersM[i % nx],
      z: zCentersM[Math.floor(i / nx)],
      areaM2: cellSizeM * cellSizeM,
      qualityDb: v,
      server: server ? map.metrics[server].values[i] : null,
    })),
  };
}
