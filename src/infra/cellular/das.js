// The passive DAS network of a cellular project, as drawn in the editor:
//   parts  = plan sources of kind "das" (dasType "source" | "splitter" | "coupler" | "combiner" | "riser")
//   "source" is the BTS / repeater (it only feeds cables); "riser" is the shaft: it takes a
//   cable from the BTS or any part and carries the feeder on to another floor.
//   cables = plan.cellular.cables: [{ id, from, fromUnitId?, port?, to, toPort?, cableId, extraM, connectors }]
//   (endpoints, ports and validation: physicalPorts.js)
// and the cellular antennas (kind "cellular") at the ends. Each source (BTS or
// repeater, one output power per band) feeds a tree; every connected antenna
// gets its port power from engine/linkBudget.js instead of a typed value.

import { computeDownlink, edgeLossDb } from "./engine/linkBudget.js";
import { nextEquipmentName } from "./equipmentNames.js";
import { cellularOf } from "./model.js";
import { dasCatalogue } from "./dasCatalogue.js";
import {
  buildConnection,
  cableEndpoints,
  componentPorts,
  connectorOf,
  endpointLabel,
  portIndex,
  rfReadiness,
  usesRadioUnitPorts,
} from "./physicalPorts.js";
import { portAwareBudget, usesPortAwareRf } from "./rfSignals.js";
import { cellularShaftGroups } from "../core/shaftIdentity.js";

export { dasCatalogue, connectorOf };

export const DAS_TYPES = {
  source: { label: "Source (BTS / repeater)", short: "S", engine: "bts" },
  splitter: { label: "Splitter", short: "SP", engine: "splitter" },
  coupler: { label: "Coupler", short: "C", engine: "coupler" },
  combiner: { label: "Combiner", short: "CB", engine: "inline" },
  riser: { label: "Shaft (riser)", short: "R", engine: "riser" },
};
/** The type name shown for a DAS part: an inline part placed as an attenuator says so. */
export const dasTypeLabel = (part) => (part?.role === "attenuator" ? "Attenuator" : DAS_TYPES[part?.dasType]?.label);
export const DEFAULT_SOURCE_POWER_DBM = 43;
// horizontal runs: the 1/2" superflex feeder of the supplied design; the riser
// (shaft, between floors): 7/8" low-loss feeder, as usual for long vertical runs
export const DEFAULT_CABLE_ID = "1/2";
export const RISER_CABLE_ID = "7/8";
// Display/calculation fallback for legacy equipment without a recorded mount
// height. Routes that need this value are explicitly marked estimated.
export const DEFAULT_ROUTE_HEIGHT_M = 2.7;

export const dasParts = (plan, floorId) =>
  (plan?.sources || []).filter((s) => s.kind === "das" && (!floorId || s.floorId === floorId));


// Approved models drive placement and part selectors. Keep the assigned model
// visible when inspecting a legacy part outside the approved list.
export function dasEquipmentOptions(plan, type, assignedId) {
  const group = { splitter: "splitters", coupler: "couplers", combiner: "inline", riser: "risers" }[type];
  if (!group) return [];
  const parts = dasCatalogue(plan)[group] || {};
  const { catalogue, optimizationParts } = cellularOf(plan);
  const approvedIds = group === "inline" ? Object.keys(catalogue.inline) : optimizationParts?.[group];
  const approved = optimizationParts?.mode === "approved" ? (approvedIds || []).filter((id) => parts[id]) : [];
  const ids = approved.length ? approved : Object.keys(parts);
  return [...new Set([...ids, ...(parts[assignedId] ? [assignedId] : [])])].map((id) => parts[id]);
}

export function dasPlacementModel(plan, type, selectedId) {
  const options = dasEquipmentOptions(plan, type);
  const fallback = { splitter: "s2", coupler: "c10", combiner: "cm21", riser: "riser" }[type];
  return options.find((item) => item.id === (selectedId || fallback))?.id || options[0]?.id;
}

