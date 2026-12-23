// Physical RF ports of DAS equipment, the two endpoints of every cable,
// connection validation and RF-calculation readiness. Pure functions over the
// saved plan; both the floor plan and the design plan use them.
//
// Port descriptor (derived, never stored as a list except for radio units):
//   { id, name, componentId, radioUnitId | null, direction: "in" | "out" | "bidirectional",
//     role, connector | null, fromMHz | null, toMHz | null, maxPowerW | null,
//     enabled, description, position: { dx, dz, dyM } (m) | null, legacy, maxCables }
// Units: frequencies in MHz, power ratings in W, positions in metres from the
// component's point (part.connectors[portId], as used for cable routes).
//
// A cable stores its endpoints flat, as before, so older consumers keep working:
//   { id, from, fromUnitId?, port?, to, toPort?, fromConnector?, toConnector?, cableId, points, extraM, connectors, ... }
//   from / to        component ids (plan sources of kind "das" or "cellular")
//   fromUnitId       the radio unit of a BTS output port (absent for every other part)
//   port             the source port id (its historical name)
//   toPort           the destination port id
// cableEndpoints() turns them into { from: { componentId, radioUnitId, portId }, to: {...} }.
// Older cables without `toPort`, or without `port`, are resolved on read and
// never rewritten until the user edits that cable.
//
// Occupancy ("which cable uses this port") is derived from the cables only.

import { dasCatalogue } from "./dasCatalogue.js";
import { cellularOf } from "./model.js";
import { normalizeRadioUnit, radioUnitPower, radioUnitsOf } from "./radioUnits.js";
import { bandInfo } from "./bands.js";
import { wattsToDbm } from "./engine/rf.js";
import { supportsMultiInput } from "./equipmentTransfer.js";
import { floorsByElevation, isRiser, physicalFeederGroups, physicalShafts, rfComponentId, riserChannels, riserPortId } from "./physicalShafts.js";

export const PORT_DIRECTIONS = ["in", "out", "bidirectional"];
export const OK_STATUSES = ["explicit", "resolved", "legacy"];

