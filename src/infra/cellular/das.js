// The passive DAS network of a cellular project, as drawn in the editor:
//   parts  = plan sources of kind "das" (dasType "source" | "splitter" | "coupler" | "combiner" | "riser")
//   "source" is the BTS / repeater (it only feeds cables); "riser" is the shaft: it takes a
//   cable from the BTS or any part and carries the feeder on to another floor.
//   cables = plan.cellular.cables: [{ id, from, to, cableId, extraM, connectors, port? }]
// and the cellular antennas (kind "cellular") at the ends. Each source (BTS or
// repeater, one output power per band) feeds a tree; every connected antenna
// gets its port power from engine/linkBudget.js instead of a typed value.

import { computeDownlink, edgeLossDb } from "./engine/linkBudget.js";
import { DEFAULT_CATALOGUE } from "./engine/catalogue.js";
import { nextEquipmentName } from "./equipmentNames.js";
import { antennaModels, cellularOf } from "./model.js";

export const DAS_TYPES = {
  source: { label: "Source (BTS / repeater)", short: "S", engine: "bts" },
  splitter: { label: "Splitter", short: "SP", engine: "splitter" },
  coupler: { label: "Coupler", short: "C", engine: "coupler" },
  combiner: { label: "Combiner", short: "CB", engine: "inline" },
  riser: { label: "Shaft (riser)", short: "R", engine: "riser" },
};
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

// Parts and cables: the datasheet values of engine/catalogue.js; antennas: the project's models.
// the built-in parts plus the ones the project imported (same id: the import wins)
export const dasCatalogue = (plan) => {
  const own = cellularOf(plan).catalogue;
  return {
    ...DEFAULT_CATALOGUE,
    antennas: antennaModels(plan),
    splitters: { ...DEFAULT_CATALOGUE.splitters, ...own.splitters },
    couplers: { ...DEFAULT_CATALOGUE.couplers, ...own.couplers },
    inline: { ...DEFAULT_CATALOGUE.inline, ...own.inline },
    risers: { ...DEFAULT_CATALOGUE.risers, ...own.risers },
    cables: { ...DEFAULT_CATALOGUE.cables, ...own.cables },
  };
};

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

// The route of a cable: its start, the bends clicked while drawing it
// (points: [{ floorId, x, z }]) and its end.
export function cableRoute(plan, cable) {
  const at = (id) => plan.sources.find((s) => s.id === id);
  const a = at(cable.from);
  const b = at(cable.to);
  if (!a || !b) return [];
  const node = (s) => ({ floorId: s.floorId, x: +s.x, z: +s.z });
  return [node(a), ...(cable.points || []).map((p) => ({ floorId: p.floorId ?? a.floorId, x: +p.x, z: +p.z })), node(b)];
}

/**
 * Cable centre-line in building coordinates. Equipment heights are measured
 * above their own floor. A bend may specify `heightM` (above its floor), or a
 * route may specify `routeHeightM`; otherwise the source equipment height is
 * used as an estimate. The returned `estimated` flag lets renderers and
 * schedules avoid presenting inferred heights as installed geometry.
 */
export function cableRoute3D(plan, cable) {
  const route = cableRoute(plan, cable);
  if (route.length < 2) return { points: [], estimated: true, issues: ["the cable's start or end part is missing"] };
  const source = plan.sources.find((s) => s.id === cable.from);
  const target = plan.sources.find((s) => s.id === cable.to);
  const issues = [];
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
  const outConn = connector(source, cable.port || "out1");
  const inConn = connector(target, target?.kind === "cellular" ? "ant" : "in");
  const sourceHeight = explicitHeight(source);
  const specifiedRouteHeight = cable.routeHeightM != null && cable.routeHeightM !== "" && Number.isFinite(Number(cable.routeHeightM))
    ? Number(cable.routeHeightM)
    : null;
  const bendHeights = (cable.points || []).map(explicitHeight);
  const specifiedBendsComplete = bendHeights.length > 0 && bendHeights.every((h) => h != null);
  const routeHeightM = specifiedRouteHeight ?? bendHeights.find((h) => h != null) ?? sourceHeight ?? DEFAULT_ROUTE_HEIGHT_M;
  const estimatedRouteHeight = specifiedRouteHeight == null && !specifiedBendsComplete;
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
      issues.push(
        `the route changes floor between (${prev.x.toFixed(2)}, ${prev.z.toFixed(2)}) and (${p.x.toFixed(2)}, ${p.z.toFixed(2)}): taken vertically at the first point. Add a bend at the shaft on both floors.`,
      );
      addPoint({ ...p, x: prev.x, z: prev.z }, height, true);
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
    estimated: estimatedRouteHeight || sourceHeight == null || explicitHeight(target) == null || issues.length > 0,
  };
}

