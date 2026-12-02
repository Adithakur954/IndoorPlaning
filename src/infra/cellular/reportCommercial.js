const defaultServices = [
  { id: "site-survey", name: "Site survey", unit: "site", basis: "site" },
  { id: "cable-laying", name: "Cable laying", unit: "m", basis: "feederMetres" },
  { id: "walk-test", name: "Walk test", unit: "site", basis: "site" },
  { id: "design-area", name: "Design", unit: "m²", basis: "areaM2" },
];
const bases = ["site", "feederMetres", "cableMetres", "antennas", "connectors", "components", "mountingPoints", "floors", "areaM2", "outdoorPoints",
  "feederPurchaseMetres", "connectorPurchaseQty", "partQty", "partPurchaseQty", "accessoryQty"];
const nonempty = (value) => typeof value === "string" && value.trim();

export function reportCommercialSettings(raw) {
  if (!raw?.trim()) return { accessories: [], services: defaultServices };
  let value;
  try { value = JSON.parse(raw); }
  catch { throw Error("Commercial rules must be valid JSON."); }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Commercial rules must be a JSON object with accessories and services arrays.");
  const ids = new Set();
  const accessoryIds = new Set();
  const read = (rules, kind) => {
    if (!Array.isArray(rules)) throw Error(`Commercial ${kind} rules must be an array.`);
    return rules.map((rule) => {
      const { id, name, unit, basis, partId, accessoryId, per = 1, factor = 1, included = 0, cap, quantity, reason, bufferPct, showZero } = rule || {};
      if (![id, name, unit].every(nonempty) || ids.has(id) ||
        ((basis != null || quantity == null) && !bases.includes(basis)) ||
        (["partQty", "partPurchaseQty"].includes(basis) && !nonempty(partId)) ||
        (basis === "accessoryQty" && !accessoryIds.has(accessoryId)) ||
        (showZero != null && typeof showZero !== "boolean") ||
        ![per, factor, included].every((n) => Number.isFinite(n) && n >= 0) || per <= 0 ||
        (cap != null && (!Number.isFinite(cap) || cap < 0)) ||
        (quantity != null && (!Number.isFinite(quantity) || quantity < 0 || typeof reason !== "string" || !reason.trim())) ||
        (bufferPct != null && (!Number.isFinite(bufferPct) || bufferPct < 0 || bufferPct > 100)))
        throw Error(`Invalid ${kind} rule ${id || "(missing ID)"}. Check the basis, quantity and override reason.`);
      ids.add(id);
      if (kind === "accessory") accessoryIds.add(id);
      return { ...rule, per, factor, included };
    });
  };
  return { accessories: read(value.accessories ?? [], "accessory"), services: read(value.services ?? defaultServices, "service") };
}