const text = (v) => (v == null ? "" : String(v).trim());
const num = (v) => (v === "" || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const isIn = (p) => p.direction === "in" || p.direction === "bidirectional";
const isOut = (p) => p.direction === "out" || p.direction === "bidirectional";
const key = (componentId, portId) => `${componentId}\u0000${portId}`;

// Connector of a part by its type (datasheets: splitters, couplers, risers,
// antennas N female; combiners 4.3-10 female).
export const connectorOf = (item) => (item?.dasType === "combiner" ? "4.3-10 female" : "N female");
export const connectorFamily = (connector) => text(connector).toLowerCase()
  .replace(/\s*(?:\((?:m|f)\)|\b(?:male|female))$/, "").replace(/^4\.3\/10\b/, "4.3-10")
  .split(/\s+/)[0] || null;
const connectorGender = (connector) => /\bfemale$|\(f\)$/i.test(text(connector)) ? "female"
  : /\bmale$|\(m\)$/i.test(text(connector)) ? "male" : null;

const DEFAULT_NAMES = { in: "In", through: "Through", tap: "Tap", out: "Out", ant: "Ant" };
export const defaultPortName = (id) =>
  DEFAULT_NAMES[id] ||
  String(id)
    .replace(/^out(\d+)$/, "Out $1")
    .replace(/^in(\d+)$/, "In $1")
    .replace(/^ant(\d+)$/, "Ant $1");

// ---------------------------------------------------------------- definitions

const whole = (v, lo, hi) => Number.isInteger(Number(v)) && Number(v) >= lo && Number(v) <= hi;

/** Number of RF inputs of a combiner model: its catalogue `inputs`, else one (an inline part). */
export function combinerInputCount(model) {
  return whole(model?.inputs, 1, 64) ? Number(model.inputs) : 1;
}
export function combinerOutputCount(model) {
  return whole(model?.outputs, 1, 64) ? Number(model.outputs) : 1;
}
/** Input ids of a component type: single-input parts keep the historical "in". */
const combinerInputIds = (n) => (n === 1 ? ["in"] : Array.from({ length: n }, (_, i) => `in${i + 1}`));
const antennaPortIds = (n) => Array.from({ length: n }, (_, i) => (i === 0 ? "ant" : `ant${i + 1}`));

/** RF input ports of an antenna: the placed antenna's `rfPorts`, else its model's, else 1. */
export function antennaPortCount(plan, item, catalogue = dasCatalogue(plan)) {
  const model = catalogue.antennas[item?.antennaModelId];
  if (whole(item?.rfPorts, 1, 16)) return Number(item.rfPorts);
  if (whole(model?.rfPorts, 1, 16)) return Number(model.rfPorts);
  return 1;
}

const range = (from, to) => (from != null && to != null && to >= from ? [from, to] : [null, null]);

function base(item, id, fields, defaults = {}) {
  // a part's own settings for one port (name, connector, on/off, notes, rating, band)
  const own = item.portSettings?.[id] || {};
  const [fromMHz, toMHz] = range(num(own.fromMHz) ?? defaults.fromMHz ?? null, num(own.toMHz) ?? defaults.toMHz ?? null);
  const c = item.connectors?.[id];
  return {
    id,
    name: text(own.name) || defaults.name || defaultPortName(id),
    componentId: item.id,
    radioUnitId: null,
    connector: text(own.connector) || defaults.connector || null,
    fromMHz,
    toMHz,
    maxPowerW: num(own.maxPowerW) ?? defaults.maxPowerW ?? null,
    enabled: own.enabled !== false,
    description: text(own.description),
    position: c ? { dx: num(c.dx) ?? 0, dz: num(c.dz) ?? 0, dyM: num(c.dyM) ?? 0 } : null,
    legacy: false,
    maxCables: whole(own.maxCables, 1, 8) ? Number(own.maxCables) : 1,
    ...fields,
  };
}

function radioUnitPorts(item) {
  return radioUnitsOf(item).map(normalizeRadioUnit).flatMap((unit) => {
    const band = bandInfo(unit.technology, unit.band)?.dl || [];
    return unit.ports.map((p, i) => {
      const [fromMHz, toMHz] = range(num(p.fromMHz) ?? band[0] ?? null, num(p.toMHz) ?? band[1] ?? null);
      return {
        id: p.id,
        name: text(p.name) || `P${i + 1}`,
        componentId: item.id,
        radioUnitId: unit.id,
        unitName: text(unit.name) || "Radio unit",
        direction: "out",
        role: "radio-unit-output",
        connector: text(p.connector) || text(unit.connector) || null,
        fromMHz,
        toMHz,
        maxPowerW: num(p.maxPowerW),
        enabled: unit.enabled !== false && p.enabled !== false,
        unitEnabled: unit.enabled !== false,
        portEnabled: p.enabled !== false,
        description: text(p.description),
        position: null,
        legacy: false,
        maxCables: 1,
      };
    });
  });
}

/** True when the BTS records radio units: new cables then start at a radio unit port. */
export const usesRadioUnitPorts = (item) => item?.kind === "das" && item.dasType === "source" && radioUnitsOf(item).length > 0;

// The defined ports of one component (without occupancy).
function definePorts(plan, item, catalogue, cables) {
  const issues = [];
  let ports = [];
  if (item.kind === "cellular") {
    const model = catalogue.antennas[item.antennaModelId];
    const count = whole(item.rfPorts, 1, 16) ? Number(item.rfPorts) : whole(model?.rfPorts, 1, 16) ? Number(model.rfPorts) : 1;
    if (item.rfPorts != null && item.rfPorts !== "" && !whole(item.rfPorts, 1, 16))
      issues.push({ level: "error", text: `${item.name || "Antenna"}: the number of RF ports must be a whole number from 1 to 16` });
    ports = antennaPortIds(count).map((id, i) =>
      base(item, id, { direction: "in", role: "antenna-input" }, {
        name: count === 1 ? "Ant" : `Ant ${i + 1}`,
        connector: text(model?.connector) || "N female",
        fromMHz: num(model?.fromMHz), toMHz: num(model?.toMHz), maxPowerW: num(model?.maxPowerW),
      }));
  } else if (item.kind === "das") {
    const conn = connectorOf(item);
    switch (item.dasType) {
      case "source": {
        const ru = radioUnitPorts(item);
        const legacyCables = cables.filter((c) => c.from === item.id && !c.fromUnitId && !ru.some((p) => p.id === c.port));
        const physical = usesRadioUnitPorts(item);
        // a BTS without radio units keeps its historical outputs: one per cable plus one free
        const count = legacyCables.length + (physical ? 0 : 1);
        const legacy = Array.from({ length: count }, (_, i) =>
          base(item, `out${i + 1}`, { direction: "out", role: physical ? "legacy-bts-output" : "bts-output", legacy: true }, {
            name: physical ? `BTS out ${i + 1} (legacy)` : `Out ${i + 1}`,
            connector: null,
          }));
        ports = [...ru, ...legacy];
        break;
      }
      case "splitter": {
        const model = catalogue.splitters[item.partId];
        if (item.partId && !model) issues.push({ level: "warning", text: `${item.name}: splitter model "${item.partId}" is not in the catalogue; 2 outputs assumed` });
        const ways = whole(model?.ways, 2, 64) ? Number(model.ways) : 2;
        if (model && !whole(model.ways, 2, 64)) issues.push({ level: "error", text: `${item.name}: splitter model ${model.name || model.id} has an invalid number of outputs` });
        const band = { fromMHz: num(model?.fromMHz), toMHz: num(model?.toMHz), maxPowerW: num(model?.maxPowerW), connector: conn };
        ports = [
          base(item, "in", { direction: "in", role: "input" }, band),
          ...Array.from({ length: ways }, (_, i) => base(item, `out${i + 1}`, { direction: "out", role: "output" }, band)),
        ];
        break;
      }
      case "coupler": {
        const model = catalogue.couplers[item.partId];
        const band = { fromMHz: num(model?.fromMHz), toMHz: num(model?.toMHz), maxPowerW: num(model?.maxPowerW), connector: conn };
        ports = [
          base(item, "in", { direction: "in", role: "input" }, band),
          base(item, "through", { direction: "out", role: "through" }, band),
          base(item, "tap", { direction: "out", role: "tap" }, band),
        ];
        break;
      }
      case "combiner": {
        const model = catalogue.inline[item.partId];
        if (model?.inputs != null && !whole(model.inputs, 1, 64))
          issues.push({ level: "error", text: `${item.name}: combiner model ${model.name || model.id} has an invalid number of inputs` });
        const ins = combinerInputCount(model);
        const outs = combinerOutputCount(model);
        const all = { fromMHz: num(model?.fromMHz), toMHz: num(model?.toMHz), maxPowerW: num(model?.maxPowerW), connector: conn };
        ports = [
          ...combinerInputIds(ins).map((id, i) => {
            const own = model?.inputBands?.[i];
            return base(item, id, { direction: "in", role: "combiner-input" }, {
              ...all,
              ...(own && { fromMHz: num(own.fromMHz), toMHz: num(own.toMHz) }),
            });
          }),
          ...(outs > 1 ? Array.from({ length: outs }, (_, i) => `out${i + 1}`) : ["out"]).map((id) =>
            base(item, id, { direction: "out", role: "combiner-output" }, all)),
        ];
        break;
      }
      case "riser": {
        const model = catalogue.risers[item.partId];
        const channels = riserChannels(plan, item);
        if (new Set(channels.map((channel) => channel.id)).size !== channels.length ||
            new Set(channels.map((channel) => channel.sequence)).size !== channels.length ||
            channels.filter((channel) => channel.primary).length !== 1)
          issues.push({ level: "error", code: "shaft-channel-identity", text: `${item.name}: duplicate or invalid riser channel identities.` });
        ports = channels.flatMap((channel) => ["in", "out"].map((direction) => {
          const physical = channel.primary && !item.logicalRiser;
          const name = direction === "in" ? "In" : "Out";
          const portId = riserPortId(channel, direction);
          return base(item, portId, {
            direction, role: `riser-${direction}`, channelId: channel.id,
            primaryChannel: channel.primary === true,
            ...(!physical && { virtual: true, connector: null }),
            pairedPortId: riserPortId(channel, direction === "in" ? "out" : "in"),
            enabled: channel.enabled !== false && item.portSettings?.[portId]?.enabled !== false,
            maxCables: 1,
          }, {
            name: channels.length > 1 ? `${channel.name} · ${name}` : direction === "in" ? "In (from floor)" : "Out (to floor)",
            ...(physical && { maxPowerW: num(model?.maxPowerW), connector: conn }),
          });
        }));
        break;
      }
      default:
        ports = [];
    }
  }
  // future equipment: an explicit list of port definitions on the record
  if (!isRiser(item) && Array.isArray(item.physicalPorts))
    ports = item.physicalPorts
      .filter((p) => text(p?.id) && PORT_DIRECTIONS.includes(p.direction))
      .map((p) => base(item, text(p.id), { direction: p.direction, role: text(p.role) || "port" }, {
        name: text(p.name), connector: text(p.connector) || null, fromMHz: num(p.fromMHz), toMHz: num(p.toMHz), maxPowerW: num(p.maxPowerW),
      }));
  return { ports, issues };
}

// ---------------------------------------------------------------- the index

const cache = new WeakMap();

/** Ports, endpoints and occupancy of the whole network, cached per plan object. */
export function portIndex(plan) {
  const cables = cellularOf(plan).cables;
  const hit = cache.get(plan);
  if (hit && hit.sources === plan.sources && hit.rawCables === plan.cellular?.cables && hit.shafts === plan.cellular?.physicalShafts && hit.count === cables.length && hit.sourceCount === (plan.sources || []).length)
    return hit.index;
  const index = buildIndex(plan, cables);
  if (plan && typeof plan === "object")
    cache.set(plan, { sources: plan.sources, rawCables: plan.cellular?.cables, shafts: plan.cellular?.physicalShafts, count: cables.length, sourceCount: (plan.sources || []).length, index });
  return index;
}

function buildIndex(plan, cables) {
  const catalogue = dasCatalogue(plan);
  const components = new Map((plan.sources || []).filter((s) => s.kind === "das" || s.kind === "cellular").map((s) => [s.id, s]));
  const ports = new Map();
  const definitionIssues = [];
  for (const item of components.values()) {
    const d = definePorts(plan, item, catalogue, cables);
    ports.set(item.id, d.ports);
    definitionIssues.push(...d.issues.map((i) => ({ ...i, componentId: item.id })));
  }
  const shaftById = new Map(physicalShafts(plan).map((shaft) => [shaft.id, shaft]));
  const ends = new Map(cables.map((c) => [c.id, { from: null, to: null }]));
  const name = (id) => components.get(id)?.name || "?";

  // source side, per start component, in drawing order
  const byFrom = new Map();
  for (const c of cables) (byFrom.get(c.from) || byFrom.set(c.from, []).get(c.from)).push(c);
  for (const [componentId, list] of byFrom) {
    const item = components.get(componentId);
    const outs = (ports.get(componentId) || []).filter(isOut);
    const taken = new Set();
    const pending = [];
    for (const c of list) {
      const end = { componentId, radioUnitId: text(c.fromUnitId) || null, portId: text(c.port) || null, status: "", port: null };
      ends.get(c.id).from = end;
      if (!item) {
        Object.assign(end, { status: "missing-component", text: "the start equipment no longer exists" });
        continue;
      }
      if (!outs.length) {
        Object.assign(end, { status: "invalid-direction", text: `${name(componentId)} has no output port: a cable cannot start there` });
        continue;
      }
      if (end.radioUnitId) {
        if (item.dasType !== "source") {
          Object.assign(end, { status: "wrong-owner", text: `${name(componentId)} is not a BTS: it has no radio units` });
          continue;
        }
        if (!radioUnitsOf(item).some((u) => u.id === end.radioUnitId)) {
          Object.assign(end, { status: "missing-unit", text: `the radio unit of this cable no longer exists in ${name(componentId)}` });
          continue;
        }
        const p = outs.find((x) => x.id === end.portId);
        if (!p) Object.assign(end, { status: "missing-port", text: `port ${end.portId || "(none)"} no longer exists on its radio unit` });
        else if (p.radioUnitId !== end.radioUnitId) Object.assign(end, { status: "wrong-owner", port: p, text: `port ${p.name} belongs to ${p.unitName}, not to this cable's radio unit` });
        else {
          Object.assign(end, { status: "explicit", port: p });
          taken.add(p.id);
        }
        continue;
      }
      const ru = end.portId && outs.find((x) => x.id === end.portId && x.radioUnitId);
      if (ru) {
        // a radio unit port without its unit: the port id names the unit unambiguously
        Object.assign(end, { status: "resolved", radioUnitId: ru.radioUnitId, port: ru, text: "radio unit taken from the port" });
        taken.add(ru.id);
        continue;
      }
      const p = end.portId && outs.find((x) => x.id === end.portId && !x.radioUnitId);
      if (p && (isRiser(item) || !taken.has(p.id))) {
        Object.assign(end, { status: p.legacy ? "legacy" : "explicit", port: p });
        taken.add(p.id);
      } else if (isRiser(item) && end.portId && (item.logicalRiser || outs.length > 1 || end.portId.startsWith("out:")) && end.portId !== "out1") {
        Object.assign(end, { status: "missing-port", text: `port ${end.portId} no longer exists on ${name(componentId)}` });
      } else pending.push(end);
    }
    // cables saved before ports existed take the free ports in drawing order
    for (const end of pending) {
      const free = outs.find((x) => !x.radioUnitId && !taken.has(x.id) && (!isRiser(item) || x.primaryChannel));
      if (free) {
        Object.assign(end, { status: free.legacy ? "legacy" : "resolved", port: free, portId: free.id });
        taken.add(free.id);
      } else
        Object.assign(end, {
          status: "missing-port",
          text: usesRadioUnitPorts(item)
            ? `${name(componentId)} uses radio unit ports: choose the radio unit port this cable starts at`
            : `${name(componentId)} has more cables than outputs`,
        });
    }
  }

  // destination side
  for (const c of cables) {
    const item = components.get(c.to);
    const end = { componentId: c.to, radioUnitId: null, portId: text(c.toPort) || null, status: "", port: null };
    ends.get(c.id).to = end;
    if (!item) {
      Object.assign(end, { status: "missing-component", text: "the end equipment no longer exists" });
      continue;
    }
    const all = ports.get(c.to) || [];
    const ins = all.filter(isIn);
    if (end.portId) {
      const p = ins.find((x) => x.id === end.portId);
      if (p) Object.assign(end, { status: "explicit", port: p });
      else if (all.some((x) => x.id === end.portId))
        Object.assign(end, { status: "invalid-direction", text: `port ${defaultPortName(end.portId)} of ${name(c.to)} is an output` });
      else Object.assign(end, { status: "missing-port", text: `port ${end.portId} no longer exists on ${name(c.to)}` });
    } else if (!ins.length) Object.assign(end, { status: "invalid-direction", text: `${name(c.to)} has no input port` });
    else if (ins.length === 1 || isRiser(item)) {
      const port = isRiser(item) ? ins.find((p) => p.primaryChannel) : ins[0];
      Object.assign(end, { status: "resolved", port, portId: port.id });
    }
    else Object.assign(end, { status: "ambiguous", text: `${name(c.to)} has ${ins.length} inputs and this older cable does not say which one it uses` });
  }

  // occupancy, from the cables only
  const occupancy = new Map();
  for (const c of cables)
    for (const side of ["from", "to"]) {
      const end = ends.get(c.id)[side];
      if (end?.port) {
        const k = key(end.componentId, end.port.id);
        (occupancy.get(k) || occupancy.set(k, []).get(k)).push(c.id);
      }
    }
  return { catalogue, components, ports, ends, occupancy, cables, cableById: new Map(cables.map((c) => [c.id, c])), definitionIssues, shaftById };
}

// ---------------------------------------------------------------- reading

const componentOf = (plan, itemOrId) =>
  typeof itemOrId === "string" ? portIndex(plan).components.get(itemOrId) : itemOrId;

/**
 * The ports of a component with their state:
 *   cableIds, cableId (the first), connected: { cableId, componentId, componentName,
 *   radioUnitId, unitName, portId, portName } | null,
 *   state: "free" | "connected" | "disabled" | "conflict"
 */
export function componentPorts(plan, itemOrId) {
  const item = componentOf(plan, itemOrId);
  if (!item) return [];
  const index = portIndex(plan);
  const defined = index.ports.get(item.id) || definePorts(plan, item, index.catalogue, index.cables).ports;
  return defined.map((p) => {
    const cableIds = index.occupancy.get(key(item.id, p.id)) || [];
    const cable = cableIds[0] ? index.cableById.get(cableIds[0]) : null;
    const other = cable ? index.ends.get(cable.id)[cable.from === item.id && index.ends.get(cable.id).from.port?.id === p.id ? "to" : "from"] : null;
    const otherItem = other ? index.components.get(other.componentId) : null;
    return {
      ...p,
      cableIds,
      cableId: cableIds[0] || null,
      connected: cable
        ? {
            cableId: cable.id,
            componentId: other.componentId,
            componentName: otherItem?.name || "?",
            radioUnitId: other.port?.radioUnitId || other.radioUnitId || null,
            unitName: other.port?.unitName || null,
            portId: other.port?.id || other.portId || null,
            portName: other.port?.name || (other.status === "ambiguous" ? "input not chosen" : null),
          }
        : null,
      state: cableIds.length > p.maxCables ? "conflict" : cableIds.length ? (p.enabled ? "connected" : "disabled") : p.enabled ? "free" : "disabled",
    };
  });
}

/** One port of a component, with its state, or null. */
export function findPort(plan, componentId, portId) {
  return componentPorts(plan, componentId).find((p) => p.id === portId) || null;
}

/** Cables that are connected to the component but not to one of its defined ports (older or ambiguous cables). */
export function unassignedCables(plan, componentId) {
  const index = portIndex(plan);
  return index.cables
    .filter((c) => c.from === componentId || c.to === componentId)
    .map((c) => ({ cable: c, side: c.from === componentId ? "from" : "to", end: index.ends.get(c.id)[c.from === componentId ? "from" : "to"] }))
    .filter(({ end }) => !end.port);
}

/** Both endpoints of a cable: { from, to }, each { componentId, radioUnitId, portId, status, port, text }. */
export function cableEndpoints(plan, cableOrId) {
  const id = typeof cableOrId === "string" ? cableOrId : cableOrId?.id;
  const index = portIndex(plan);
  const found = index.ends.get(id);
  if (found) return found;
  // a cable not (yet) in the plan, e.g. a proposal
  const cable = typeof cableOrId === "string" ? null : cableOrId;
  if (!cable) return { from: null, to: null };
  return buildIndex(plan, [...index.cables, cable]).ends.get(cable.id);
}

/** "BTS-01 / RU-02 / P1", "COM-01 / In 2", or the component name only. */
export function endpointLabel(plan, end) {
  if (!end) return "?";
  const item = portIndex(plan).components.get(end.componentId);
  const parts = [item?.name || "(deleted equipment)"];
  if (end.port?.radioUnitId || end.radioUnitId) {
    const unit = radioUnitsOf(item).find((u) => u.id === (end.port?.radioUnitId || end.radioUnitId));
    parts.push(text(unit?.name) || "(deleted radio unit)");
  }
  if (end.port) parts.push(end.port.name);
  else if (end.status === "ambiguous") parts.push("input not chosen");
  else if (end.portId) parts.push(`${end.portId} (missing)`);
  return parts.join(" / ");
}

export const endpointOk = (end) => Boolean(end && OK_STATUSES.includes(end.status));

// ---------------------------------------------------------------- validation

function reachableFrom(cables, start, ignoreCableId) {
  const seen = new Set([start]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of cables)
      if (c.id !== ignoreCableId && seen.has(c.from) && !seen.has(c.to)) {
        seen.add(c.to);
        grew = true;
      }
  }
  return seen;
}

