import { areaOf, boundaryAreas, isNestedIn } from "../../utils/geometry.js";
import { cellularStamp, cellularStampMatches } from "../../utils/savedResults.js";
import { evaluateDasBudget } from "../../services/cellular.js";
import { getMap, getSimulation } from "../../services/simulation.js";
import { cableLengthEstimated, cableLengthM, cableRoute3D, dasCatalogue, displayCableRoute, unavailableBudget } from "./das.js";
import { cableReportGeometry, engineeringPath } from "./reportEngineering.js";
import { commercialReportLines, reportCommercialSettings, supplySpecifications } from "./reportCommercial.js";
import { dasBudgetInput, dasDesignInput } from "./designInput.js";
import { cellularPredictionCells, withRsrpView } from "./mapCells.js";
import {
  cellularBuildingStatistics,
  cellularFloorArea,
  cellularMapStatistics,
  cellularMapsComparable,
  cellularMetricLabel,
  cellularRoomStatistics,
} from "./mapStatistics.js";
import { cellularCoverageThreshold, cellularOf, mapRanges } from "./model.js";
import { buildCellularBoqModel, procurementFloorBoq } from "./reportBoq.js";
import { createExportMapCache } from "../export/mapCache.js";
import { documentMetadata, metadataProblems, reportDocumentIds, sectionOn } from "../export/reportCentre.js";
import { cableEndpoints, rfReadiness } from "./physicalPorts.js";
import { rfComponentId } from "./physicalShafts.js";
import { coveredFloorIds, runFloorMaps } from "./runFloors.js";
import { cellularRunProblems, portAwareBudget, usesPortAwareRf } from "./rfSignals.js";

export function carrierHeading(carrier) {
  const operator = carrier.operator || carrier.name;
  const technology = carrier.technology === "NR" ? "5G NR" : carrier.technology;
  return [operator, `${carrier.freqMHz} MHz`, technology, carrier.duplex, carrier.band,
    carrier.bandwidthMHz && `${carrier.bandwidthMHz} MHz BW`].filter(Boolean).join(" / ");
}

// RSRP from the current worker is an equal-spread estimate; for NR it is not SS-RSRP.
export const signalName = (carrier, result = null) => cellularMetricLabel(carrier, "rsrp", result).short;

export const CELLULAR_REPORT_METRICS = Object.freeze(["rsrp", "sinr"]);
export const CELLULAR_REPORT_DOCUMENTS = Object.freeze({
  design: "Design Report PDF",
  coverage: "Coverage PDFs",
  coverageBook: "Frequency-wise prediction PDF",
  comparison: "Coverage comparison PDF",
  boq: "BOQ Excel",
  link: "Link budget Excel",
  cableSchedule: "Cable schedule Excel",
  compliance: "Compliance Excel",
  feasibility: "Feasibility PowerPoint",
  costing: "Costing Excel",
  model3d: "3D model and offline viewer",
});

export function reportCarrierOptions(plan) {
  return cellularOf(plan).carriers.map((carrier) => {
    const run = plan.savedResults?.cellular?.runs?.[carrier.id];
    const problems = cellularRunProblems(plan, carrier.id);
    const current = Boolean(run?.jobId && cellularStampMatches(run.stamp, cellularStamp(plan, dasDesignInput(plan, carrier.id, null))));
    const ready = Boolean(run?.jobId && !problems.length && current);
    const state = problems.length ? "unavailable" : !run?.jobId ? "missing" : !current ? "stale" : "ready";
    const status = { ready: "Ready", missing: "Run prediction first", stale: "Prediction out of date", unavailable: problems[0] || "Design incomplete" }[state];
    // the floors its saved prediction has a map for
    return { carrier, run, ready, state, status, floorIds: coveredFloorIds(plan, run) };
  });
}