export function commercialReportLines(rules, { cables, nodes, floors, area, supply, procurement = [] }) {
  const sum = (list) => list.reduce((total, cable) => total + cable.length, 0);
  const supplyCount = (group) => supply.filter((row) => row.group === group).reduce((total, row) => total + row.qty, 0);
  const measures = {
    site: 1, floors: floors.length, areaM2: area, antennas: supplyCount("antennas"), connectors: supplyCount("connectors"),
    components: nodes.filter((n) => n.kind === "das" && !["riser", "source"].includes(n.dasType)).length,
    mountingPoints: nodes.filter((n) => n.kind === "cellular" || (n.kind === "das" && n.dasType !== "riser")).length,
    outdoorPoints: nodes.filter((n) => n.outdoor === true).length,
  };
  const accessoryQuantities = new Map();
  const procurementSum = (field, predicate) => procurement
    .filter(predicate).reduce((total, row) => total + row[field], 0);
  const measureRule = ({ basis, partId, accessoryId, cableType }) => {
    switch (basis) {
      case "feederMetres":
        return sum(cables.filter((c) => !c.part?.fixedLengthM && (!cableType || c.cableId === cableType)));
      case "cableMetres":
        return sum(cables.filter((c) => !cableType || c.cableId === cableType));
      case "feederPurchaseMetres":
        return procurementSum("finalQty", (row) => row.group === "cables" && row.unit === "m" && (!cableType || row.partId === cableType));
      case "connectorPurchaseQty":
        return procurementSum("finalQty", (row) => row.group === "connectors");
      case "partQty":
      case "partPurchaseQty":
        return procurementSum(basis === "partQty" ? "totalDesignQty" : "finalQty", (row) => row.partId === partId);
      case "accessoryQty":
        return accessoryQuantities.get(accessoryId) ?? 0;
      default:
        return measures[basis] ?? 0;
    }
  };
  const calculate = (rule) => {
    const { id, name, unit, code, source, basis, quantity, reason, cableType, partId, accessoryId, per = 1, factor = 1, included = 0, cap, bufferPct, showZero } = rule;
    const measure = measureRule(rule);
    const raw = Math.min(cap ?? Infinity, Math.max(0, measure - included)) / per * factor;
    const qty = quantity ?? raw;
    const input = [basis, partId || accessoryId || cableType, Number(measure.toFixed(3))].filter((value) => value != null && value !== "").join(" / ");
    const missingConnectors = basis === "connectorPurchaseQty" && measure === 0;
    return { partId: id, name, unit, code, source, qty, calculatedQty: basis ? raw : undefined, bufferPct, showZero, estimated: quantity == null,
      basis: quantity != null ? `Manual override: ${reason}`
        : `${input}; included ${included}; cap ${cap ?? "none"}; ${factor} per ${per}${missingConnectors ? "; no connectors recorded in the model for this scope" : ""}` };
  };
  const accessories = rules.accessories.map((rule) => {
    const row = calculate(rule);
    accessoryQuantities.set(rule.id, row.qty);
    return { ...row, group: "accessories" };
  }).filter((row) => row.qty > 0 || row.showZero);
  return {
    accessories,
    services: rules.services.map(calculate).filter((row) => row.qty > 0).map((row) => ({ ...row, total: row.qty })),
  };
}

export function supplySpecifications(catalogue, item) {
  const part = catalogue[item.group]?.[item.partId] || (["cables", "jumpers"].includes(item.group) ? catalogue.cables?.[item.partId] : null) ||
    (item.group === "connectors" ? catalogue.connector : null);
  const ranges = part?.bands?.map(({ fromMHz, toMHz }) => [fromMHz, toMHz]) ??
    (part?.lossDbPer100m?.length ? [[Math.min(...part.lossDbPer100m.map((row) => row.freqMHz)), Math.max(...part.lossDbPer100m.map((row) => row.freqMHz))]] :
      Number.isFinite(part?.freqMinMHz ?? part?.fromMHz) && Number.isFinite(part?.freqMaxMHz ?? part?.toMHz) ? [[part.freqMinMHz ?? part.fromMHz, part.freqMaxMHz ?? part.toMHz]] : []);
  const gains = part?.bands?.filter((band) => Number.isFinite(band.gainDbi)).map((band) => `${band.fromMHz}–${band.toMHz}: ${band.gainDbi}`);
  return {
    category: item.group === "antennas" && part?.type ? `${part.type} antennas` : item.group === "inline" ? "Combiners and inline equipment" : item.group,
    manufacturer: part?.manufacturer || part?.vendor, model: part?.model || part?.name, partNumber: part?.partNumber || part?.mpn,
    description: part?.description || part?.name || item.name,
    freqMin: ranges.length ? Math.min(...ranges.map(([low]) => low)) : undefined,
    freqMax: ranges.length ? Math.max(...ranges.map(([, high]) => high)) : undefined,
    ranges: ranges.map(([low, high]) => `${low}–${high}`).join(", "),
    connector: part?.connectorType || (typeof part?.connector === "string" ? part.connector : undefined),
    power: part?.maxPowerW, pim: part?.pimDbc, vswr: part?.vswr, isolation: part?.isolationDb,
    insertion: part?.insertionLossDb ?? part?.lossDb, gain: gains?.length ? gains.join(", ") : part?.gainDbi,
    cableSpec: part?.lossDbPer100m?.map(({ freqMHz, loss }) => `${freqMHz} MHz: ${loss} dB/100 m`).join(", "),
    reference: part?.source || item.source, specStatus: part ? "Blank fields are unrecorded or inapplicable" : "Catalogue specifications unavailable",
  };
}