function graphCables(index) {
  return index.cables.map((c) => {
    const ends = index.ends.get(c.id);
    return { id: c.id, from: rfComponentId(c.from, ends.from?.port), to: rfComponentId(c.to, ends.to?.port) };
  });
}

function shaftTransitionProblem(plan, a, b, from, to, cable) {
  if (!isRiser(a) || !isRiser(b) || a.floorId === b.floorId) return null;
  if (a.shaftId && b.shaftId && a.shaftId !== b.shaftId)
    return "A cross-floor cable must use entries of the same physical shaft. Join different shafts on a shared floor.";
  const managed = a.logicalRiser || b.logicalRiser || physicalShafts(plan).some((s) => s.channels && (s.id === a.shaftId || s.id === b.shaftId));
  if (!managed) return null;
  if (!a.shaftId || a.shaftId !== b.shaftId) return "Assign both risers to the same physical shaft first.";
  if (from?.channelId !== to?.channelId) return "Choose matching feeder channels at both shaft entries.";
  const floors = floorsByElevation(plan);
  const i = floors.findIndex((floor) => floor.id === a.floorId);
  const j = floors.findIndex((floor) => floor.id === b.floorId);
  if (i < 0 || j < 0 || Math.abs(i - j) !== 1)
    return cable?.continuousFeederId
      ? "This feeder is missing an intermediate shaft entry."
      : "Use Route through shaft to include each intermediate shaft entry.";
  return null;
}