export function reportSettings(raw = {}) {
  return {
    company: raw.company || "", customer: raw.customer || "", designer: raw.designer || "", address: raw.address || "",
    observations: raw.observations || "", photos: Array.isArray(raw.photos) ? raw.photos : [],
    itemCodes: raw.itemCodes || "", itemDescriptions: raw.itemDescriptions || "", rates: raw.rates || "", currency: raw.currency || "",
    bufferPct: raw.bufferPct ?? 0, goalPct: raw.goalPct ?? "",
    designType: raw.designType || "", architecture: raw.architecture || "", buildingType: raw.buildingType || "",
    siteId: raw.siteId || "", siteName: raw.siteName || "", supplyFrequencyRange: raw.supplyFrequencyRange || "",
    businessPartner: raw.businessPartner || "", anchorName: raw.anchorName || "",
    compatibility: raw.compatibility || "", uncoveredReason: raw.uncoveredReason || "", commercial: raw.commercial || "",
    boqOptions: raw.boqOptions || {},
    cableLabelMode: raw.cableLabelMode === "detailed" ? "detailed" : "length",
    minEirp: raw.minEirp ?? "", maxEirp: raw.maxEirp ?? "",
  };
}

export function normalizeCellularReportSelection(selection, floors) {
  const reports = reportDocumentIds(selection.reports);
  const floorIds = [...new Set(selection.floorIds || [])];
  const knownFloors = new Set(floors.map((floor) => floor.id));
  const unknownFloors = floorIds.filter((id) => !knownFloors.has(id));
  if (unknownFloors.length) throw Error(`Selected floor is no longer in this project: ${unknownFloors.join(", ")}.`);
  const metrics = [...new Set(selection.metrics === undefined ? ["rsrp"] : selection.metrics)];
  const unsupported = metrics.filter((metric) => !CELLULAR_REPORT_METRICS.includes(metric));
  if (unsupported.length) throw Error(`Unsupported cellular report metric: ${unsupported.join(", ")}.`);
  if (reports.some((key) => ["coverage", "coverageBook", "comparison", "compliance"].includes(key)) && !metrics.length)
    throw Error("Select at least one RF metric for coverage reports.");
  return { ...selection, reports, floorIds, metrics, carrierIds: [...new Set(selection.carrierIds || [])], allowPartial: Boolean(selection.allowPartial) };
}

/** Whole building or the selected floors, with a label for every document. */
export function reportScope(floors, floorIds) {
  if (!floorIds?.length || floorIds.length === floors.length && floors.every((f) => floorIds.includes(f.id)))
    return { kind: "building", floorIds: floors.map((f) => f.id), label: "Whole building" };
  const names = floors.filter((f) => floorIds.includes(f.id)).map((f) => f.name);
  return { kind: "floors", floorIds: [...floorIds], label: `Selected floors: ${names.join(", ")}` };
}

/**
 * What each selected document can contain before an export: per document a
 * status (ready / missing / stale / unsupported / unavailable) and reasons.
 * Static checks only; a result deleted on the service is found when the
 * export pins the saved results.
 */
const COVERAGE_DOCUMENTS = ["coverage", "coverageBook", "comparison", "compliance"];
// No carrier ticked: the design report, the link budget and the 3D model take
// every carrier of the project (coverage documents still need ticked carriers).
const allCarriersByDefault = (reports) =>
  reports.includes("design") ||
  (reports.some((key) => key === "model3d" || key === "link") && !reports.some((key) => COVERAGE_DOCUMENTS.includes(key)));

/**
 * The predictions an export still needs, run before it is built: for every band
 * whose maps the selected documents use, the floors of the export with no
 * current map ([{ carrierId, carrier, floorIds }]). A band with a design
 * problem is not run (the export reports it instead).
 */
export function exportPredictionNeeds(plan, rawSelection) {
  const reports = reportDocumentIds(rawSelection.reports);
  const usesMaps = reports.some((key) => COVERAGE_DOCUMENTS.includes(key) || key === "model3d") ||
    (reports.includes("design") && sectionOn(documentMetadata(rawSelection.metadata ?? plan.reportCentre?.metadata), "designPredictionMaps"));
  if (!usesMaps) return [];
  const options = reportCarrierOptions(plan);
  const chosen = options.filter((o) => (rawSelection.carrierIds || []).includes(o.carrier.id));
  const carriers = chosen.length ? chosen : allCarriersByDefault(reports) ? options : [];
  const scope = reportScope(plan.floors || [], rawSelection.floorIds);
  // floors with an area to predict (a floor whose rooms are all excluded has no map)
  const floors = floorData(plan).filter((f) => scope.floorIds.includes(f.id) && f.areas.length && !f.areas.every((a) => a.receiverGrid === "excluded"));
  const needs = [];
  for (const option of carriers) {
    if (option.state === "unavailable") continue;
    const have = option.state === "ready" ? new Set(option.floorIds) : new Set();
    const floorIds = floors.map((f) => f.id).filter((id) => !have.has(id));
    if (floorIds.length) needs.push({ carrierId: option.carrier.id, carrier: option.carrier, floorIds });
  }
  return needs;
}