// A new part placed on the plan.
// partId: the type chosen in the tool bar (2/3/4-way, coupler dB, combiner), else the usual one
export function newDasPart(plan, dasType, floorId, { x, z }, id, { partId } = {}) {
  const model = dasPlacementModel(plan, dasType, partId);
  return {
    id,
    floorId,
    kind: "das",
    dasType,
    name: nextEquipmentName(plan, { kind: "das", dasType }),
    x,
    z,
    heightM: 3,
    ...(model && { partId: model }),
    ...(dasType === "source" ? { powerDbm: {} } : {}),
  };
}

const elevationOf = (plan, floorId) => Number(plan.floors.find((f) => f.id === floorId)?.elevation) || 0;

// A part by id without scanning every source per cable (large networks): the
// position map is cached per sources array and every hit is verified, so a
// stale map (an array edited in place) falls back to the plain search.
const sourcePositions = new WeakMap();
export function sourceById(plan, id) {
  const sources = plan?.sources || [];
  let at = sourcePositions.get(sources);
  if (!at) {
    at = new Map();
    sources.forEach((s, i) => s && !at.has(s.id) && at.set(s.id, i));
    sourcePositions.set(sources, at);
  }
  const hit = sources[at.get(id)];
  return hit && hit.id === id ? hit : sources.find((s) => s.id === id);
}

// The route of a cable: its start, the bends clicked while drawing it
// (points: [{ floorId, x, z }]) and its end.
export function cableRoute(plan, cable) {
  const at = (id) => sourceById(plan, id);
  const a = at(cable.from);
  const b = at(cable.to);
  if (!a || !b) return [];
  const node = (s) => ({ floorId: s.floorId, x: +s.x, z: +s.z });
  return [node(a), ...(cable.points || []).map((p) => ({ floorId: p.floorId ?? a.floorId, x: +p.x, z: +p.z })), node(b)];
}

// Resolve a cross-floor cable through one declared shaft. Older projects may
// have only endpoint coordinates; when exactly one named shaft spans both
// floors, use that shaft rather than drawing a direct diagonal across slabs.
function routeThroughDeclaredShaft(plan, cable, route) {
  if (cable.continuousFeederId) return { route, shaft: null };
  if (route.length < 2 || route[0].floorId === route.at(-1).floorId) return { route, shaft: null };
  // Explicit bends are the designer's route. Only synthesize a shaft path for
  // a bare endpoint-to-endpoint cross-floor cable or an explicitly assigned shaft.
  if (route.length > 2 && !cable.shaftId) return { route, shaft: null };
  const groups = new Map(cellularShaftGroups(plan).groups.map((g) => [g.id, g.entries]));
  const candidates = [...groups.entries()].filter(([, entries]) =>
    entries.some((e) => e.floorId === route[0].floorId) &&
    entries.some((e) => e.floorId === route.at(-1).floorId));
  const selected = cable.shaftId
    ? candidates.find(([id]) => id === cable.shaftId)
    : candidates.length === 1 ? candidates[0] : null;
  if (!selected) return { route, shaft: candidates.length ? "ambiguous" : "missing" };
  const [, entries] = selected;
  const a = entries.find((e) => e.floorId === route[0].floorId);
  const b = entries.find((e) => e.floorId === route.at(-1).floorId);
  if (!a || !b) return { route, shaft: "missing" };
  const first = route[0], last = route.at(-1);
  return {
    route: [first, { floorId: a.floorId, x: Number(a.x), z: Number(a.z) },
      { floorId: b.floorId, x: Number(b.x), z: Number(b.z) }, last],
    shaft: selected[0],
  };
}

/** Route used by floor/design views; preserves explicit bends and resolves
 * legacy named shafts for bare cross-floor cables. */
export function displayCableRoute(plan, cable) {
  return routeThroughDeclaredShaft(plan, cable, cableRoute(plan, cable)).route;
}

/**
 * Cable centre-line in building coordinates. Equipment heights are measured
 * above their own floor. A bend may specify `heightM` (above its floor), or a
 * route may specify `routeHeightM`; otherwise the source equipment height is
 * used as an estimate. The returned `estimated` flag lets renderers and
 * schedules avoid presenting inferred heights as installed geometry.
 */