const overlap = (a, b) => a.fromMHz <= b.toMHz && b.fromMHz <= a.toMHz;
const known = (p) => p.fromMHz != null && p.toMHz != null;

// Engineering checks between two ports (warnings and unknown specifications).
function compatibility(plan, a, b, cableModel, cable) {
  const warnings = [];
  const unknowns = [];
  const label = (p) => [p.unitName, p.name].filter(Boolean).join(" ");
  if (a.connector && b.connector && !(cable?.fromConnector && cable?.toConnector)) {
    if (connectorFamily(a.connector) !== connectorFamily(b.connector))
      warnings.push(`Connectors differ: ${label(a)} is ${a.connector}, ${label(b)} is ${b.connector}. The cable needs matching connectors at each end or an adaptor.`);
  } else if (!a.connector || !b.connector)
    unknowns.push(`Connector type of ${!a.connector ? label(a) : label(b)} is not recorded: compatibility not checked.`);
  for (const [port, fitted] of [[a, cable?.fromConnector], [b, cable?.toConnector]]) {
    if (!port.connector) continue;
    if (fitted) {
      const gender = connectorGender(port.connector);
      const endGender = connectorGender(fitted);
      if (connectorFamily(fitted) !== connectorFamily(port.connector) || (gender && gender === endGender))
        warnings.push(`Cable end ${fitted} does not mate with ${label(port)} (${port.connector}).`);
      else if (!gender || !endGender)
        unknowns.push(`Connector gender at ${label(port)} is not recorded: mating is not fully checked.`);
    } else if (cableModel?.connectorFamily && connectorFamily(port.connector) !== connectorFamily(cableModel.connectorFamily))
      warnings.push(`${cableModel.name || "The cable"} has ${cableModel.connectorFamily} connectors; ${label(port)} is ${port.connector}.`);
  }
  if (known(a) && known(b)) {
    if (!overlap(a, b))
      warnings.push(`Frequency ranges do not overlap: ${label(a)} ${a.fromMHz}–${a.toMHz} MHz, ${label(b)} ${b.fromMHz}–${b.toMHz} MHz.`);
  } else unknowns.push(`Frequency range of ${!known(a) ? label(a) : label(b)} is not specified: compatibility not checked.`);
  if (a.radioUnitId && b.maxPowerW != null) {
    const item = portIndex(plan).components.get(a.componentId);
    const unit = radioUnitsOf(item).find((u) => u.id === a.radioUnitId);
    const power = unit ? radioUnitPower(normalizeRadioUnit(unit)) : null;
    if (power && Number.isFinite(power.dbm) && power.dbm > wattsToDbm(b.maxPowerW))
      warnings.push(`${label(a)} output (${power.dbm.toFixed(1)} dBm, ${power.basis}) is above the ${b.maxPowerW} W rating of ${label(b)}.`);
  }
  return { warnings, unknowns };
}