export function cellularExportReadiness(plan, rawSelection, settings = reportSettings(plan.cellularReport)) {
  const floors = plan.floors || [];
  const reports = reportDocumentIds(rawSelection.reports);
  const metrics = rawSelection.metrics === undefined ? ["rsrp"] : [...new Set(rawSelection.metrics)];
  const options = reportCarrierOptions(plan);
  const chosen = options.filter((o) => (rawSelection.carrierIds || []).includes(o.carrier.id));
  // the carriers whose predictions the 3D model shows (all when none is ticked)
  const byDefault = !chosen.length && allCarriersByDefault(reports);
  // the carriers the link budget uses (all when none is ticked)
  const linkCarriers = byDefault ? options : chosen;
  // the 3D model: the ticked carriers, else every carrier that has been run
  const modelCarriers = byDefault ? options.filter((o) => o.run?.jobId) : chosen;
  const items = [];
  const add = (document, status, reasons = [], extra = {}) => items.push({ document, label: CELLULAR_REPORT_DOCUMENTS[document] || document, status, reasons, ...extra });
  const unsupportedMetrics = metrics.filter((m) => !CELLULAR_REPORT_METRICS.includes(m));
  for (const document of reports) {
    if (document === "design" && floors.length && sectionOn(documentMetadata(rawSelection.metadata ?? plan.reportCentre?.metadata), "designPredictionMaps")) {
      const carriers = chosen.length ? chosen : options.filter((option) => option.ready);
      const reasons = carriers.filter((option) => !option.ready).map((option) => `${carrierHeading(option.carrier)}: ${option.status}. Its 2D maps will be omitted.`);
      if (!carriers.length) reasons.push("No current predictions are available for the 2D maps.");
      if (!metrics.length) reasons.push("Select a prediction metric to include 2D maps.");
      add(document, "ready", reasons);
    } else if (document === "model3d" && floors.length) {
      // the building always exports; say which predictions are not shown on it
      const left = modelCarriers.filter((o) => !o.ready).map((o) => `${carrierHeading(o.carrier)}: ${o.status}, its prediction is not shown in the 3D model.`);
      // a ticked carrier without a current prediction: the model exports only as a partial export
      add(document, chosen.length && left.length ? "partial" : "ready", modelCarriers.length ? left : ["No prediction has been run: the 3D model has no prediction heatmap."]);
    } else if (["design", "boq", "cableSchedule", "model3d"].includes(document)) {
      add(document, floors.length ? "ready" : "unavailable", floors.length ? [] : ["Add a floor first."]);
    } else if (document === "feasibility") {
      const ok = Boolean(settings.address.trim() && (settings.observations.trim() || settings.photos.length));
      add(document, ok ? "ready" : "unavailable", ok ? [] : ["Add a site address and observations or photos."]);
    } else if (document === "costing") {
      const ok = Boolean(settings.currency.trim() && settings.rates.trim());
      add(document, ok ? "ready" : "unavailable", ok ? [] : ["Add a currency and rate card."]);
    } else if (document === "link") {
      add(document, linkCarriers.length ? "ready" : "unavailable", linkCarriers.length ? [] : ["Add a radio unit and band in the BTS settings."]);
    } else {
      if (unsupportedMetrics.length) {
        add(document, "unsupported", unsupportedMetrics.map((m) => `${m} is not computed by the cellular worker.`));
        continue;
      }
      if (!metrics.length) {
        add(document, "unavailable", ["Select at least one RF metric."]);
        continue;
      }
      if (!chosen.length || (document === "comparison" && chosen.length < 2)) {
        add(document, "unavailable", [document === "comparison" ? "Select at least two carriers." : "Select a carrier."]);
        continue;
      }
      const carriers = chosen.map((o) => ({ carrierId: o.carrier.id, heading: carrierHeading(o.carrier), status: o.state, reason: o.ready ? null : o.status }));
      const bad = carriers.filter((c) => c.status !== "ready");
      const usable = carriers.length - bad.length;
      const status = !bad.length ? "ready" : usable >= (document === "comparison" ? 2 : 1) ? "partial"
        : bad.every((c) => c.status === "stale") ? "stale" : bad.every((c) => c.status === "missing") ? "missing" : "unavailable";
      add(document, status, bad.map((c) => `${c.heading}: ${c.reason}.`), { carriers });
    }
  }
  return {
    items,
    ready: items.length > 0 && items.every((i) => i.status === "ready"),
    anyAvailable: items.some((i) => i.status === "ready" || i.status === "partial"),
  };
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
    // Outdoor slabs supplement the enclosed footprint and have no enclosing wall.
    const outdoorArea = rooms.reduce((sum, room) => sum + (room.outdoorSlab ? areaOf(room) : 0), 0);
    const footprint = (bounds.length ? bounds : rooms.filter((room) => !room.outdoorSlab)).filter((room, i, all) =>
      !all.some((other, j) => j !== i && (areaOf(other) > areaOf(room) || (i > j && areaOf(other) === areaOf(room))) &&
        isNestedIn(room, other)));
    return { ...floor, rooms, areas: [...rooms, ...bounds], excluded: rooms.filter((room) => room.receiverGrid === "excluded"),
      predictionArea: cellularFloorArea(plan, floor.id),
      area: footprint.reduce((sum, room) => sum + areaOf(room), outdoorArea),
      outdoorArea,
      areaBasis: bounds.length ? "Building boundary" : "Room outlines" };
  });
}

