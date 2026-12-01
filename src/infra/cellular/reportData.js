import { areaOf, boundaryAreas, isNestedIn } from "../../utils/geometry.js";
import { cellularStamp } from "../../utils/savedResults.js";
import { evaluateDasBudget } from "../../services/cellular.js";
import { getMap, getSimulation } from "../../services/simulation.js";
import { bandEntry, patternFileFor } from "./antennaPattern.js";
import { cableLengthEstimated, cableLengthM, cableRoute, dasCatalogue } from "./das.js";
import { dasBudgetInput, dasDesignInput } from "./designInput.js";
import { cellStats, cellularCells } from "./mapCells.js";
import { cellularCoverageThreshold, cellularOf, mapRanges, predictionProblems } from "./model.js";
import { dasFloorBoq } from "./optimizer.js";

export function carrierHeading(carrier) {
  const operator = carrier.operator || carrier.name;
  const technology = carrier.technology === "NR" ? "5G NR" : carrier.technology;
  return [operator, `${carrier.freqMHz} MHz`, technology, carrier.duplex, carrier.band,
    carrier.bandwidthMHz && `${carrier.bandwidthMHz} MHz BW`].filter(Boolean).join(" / ");
}

export const signalName = (carrier) => carrier.technology === "NR" ? "SS-RSRP" : "RSRP";

export function reportCarrierOptions(plan) {
  return cellularOf(plan).carriers.map((carrier) => {
    const run = plan.savedResults?.cellular?.runs?.[carrier.id];
    const ready = Boolean(run?.jobId && !predictionProblems(plan, carrier.id).length &&
      run.stamp === cellularStamp(plan, dasDesignInput(plan, carrier.id, null)));
    return { carrier, run, ready, status: ready ? "Ready" : run?.jobId ? "Prediction out of date" : "Run prediction first" };
  });
}

export function reportSettings(raw = {}) {
  return {
    company: raw.company || "", designer: raw.designer || "", address: raw.address || "",
    observations: raw.observations || "", photos: Array.isArray(raw.photos) ? raw.photos : [],
    itemCodes: raw.itemCodes || "", rates: raw.rates || "", currency: raw.currency || "",
    bufferPct: raw.bufferPct ?? 0, goalPct: raw.goalPct ?? "",
  };
}

export function normalizeCellularReportSelection(selection, floors) {
  const floorIds = [...new Set(selection.floorIds || [])];
  const knownFloors = new Set(floors.map((floor) => floor.id));
  const unknownFloors = floorIds.filter((id) => !knownFloors.has(id));
  if (unknownFloors.length) throw Error(`Selected floor is no longer in this project: ${unknownFloors.join(", ")}.`);
  const metrics = [...new Set(selection.metrics === undefined ? ["rsrp"] : selection.metrics)];
  const unsupported = metrics.filter((metric) => !["rsrp", "sinr"].includes(metric));
  if (unsupported.length) throw Error(`Unsupported cellular report metric: ${unsupported.join(", ")}.`);
  if (selection.reports.some((key) => ["coverage", "comparison", "compliance"].includes(key)) && !metrics.length)
    throw Error("Select at least one RF metric for coverage reports.");
  return { ...selection, floorIds, metrics };
}

export function keyedReportLines(text, { rates = false } = {}) {
  const entries = new Map();
  for (const line of text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)) {
    const comma = line.indexOf(",");
    const key = line.slice(0, comma).trim();
    const value = line.slice(comma + 1).trim();
    if (comma < 1 || !value || entries.has(key) || (rates && !(Number.isFinite(Number(value)) && Number(value) >= 0)))
      throw Error(`Invalid ${rates ? "rate card" : "item code"} entry: ${line}`);
    entries.set(key, rates ? Number(value) : value);
  }
  return entries;
}

function floorData(plan) {
  return [...plan.floors].sort((a, b) => (+b.elevation || 0) - (+a.elevation || 0)).map((floor) => {
    const rooms = plan.rooms.filter((room) => room.floorId === floor.id);
    const bounds = boundaryAreas(plan, floor.id);
    const footprint = (bounds.length ? bounds : rooms).filter((room, i, all) =>
      !all.some((other, j) => j !== i && (areaOf(other) > areaOf(room) || (i > j && areaOf(other) === areaOf(room))) &&
        isNestedIn(room, other)));
    return { ...floor, areas: [...rooms, ...bounds], excluded: rooms.filter((room) => room.receiverGrid === "excluded"),
      area: footprint.reduce((sum, room) => sum + areaOf(room), 0),
      areaBasis: bounds.length ? "Building boundary" : "Room outlines" };
  });
}