export function cableRoute3D(plan, cable) {
  const rawRoute = cableRoute(plan, cable);
  const resolved = routeThroughDeclaredShaft(plan, cable, rawRoute);
  const route = resolved.route;
  if (route.length < 2) return { points: [], estimated: true, issues: ["the cable's start or end part is missing"] };
  const source = sourceById(plan, cable.from);
  const target = sourceById(plan, cable.to);
  const issues = [];
  if (resolved.shaft === "ambiguous")
    issues.push("the cross-floor cable matches multiple named shafts; assign one shaft before relying on this route");
  else if (resolved.shaft === "missing")
    issues.push("the cross-floor cable has no named shaft spanning both endpoint floors; assign a shaft and add entries on both floors");
  const explicitHeight = (item) =>
    item && item.heightM != null && item.heightM !== "" && Number.isFinite(Number(item.heightM)) && Number(item.heightM) >= 0
      ? Number(item.heightM)
      : null;
  // a part's connector: its stated position for the port (offsets in metres
  // from the part: dx, dz, dyM), else the part's own point
  const connector = (part, port) => {
    const c = port && part?.connectors?.[port];
    if (!c) return null;
    const off = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    return { dx: off(c.dx), dz: off(c.dz), dy: off(c.dyM) };
  };
  const outConn = cable.continuousFeederId && cable.feederSegment > 1 ? null : connector(source, cable.port || "out1");
  const inConn = cable.continuousFeederId && cable.feederSegment < cable.feederSegmentCount ? null
    : connector(target, cable.toPort || (target?.kind === "cellular" ? "ant" : "in"));
  const sourceHeight = explicitHeight(source);
  const specifiedRouteHeight = cable.routeHeightM != null && cable.routeHeightM !== "" && Number.isFinite(Number(cable.routeHeightM))
    ? Number(cable.routeHeightM)
    : null;
  const bendHeights = (cable.points || []).map(explicitHeight);
  const specifiedBendsComplete = bendHeights.length > 0 && bendHeights.every((h) => h != null);
  const routeHeightM = specifiedRouteHeight ?? bendHeights.find((h) => h != null) ?? sourceHeight ?? DEFAULT_ROUTE_HEIGHT_M;
  const estimatedRouteHeight = specifiedRouteHeight == null && !specifiedBendsComplete;
  const shaftSegment = cable.continuousFeederId && source?.shaftId && source.shaftId === target?.shaftId &&
    source.dasType === "riser" && target.dasType === "riser";
  if (shaftSegment && (source.positionStatus !== "verified" || target.positionStatus !== "verified"))
    issues.push("A shaft entry position is proposed. Verify it on the floor plan before installation.");
  // floor levels: a missing floor or an invalid elevation is reported (0 m used)
  const elevationOf = (floorId) => {
    const f = plan.floors?.find((x) => x.id === floorId);
    if (!f) {
      const text = `a route point is on floor "${floorId}", which is not in the plan (0 m used)`;
      if (!issues.includes(text)) issues.push(text);
      return 0;
    }
    if (f.elevation == null || f.elevation === "" || !Number.isFinite(Number(f.elevation))) {
      const text = `${f.name || f.id} has no valid elevation (0 m used)`;
      if (!issues.includes(text)) issues.push(text);
      return 0;
    }
    return Number(f.elevation);
  };
  const points = [];
  const addPoint = (p, heightAboveFloorM, estimated = false) => {
    points.push({
      ...p,
      heightAboveFloorM,
      y: elevationOf(p.floorId) + heightAboveFloorM,
      estimated,
    });
  };
  const sourcePoint = outConn ? { ...route[0], x: route[0].x + outConn.dx, z: route[0].z + outConn.dz } : route[0];
  const sourceMount = (sourceHeight ?? DEFAULT_ROUTE_HEIGHT_M) + (outConn?.dy || 0);
  addPoint(sourcePoint, sourceMount, sourceHeight == null);
  if (Math.abs(sourceMount - routeHeightM) > 1e-9)
    addPoint(sourcePoint, routeHeightM, estimatedRouteHeight);
  const targetPoint = inConn
    ? { ...route[route.length - 1], x: route[route.length - 1].x + inConn.dx, z: route[route.length - 1].z + inConn.dz }
    : route[route.length - 1];
  const middle = [...route.slice(1, -1).map((p, i) => ({ p, h: bendHeights[i] })), { p: targetPoint, h: null }];
  for (let i = 0; i < middle.length; i++) {
    const { p, h } = middle[i];
    const height = h ?? routeHeightM;
    const prev = points[points.length - 1];
    // a change of floor between two different plan points is ambiguous (a
    // straight diagonal through the slab is not a cable route): the cable is
    // taken up / down at the point where it leaves the floor, then across
    if (prev && prev.floorId !== p.floorId && Math.hypot(prev.x - p.x, prev.z - p.z) > 1e-6) {
      if (!shaftSegment) issues.push(
        `the route changes floor between (${prev.x.toFixed(2)}, ${prev.z.toFixed(2)}) and (${p.x.toFixed(2)}, ${p.z.toFixed(2)}): taken vertically at the first point. Add a bend at the shaft on both floors.`,
      );
      addPoint({ ...p, x: prev.x, z: prev.z }, height, !shaftSegment);
    }
    const isTarget = i === middle.length - 1;
    addPoint(p, height, isTarget ? estimatedRouteHeight : h == null && estimatedRouteHeight);
  }
  const targetMount = (explicitHeight(target) ?? DEFAULT_ROUTE_HEIGHT_M) + (inConn?.dy || 0);
  if (Math.abs(targetMount - routeHeightM) > 1e-9 || explicitHeight(target) == null)
    addPoint(targetPoint, targetMount, explicitHeight(target) == null);
  return {
    points,
    issues,
    estimated: estimatedRouteHeight && (!cable.continuousFeederId || Boolean(cable.points?.length)) ||
      sourceHeight == null || explicitHeight(target) == null || issues.length > 0,
  };
}