// Cable length: the 3D centre-line along its route plus any extra length typed
// (up/down walls, slack). A jumper and a specified installed length keep their
// explicit fixed lengths.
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

// Why a new cable from -> to cannot be drawn, or null when it can.
export function cableProblem(plan, fromId, toId) {
  const nodes = new Map(plan.sources.filter((s) => s.kind === "das" || s.kind === "cellular").map((s) => [s.id, s]));
  const from = nodes.get(fromId);
  const to = nodes.get(toId);
  if (!from || !to) return "A cable joins two DAS parts or antennas.";
  if (fromId === toId) return "A cable needs two different ends.";
  if (from.kind === "cellular") return `${from.name} is an antenna: a cable starts at a source, splitter, coupler or riser.`;
  if (to.dasType === "source") return `${to.name} is a source: it can only feed cables, not receive one.`;
  const cables = cellularOf(plan).cables;
  if (cables.some((c) => c.to === toId)) return `${to.name} is already fed by a cable.`;
  const out = cables.filter((c) => c.from === fromId).length;
  if (from.dasType === "coupler" && out >= 2) return `${from.name} already has its through and tap outputs.`;
  if (from.dasType === "splitter") {
    const ways = dasCatalogue(plan).splitters[from.partId]?.ways ?? 2;
    if (out >= ways) return `${from.name} is a ${ways}-way splitter and all its outputs are used.`;
  }
  const inlineOutputs = from.dasType === "combiner" ? (dasCatalogue(plan).inline[from.partId]?.outputs ?? 1) : 1;
  if ((from.dasType === "riser" || from.dasType === "combiner") && out >= inlineOutputs)
    return `${from.name} already continues to another part.`;
  // no loops: the new end must not lead back to the start
  const below = new Set([toId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of cables)
      if (below.has(c.from) && !below.has(c.to)) {
        below.add(c.to);
        grew = true;
      }
  }
  if (below.has(fromId)) return "That cable would close a loop.";
  return null;
}

// The cable record for a new connection; a coupler's first output is "through", its second "tap".
// cableId: the type chosen in the tool bar; "auto" (or none) = 7/8" in the shaft, else 1/2".
// points: the bends clicked while drawing.
// port: the output of the start part (chosen in the port picker), else its first free one.
export function newCable(plan, fromId, toId, id, { cableId = "auto", points = [], port } = {}) {
  const from = plan.sources.find((s) => s.id === fromId);
  const to = plan.sources.find((s) => s.id === toId);
  const free = from ? outputPorts(plan, from).filter((p) => !p.cableId) : [];
  const outPort = free.some((p) => p.id === port) ? port : free[0]?.id;
  // a cable in the shaft (to or from a riser, or between floors) is the riser feeder
  const riser = from?.dasType === "riser" || to?.dasType === "riser" || (from && to && from.floorId !== to.floorId);
  const chosen = dasCatalogue(plan).cables[cableId] ? cableId : riser ? RISER_CABLE_ID : DEFAULT_CABLE_ID;
  return {
    id,
    from: fromId,
    to: toId,
    cableId: chosen,
    ...(points.length ? { points } : {}),
    extraM: 0,
    connectors: 2,
    ...(outPort ? { port: outPort } : {}),
  };
}