const endsOf = (nodes, id) => String(id).split("->").map((key) => nodes.get(key)?.name || key).join(" to ");

export async function buildCellularReportData({ project, settings, selection, progress = () => {}, snapshotKey = null, snapshotCapturedAt = null }) {
  const plan = project.plan;
  const config = cellularOf(plan);
  const floors = floorData(plan);
  selection = normalizeCellularReportSelection(selection, floors);
  const reportFloors = selection.floorIds.length ? floors.filter((floor) => selection.floorIds.includes(floor.id)) : floors;
  const catalogue = dasCatalogue(plan);
  const nodes = new Map(plan.sources.filter((node) => node.kind === "cellular" || node.kind === "das").map((node) => [node.id, node]));
  const cables = config.cables.map((cable) => ({
    ...cable, fromNode: nodes.get(cable.from), toNode: nodes.get(cable.to), route: cableRoute(plan, cable),
    length: cableLengthM(plan, cable), estimated: cableLengthEstimated(plan, cable),
    label: catalogue.cables[cable.cableId]?.name || cable.cableId,
  }));
  const area = floors.reduce((sum, floor) => sum + floor.area, 0);
  const data = {
    plan, name: project.name, revision: project.updatedAt, snapshotKey, snapshotCapturedAt, settings, floors, reportFloors, selection, area, nodes, cables,
    designCarriers: config.carriers, coverage: [], budgets: [],
  };
  if (selection.reports.some((key) => key === "boq" || key === "costing")) {
    const codes = keyedReportLines(settings.itemCodes);
    const bufferPct = Number(settings.bufferPct);
    if (!Number.isFinite(bufferPct) || bufferPct < 0 || bufferPct > 100) throw Error("Enter a BOQ buffer from 0 to 100 percent.");
    data.boq = dasFloorBoq(plan).filter((item) => item.group !== "risers" || item.partId !== "riser").map((item) => {
      const total = item.unit === "m" ? Math.ceil(item.qty * (1 + bufferPct / 100) * 100 - 1e-7) / 100
        : Math.ceil(item.qty * (1 + bufferPct / 100) - 1e-9);
      return { ...item, code: codes.get(item.partId), buffer: Math.round((total - item.qty) * 100) / 100, total };
    });
    data.services = [
      { partId: "site-survey", name: "Site survey", unit: "site", total: 1 },
      { partId: "cable-laying", name: "Cable laying", unit: "m", total: cables.filter((cable) =>
        cable.fromNode && cable.toNode && !catalogue.cables[cable.cableId]?.fixedLengthM).reduce((sum, cable) => sum + cable.length, 0) },
      { partId: "walk-test", name: "Walk test", unit: "site", total: 1 },
      { partId: "design-area", name: "Design", unit: "m²", total: area },
    ].filter((row) => row.total > 0);
    if (selection.reports.includes("costing")) {
      const rates = keyedReportLines(settings.rates, { rates: true });
      if (!settings.currency.trim()) throw Error("Enter a rate-card currency.");
      const missing = [...new Set([...data.boq, ...data.services].map((item) => item.partId).filter((id) => !rates.has(id)))];
      if (missing.length) throw Error(`Add rates for: ${missing.join(", ")}. Use 0 for items included at no charge.`);
      data.rates = rates;
    }
  }

  const chosen = reportCarrierOptions(plan).filter(({ carrier }) => selection.carrierIds.includes(carrier.id));
  if (selection.reports.includes("link")) {
    if (!chosen.length) throw Error("Select at least one carrier for the link budget.");
    for (const { carrier } of chosen) {
      progress(`Calculating link budget for ${carrierHeading(carrier)}`);
      const budget = cables.length || [...nodes.values()].some((node) => node.dasType === "source")
        ? await evaluateDasBudget(JSON.stringify(dasBudgetInput(plan, carrier)))
        : { antennas: {}, errors: [], warnings: [] };
      const rows = [...nodes.values()].filter((node) => node.kind === "cellular" &&
        (!Array.isArray(carrier.sectorIds) || carrier.sectorIds.includes(node.sectorId || config.sectors[0]?.id))).map((node) => {
        const feed = budget.antennas[node.id];
        const model = catalogue.antennas[node.antennaModelId];
        const gain = patternFileFor(model, carrier.freqMHz)?.gainDbi ?? bandEntry(model, carrier.freqMHz)?.gainDbi ?? model?.gainDbi;
        const power = feed?.powerDbm ?? (!cables.some((cable) => cable.to === node.id) ? node.inputPowerDbm : undefined);
        return { node, gain, power, eirp: Number.isFinite(power) && Number.isFinite(gain) ? power + gain : undefined,
          source: nodes.get(feed?.sourceId)?.name, loss: feed?.pathLossDb,
          steps: (feed?.steps || []).map((step) => ({ ...step, label: endsOf(nodes, step.id) })) };
      });
      data.budgets.push({ carrier, rows, errors: budget.errors, warnings: budget.warnings });
    }
  }
  if (selection.reports.some((key) => ["coverage", "comparison", "compliance"].includes(key))) {
    if (!chosen.length || (selection.reports.includes("comparison") && chosen.length < 2))
      throw Error("Select the carriers needed for the coverage reports.");
    const goal = settings.goalPct === "" ? null : Number(settings.goalPct);
    if (goal !== null && (!Number.isFinite(goal) || goal < 0 || goal > 100)) throw Error("Enter a compliance target from 0 to 100 percent.");
    data.goal = goal;
    const thresholdFor = (metric) => cellularCoverageThreshold(config.settings, metric);
    for (const { carrier, run, ready, status } of chosen) {
      if (!ready) throw Error(`${carrierHeading(carrier)}: ${status}.`);
      progress(`Loading ${carrierHeading(carrier)} coverage`);
      const job = await getSimulation(run.jobId);
      if (job.status !== "done" || !job.result?.floors?.length) throw Error(`The saved result for ${carrierHeading(carrier)} is unavailable.`);
      if (job.result.carrier?.id && job.result.carrier.id !== carrier.id) throw Error("The saved prediction belongs to a different carrier.");
      const maps = new Map(job.result.floors.map((floor) => [floor.floorId, floor.file]));
      for (const metric of selection.metrics) {
        const threshold = thresholdFor(metric);
        const pages = [];
        for (const floor of reportFloors.filter((item) => item.areas.length)) {
          const file = maps.get(floor.id)?.split("/").pop();
          if (!file && floor.areas.every((area) => area.receiverGrid === "excluded")) continue;
          if (!file) throw Error(`${carrierHeading(carrier)} has no saved prediction map for ${floor.name}. Run a building prediction again.`);
          const map = await getMap(run.jobId, file);
          const metricGrid = metric === "sinr" ? map.bestSinrDb : map.bestDbm;
          if (!metricGrid) throw Error(`${metric.toUpperCase()} is unavailable in the saved result for ${carrierHeading(carrier)} on ${floor.name}.`);
          const cells = cellularCells(map, floor.areas, floor.excluded, { metric, threshold });
          const stats = cellStats(cells, metric);
          pages.push({ floor, cells, stats, grid: JSON.stringify([map.cellSizeM, map.xCentersM, map.zCentersM]) });
        }
        if (!pages.some((page) => page.stats)) throw Error(`No receiver samples in ${carrierHeading(carrier)} for ${metric.toUpperCase()}.`);
        data.coverage.push({ carrier, metric, unit: metric === "sinr" ? "dB" : "dBm", run,
          model: job.result.model?.modelVersion || run.modelVersion, snapshotKey, pages, threshold,
          assumptions: job.result.assumptions || [], warnings: job.result.warnings || [],
          ranges: mapRanges(plan, metric, carrier.id), flat: config.settings.mapStyle === "bands" });
      }
    }
    if (selection.reports.includes("comparison")) {
      for (const metric of selection.metrics) {
        const group = data.coverage.filter((item) => item.metric === metric);
        const grid = (item) => JSON.stringify(item.pages.map(({ floor, grid }) => [floor.id, grid]));
        if (group.some((item) => grid(item) !== grid(group[0])))
          throw Error(`The selected ${metric.toUpperCase()} predictions use different floor grids. Rerun the carriers with matching receiver settings.`);
      }
    }
  }
  return data;
}