// Cable length: the 3D centre-line along its route plus any extra length typed
// (up/down walls, slack). A jumper and a specified installed length keep their
// explicit fixed lengths.
/** A thick feeder (7/8", 1-1/4", 1-5/8"): the type for long runs and risers; the rest are drops and jumpers. */
export const isThickCable = (c) => /7\/8|1[ -]?1\/4|1[ -]?5\/8/.test(`${c?.id || ""} ${c?.name || ""} ${c?.model || ""}`);

export function cableLengthM(plan, cable) {
  if (Number.isFinite(cable.specifiedLengthM) && cable.specifiedLengthM >= 0)
    return cable.specifiedLengthM;
  const extra = Number(cable.extraM) || 0;
  const fixed = dasCatalogue(plan).cables[cable.cableId]?.fixedLengthM;
  if (fixed) return fixed + extra;
  const route = cableRoute3D(plan, cable).points;
  if (route.length < 2) return extra;
  let length = 0;
  for (let i = 1; i < route.length; i++)
    length += Math.hypot(
      route[i].x - route[i - 1].x,
      route[i].y - route[i - 1].y,
      route[i].z - route[i - 1].z,
    );
  return length + extra;
}

/** True when cable length depends on an inferred pathway or equipment height. */
export function cableLengthEstimated(plan, cable) {
  if (Number.isFinite(cable.specifiedLengthM) && cable.specifiedLengthM >= 0) return false;
  const fixed = dasCatalogue(plan).cables[cable.cableId]?.fixedLengthM;
  if (Number.isFinite(fixed) && fixed >= 0) return false;
  return cableRoute3D(plan, cable).estimated;
}

// The first free, enabled output of a part that a cable may start at without
// naming a port (never a radio unit port: those are chosen explicitly).
const freeOutput = (plan, item) =>
  componentPorts(plan, item).find((p) => p.direction !== "in" && !p.radioUnitId && p.enabled && !p.cableIds.length) || null;
const freeInput = (plan, item) =>
  componentPorts(plan, item).find((p) => p.direction !== "out" && p.enabled && !p.cableIds.length) || null;