// Port power of every antenna fed by a source, for one band (carrier).
// { antennas: { id: { powerDbm, pathLossDb, steps, sourceId } }, nodeInputDbm, warnings, errors }
export function dasPowers(plan, carrier) {
  const out = { antennas: {}, nodeInputDbm: {}, warnings: [], routeWarnings: [], errors: [] };
  if (!carrier) return out;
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
  const kept = cables.filter((c) => ids.has(c.from) && ids.has(c.to));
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
  // the outputs are named again for the new kind (Out 1.. / Through, Tap / Out)
  // eslint-disable-next-line no-unused-vars
  const renamed = cables.map((c) => (c.from === id ? (({ port, ...rest }) => rest)(c) : c));
  return {
    plan: {
      ...plan,
      sources: plan.sources.map((s) => (s.id === id ? next : s)),
      cellular: { ...(plan.cellular || {}), cables: renamed },
    },
  };
}

// ---------- ports ----------
// Connector of each part (datasheets: splitters, couplers, antennas N female;
// combiners 4.3-10 female).
export const connectorOf = (item) => (item?.dasType === "combiner" ? "4.3-10 female" : "N female");

const portLabel = (id) =>
  ({ in: "In", through: "Through", tap: "Tap", out: "Out", ant: "Ant" })[id] || id.replace(/^out(\d+)$/, "Out $1");

// The output ports of a part, each with the cable that uses it (if any).
// Cables saved before ports existed take the free ports in drawing order.
export function outputPorts(plan, part) {
  if (!part || part.kind !== "das") return [];
  const cables = cellularOf(plan).cables.filter((c) => c.from === part.id);
  const combinerOutputs = part.dasType === "combiner" ? (dasCatalogue(plan).inline[part.partId]?.outputs ?? 1) : 1;
  const ids =
    part.dasType === "splitter"
      ? Array.from({ length: dasCatalogue(plan).splitters[part.partId]?.ways ?? 2 }, (_, i) => `out${i + 1}`)
      : part.dasType === "coupler"
        ? ["through", "tap"]
        : part.dasType === "source"
          ? Array.from({ length: Math.max(1, cables.length + 1) }, (_, i) => `out${i + 1}`) // a source feeds as many trunks as needed
          : combinerOutputs > 1
            ? Array.from({ length: combinerOutputs }, (_, i) => `out${i + 1}`)
            : ["out"];
  const ports = ids.map((id) => ({ id, label: portLabel(id), cableId: null }));
  const unplaced = [];
  for (const c of cables) {
    const p = ports.find((x) => x.id === c.port && !x.cableId);
    if (p) p.cableId = c.id;
    else unplaced.push(c);
  }
  for (const c of unplaced) {
    const p = ports.find((x) => !x.cableId);
    if (p) p.cableId = c.id;
  }
  return ports;
}

// Every port of a part or antenna with what it connects to, for the tooltip:
// [{ id, label, dir: "in" | "out", other: name | null, otherPort }]
export function portsOf(plan, item) {
  const cables = cellularOf(plan).cables;
  const name = (id) => plan.sources.find((s) => s.id === id)?.name || "?";
  const input = cables.find((c) => c.to === item.id);
  const inPort = item.kind === "cellular" ? "ant" : "in";
  const list = [];
  if (item.dasType !== "source")
    list.push({ id: inPort, label: portLabel(inPort), dir: "in", other: input ? name(input.from) : null, otherPort: input ? cablePortLabel(plan, input) : null });
  for (const p of outputPorts(plan, item)) {
    const c = p.cableId ? cables.find((x) => x.id === p.cableId) : null;
    const end = c ? plan.sources.find((s) => s.id === c.to) : null;
    list.push({ id: p.id, label: p.label, dir: "out", other: c ? name(c.to) : null, otherPort: c ? (end?.kind === "cellular" ? "Ant" : "In") : null });
  }
  return list;
}

// The output port a cable leaves from, as a label ("Out 2", "Tap").
export function cablePortLabel(plan, cable) {
  const from = plan.sources.find((s) => s.id === cable.from);
  const p = outputPorts(plan, from).find((x) => x.cableId === cable.id);
  return p ? p.label : "";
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
