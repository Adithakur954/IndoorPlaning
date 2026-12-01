// Prediction quality profiles: starting points for the solver settings, not
// validated accuracy levels. More samples or depth change the computation, not
// a guaranteed accuracy. Every profile is clamped to the connected worker's
// limits, and a clamp is reported, never applied silently.

export const QUALITY_PROFILES = Object.freeze([
  { id: "quick", name: "Quick", resolutionM: 2, maxDepth: 2, samplesPerTx: 100_000 },
  { id: "standard", name: "Standard", resolutionM: 1, maxDepth: 5, samplesPerTx: 1_000_000 },
  { id: "detailed", name: "Detailed", resolutionM: 0.5, maxDepth: 8, samplesPerTx: 5_000_000 },
  { id: "highPrecision", name: "High precision", resolutionM: 0.25, maxDepth: 12, samplesPerTx: 10_000_000 },
]);

const KEYS = ["resolutionM", "maxDepth", "samplesPerTx"];

/** The profile whose three values the settings have, else "custom". */
export const matchProfile = (settings) =>
  QUALITY_PROFILES.find((p) => KEYS.every((k) => Number(settings?.[k]) === p[k]))?.id || "custom";

/**
 * The settings patch of a profile within the worker's limits.
 * Returns { patch, clamped: [text] }.
 */
export function profileSettings(profileId, caps) {
  const p = QUALITY_PROFILES.find((x) => x.id === profileId);
  if (!p) return { patch: {}, clamped: [] };
  const L = caps?.limits || {};
  const clamped = [];
  const clamp = (key, value, range, label) => {
    if (!range) return value;
    const v = Math.min(range[1], Math.max(range[0], value));
    if (v !== value) clamped.push(`${label} ${value} is outside the worker's ${range[0]}–${range[1]}: ${v} is used.`);
    return v;
  };
  return {
    patch: {
      resolutionM: clamp("resolutionM", p.resolutionM, L.resolutionM, "Grid"),
      maxDepth: clamp("maxDepth", p.maxDepth, L.maxDepth, "Ray depth"),
      samplesPerTx: clamp("samplesPerTx", p.samplesPerTx, L.samplesPerTx, "Samples per transmitter"),
    },
    clamped,
  };
}

/**
 * A rough run size for the preview: cells, transmitters, ray samples and the
 * memory of per-transmitter grids. Not a time prediction.
 */
export function runSizeEstimate({ cells, transmitters, samplesPerTx, maxDepth }) {
  const rays = transmitters * samplesPerTx;
  return {
    cells,
    transmitters,
    raySamples: rays,
    rayInteractions: rays * Math.max(1, maxDepth),
    gridMemoryMb: Math.round((cells * Math.max(1, transmitters) * 4) / 1048576),
  };
}