/**
 * Whether a new (or reconnected) cable from one port to another is valid.
 * from / to: { componentId, radioUnitId?, portId }.
 * Returns { errors, warnings, unknowns, from, to } with the resolved port descriptors.
 */
export function connectionCheck(plan, from, to, { ignoreCableId = null, cableId: cableModelId = null } = {}) {
  const index = portIndex(plan);
  const errors = [];
  const a = index.components.get(from?.componentId);
  const b = index.components.get(to?.componentId);
  const nameA = a?.name || "the start";
  const nameB = b?.name || "the end";
  if (!a) errors.push("The start equipment no longer exists.");
  if (!b) errors.push("The end equipment no longer exists.");
  if (a && b && a.id === b.id) errors.push("A cable needs two different pieces of equipment.");
  if (errors.length) return { errors, warnings: [], unknowns: [] };
  const portsA = componentPorts(plan, a);
  const portsB = componentPorts(plan, b);
  let pa = portsA.find((p) => p.id === from.portId) || null;
  const pb = portsB.find((p) => p.id === to.portId) || null;
  if (from.radioUnitId) {
    if (a.dasType !== "source") errors.push(`${nameA} is not a BTS: it has no radio units.`);
    else if (!radioUnitsOf(a).some((u) => u.id === from.radioUnitId)) errors.push(`The radio unit no longer exists in ${nameA}.`);
    else if (pa && pa.radioUnitId !== from.radioUnitId) errors.push(`Port ${pa.name} does not belong to that radio unit.`);
  }
  if (!pa) errors.push(from.portId ? `${nameA} has no port ${from.portId}.` : `Choose the port of ${nameA} the cable starts at.`);
  if (!pb) errors.push(to.portId ? `${nameB} has no port ${to.portId}.` : `Choose the port of ${nameB} the cable ends at.`);
  if (errors.length) return { errors, warnings: [], unknowns: [] };
  if (!isOut(pa) && !isOut(pb)) errors.push("Both ends are inputs: an input is fed from an output.");
  else if (!isIn(pa) && !isIn(pb)) errors.push("Both ends are outputs: an output joins an input.");
  else if (!isOut(pa) || !isIn(pb)) errors.push(`The cable must run from an output to an input (${nameA} ${pa.name} → ${nameB} ${pb.name}).`);
  if (usesRadioUnitPorts(a) && !pa.radioUnitId && !(ignoreCableId && pa.cableIds.includes(ignoreCableId)))
    errors.push(`${nameA} uses radio unit ports: choose a radio unit port instead of a legacy BTS output.`);
  const describe = (p, item) => [item.name, p.unitName, p.name].filter(Boolean).join(" / ");
  for (const [p, item] of [[pa, a], [pb, b]]) {
    if (!p.enabled) errors.push(p.unitEnabled === false ? `${describe(p, item)}: the radio unit is switched off.` : `${describe(p, item)} is disabled.`);
    const others = p.cableIds.filter((id) => id !== ignoreCableId);
    if (others.length >= p.maxCables) {
      const other = componentPorts(plan, item).find((x) => x.id === p.id)?.connected;
      errors.push(`${describe(p, item)} is already used${other ? ` (${other.componentName}${other.portName ? ` ${other.portName}` : ""})` : ""}.`);
    }
  }
  const transition = shaftTransitionProblem(plan, a, b, pa, pb);
  if (transition) errors.push(transition);
  if (reachableFrom(graphCables(index), rfComponentId(b.id, pb), ignoreCableId).has(rfComponentId(a.id, pa))) errors.push("That cable would close a loop.");
  const warnings = [];
  if (index.cables.some((c) => c.id !== ignoreCableId && c.from === a.id && c.to === b.id))
    warnings.push(`${nameA} and ${nameB} are already joined by another cable.`);
  const cableModel = cableModelId ? index.catalogue.cables[cableModelId] : null;
  const compat = compatibility(plan, pa, pb, cableModel, index.cables.find((cable) => cable.id === ignoreCableId));
  return { errors, warnings: [...warnings, ...compat.warnings], unknowns: compat.unknowns, from: pa, to: pb };
}

function findCycles(cables) {
  const next = new Map();
  for (const c of cables) (next.get(c.from) || next.set(c.from, []).get(c.from)).push(c.to);
  const state = new Map();
  const inCycle = new Set();
  const visit = (id, path) => {
    state.set(id, 1);
    for (const to of next.get(id) || []) {
      if (state.get(to) === 1) path.slice(path.indexOf(to)).forEach((x) => inCycle.add(x));
      else if (!state.get(to)) visit(to, [...path, to]);
    }
    state.set(id, 2);
  };
  for (const id of next.keys()) if (!state.get(id)) visit(id, [id]);
  return inCycle;
}

/**
 * Every problem of the saved network: [{ level: "error" | "warning" | "unknown",
 * cableId?, componentId?, text }]. Errors are physically invalid; warnings are
 * engineering concerns; unknowns are specifications that are not recorded.
 */