// Why a new cable from -> to cannot be drawn, or null when it can.
// port / toPort: the chosen ports; otherwise the first free ones.
export function cableProblem(plan, fromId, toId, { port, toPort } = {}) {
  const nodes = new Map(plan.sources.filter((s) => s.kind === "das" || s.kind === "cellular").map((s) => [s.id, s]));
  const from = nodes.get(fromId);
  const to = nodes.get(toId);
  if (!from || !to) return "A cable joins two DAS parts or antennas.";
  if (fromId === toId) return "A cable needs two different ends.";
  if (from.kind === "cellular") return `${from.name} is an antenna: a cable starts at a source, splitter, coupler or riser.`;
  if (to.dasType === "source") return `${to.name} is a source: it can only feed cables, not receive one.`;
  const inputs = componentPorts(plan, to).filter((p) => p.direction !== "out");
  const input = toPort ? inputs.find((p) => p.id === toPort) : freeInput(plan, to);
  if (!input)
    return inputs.length > 1 ? `${to.name}: all its inputs are used.` : `${to.name} is already fed by a cable.`;
  const output = port ? componentPorts(plan, from).find((p) => p.id === port) : freeOutput(plan, from);
  if (!output) {
    const out = cellularOf(plan).cables.filter((c) => c.from === fromId).length;
    if (usesRadioUnitPorts(from)) return `${from.name} uses radio unit ports: choose the radio unit port the cable starts at.`;
    if (from.dasType === "coupler" && out >= 2) return `${from.name} already has its through and tap outputs.`;
    if (from.dasType === "splitter") {
      const ways = dasCatalogue(plan).splitters[from.partId]?.ways ?? 2;
      return `${from.name} is a ${ways}-way splitter and all its outputs are used.`;
    }
    if (from.dasType === "riser" || from.dasType === "combiner") return `${from.name} already continues to another part.`;
    return `${from.name} has no free output.`;
  }
  return buildConnection(plan, { componentId: fromId, portId: output.id }, { componentId: toId, portId: input.id }).problem || null;
}

// The cable record for a new connection; a coupler's first output is "through", its second "tap".
// cableId: the type chosen in the tool bar; "auto" (or none) = 7/8" in the shaft, else 1/2".
// points: the bends clicked while drawing.
// port: the output of the start part (chosen in the port picker), else its first free one;
// toPort: the input of the end part, else its first free one. A radio unit port
// records its radio unit (fromUnitId).
export function newCable(plan, fromId, toId, id, { cableId = "auto", points = [], port, toPort } = {}) {
  const from = plan.sources.find((s) => s.id === fromId);
  const to = plan.sources.find((s) => s.id === toId);
  const outs = from ? componentPorts(plan, from).filter((p) => p.direction !== "in" && p.enabled && !p.cableIds.length) : [];
  const chosen = outs.find((p) => p.id === port) || (from ? freeOutput(plan, from) : null);
  const ins = to ? componentPorts(plan, to).filter((p) => p.direction !== "out" && p.enabled && !p.cableIds.length) : [];
  const input = ins.find((p) => p.id === toPort) || ins[0] || null;
  // a cable in the shaft (to or from a riser, or between floors) is the riser feeder
  const riser = from?.dasType === "riser" || to?.dasType === "riser" || (from && to && from.floorId !== to.floorId);
  const type = dasCatalogue(plan).cables[cableId] ? cableId : riser ? RISER_CABLE_ID : DEFAULT_CABLE_ID;
  return {
    id,
    from: fromId,
    ...(chosen?.radioUnitId ? { fromUnitId: chosen.radioUnitId } : {}),
    to: toId,
    cableId: type,
    ...(points.length ? { points } : {}),
    extraM: 0,
    connectors: 2,
    ...(chosen ? { port: chosen.id } : {}),
    ...(input ? { toPort: input.id } : {}),
  };
}

