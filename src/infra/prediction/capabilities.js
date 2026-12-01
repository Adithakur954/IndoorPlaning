// What the prediction workers can compute (contracts/prediction/capabilities.schema.json).
//
// LEGACY_CAPABILITIES describes the CURRENT workers, as audited in their code
// (worker/sionna_worker, worker/cellular_worker, service/src/settings.rs).
// It is used when the service does not offer a capabilities endpoint; the
// application then enables only what is listed here. A metric that is not
// listed is never shown as a calculated result.

import { CONTRACT_VERSION } from "./adapters.js";

export const LEGACY_CAPABILITIES = Object.freeze({
  contractVersion: CONTRACT_VERSION,
  source: "legacy-builtin",
  workers: [
    {
      name: "sionna_worker",
      network: "wifi",
      version: null,
      modelVersion: null, // from /api/model-version at run time
      technologies: ["wifi"],
      frequencyRangesMHz: [
        [2400, 2500],
        [5150, 5895],
        [5925, 7125],
      ],
      propagation: { models: ["sionna-rt"], reflection: true, refraction: true, diffraction: true, diffuseReflection: false },
      antennaPatternFormats: ["isotropic"],
      interference: false,
      calibration: false,
      multipleReceiverHeights: false,
      verticalSections: false,
      volumetric: false,
      cancellation: "process-kill",
      progress: "stage",
    },
    {
      name: "cellular_worker",
      network: "cellular",
      version: null,
      modelVersion: null,
      technologies: ["lte", "nr"],
      frequencyRangesMHz: [[400, 7125]],
      propagation: { models: ["sionna-rt"], reflection: true, refraction: true, diffraction: true, diffuseReflection: false },
      antennaPatternFormats: ["cuts"],
      interference: true, // co-channel cells of the same carrier, taken as fully loaded
      calibration: false,
      multipleReceiverHeights: false,
      verticalSections: false,
      volumetric: false,
      cancellation: "process-kill",
      progress: "stage",
    },
  ],
  metrics: [
    { id: "rssi", technologies: ["wifi"], worker: "sionna_worker", definition: "Predicted received power of the strongest AP at the receiver plane (dBm): AP conducted power + antenna gain (isotropic EIRP) + receiver gain - path loss." },
    { id: "snr", technologies: ["wifi"], worker: "sionna_worker", definition: "Strongest AP's received power minus an assumed noise floor for its band and channel width. No interference." },
    { id: "bestAp", technologies: ["wifi"], worker: "sionna_worker", definition: "Index of the AP with the strongest received power." },
    { id: "totalPower", technologies: ["wifi"], worker: "sionna_worker", definition: "Sum of every AP's received power (dBm), all channels together." },
    { id: "rsrp", technologies: ["lte", "nr"], worker: "cellular_worker", definition: "Best cell's power per resource element: the sector's received carrier power less 10*log10(12 * resource blocks) (equal spread), plus handset gain less body loss." },
    { id: "sinr", technologies: ["lte", "nr"], worker: "cellular_worker", definition: "Best cell's RSRP over the other cells of the carrier (fully loaded) plus thermal noise of one subcarrier and the handset noise figure." },
    { id: "bestServer", technologies: ["lte", "nr"], worker: "cellular_worker", definition: "Index of the sector (cell) with the highest RSRP." },
    { id: "bestAntenna", technologies: ["lte", "nr"], worker: "cellular_worker", definition: "Index of the antenna with the strongest received power." },
  ],
  compute: { cpu: null, gpu: null, gpuName: null, known: false },
  limits: {
    resolutionM: [0.1, 10],
    maxDepth: [0, 20],
    samplesPerTx: [10000, 100000000],
    maxCellsPerMap: 1000000,
    maxTransmitters: 2000,
    receiverHeightM: [0, 20],
  },
  notes: [
    "Described from the worker code, not reported by the service: the service has no capabilities endpoint yet.",
    "CPU/GPU availability is decided by the worker at run time (device 'auto') and reported in each result's backend.",
    "Wi-Fi SINR, RSRQ, throughput, capacity, multiple receiver heights and volumetric prediction are not available from the current workers.",
  ],
});

/** Capabilities from the service when it offers them, else the built-in legacy description. */
export async function fetchCapabilities(fetchImpl = globalThis.fetch) {
  try {
    const r = await fetchImpl("/api/capabilities", { cache: "no-store" });
    if (r.ok) {
      const body = await r.json();
      if (body?.contractVersion?.startsWith?.("1.")) return { ...body, source: "service" };
    }
  } catch {
    /* no service or no endpoint: the built-in description applies */
  }
  return LEGACY_CAPABILITIES;
}

/** Is `metricId` computed for `technology` by these capabilities? */
export const supportsMetric = (caps, metricId, technology) =>
  (caps?.metrics || []).some((m) => m.id === metricId && m.technologies.includes(technology));

/** The worker that runs a technology, or null. */
export const workerFor = (caps, technology) => (caps?.workers || []).find((w) => w.technologies.includes(technology)) || null;
