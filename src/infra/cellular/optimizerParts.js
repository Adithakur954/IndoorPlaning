import { supportsDasBands, hasDasNCoaxPort } from "./engine/partCompatibility.js";

export const DAS_APPROVAL_GROUPS = {
  antennas: "Antennas", splitters: "Splitters", couplers: "Couplers", cables: "Cables and jumpers",
};

export function allowedDasPart(policy, group, id) {
  return policy?.mode !== "approved" || (Array.isArray(policy[group]) && policy[group].includes(id));
}

export function dasPassiveIssue(part, bands) {
  if (!hasDasNCoaxPort(part)) return "requires an N-female connector";
  if (!Number.isFinite(part.maxPowerW) || part.maxPowerW <= 0) return "requires a documented power rating";
  if (!supportsDasBands(part, bands, { requireRange: true })) return "requires a declared range covering the configured bands";
  return null;
}

export function dasPassivePool(catalogue, bands, policy) {
  return ["couplers", "splitters"].flatMap((group) => Object.values(catalogue[group])
    .filter((part) => allowedDasPart(policy, group, part.id) && !dasPassiveIssue(part, bands))
    .map((part) => ({ part, type: group === "couplers" ? "coupler" : "splitter" })));
}

export function dasFloorPartList(plan, floorId) {
  const ids = new Set(plan.sources.filter((source) => source.floorId === floorId).map((source) => source.id));
  const selected = { mode: "approved", antennas: [], splitters: [], couplers: [], cables: [] };
  for (const source of plan.sources.filter((item) => ids.has(item.id))) {
    if (source.kind === "cellular" && source.antennaModelId) selected.antennas.push(source.antennaModelId);
    if (source.dasType === "splitter" && source.partId) selected.splitters.push(source.partId);
    if (source.dasType === "coupler" && source.partId) selected.couplers.push(source.partId);
  }
  for (const cable of plan.cellular?.cables || [])
    if (ids.has(cable.from) && ids.has(cable.to) && cable.cableId) selected.cables.push(cable.cableId);
  for (const group of Object.keys(DAS_APPROVAL_GROUPS)) selected[group] = [...new Set(selected[group])];
  return selected;
}