// Port power of every antenna fed by a source, for one band (carrier).
// { antennas: { id: { powerDbm, pathLossDb, steps, sourceId } }, nodeInputDbm, warnings, errors }
// A legacy network (BTS power per carrier, one feed per part) uses the tree
// engine (engine/linkBudget.js); a network with radio unit port cables or
// multi-input parts uses the port-aware engine (rfSignals.js), whose antennas
// are only those with an evaluated power for this carrier.
export function dasPowers(plan, carrier) {
  const out = { antennas: {}, nodeInputDbm: {}, warnings: [], routeWarnings: [], errors: [] };
  if (!carrier) return out;
  // a network the tree engine cannot evaluate gives no values at all, never estimates
  const readiness = rfReadiness(plan);
  if (!readiness.ready) {
    out.errors.push(...readiness.problems.map((p) => `RF calculation unavailable: ${p}`));
    out.unsupported = true;
    return out;
  }
  // radio unit ports or several inputs on one part: the port-aware engine
  if (usesPortAwareRf(plan)) {
    const budget = portAwareBudget(plan, carrier);
    const routeWarnings = cellularOf(plan).cables.filter((c) => budget.cables[c.id]?.estimated)
      .map((c) => `${plan.sources.find((x) => x.id === c.from)?.name || "?"} to ${plan.sources.find((x) => x.id === c.to)?.name || "?"}: cable length and calculated loss use an estimated 3D route height.`);
    return { antennas: budget.antennas, nodeInputDbm: budget.nodeInputDbm, warnings: [...routeWarnings, ...budget.warnings], routeWarnings,
      errors: budget.errors, portAware: true, signalFlow: budget.signalFlow };
  }
  const parts = dasParts(plan);
  const cables = cellularOf(plan).cables;
  const items = new Map(plan.sources.filter((s) => s.kind === "das" || s.kind === "cellular").map((s) => [s.id, s]));
  const catalogue = dasCatalogue(plan);
  const nameOf = (id) => items.get(id)?.name || id;
  for (const source of parts.filter((s) => s.dasType === "source")) {
    // the tree below this source
    const ids = new Set([source.id]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const c of cables)
        if (ids.has(c.from) && !ids.has(c.to) && items.has(c.to)) {
          ids.add(c.to);
          grew = true;
        }
    }
    const nodes = {};
    for (const id of ids) {
      const s = items.get(id);
      nodes[id] =
        s.kind === "cellular"
          ? { type: "antenna", partId: s.antennaModelId }
          : { type: DAS_TYPES[s.dasType]?.engine || "inline", partId: s.partId };
    }
    const edges = cables
      .filter((c) => ids.has(c.from) && ids.has(c.to))
      .map((c) => ({
        from: c.from,
        to: c.to,
        cableId: c.cableId || DEFAULT_CABLE_ID,
        lengthM: cableLengthM(plan, c),
        connectors: Number.isFinite(Number(c.connectors)) ? Number(c.connectors) : 2,
        ...(items.get(c.from)?.dasType === "coupler" ? { port: c.port || "through" } : { port: c.port }),
      }));
    for (const cable of cables.filter((c) => ids.has(c.from) && ids.has(c.to)))
      if (cableLengthEstimated(plan, cable)) {
        const warning = `${nameOf(cable.from)} to ${nameOf(cable.to)}: cable length and calculated loss use an estimated 3D route height.`;
        out.warnings.push(warning);
        out.routeWarnings.push(warning);
      }
    const power = Number(source.powerDbm?.[carrier.id] ?? source.defaultPowerDbm ?? DEFAULT_SOURCE_POWER_DBM);
    try {
      const r = computeDownlink({
        network: { rootId: source.id, nodes, edges },
        catalogue,
        freqMHz: Number(carrier.freqMHz),
        btsPowerDbm: power,
      });
      for (const [id, a] of Object.entries(r.antennas)) out.antennas[id] = { ...a, sourceId: source.id };
      Object.assign(out.nodeInputDbm, r.nodeInputDbm);
      out.warnings.push(...r.warnings.map((w) => w.replace(/^(\S+):/, (_, id) => `${nameOf(id)}:`)));
    } catch (e) {
      out.errors.push(`${source.name}: ${String(e.message).replace(/\b([0-9a-f-]{36})\b/g, (id) => nameOf(id))}`);
    }
  }
  return out;
}

// The budget of a network the RF engine cannot evaluate (radio unit ports,
// several inputs on one part, disabled ports, invalid endpoints): cable
// lengths and cable losses (they do not depend on the feed) and the reasons,
// but no antenna power, so nothing downstream can show an invented value.
export function unavailableBudget(plan, carrier) {
  const cables = {};
  for (const c of cellularOf(plan).cables) {
    const lengthM = cableLengthM(plan, c);
    const loss = carrier ? cableLossAt(plan, c, carrier.freqMHz) : {};
    cables[c.id] = { lengthM, estimated: cableLengthEstimated(plan, c), ...loss };
  }
  return {
    antennas: {},
    nodeInputDbm: {},
    cables,
    warnings: [],
    errors: rfReadiness(plan).problems.map((p) => `RF calculation unavailable: ${p}`),
    unsupported: true,
  };
}

