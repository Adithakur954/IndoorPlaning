import { Boq } from "../core/boq.js";
import { bandEntry, patternFileFor } from "./antennaPattern.js";
import { cableLengthEstimated, cableLengthM, cableRoute3D, dasCatalogue, dasPowers, outputPorts } from "./das.js";
import { dbmToMw } from "./engine/rf.js";
import { cellularAntennas, cellularOf } from "./model.js";
import { confirmedFloorRoutes } from "./optimizerRoutes.js";
import { DAS_TERMINATION } from "./optimizerTopology.js";
import { allowedDasPart, dasPassivePool } from "./optimizerParts.js";

const EPS = 1e-6;
const MAX_PASSES = 4;
const SUPPORTED_PART = { splitter: "splitters", coupler: "couplers" };
const LOCAL_BAND_LIMIT_DB = 1;

const hasSourcePower = (source, carrier) =>
  Number.isFinite(source?.powerDbm?.[carrier.id] ?? source?.defaultPowerDbm);

const gainFor = (model, frequency) =>
  patternFileFor(model, frequency)?.gainDbi ?? bandEntry(model, frequency)?.gainDbi ?? model?.gainDbi;

const sendsCarrier = (antenna, carrier, fallbackSector) =>
  !Array.isArray(carrier.sectorIds) || carrier.sectorIds.includes(antenna.sectorId || fallbackSector);

function moreUseful(next, best) {
  for (let i = 0; i < next.length; i++)
    if (Math.abs(next[i] - best[i]) > EPS) return next[i] < best[i];
  return false;
}

export function dasFloorPowerComparison(manual, optimized, floorId, carrierId) {
  const carrier = cellularOf(manual).carriers.find((entry) => entry.id === carrierId);
  const sector = cellularOf(manual).sectors[0].id;
  const before = dasPowers(manual, carrier).antennas;
  const after = dasPowers(optimized, carrier).antennas;
  const catalogue = dasCatalogue(optimized);
  return cellularAntennas(optimized, floorId).filter((antenna) => sendsCarrier(antenna, carrier, sector)).map((antenna) => {
    const gainDbi = gainFor(catalogue.antennas[antenna.antennaModelId], carrier.freqMHz);
    const manualDbm = before[antenna.id]?.powerDbm;
    const optimizedDbm = after[antenna.id]?.powerDbm;
    return {
      id: antenna.id, name: antenna.name, gainDbi, manualDbm, optimizedDbm,
      manualEirpDbm: manualDbm + gainDbi, optimizedEirpDbm: optimizedDbm + gainDbi,
    };
  });
}

export function dasFloorChanges(manual, optimized, floorId) {
  const oldSources = new Map(manual.sources.map((item) => [item.id, item]));
  const newSources = new Map(optimized.sources.map((item) => [item.id, item]));
  const oldCables = new Map(cellularOf(manual).cables.map((edge) => [edge.id, edge]));
  const changes = [];
  for (const item of newSources.values()) {
    if (item.floorId !== floorId) continue;
    const old = oldSources.get(item.id);
    if (old?.partId !== item.partId)
      changes.push({ id: item.id, item: item.name, manual: old?.partId, optimized: item.partId });
    else if (item.kind === "cellular" && (!old || old.x !== item.x || old.z !== item.z)) {
      const at = (antenna) => antenna && `(${antenna.x.toFixed(2)}, ${antenna.z.toFixed(2)}) m`;
      changes.push({ id: item.id, item: item.name, manual: at(old), optimized: at(item) });
    }
  }
  for (const edge of cellularOf(optimized).cables) {
    if (newSources.get(edge.to)?.floorId !== floorId) continue;
    const old = oldCables.get(edge.id);
    if (old === edge) continue;
    const describe = (design, cable) => cable &&
      `${cable.cableId}, ${cableLengthM(design, cable).toFixed(2)} m${cable.port ? `, ${cable.port}` : ""}`;
    const item = `${newSources.get(edge.from)?.name ?? edge.from} → ${newSources.get(edge.to)?.name ?? edge.to}`;
    changes.push({ id: edge.id, item, manual: describe(manual, old), optimized: describe(optimized, edge) });
  }
  return changes;
}