export function networkIssues(plan) {
  const index = portIndex(plan);
  const hit = issueCache.get(index);
  if (hit) return hit;
  const out = [...index.definitionIssues];
  const name = (id) => index.components.get(id)?.name || "?";
  const add = (level, textValue, extra = {}) => out.push({ level, text: textValue, ...extra });
  for (const c of index.cables) {
    const { from, to } = index.ends.get(c.id);
    const label = `${endpointLabel(plan, from)} → ${endpointLabel(plan, to)}`;
    for (const end of [from, to]) {
      if (!end || OK_STATUSES.includes(end.status)) continue;
      add(end.status === "ambiguous" ? "warning" : "error", `${label}: ${end.text}.`, { cableId: c.id, code: end.status });
    }
    if (c.from === c.to) add("error", `${label}: a cable joins a part to itself.`, { cableId: c.id, code: "self" });
    const transition = shaftTransitionProblem(plan, index.components.get(c.from), index.components.get(c.to), from?.port, to?.port, c);
    if (transition) add(c.continuousFeederId ||
      [from, to].some((end) => index.components.get(end?.componentId)?.logicalRiser ||
        end?.port?.channelId && !end.port.primaryChannel) ? "error" : "warning",
      transition, { cableId: c.id, code: "shaft-transition" });
    if (c.specifiedLengthM != null && (!Number.isFinite(c.specifiedLengthM) || c.specifiedLengthM < 0))
      add("error", `${label}: invalid specified cable length.`, { cableId: c.id, code: "cable-length" });
    for (const end of [from, to])
      if (end?.port && !end.port.enabled)
        add(end.port.virtual || index.shaftById.get(index.components.get(end.componentId)?.shaftId)?.channels ? "error" : "warning", `${label}: connected to a disabled port (${end.port.unitEnabled === false ? "radio unit switched off" : "port disabled"}).`, { cableId: c.id, code: "disabled" });
    if (from?.port && to?.port) {
      const compat = compatibility(plan, from.port, to.port, index.catalogue.cables[c.cableId], c);
      compat.warnings.forEach((w) => add("warning", `${label}: ${w}`, { cableId: c.id, code: "compatibility" }));
      compat.unknowns.forEach((w) => add("unknown", `${label}: ${w}`, { cableId: c.id, code: "unknown" }));
    }
  }
  const shaftFeeds = new Map();
  for (const [id, segments] of physicalFeederGroups(index.cables)) {
    const first = segments[0];
    if (first.continuousFeederId) for (let i = 0; i < segments.length; i++) {
      const c = segments[i];
      const prior = segments[i - 1];
      const sameChannel = !prior || index.ends.get(prior.id)?.to?.port?.pairedPortId === index.ends.get(c.id)?.from?.port?.id;
      if (c.continuousFeederId !== id || c.feederSegment !== i + 1 || c.feederSegmentCount !== segments.length ||
          c.cableId !== first.cableId || (prior && (prior.to !== c.from || !sameChannel)))
        add("error", "The continuous feeder is missing a segment or has mismatched channels or cable types.", { cableId: c.id, code: "feeder-continuity" });
      if (i > 0 && i < segments.length - 1 && Number(c.connectors ?? 2) !== 0)
        add("error", "A continuous feeder has a connector at an intermediate shaft entry.", { cableId: c.id, code: "feeder-connectors" });
    }
    for (const c of segments) {
      const a = index.components.get(c.from);
      const b = index.components.get(c.to);
      if (!isRiser(a) || !isRiser(b) || a.floorId === b.floorId) continue;
      const shaft = index.shaftById.get(a.shaftId);
      if (!shaft || a.shaftId !== b.shaftId) {
        if (c.continuousFeederId || a.logicalRiser || b.logicalRiser)
          add("warning", "Assign a physical shaft to the crossing.", { cableId: c.id, code: "shaft-missing" });
        continue;
      }
      const feeders = shaftFeeds.get(shaft.id) || new Map();
      if (!feeders.has(id)) feeders.set(id, c);
      shaftFeeds.set(shaft.id, feeders);
      if (shaft.status === "unavailable" || shaft.status !== "verified" || [a, b].some((entry) => entry.positionStatus !== "verified"))
        add("warning", `${shaft.name}: verify the shaft and both entry positions before installation.`, { cableId: c.id, code: "shaft-unverified" });
      if (shaft.permittedCableTypes?.filter(Boolean).length && !shaft.permittedCableTypes.includes(c.cableId))
        add("error", `${shaft.name} does not permit cable type ${c.cableId}.`, { cableId: c.id, code: "shaft-cable-type" });
      if (!c.continuousFeederId && Number(c.connectors ?? 2) > 0)
        add("info", `${shaft.name}: review modeled connectors if this crossing is a continuous coaxial feeder.`, { cableId: c.id, code: "shaft-connector-review" });
    }
  }
  for (const [id, feeders] of shaftFeeds) {
    const shaft = index.shaftById.get(id);
    const cableId = feeders.values().next().value.id;
    if (shaft.maxFeeders != null && feeders.size > shaft.maxFeeders)
      add("error", `${shaft.name} exceeds its configured feeder capacity.`, { cableId, code: "shaft-capacity" });
    const diameters = [...feeders.values()].map((c) => index.catalogue.cables[c.cableId]?.dimensions?.diameterMm);
    if (shaft.usableAreaM2 > 0 && diameters.every((d) => Number.isFinite(d) && d > 0) &&
        diameters.reduce((sum, d) => sum + Math.PI * (d / 2000) ** 2, 0) > shaft.usableAreaM2)
      add("error", `${shaft.name} exceeds its configured usable cable area.`, { cableId, code: "shaft-cable-fill" });
  }
  for (const [k, ids] of index.occupancy) {
    const [componentId, portId] = k.split("\u0000");
    const port = (index.ports.get(componentId) || []).find((p) => p.id === portId);
    if (port && ids.length > port.maxCables)
      add("error", `${name(componentId)} ${port.name} is used by ${ids.length} cables (one physical cable per port).`, { componentId, code: "occupied" });
  }
  const cycle = findCycles(graphCables(index));
  if (cycle.size) {
    const labels = new Map([...index.ports].flatMap(([id, ports]) => ports.map((p) => [rfComponentId(id, p), name(id)])));
    add("error", `The cables form a loop through ${[...new Set([...cycle].map((id) => labels.get(id) || name(id)))].join(", ")}.`, { code: "loop" });
  }
  issueCache.set(index, out);
  return out;
}
const issueCache = new WeakMap();

// ---------------------------------------------------------------- RF readiness

/**
 * Whether the network can be evaluated at all, independent of any carrier.
 * { ready, problems, warnings, assumptions }. Problems are physically invalid
 * networks (broken endpoints, occupied ports, loops), equipment fed on several
 * inputs without a multi-input transfer model, and radio unit ports that carry
 * a cable but no carrier. Carrier-specific problems (power allocation,
 * carrier mapping, passbands, combinations) are reported per carrier by
 * rfSignals.js, so one carrier's mistake never blocks another carrier.
 */