// Loss of one cable at a frequency (for its inspector).
export function cableLossAt(plan, cable, freqMHz) {
  try {
    const { cableDb, connectorsDb } = edgeLossDb(
      { ...cable, cableId: cable.cableId || DEFAULT_CABLE_ID, lengthM: cableLengthM(plan, cable) },
      dasCatalogue(plan),
      Number(freqMHz),
    );
    return { cableDb, connectorsDb, totalDb: cableDb + connectorsDb };
  } catch (e) {
    return { error: e.message };
  }
}

// How many outputs a part has and how many are used (splitter ways, coupler
// through + tap, one for a riser / combiner / source).
export function partOutputs(plan, part) {
  const ports = outputPorts(plan, part);
  return { total: ports.length, used: ports.filter((p) => p.cableId).length, ports };
}

// The plan without DAS cables whose start or end no longer exists (a deleted
// floor, part or antenna takes its cables with it).
export function withoutLooseCables(plan) {
  const cables = plan.cellular?.cables;
  if (!Array.isArray(cables) || !cables.length) return plan;
  const ids = new Set((plan.sources || []).map((s) => s.id));
  const lost = cables.filter((c) => !ids.has(c.from) || !ids.has(c.to));
  const feeders = new Set(lost.map((c) => c.continuousFeederId).filter(Boolean));
  const kept = cables.filter((c) => ids.has(c.from) && ids.has(c.to) && !feeders.has(c.continuousFeederId));
  return kept.length === cables.length ? plan : { ...plan, cellular: { ...plan.cellular, cables: kept } };
}

// The plan with the bends of every cable whose both ends are in `moved` changed by fn(point).
export function moveCableBends(plan, moved, fn) {
  const cables = plan.cellular?.cables;
  if (!Array.isArray(cables) || !cables.some((c) => c.points?.length && moved.has(c.from) && moved.has(c.to))) return plan;
  return {
    ...plan,
    cellular: {
      ...plan.cellular,
      cables: cables.map((c) =>
        c.points?.length && moved.has(c.from) && moved.has(c.to) ? { ...c, points: c.points.map((p) => ({ ...p, ...fn(p) })) } : c,
      ),
    },
  };
}

// The plan with a part turned into another kind (a BTS that should have been a
// shaft, a splitter that should be a coupler, ...), or { problem } when its cables
// do not fit the new kind. Its cables, name and place stay.
export function changeDasType(plan, id, dasType) {
  const part = plan.sources.find((s) => s.id === id);
  if (!part || part.kind !== "das" || !DAS_TYPES[dasType]) return { problem: "Choose a DAS part." };
  if (part.dasType === dasType) return { plan };
  const cables = cellularOf(plan).cables;
  const outs = cables.filter((c) => c.from === id).length;
  const fed = cables.some((c) => c.to === id);
  const label = DAS_TYPES[dasType].label;
  if (dasType === "source" && fed) return { problem: `${part.name} is fed by a cable: a source (BTS) cannot take a cable in. Delete that cable first.` };
  const index = portIndex(plan);
  if (cables.some((c) => c.from === id && (c.fromUnitId || index.ends.get(c.id)?.from?.port?.radioUnitId)))
    return { problem: `${part.name} has cables from its radio unit ports. Disconnect them first: another kind of part has no radio units.` };
  if (cables.filter((c) => c.to === id).length > 1)
    return { problem: `${part.name} has several inputs connected; a ${label.toLowerCase()} has one input. Disconnect the extra cables first.` };
  const catalogue = dasCatalogue(plan);
  const partId = dasType === "splitter"
    ? dasEquipmentOptions(plan, dasType).find((item) => item.ways >= outs)?.id
    : dasPlacementModel(plan, dasType);
  const max = dasType === "source" ? Infinity : dasType === "splitter" ? (catalogue.splitters[partId]?.ways ?? 0) : dasType === "coupler" ? 2 : 1;
  if (outs > max || (dasType === "splitter" && !partId))
    return { problem: `${part.name} feeds ${outs} cables: a ${label.toLowerCase()} has ${max === 1 ? "one output" : `${max} outputs`}. Delete the extra cables first.` };
  const next = { ...part, dasType };
  delete next.partId;
  delete next.powerDbm;
  delete next.radioUnits;
  if (partId) next.partId = partId;
  if (dasType === "source") {
    next.powerDbm = part.powerDbm || {};
    if (part.radioUnits) next.radioUnits = part.radioUnits;
  }
  // the ports are named again for the new kind (Out 1.. / Through, Tap / Out; In)
  /* eslint-disable no-unused-vars */
  const renamed = cables.map((c) =>
    c.from === id ? (({ port, ...rest }) => rest)(c) : c.to === id ? (({ toPort, ...rest }) => rest)(c) : c,
  );
  /* eslint-enable no-unused-vars */
  return {
    plan: {
      ...plan,
      sources: plan.sources.map((s) => (s.id === id ? next : s)),
      cellular: { ...(plan.cellular || {}), cables: renamed },
    },
  };
}