export function dasFloorEngineering(plan, floorId, carrierId) {
  const config = cellularOf(plan);
  const carrier = config.carriers.find((entry) => entry.id === carrierId);
  const items = new Map(plan.sources.map((item) => [item.id, item]));
  const budget = dasPowers(plan, carrier);
  const cableRuns = config.cables.filter((edge) => items.get(edge.to)?.floorId === floorId).map((edge) => ({
    id: edge.id, from: items.get(edge.from)?.name, to: items.get(edge.to)?.name, port: edge.port,
    cableId: edge.cableId, metres: cableLengthM(plan, edge), estimated: cableLengthEstimated(plan, edge),
    points: cableRoute3D(plan, edge).points,
  }));
  const linkBudgets = cellularAntennas(plan, floorId).filter((antenna) => budget.antennas[antenna.id]).map((antenna) => {
    const { sourceId, steps, pathLossDb, powerDbm } = budget.antennas[antenna.id];
    const stepName = ({ id }) => items.get(id)?.name ??
      id.split("->").map((endpoint) => items.get(endpoint)?.name ?? endpoint).join(" → ");
    return { id: antenna.id, antenna: antenna.name, source: items.get(sourceId)?.name, pathLossDb, powerDbm,
      steps: steps.map((step) => ({ ...step, name: stepName(step) })) };
  });
  return { cableRuns, linkBudgets };
}

export function dasFloorBoq(plan, floorId, options) {
  const catalogue = dasCatalogue(plan);
  const boq = new Boq();
  const items = new Map(plan.sources.map((item) => [item.id, item]));
  for (const item of items.values()) {
    if ((floorId != null && item.floorId !== floorId) || !["cellular", "das"].includes(item.kind)) continue;
    const group = item.kind === "cellular" ? "antennas" : SUPPORTED_PART[item.dasType] ??
      { combiner: "inline", riser: "risers", source: "sources" }[item.dasType];
    if (!group || item.logicalRiser) continue;
    const partId = item.antennaModelId ?? item.partId ?? item.id;
    const part = catalogue[group]?.[partId];
    boq.add({ group, partId, name: part?.name ?? item.name, qty: 1, basis: item.name, source: part?.source });
    if (item.terminateUnusedOutputs) {
      for (const port of outputPorts(plan, item).filter((entry) => !entry.cableId))
        boq.add({ group: "terminations", partId: DAS_TERMINATION.id, name: DAS_TERMINATION.name,
          qty: 1, basis: `${item.name} ${port.label}`, source: DAS_TERMINATION.source });
    }
  }
  // Assign an inter-floor feeder to the floor it feeds, so it is counted once.
  for (const cable of cellularOf(plan).cables) {
    const from = items.get(cable.from);
    const to = items.get(cable.to);
    if (!from || !to || (floorId != null && to.floorId !== floorId)) continue;
    const part = catalogue.cables[cable.cableId];
    const length = cableLengthM(plan, cable);
    const basis = `${from.name} → ${to.name} (${length.toFixed(2)} m)`;
    const fixed = Boolean(part?.fixedLengthM);
    if (fixed) boq.add({ group: "jumpers", partId: cable.cableId, name: part.name, qty: 1, basis, source: part.source });
    else boq.add({ group: "cables", partId: cable.cableId, name: part?.name ?? cable.cableId, unit: "m", qty: length, basis, source: part?.source });
    const connectors = Number(cable.connectors ?? 2);
    if (catalogue.connector && Number.isInteger(connectors) && connectors > 0)
      boq.add({ group: "connectors", partId: catalogue.connector.id, name: catalogue.connector.name, qty: connectors, basis, source: catalogue.connector.source });
  }
  return boq.toLines(options);
}

