import { couplerTapLossDb, couplerThroughLossDb, lossAtFrequency, splitterLossDb } from "./passive.js";
import { supportsDasBands } from "./partCompatibility.js";

// Datasheet matrices can supply a measured loss per input/output pair. The
// existing single-input catalogue remains usable for legacy designs.
export function passivePortLossDb(part, type, input, output, freqMHz) {
  if (!supportsDasBands(part, [{ freqMHz }]))
    throw Error(`${part.name || part.id}: ${freqMHz} MHz is outside the specified frequency range`);
  if (part.portLosses) {
    const loss = part.portLosses[input]?.[output];
    if (Number.isFinite(loss) && loss >= 0) return loss;
    if (Array.isArray(loss)) return lossAtFrequency(loss, freqMHz, `${part.name || part.id} ${input} → ${output}`);
    throw Error(`${part.name || part.id}: no loss data from ${input} to ${output}`);
  }
  if (type === "splitter") return splitterLossDb(part);
  if (type === "coupler") {
    if (output === "tap") return couplerTapLossDb(part);
    if (output === "through") return couplerThroughLossDb(part);
    throw Error('Each coupler output needs a "through" or "tap" port');
  }
  return part.lossDb;
}

export function passiveOutputs(part, type) {
  if (type === "coupler") return ["tap", "through"];
  return Array.from({ length: part.ways }, (_, index) => `out${index + 1}`);
}