export function rfReadiness(plan) {
  const index = portIndex(plan);
  const hit = readinessCache.get(index);
  if (hit) return hit;
  const issues = networkIssues(plan);
  const problems = issues.filter((i) => i.level === "error").map((i) => i.text);
  const warnings = issues.filter((i) => i.level === "warning").map((i) => i.text);
  const name = (id) => index.components.get(id)?.name || "?";
  const disabled = [];
  const incoming = new Map();
  const unassigned = [];
  for (const c of index.cables) {
    const { from, to } = index.ends.get(c.id);
    if ((from?.port && !from.port.enabled) || (to?.port && !to.port.enabled)) disabled.push(c);
    incoming.set(c.to, (incoming.get(c.to) || 0) + 1);
    const port = from?.port;
    if (port?.radioUnitId && port.enabled) {
      const unit = radioUnitsOf(index.components.get(c.from)).find((u) => u.id === port.radioUnitId);
      const carried = (unit?.carrierAssignments || []).some((a) => a.enabled !== false && (a.portIds || []).includes(port.id));
      if (!carried) unassigned.push(`${name(c.from)} / ${port.unitName} ${port.name}`);
    }
  }
  for (const [id, n] of incoming)
    if (n > 1) {
      const item = index.components.get(id);
      // an antenna's RF ports stay separate (one cable each, checked as occupancy)
      if (!item || item.kind === "cellular") continue;
      const ports = componentPorts(plan, item);
      if (!supportsMultiInput(item, index.catalogue, ports))
        problems.push(`${name(id)}: ${n} inputs are connected and its equipment model has no multi-input transfer data (an input-to-output loss for every connected input). Add the datasheet transfer matrix, or a user-defined engineering model, to the model.`);
    }
  if (unassigned.length)
    problems.push(`${unassigned.join(", ")}: ${unassigned.length === 1 ? "this radio unit port carries" : "these radio unit ports carry"} a cable but no carrier is assigned. Assign the carrier and its power in the radio unit, or disconnect the cable.`);
  if (disabled.length)
    warnings.push(`${disabled.length} cable${disabled.length === 1 ? " is" : "s are"} connected to a disabled port or switched-off radio unit: no signal passes there.`);
  const result = { ready: problems.length === 0, problems: [...new Set(problems)], warnings: [...new Set(warnings)] };
  readinessCache.set(index, result);
  return result;
}
const readinessCache = new WeakMap();

/** The prediction / budget problems from the network topology, worded for the run panel. */
export const rfTopologyProblems = (plan) =>
  rfReadiness(plan).problems.map((p) => `RF calculation unavailable: ${p}`);

/**
 * The cables as the RF worker gets them. A destination port that is the
 * component's only input says nothing more than the older cable did, so it is
 * left out: recording it does not make a saved prediction out of date.
 */
export function rfCables(plan) {
  const index = portIndex(plan);
  return index.cables.map((raw) => {
    // how the route was drawn is not an RF input: its geometry is (points)
    // eslint-disable-next-line no-unused-vars
    const { routeMode, fromConnector, toConnector, ...c } = raw;
    if (c.toPort == null) return c;
    const ins = (index.ports.get(c.to) || []).filter(isIn);
    if (ins.length === 1 && ins[0].id === c.toPort) {
      // eslint-disable-next-line no-unused-vars
      const { toPort, ...rest } = c;
      return rest;
    }
    return c;
  });
}

// ---------------------------------------------------------------- changing