// A bounded search around the engineered floor network. Existing feed and shaft
// assignments are kept. Each proposed change is checked with the same building
// link budget used in manual mode, including the antennas on other floors.
export function optimizeDasFloor(plan, { floorId, carrierId, target, reuseManualRoutes = false }) {
  const cellular = cellularOf(plan);
  const policy = cellular.optimizationParts;
  const carrier = cellular.carriers.find((entry) => entry.id === carrierId);
  if (!carrier || !plan.floors.some((floor) => floor.id === floorId)) throw Error("Select a floor and carrier.");
  if (target && !(Number.isFinite(target.min) && Number.isFinite(target.max) && target.min <= target.max))
    throw Error("Enter a valid minimum and maximum EIRP.");
  const floorAntennas = cellularAntennas(plan, floorId);
  if (!floorAntennas.length) throw Error("Place candidate antennas and connect the floor to the BTS before optimizing.");
  const allAntennas = cellularAntennas(plan);
  const catalogue = dasCatalogue(plan);
  const items = new Map(plan.sources.map((item) => [item.id, item]));
  const activeCarriers = cellular.carriers.filter((band) => band.id === carrierId ||
    plan.sources.some((item) => item.dasType === "source" && hasSourcePower(item, band)));
  const fallbackSector = cellular.sectors[0].id;
  const sends = (antenna, band) => sendsCarrier(antenna, band, fallbackSector);
  const bands = activeCarriers.map((band) => ({
    band,
    baseline: dasPowers(plan, band),
    antennas: allAntennas.filter((antenna) => sends(antenna, band)),
  }));
  const primary = bands.find(({ band }) => band.id === carrierId);
  const floorSending = primary.antennas.filter((antenna) => antenna.floorId === floorId);
  if (!floorSending.length) throw Error("No antennas on this floor send the selected carrier.");
  for (const { band, baseline, antennas } of bands) {
    if (baseline.errors.length) throw Error(`${band.freqMHz} MHz: ${baseline.errors.join(" ")}`);
    for (const antenna of antennas.filter((item) => item.floorId === floorId)) {
      const feed = baseline.antennas[antenna.id];
      if (!hasSourcePower(items.get(feed?.sourceId), band))
        throw Error(`${antenna.name}: enter an explicit BTS power for its feed at ${band.freqMHz} MHz.`);
      if (!Number.isFinite(gainFor(catalogue.antennas[antenna.antennaModelId], band.freqMHz)))
        throw Error(`${antenna.name}: the antenna gain is missing at ${band.freqMHz} MHz.`);
    }
  }
  const gains = new Map(floorSending.map((antenna) => [antenna.id, gainFor(catalogue.antennas[antenna.antennaModelId], carrier.freqMHz)]));
  const floorCables = cellular.cables.filter((cable) =>
    items.get(cable.from)?.floorId === floorId && items.get(cable.to)?.floorId === floorId);
  const floorCableIds = new Set(floorCables.map((cable) => cable.id));
  const floorLength = (design) => cellularOf(design).cables.reduce((sum, cable) =>
    sum + (floorCableIds.has(cable.id) ? cableLengthM(design, cable) : 0), 0);
  const rangePenalty = (eirp) => target ? Math.max(0, target.min - eirp, eirp - target.max) ** 2 : 0;
  const addInputPowers = (total, powers) => {
    for (const [id, dbm] of Object.entries(powers.nodeInputDbm))
      total.set(id, (total.get(id) ?? 0) + dbmToMw(dbm));
    return total;
  };
  const baselineMw = bands.reduce((sum, { baseline }) => addInputPowers(sum, baseline), new Map());
  function evaluate(design) {
    let penalty = 0, deviation = 0;
    const aggregateMw = new Map();
    for (const { band, baseline, antennas } of bands) {
      const powers = dasPowers(design, band);
      if (powers.errors.length || powers.warnings.some((warning) =>
        !baseline.warnings.includes(warning) && !powers.routeWarnings.includes(warning))) return null;
      addInputPowers(aggregateMw, powers);
      for (const antenna of antennas) {
        const before = baseline.antennas[antenna.id], after = powers.antennas[antenna.id];
        if (!before && !after) continue;
        if (!before || !after || before.sourceId !== after.sourceId || !Number.isFinite(after.powerDbm)) return null;
        const delta = Math.abs(after.powerDbm - before.powerDbm);
        if (antenna.floorId !== floorId && delta > EPS) return null;
        if (antenna.floorId === floorId &&
          (!target || band.id !== carrierId) && delta > LOCAL_BAND_LIMIT_DB + EPS) return null;
        if (band.id === carrierId && gains.has(antenna.id)) {
          penalty += rangePenalty(after.powerDbm + gains.get(antenna.id));
          deviation += delta;
        }
      }
    }
    for (const node of design.sources) {
      const group = SUPPORTED_PART[node.dasType] ?? { combiner: "inline", riser: "risers" }[node.dasType];
      const ratingW = catalogue[group]?.[node.partId]?.maxPowerW;
      if (!Number.isFinite(ratingW)) continue;
      const after = aggregateMw.get(node.id) ?? 0;
      const before = baselineMw.get(node.id) ?? 0;
      if (after > ratingW * 1000 + EPS && (after > before + EPS || node.partId !== items.get(node.id)?.partId)) return null;
    }
    return { score: [penalty, floorLength(design), deviation] };
  }

  const routes = confirmedFloorRoutes(plan, floorId);
  const mutableCables = new Set();
  const confirmedRoutes = new Map();
  const options = [];
  for (const cable of floorCables) {
    if (cable.locked || cable.continuousFeederId) continue;
    const points = routes.route(items.get(cable.from), items.get(cable.to));
    if (points) confirmedRoutes.set(cable.id, points);
    if (!points && !reuseManualRoutes) continue;
    mutableCables.add(cable.id);
    const existing = catalogue.cables[cable.cableId];
    const replacements = Object.values(catalogue.cables).filter((part) => !part.fixedLengthM && !existing?.fixedLengthM &&
      allowedDasPart(policy, "cables", part.id));
    const variant = (current, patch) => (design) => ({
      ...design,
      cellular: { ...design.cellular, cables: cellularOf(design).cables.map((edge) => edge.id === current.id ? { ...edge, ...patch } : edge) },
    });
    options.push((design) => {
      const current = cellularOf(design).cables.find((edge) => edge.id === cable.id);
      const choices = replacements.filter((part) => part.id !== current.cableId).map((part) => variant(current, { cableId: part.id }));
      if (points && current.optimizedRoute !== "confirmed") {
        for (const part of [existing, ...replacements.filter((part) => part.id !== existing?.id)]
          .filter((part) => part && allowedDasPart(policy, "cables", part.id)))
          choices.push(variant(current, { cableId: part.id, points, specifiedLengthM: undefined, optimizedRoute: "confirmed" }));
      }
      return choices;
    });
  }
  for (const node of plan.sources.filter((item) => item.floorId === floorId && !item.locked && SUPPORTED_PART[item.dasType])) {
    const outgoing = cellular.cables.filter((edge) => edge.from === node.id);
    if (!outgoing.length || outgoing.some((edge) => !mutableCables.has(edge.id))) continue;
    const replacements = dasPassivePool(catalogue, activeCarriers, policy)
      .filter(({ part }) => outgoing.length <= (part.ways ?? 2))
      .map(({ part, type }) => ({ dasType: type, partId: part.id }));
    options.push((design) => {
      const current = design.sources.find((item) => item.id === node.id);
      const currentEdges = cellularOf(design).cables.filter((edge) => edge.from === node.id);
      return replacements.flatMap((change) => {
        const portChoices = change.dasType === "coupler" ? [["through", "tap"], ["tap", "through"]] :
          [currentEdges.map((_, i) => `out${i + 1}`)];
        return portChoices.filter((ports) => current.partId !== change.partId ||
          (change.dasType === "coupler" && currentEdges.some((edge, i) => (edge.port ?? "through") !== ports[i])))
          .map((ports) => (candidate) => ({
            ...candidate,
            sources: candidate.sources.map((item) => item.id === node.id ? { ...item, ...change } : item),
            cellular: { ...candidate.cellular, cables: cellularOf(candidate).cables.map((edge) => {
              const i = currentEdges.findIndex((out) => out.id === edge.id);
              return i < 0 ? edge : { ...edge, port: ports[i] };
            }) },
          }));
      });
    });
  }

  let optimized = plan;
  let best = evaluate(plan);
  if (!best) throw Error("The existing network could not be evaluated.");
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const start = optimized;
    for (const alternatives of options) {
      const current = optimized;
      for (const change of alternatives(current)) {
        const proposal = change(current);
        const checked = evaluate(proposal);
        if (checked && moreUseful(checked.score, best.score)) {
          optimized = proposal;
          best = checked;
        }
      }
    }
    if (optimized === start) break;
  }
  const comparison = dasFloorPowerComparison(plan, optimized, floorId, carrierId);
  const notes = [];
  if (!routes.count) notes.push("This floor has no confirmed cable pathways.");
  if (floorCables.some((cable) => !confirmedRoutes.has(cable.id) && !cable.locked))
    notes.push(reuseManualRoutes ? "The preview uses drawn routes and recorded lengths where a confirmed route is unavailable." :
      "Existing routes without confirmed alternatives were held fixed.");
  if (target && comparison.some((row) => rangePenalty(row.optimizedEirpDbm) > EPS))
    notes.push("Some antennas remain outside the requested EIRP range in this search.");
  if (optimized !== plan)
    notes.push("Verify cable fit, equipment availability and spare-port terminations before installation.");
  if (optimized === plan) notes.push("The search found no improvement within these settings.");
  const optimizedCables = cellularOf(optimized).cables;
  return {
    plan: optimized, comparison, notes, target,
    manual: { lengthM: floorLength(plan), boq: dasFloorBoq(plan, floorId) },
    optimized: { lengthM: floorLength(optimized), boq: dasFloorBoq(optimized, floorId) },
    routeChanges: floorCables.filter((cable) => optimizedCables.find((edge) => edge.id === cable.id)?.points !== cable.points).length,
    cableChanges: floorCables.filter((cable) => optimizedCables.find((edge) => edge.id === cable.id)?.cableId !== cable.cableId).length,
    partChanges: optimized.sources.filter((node) => node.floorId === floorId && node.partId !== items.get(node.id)?.partId).length,
    portChanges: floorCables.filter((cable) => optimizedCables.find((edge) => edge.id === cable.id)?.port !== cable.port).length,
  };
}
