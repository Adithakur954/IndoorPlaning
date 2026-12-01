const defaultServices = [
  { id: "site-survey", name: "Site survey", unit: "site", basis: "site" },
  { id: "cable-laying", name: "Cable laying", unit: "m", basis: "feederMetres" },
  { id: "walk-test", name: "Walk test", unit: "site", basis: "site" },
  { id: "design-area", name: "Design", unit: "m²", basis: "areaM2" },
];
const bases = ["site", "feederMetres", "cableMetres", "antennas", "connectors", "components", "mountingPoints", "floors", "areaM2", "outdoorPoints"];

export function reportCommercialSettings(raw) {
  if (!raw?.trim()) return { accessories: [], services: defaultServices };
  let value;
  try { value = JSON.parse(raw); }
  catch { throw Error("Commercial rules must be valid JSON."); }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Commercial rules must be a JSON object with accessories and services arrays.");
  const ids = new Set();
  const read = (rules, kind) => {
    if (!Array.isArray(rules)) throw Error(`Commercial ${kind} rules must be an array.`);
    return rules.map((rule) => {
      const { id, name, unit, basis, per = 1, factor = 1, included = 0, cap, quantity, reason, bufferPct } = rule || {};
      if (![id, name, unit].every((s) => typeof s === "string" && s.trim()) || ids.has(id) ||
        ((basis != null || quantity == null) && !bases.includes(basis)) ||
        ![per, factor, included].every((n) => Number.isFinite(n) && n >= 0) || per <= 0 ||
        (cap != null && (!Number.isFinite(cap) || cap < 0)) ||
        (quantity != null && (!Number.isFinite(quantity) || quantity < 0 || typeof reason !== "string" || !reason.trim())) ||
        (bufferPct != null && (!Number.isFinite(bufferPct) || bufferPct < 0 || bufferPct > 100)))
        throw Error(`Invalid ${kind} rule ${id || "(missing ID)"}. Check the basis, quantity and override reason.`);
      ids.add(id);
      return { ...rule, per, factor, included };
    });
  };
  return { accessories: read(value.accessories ?? [], "accessory"), services: read(value.services ?? defaultServices, "service") };
}

export function commercialReportLines(rules, { cables, nodes, floors, area, supply }) {
  const sum = (list) => list.reduce((total, cable) => total + cable.length, 0);
  const supplyCount = (group) => supply.filter((row) => row.group === group).reduce((total, row) => total + row.qty, 0);
  const measures = {
    site: 1, floors: floors.length, areaM2: area, antennas: supplyCount("antennas"), connectors: supplyCount("connectors"),
    components: nodes.filter((n) => n.kind === "das" && !["riser", "source"].includes(n.dasType)).length,
    mountingPoints: nodes.filter((n) => n.kind === "cellular" || (n.kind === "das" && n.dasType !== "riser")).length,
    outdoorPoints: nodes.filter((n) => n.outdoor === true).length,
  };
  const calculate = (rule) => {
    const { id, name, unit, code, basis, quantity, reason, cableType, per = 1, factor = 1, included = 0, cap, bufferPct } = rule;
    const selected = cables.filter((c) => !cableType || c.cableId === cableType);
    const measure = basis === "feederMetres" ? sum(selected.filter((c) => !c.part?.fixedLengthM))
      : basis === "cableMetres" ? sum(selected) : measures[basis];
    const raw = Math.min(cap ?? Infinity, Math.max(0, (measure ?? 0) - included)) / per * factor;
    const qty = quantity ?? raw;
    return { partId: id, name, unit, code, qty, calculatedQty: basis ? raw : undefined, bufferPct,
      basis: quantity != null ? `Manual override: ${reason}`
        : `${basis} (${Number(measure.toFixed(3))}${cableType ? `, ${cableType}` : ""}); included ${included}; cap ${cap ?? "none"}; ${factor} per ${per}` };
  };
  return {
    accessories: rules.accessories.map(calculate).filter((row) => row.qty > 0).map((row) => ({ ...row, group: "accessories" })),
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