function receiverHeightAboveFloor(pages) {
  const heights = pages.map((p) => Number(p.map.planeHeightM) - (Number(p.floor.elevation) || 0)).filter(Number.isFinite);
  if (!heights.length) return null;
  return heights.every((h) => Math.abs(h - heights[0]) < 1e-6) ? Math.round(heights[0] * 1000) / 1000 : null;
}

function buffered(item, bufferPct, codes) {
  const required = item.qty * (1 + bufferPct / 100);
  const precision = item.unit === "m" ? 100 : 1;
  const total = Math.ceil(required * precision - 1e-9) / precision;
  return { ...item, code: codes.get(item.partId) || item.code, bufferPct, buffer: required - item.qty, required, total };
}
const boqLines = (plan, floorId) => procurementFloorBoq(plan, floorId, { exact: true });

function mergeBoq(lists) {
  const out = new Map();
  for (const line of lists.flat()) {
    const key = JSON.stringify([line.group, line.partId, line.unit]);
    const prev = out.get(key);
    out.set(key, prev ? { ...prev, qty: prev.qty + line.qty, basis: [prev.basis, line.basis].filter(Boolean).join("; ") } : line);
  }
  return [...out.values()];
}

/**
 * Build the report data of one export from the frozen project snapshot.
 * Saved prediction results are pinned (every job and map loaded once, frozen)
 * before any document is written. With selection.allowPartial, carriers or
 * metrics whose saved results cannot be used are recorded in data.skipped
 * instead of stopping the export.
 */