const uidFallback = () => `cable-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/**
 * The cable record for a connection between two ports, or { problem }.
 * opts: cableId ("auto": 7/8" in the shaft or between floors, else 1/2"),
 * points (bends), connectors, extraM.
 */
export function buildConnection(plan, from, to, id = uidFallback(), { cableId = "auto", points = [], connectors = 2, extraM = 0, defaultCableId = "1/2", riserCableId = "7/8", routeMode = null } = {}) {
  const fromPort = findPort(plan, from.componentId, from.portId);
  const start = { ...from, radioUnitId: from.radioUnitId || fromPort?.radioUnitId || null };
  const check = connectionCheck(plan, start, to, { cableId });
  if (check.errors.length) return { problem: check.errors[0], check };
  const index = portIndex(plan);
  const a = index.components.get(from.componentId);
  const b = index.components.get(to.componentId);
  const riser = a.dasType === "riser" || b.dasType === "riser" || a.floorId !== b.floorId;
  const chosen = index.catalogue.cables[cableId] ? cableId : riser ? riserCableId : defaultCableId;
  return {
    check,
    cable: {
      id,
      from: a.id,
      ...(start.radioUnitId ? { fromUnitId: start.radioUnitId } : {}),
      port: check.from.id,
      to: b.id,
      toPort: check.to.id,
      cableId: chosen,
      ...(points.length ? { points } : {}),
      // how the route was drawn (direct / orthogonal / manual): presentation only
      ...(routeMode ? { routeMode } : {}),
      extraM,
      connectors,
    },
  };
}

/** The plan with a cable added; a radio unit whose ports were only implied gets them stored. */
export function withCable(plan, cable) {
  const cur = cellularOf(plan);
  const sources = cable.fromUnitId
    ? plan.sources.map((s) =>
        s.id === cable.from
          ? { ...s, radioUnits: radioUnitsOf(s).map((u) => (u.id === cable.fromUnitId && !(Array.isArray(u.ports) && u.ports.length) ? { ...u, ...portsOnly(normalizeRadioUnit(u)) } : u)) }
          : s,
      )
    : plan.sources;
  return { ...plan, sources, cellular: { ...(plan.cellular || {}), ...cur, cables: [...cur.cables, cable] } };
}
const portsOnly = (unit) => ({ ports: unit.ports, portSeq: unit.portSeq });

/**
 * Move one end of an existing cable to another port (possibly on another
 * component). Geometry, cable type, lengths and connectors stay.
 * side: "from" | "to"; endpoint: { componentId, radioUnitId?, portId }.
 * Returns { plan } or { problem }.
 */
export function reconnectCable(plan, cableId, side, endpoint) {
  const cur = cellularOf(plan);
  const cable = cur.cables.find((c) => c.id === cableId);
  if (!cable) return { problem: "That cable no longer exists." };
  if (cable.locked || cable.continuousFeederId) return { problem: "Unlock the cable or disconnect the complete continuous feeder before changing its endpoints." };
  const ends = cableEndpoints(plan, cable);
  const keep = (end) => ({ componentId: end.componentId, radioUnitId: end.port?.radioUnitId || end.radioUnitId, portId: end.port?.id || end.portId });
  const from = side === "from" ? endpoint : keep(ends.from);
  const to = side === "to" ? endpoint : keep(ends.to);
  const fromPort = findPort(plan, from.componentId, from.portId);
  const start = { ...from, radioUnitId: from.radioUnitId || fromPort?.radioUnitId || null };
  const check = connectionCheck(plan, start, to, { ignoreCableId: cableId, cableId: cable.cableId });
  if (check.errors.length) return { problem: check.errors[0], check };
  const next = { ...cable, from: start.componentId, port: check.from.id, to: to.componentId, toPort: check.to.id };
  if (start.radioUnitId) next.fromUnitId = start.radioUnitId;
  else delete next.fromUnitId;
  // bends belong to the route; moving an end to another component keeps them
  const updated = { ...plan, cellular: { ...(plan.cellular || {}), ...cur, cables: cur.cables.filter((c) => c.id !== cableId) } };
  return { plan: withCable(updated, next), check };
}

/** The plan without the given cables. */
export function withoutCables(plan, cableIds) {
  const gone = new Set(cableIds);
  const cur = cellularOf(plan);
  const feeders = new Set(cur.cables.filter((c) => gone.has(c.id) && c.continuousFeederId).map((c) => c.continuousFeederId));
  for (const cable of cur.cables) if (feeders.has(cable.continuousFeederId)) gone.add(cable.id);
  if (cur.cables.some((c) => feeders.has(c.continuousFeederId) && c.locked)) return plan;
  if (!cur.cables.some((c) => gone.has(c.id))) return plan;
  return { ...plan, cellular: { ...(plan.cellular || {}), ...cur, cables: cur.cables.filter((c) => !gone.has(c.id)) } };
}

export function patchDasCable(plan, id, fields) {
  const cables = plan.cellular?.cables || [];
  const cable = cables.find((item) => item.id === id);
  if (!cable) return plan;
  const feeder = cable.continuousFeederId;
  if (feeder && cable.locked && !Object.hasOwn(fields, "locked")) return plan;
  const type = fields.cableId;
  if (feeder && type && (dasCatalogue(plan).cables[type]?.fixedLengthM ||
      cables.some((item) => item.continuousFeederId === feeder && item.locked))) return plan;
  if (feeder && cable.feederSegment > 1 && cable.feederSegment < cable.feederSegmentCount &&
      Number(fields.connectors) > 0) return plan;
  return { ...plan, cellular: { ...plan.cellular, cables: cables.map((item) => item.id === id
    ? { ...item, ...fields }
    : feeder && type && item.continuousFeederId === feeder ? { ...item, cableId: type } : item) } };
}

/** Cables that use any of the given ports of a component (by port id). */
export function cablesOnPorts(plan, componentId, portIds) {
  const ids = new Set(portIds);
  return componentPorts(plan, componentId)
    .filter((p) => ids.has(p.id))
    .flatMap((p) => p.cableIds);
}

/** Cables that start at any port of the given radio unit. */
export function cablesOfRadioUnit(plan, componentId, unitId) {
  return portIndex(plan).cables.filter((c) => {
    if (c.from !== componentId) return false;
    const end = portIndex(plan).ends.get(c.id).from;
    return (end.port?.radioUnitId || end.radioUnitId) === unitId;
  });
}

/**
 * A part switched to another model (splitter ways, combiner inputs/outputs):
 * { plan } or { problem } when a connected port would disappear. A single
 * input "in" and the first of several inputs "in1" map onto each other, as do
 * "out" and "out1".
 */
export function withPartModel(plan, partId, modelId) {
  const part = plan.sources.find((s) => s.id === partId);
  if (!part) return { problem: "That part no longer exists." };
  const before = componentPorts(plan, part);
  const changed = { ...part, partId: modelId };
  const trial = { ...plan, sources: plan.sources.map((s) => (s.id === partId ? changed : s)) };
  const after = new Set(componentPorts(trial, changed).map((p) => p.id));
  const alias = { in: "in1", in1: "in", out: "out1", out1: "out" };
  const map = new Map();
  for (const p of before.filter((x) => x.cableIds.length)) {
    const target = after.has(p.id) ? p.id : after.has(alias[p.id]) ? alias[p.id] : null;
    if (!target) return { problem: `${part.name} ${p.name} is connected and the other model has no such port. Disconnect it first.` };
    map.set(p.id, target);
  }
  const cur = cellularOf(trial);
  const ends = portIndex(plan).ends;
  const cables = cur.cables.map((c) => {
    let next = c;
    if (c.from === partId) {
      const id = ends.get(c.id)?.from?.port?.id;
      if (id && map.get(id) !== id) next = { ...next, port: map.get(id) };
    }
    if (c.to === partId) {
      const id = ends.get(c.id)?.to?.port?.id;
      if (id && c.toPort && map.get(id) !== id) next = { ...next, toPort: map.get(id) };
    }
    return next;
  });
  return { plan: { ...trial, cellular: { ...(trial.cellular || {}), ...cur, cables } } };
}

/** Change the stored settings of one port of a part (not a radio unit port). */
export function patchPartPort(part, portId, fields) {
  const own = { ...(part.portSettings?.[portId] || {}), ...fields };
  for (const k of Object.keys(own)) if (own[k] === "" || own[k] == null) delete own[k];
  if (own.enabled === true) delete own.enabled;
  const portSettings = { ...(part.portSettings || {}), [portId]: own };
  if (!Object.keys(own).length) delete portSettings[portId];
  const next = { ...part, portSettings };
  if (!Object.keys(portSettings).length) delete next.portSettings;
  return next;
}

/**
 * Whether an edited catalogue model (splitter ways, combiner inputs/outputs)
 * would remove a port that a part of that model has connected. group:
 * "splitters" | "inline" | ...; model: the edited entry (with its id).
 * Returns the first problem or "".
 */
export function catalogueChangeProblem(plan, group, model) {
  const own = cellularOf(plan).catalogue;
  const trial = {
    ...plan,
    cellular: { ...(plan.cellular || {}), catalogue: { ...own, [group]: { ...(own[group] || {}), [model.id]: model } } },
  };
  const type = { splitters: "splitter", couplers: "coupler", inline: "combiner", risers: "riser" }[group];
  for (const node of plan.sources || []) {
    if (node.kind !== "das" || node.dasType !== type || node.partId !== model.id) continue;
    const after = new Set(componentPorts(trial, node.id).map((p) => p.id));
    const lost = componentPorts(plan, node.id).filter((p) => p.cableIds.length && !after.has(p.id));
    if (lost.length) return `${node.name} uses ${lost.map((p) => p.name).join(", ")}, which this model would no longer have. Save as a new model or disconnect those cables first.`;
  }
  return "";
}