// ---------- ports ----------
// Adapters over physicalPorts.js for the older callers (optimiser, tool tips).

// The output ports of a part a cable can use without naming a radio unit, each
// with the cable that uses it (if any). Cables saved before ports existed take
// the free ports in drawing order. A disabled port is left out unless a cable uses it.
export function outputPorts(plan, part) {
  if (!part || part.kind !== "das") return [];
  return componentPorts(plan, part)
    .filter((p) => p.direction !== "in" && !p.radioUnitId && (p.enabled || p.cableIds.length))
    .map((p) => ({ id: p.id, label: p.name, cableId: p.cableIds[0] || null }));
}

// Every port of a part or antenna with what it connects to, for the tooltip:
// [{ id, label, dir: "in" | "out", other: name | null, otherPort, radioUnitId? }]
export function portsOf(plan, item) {
  return componentPorts(plan, item).map((p) => ({
    id: p.id,
    label: p.radioUnitId ? `${p.unitName} ${p.name}` : p.name,
    dir: p.direction === "in" ? "in" : "out",
    other: p.connected ? p.connected.componentName : null,
    otherPort: p.connected ? p.connected.portName : null,
    ...(p.radioUnitId ? { radioUnitId: p.radioUnitId } : {}),
  }));
}

// The output port a cable leaves from, as a label ("Out 2", "Tap", "RU2 P1").
export function cablePortLabel(plan, cable) {
  const end = cableEndpoints(plan, cable).from;
  if (!end?.port) return "";
  return end.port.radioUnitId ? `${end.port.unitName} ${end.port.name}` : end.port.name;
}

// "BTS-01 / RU-02 / P1 → COM-01 / In 2"
export function cableEndsLabel(plan, cable) {
  const { from, to } = cableEndpoints(plan, cable);
  return `${endpointLabel(plan, from)} → ${endpointLabel(plan, to)}`;
}

// ---------- drawing a cable in either order ----------
// True when the part is a source or gets its signal from one through cables.
function fedFromSource(plan, id) {
  const cables = cellularOf(plan).cables;
  const seen = new Set();
  for (let at = id; at && !seen.has(at); ) {
    seen.add(at);
    const item = plan.sources.find((s) => s.id === at);
    if (item?.dasType === "source") return true;
    at = cables.find((c) => c.to === at)?.from;
  }
  return false;
}

// The direction of a cable between the two clicked items: the signal flows
// from the source side toward the antennas. Returns { from, to } or { problem }.
export function orientCable(plan, firstId, secondId) {
  const a = plan.sources.find((s) => s.id === firstId);
  const b = plan.sources.find((s) => s.id === secondId);
  if (!a || !b) return { problem: "A cable joins two DAS parts or antennas." };
  if (a.kind === "cellular" && b.kind === "cellular") return { problem: "A cable cannot join two antennas: put a splitter or coupler between them." };
  if (b.kind === "cellular") return { from: a.id, to: b.id };
  if (a.kind === "cellular") return { from: b.id, to: a.id };
  if (a.dasType === "source") return { from: a.id, to: b.id };
  if (b.dasType === "source") return { from: b.id, to: a.id };
  const fa = fedFromSource(plan, a.id);
  const fb = fedFromSource(plan, b.id);
  if (fb && !fa) return { from: b.id, to: a.id };
  return { from: a.id, to: b.id };
}