export async function buildCellularReportData({ project, settings, selection, progress = () => {}, snapshotKey = null, snapshotCapturedAt = null, maps = null }) {
  const plan = project.plan;
  const config = cellularOf(plan);
  const floors = floorData(plan);
  selection = normalizeCellularReportSelection(selection, floors);
  const scope = reportScope(floors, selection.floorIds);
  // document control: the export's own metadata, else the project's Report Centre settings
  const meta = documentMetadata(selection.metadata ?? plan.reportCentre?.metadata, settings, project.name);
  const metaProblems = metadataProblems(meta);
  if (metaProblems.length) throw Error(metaProblems.join(" "));
  const reportFloors = floors.filter((floor) => scope.floorIds.includes(floor.id));
  const inScope = (floorId) => scope.floorIds.includes(floorId);
  const cache = maps || createExportMapCache({ getSimulation, getMap });
  const catalogue = dasCatalogue(plan);
  const nodes = new Map(plan.sources.filter((node) => node.kind === "cellular" || node.kind === "das").map((node) => [node.id, node]));
  const cables = config.cables.map((cable) => {
    const part = catalogue.cables[cable.cableId];
    const endpoints = cableEndpoints(plan, cable);
    const geometry = cableRoute3D(plan, cable);
    const estimated = cableLengthEstimated(plan, cable);
    const specified = Number.isFinite(cable.specifiedLengthM) && cable.specifiedLengthM >= 0;
    return { ...cable, fromNode: nodes.get(cable.from), toNode: nodes.get(cable.to), route: displayCableRoute(plan, cable),
      rfFrom: rfComponentId(cable.from, endpoints?.from?.port), rfTo: rfComponentId(cable.to, endpoints?.to?.port),
      fromFeederPort: endpoints?.from?.port?.channelId ? endpoints.from.port.name : undefined,
      toFeederPort: endpoints?.to?.port?.channelId ? endpoints.to.port.name : undefined,
      length: cableLengthM(plan, cable), estimated, part, geometry: cableReportGeometry(geometry.points),
      routeWarnings: geometry.issues, lengthBasis: specified ? "Specified length" : part?.fixedLengthM ? "Catalogue jumper" : estimated ? "Estimated route" : "3D route",
      label: part?.name || cable.cableId };
  });
  // a cable belongs to the floor it feeds (as in the BOQ), so floor schedules never count it twice
  const scopeCables = cables.filter((cable) => cable.fromNode && cable.toNode && inScope(cable.toNode.floorId));
  const area = floors.reduce((sum, floor) => sum + floor.area, 0);
  const scopeArea = reportFloors.reduce((sum, floor) => sum + floor.area, 0);
  const skipped = [];
  const skip = (entry) => {
    if (!selection.allowPartial) throw Error(entry.reason);
    skipped.push(entry);
  };
  const data = {
    plan, name: project.name, revision: project.updatedAt, meta, snapshotKey, snapshotCapturedAt, settings, floors, reportFloors, scope,
    selection, area, scopeArea, nodes, cables, scopeCables, designCarriers: config.carriers, sectors: config.sectors, coverage: [], budgets: [], skipped,
  };
  if (selection.reports.some((key) => key === "boq" || key === "costing")) {
    const codes = keyedReportLines(settings.itemCodes);
    const descriptions = keyedReportLines(settings.itemDescriptions || "");
    const bufferPct = Number(settings.bufferPct);
    if (!Number.isFinite(bufferPct) || bufferPct < 0 || bufferPct > 100) throw Error("Enter a BOQ buffer from 0 to 100 percent.");
    const commercial = reportCommercialSettings(settings.commercial);
    const rawByFloor = reportFloors.map((floor) => ({ floor, lines: boqLines(plan, floor.id) }));
    const supply = scope.kind === "building" ? boqLines(plan, null) : mergeBoq(rawByFloor.map((f) => f.lines));
    const enrich = (item) => ({ ...buffered(item, item.bufferPct ?? bufferPct, codes), ...supplySpecifications(catalogue, item) });
    const modelInput = { plan, floors, floorIds: scope.floorIds, bufferPct, options: selection.boqOptions,
      itemCodes: codes, itemDescriptions: descriptions };
    const physicalBoq = buildCellularBoqModel(modelInput);
    const commercialLines = commercialReportLines(commercial, { cables: scopeCables, nodes: [...nodes.values()].filter((n) => inScope(n.floorId)),
      floors: reportFloors, area: scopeArea, supply, procurement: physicalBoq.rows });
    data.boqByFloor = rawByFloor.map(({ floor, lines }) => ({ floor, lines: lines.map(enrich) }));
    data.boq = [...supply, ...commercialLines.accessories].map(enrich);
    data.boqModel = commercialLines.accessories.length
      ? buildCellularBoqModel({ ...modelInput, accessories: commercialLines.accessories })
      : physicalBoq;
    data.services = commercialLines.services.map((row) => ({ ...row, code: codes.get(row.partId) || row.code }));
    if (selection.reports.includes("costing") || selection.boqOptions?.includeCostSummary) {
      try {
        const rates = keyedReportLines(settings.rates, { rates: true });
        if (!settings.currency.trim()) throw Error("Enter a rate-card currency.");
        // unpriced items stay in the costing with a warning; the total is marked as covering priced items only
        data.missingPrices = [...new Set([...data.boq, ...data.services].map((item) => item.partId).filter((id) => !rates.has(id)))];
        data.rates = rates;
      } catch (problem) {
        skip({ document: "costing", reason: problem.message, status: "unavailable" });
      }
    }
  }

  const carrierOptions = reportCarrierOptions(plan);
  // no carrier ticked: the design report and the 3D model take every carrier
  // (the 3D model then shows each one whose saved prediction is current)
  const chosen = !selection.carrierIds.length && allCarriersByDefault(selection.reports)
    ? carrierOptions
    : carrierOptions.filter(({ carrier }) => selection.carrierIds.includes(carrier.id));
  const requiresBudget = selection.reports.includes("link") || (selection.reports.includes("cableSchedule") && chosen.length > 0);
  const designFeedCheck = selection.reports.includes("design") && chosen.length > 0;
  const viewerBudget = selection.reports.includes("model3d") && selection.viewerEngineering !== false && chosen.length > 0;
  if (requiresBudget || designFeedCheck || viewerBudget) {
    if (!chosen.length) throw Error("Select at least one carrier for the link budget.");
    const cablesById = new Map(cables.map((c) => [c.id, c]));
    const cablesByEndpoints = new Map(cables.map((c) => [`${c.from}->${c.to}`, c]));
    const incomingIds = new Set(cables.map((c) => c.to));
    const min = settings.minEirp == null || settings.minEirp === "" ? undefined : Number(settings.minEirp);
    const max = settings.maxEirp == null || settings.maxEirp === "" ? undefined : Number(settings.maxEirp);
    if ((min !== undefined && !Number.isFinite(min)) || (max !== undefined && !Number.isFinite(max)) || min > max)
      throw Error("Enter a valid report EIRP range.");
    data.eirpTarget = { min, max };
    for (const { carrier } of chosen) {
      progress(`Calculating link budget for ${carrierHeading(carrier)}`);
      let budget = { antennas: {}, errors: [], warnings: [] };
      const readiness = rfReadiness(plan);
      if (!readiness.ready) {
        // a network the RF engine cannot evaluate gives no values, not estimated ones:
        // the link budget is refused, other documents get lengths and the reasons
        if (selection.reports.includes("link")) throw Error(`Link budget unavailable: ${readiness.problems.join(" ")}`);
        budget = unavailableBudget(plan, carrier);
        if (viewerBudget) data.viewerBudgetUnavailable = true;
      } else if (usesPortAwareRf(plan)) {
        // port-aware network: evaluated per carrier; antennas without an evaluated feed get none
        budget = portAwareBudget(plan, carrier);
        if (selection.reports.includes("link") && budget.errors.length)
          throw Error(`Link budget unavailable for ${carrierHeading(carrier)}: ${budget.errors.join(" ")}`);
      } else if (cables.length || [...nodes.values()].some((node) => node.dasType === "source")) {
        try {
          budget = await evaluateDasBudget(JSON.stringify(dasBudgetInput(plan, carrier)));
        }
        catch (error) {
          if (requiresBudget) throw error;
          budget = { antennas: {}, errors: [error.message], warnings: ["RF feed could not be evaluated"] };
          if (viewerBudget) data.viewerBudgetUnavailable = true;
        }
      }
      // the budget is evaluated for the whole network; rows are limited to the report scope
      const rows = [...nodes.values()].filter((node) => node.kind === "cellular" && inScope(node.floorId) &&
        (!Array.isArray(carrier.sectorIds) || carrier.sectorIds.includes(node.sectorId || config.sectors[0]?.id))).map((node) => {
        return engineeringPath({ node, carrier, budget, catalogue, cablesById, cablesByEndpoints, nodes, sectors: config.sectors,
          incoming: incomingIds.has(node.id) });
      });
      data.budgets.push({ carrier, rows, cableLosses: budget.cables, errors: budget.errors, warnings: budget.warnings });
    }
  }
  const coverageReports = selection.reports.some((key) => COVERAGE_DOCUMENTS.includes(key));
  const designMaps = selection.reports.includes("design") && sectionOn(meta, "designPredictionMaps");
  const modelMaps = selection.reports.includes("model3d");
  const needsCompleteCarrier = coverageReports || modelMaps;
  if (designMaps) {
    data.designPredictionWarnings = chosen.filter((option) => !option.ready && (selection.carrierIds.length || option.run?.jobId))
      .map((option) => `${carrierHeading(option.carrier)}: ${option.status}.`);
    if (!selection.metrics.length) data.designPredictionWarnings.push("No prediction metric was selected.");
  }
  const predictionIssue = (entry) => {
    if (designMaps) data.designPredictionWarnings.push(entry.reason);
    if (needsCompleteCarrier) skip({ ...entry, document: "coverage" });
  };
  // the 3D model shows the selected carriers' saved maps as heatmaps when carriers are chosen
  const predictionCarriers = coverageReports ? chosen : chosen.filter((option) => option.ready);
  // never drop a prediction from the 3D model silently: say which and why
  if (modelMaps && !coverageReports)
    for (const option of chosen.filter((o) => !o.ready && (selection.carrierIds.length || o.run?.jobId))) {
      const entry = { carrierId: option.carrier.id, document: "model3d",
        reason: `${carrierHeading(option.carrier)}: ${option.status}. Its prediction is not shown in the 3D model; run the prediction again.`, status: option.state };
      // a ticked carrier must be shown (stop unless partial export is allowed); otherwise it is a note
      if (selection.carrierIds.length) skip(entry);
      else skipped.push(entry);
    }
  if (coverageReports || ((designMaps || modelMaps) && predictionCarriers.length && selection.metrics.length)) {
    if (coverageReports && (!chosen.length || (selection.reports.includes("comparison") && chosen.length < 2)))
      throw Error("Select the carriers needed for the coverage reports.");
    const goal = settings.goalPct === "" ? null : Number(settings.goalPct);
    if (goal !== null && (!Number.isFinite(goal) || goal < 0 || goal > 100)) throw Error("Enter a compliance target from 0 to 100 percent.");
    data.goal = goal;
    const thresholdFor = (metric) => cellularCoverageThreshold(config.settings, metric);

    // 1. pin: load every saved job and map once, before any document is written
    const pinned = [];
    for (const option of predictionCarriers) {
      const { carrier, run, ready, status } = option;
      if (!ready) {
        predictionIssue({ carrierId: carrier.id, reason: `${carrierHeading(carrier)}: ${status}.`, status: option.state });
        continue;
      }
      progress(`Loading ${carrierHeading(carrier)} prediction`);
      let job;
      try {
        job = await cache.job(run.jobId);
      } catch {
        job = null;
      }
      if (job?.status !== "done" || !job.result?.floors?.length) {
        predictionIssue({ carrierId: carrier.id, reason: `The saved result for ${carrierHeading(carrier)} is unavailable.`, status: "unavailable" });
        continue;
      }
      if (job.result.carrier?.id && job.result.carrier.id !== carrier.id) {
        if (needsCompleteCarrier) throw Error("The saved prediction belongs to a different carrier.");
        predictionIssue({ carrierId: carrier.id, reason: `The saved prediction for ${carrierHeading(carrier)} belongs to a different carrier.`, status: "unavailable" });
        continue;
      }
      // each floor's map: this run's, or an earlier run's of the same design
      const files = new Map(runFloorMaps(run, job.result).map((f) => [f.floorId, f]));
      const floorMaps = new Map();
      let missing = null;
      for (const floor of reportFloors.filter((item) => item.areas.length)) {
        const file = files.get(floor.id);
        if (!file && floor.areas.every((a) => a.receiverGrid === "excluded")) continue;
        if (!file) {
          missing = `${carrierHeading(carrier)} has no saved prediction map for ${floor.name}. Run a building prediction again.`;
        } else {
          try {
            floorMaps.set(floor.id, await cache.map(file.jobId, file.file));
            continue;
          } catch {
            missing = `The saved map of ${floor.name} for ${carrierHeading(carrier)} is unavailable.`;
          }
        }
        predictionIssue({ carrierId: carrier.id, reason: missing, status: "unavailable" });
        if (needsCompleteCarrier) break;
      }
      if (missing && needsCompleteCarrier) continue;
      pinned.push({ carrier, run, job, floorMaps });
    }

    // 2. statistics from the pinned maps only
    for (const { carrier, run, job, floorMaps } of pinned) {
      for (const metric of selection.metrics) {
        const threshold = thresholdFor(metric);
        const label = cellularMetricLabel(carrier, metric, job.result);
        const pages = [];
        let unavailable = null;
        for (const floor of reportFloors) {
          const map = withRsrpView(floorMaps.get(floor.id), cellularOf(plan).settings.rsrpCombining === "strongest-antenna" ? "strongest-antenna" : "sector-sum");
          if (!map) continue;
          if (!(metric === "sinr" ? map.bestSinrDb : map.bestDbm)) {
            unavailable = `${label.short} is unavailable in the saved result for ${carrierHeading(carrier)} on ${floor.name}.`;
            predictionIssue({ carrierId: carrier.id, metric, reason: unavailable, status: "unsupported" });
            if (needsCompleteCarrier) break;
            continue;
          }
          const cells = cellularPredictionCells(map, floor.predictionArea, { metric, threshold });
          const stats = cellularMapStatistics(map, floor.predictionArea, { metric, threshold });
          const rooms = cellularRoomStatistics(map, floor.rooms, floor.predictionArea, { metric, threshold });
          pages.push({ floor, map, cells, stats, rooms, grid: JSON.stringify([map.cellSizeM, map.xCentersM, map.zCentersM]) });
        }
        if (unavailable && needsCompleteCarrier) continue;
        if (!pages.some((page) => page.stats)) {
          predictionIssue({ carrierId: carrier.id, metric, reason: `No receiver samples in ${carrierHeading(carrier)} for ${label.short}.`, status: "unsupported" });
          continue;
        }
        const building = cellularBuildingStatistics(pages.map((p) => ({ map: p.map, area: p.floor.predictionArea })), { metric, threshold });
        data.coverage.push({ carrier, metric, unit: label.unit, label, run,
          model: job.result.model?.modelVersion || run.modelVersion, snapshotKey, pages, building, threshold,
          // the worker's plane is absolute (floor elevation + receiver height); reported above the floor
          receiverHeightM: receiverHeightAboveFloor(pages),
          assumptions: job.result.assumptions || [], warnings: job.result.warnings || [],
          ranges: mapRanges(plan, metric, carrier.id), flat: config.settings.mapStyle === "bands" });
      }
    }
    if (!data.coverage.length && coverageReports) {
      const reason = skipped.map((s) => s.reason).join(" ") || "No carrier has a usable saved prediction.";
      if (!selection.allowPartial) throw Error(reason);
      for (const document of selection.reports.filter((key) => ["coverage", "coverageBook", "comparison", "compliance"].includes(key)))
        skipped.push({ document, reason: "No selected carrier has a usable saved prediction.", status: "unavailable" });
    }
    if (selection.reports.includes("comparison")) {
      for (const metric of selection.metrics) {
        const group = data.coverage.filter((item) => item.metric === metric);
        if (group.length < 2) {
          skip({ document: "comparison", metric, reason: `Fewer than two carriers have usable ${metric.toUpperCase()} results to compare.`, status: "unavailable" });
          continue;
        }
        const reasons = new Set();
        for (const item of group.slice(1))
          for (const page of group[0].pages) {
            const other = item.pages.find((p) => p.floor.id === page.floor.id);
            if (!other) reasons.add(`${page.floor.name} is missing for ${carrierHeading(item.carrier)}`);
            else cellularMapsComparable(page.map, other.map, { metric }).reasons.forEach((r) => reasons.add(r));
          }
        if (reasons.size) {
          const reason = `The selected ${metric.toUpperCase()} predictions cannot be compared: ${[...reasons].join(", ")}. Rerun the carriers with matching receiver settings.`;
          if (!selection.allowPartial) throw Error(reason);
          skipped.push({ document: "comparison", metric, reason, status: "unavailable" });
          for (const item of group) item.notComparable = true;
        }
      }
    }
  }
  data.pinned = cache.stats();
  return data;
}
