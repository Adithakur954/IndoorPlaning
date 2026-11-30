// Legacy built-ins and CSV/Excel imports use different metadata names. Read
// both so existing projects and future imports have the same eligibility rules.
export function dasFrequencyRange(part) {
  return [part?.freqMinMHz ?? part?.fromMHz, part?.freqMaxMHz ?? part?.toMHz];
}

export function supportsDasBands(part, bands, { requireRange = false } = {}) {
  if (!part) return false;
  const [min, max] = dasFrequencyRange(part);
  if (requireRange && !(Number.isFinite(min) && Number.isFinite(max) && min <= max)) return false;
  return bands.every(({ freqMHz }) => Number.isFinite(freqMHz) &&
    (!Number.isFinite(min) || freqMHz >= min) && (!Number.isFinite(max) || freqMHz <= max));
}

export function hasDasNCoaxPort(part) {
  if (!part) return false;
  if (part.connector) return /^(?:type[ -]?)?n(?:[ -]?(?:type|female|f|jack))*$/i.test(part.connector.trim());
  return part.connectorFamily === "N";
}
