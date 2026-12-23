// The saved plan as the canonical RF signal-flow contract, its evaluation and
// what the rest of the application reads from it (prediction feeds, link
// budgets, readiness, Design Plan inspection). Pure and memoised per plan
// object: React renders never recalculate an unchanged network.
//
// Physical equipment and connections come from physicalPorts.js, the
// equipment transfer behaviour from equipmentTransfer.js, the logical carriers
// from Network & RF, the radio unit carriers and power from carrierMapping.js.
// Nothing calculated here is saved in the project.

import { bandEntry, bandProblems, patternFileFor } from "./antennaPattern.js";
import { carrierLabel } from "./bands.js";
import {
  allocateRadioUnitPower,
  assignmentCarrier,
  assignmentIssues,
  assignmentsOf,
  localCarrierId,
  radioUnitPortRange,
} from "./carrierMapping.js";
import { dasCatalogue } from "./dasCatalogue.js";
import { RF_ENGINE, evaluateSignalFlow } from "./engine/signalFlow.js";
import { resolveTransfer } from "./equipmentTransfer.js";
import { antennaModels, cellularAntennas, cellularOf, predictionProblems } from "./model.js";
import { componentPorts, endpointOk, portIndex, rfReadiness, rfTopologyProblems } from "./physicalPorts.js";
import { normalizeRadioUnit, radioUnitsOf, radioUnitLabel } from "./radioUnits.js";
import { cableLengthEstimated, cableLengthM, DEFAULT_SOURCE_POWER_DBM } from "./das.js";
import { isRiser, rfComponentId } from "./physicalShafts.js";

const TYPE = { source: "bts", splitter: "splitter", coupler: "coupler", combiner: "combiner", riser: "riser" };
const finite = (v) => typeof v === "number" && Number.isFinite(v);
const num = (v) => (v === "" || v == null || !Number.isFinite(Number(v)) ? null : Number(v));

// ---------------------------------------------------------------- which engine

/**
 * True when the network needs the port-aware engine: a cable from a radio unit
 * port, or a component fed by several cables. Every other network keeps the
 * legacy single-feed tree engine, so its results and saved predictions are unchanged.
 */
export function usesPortAwareRf(plan) {
  const index = portIndex(plan);
  const hit = modeCache.get(index);
  if (hit != null) return hit;
  const incoming = new Map();
  let aware = false;
  for (const c of index.cables) {
    const from = index.ends.get(c.id)?.from;
    const to = index.ends.get(c.id)?.to;
    if (c.fromUnitId || from?.port?.radioUnitId || c.continuousFeederId ||
        [from, to].some((end) => end?.port?.channelId && (!end.port.primaryChannel || index.components.get(end.componentId)?.logicalRiser))) aware = true;
    incoming.set(c.to, (incoming.get(c.to) || 0) + 1);
  }
  if (!aware) for (const n of incoming.values()) if (n > 1) aware = true;
  modeCache.set(index, aware);
  return aware;
}
const modeCache = new WeakMap();

// ---------------------------------------------------------------- the contract

/** The antenna gain at a frequency: the pattern file, the band entry, else a single-band model's gain. */
export function antennaGainAt(model, freqMHz) {
  if (!model) return null;
  const gain = patternFileFor(model, freqMHz)?.gainDbi ?? bandEntry(model, freqMHz)?.gainDbi ?? (!model.bands?.length ? model.gainDbi : undefined);
  return finite(gain) ? gain : null;
}

function contractCarriers(plan) {
  const out = cellularOf(plan).carriers.map((c) => ({
    id: c.id,
    operator: String(c.operator || "").trim() || null,
    technology: c.technology || null,
    band: c.band || null,
    dlFreqMHz: num(c.freqMHz),
    ulFreqMHz: null,
    bandwidthMHz: num(c.bandwidthMHz),
    predictionSupported: ["LTE", "NR"].includes(c.technology),
  }));
  return out;
}

/**
 * The plan as the canonical contract input (ids only: no names, notes or
 * other documentation, so renaming never changes a result or its stamp).
 * Returns { input, meta } where meta keeps what the UI needs to explain it.
 */
export function rfSignalContract(plan) {
  const index = portIndex(plan);
  const hit = contractCache.get(plan);
  if (hit && hit.index === index && hit.carriers === plan.cellular?.carriers && hit.catalogue === plan.cellular?.catalogue && hit.floors === plan.floors && hit.sectors === plan.cellular?.sectors)
    return hit.value;
  const value = buildContract(plan, index);
  contractCache.set(plan, { index, carriers: plan.cellular?.carriers, catalogue: plan.cellular?.catalogue, floors: plan.floors, sectors: plan.cellular?.sectors, value });
  return value;
}
const contractCache = new WeakMap();

function buildContract(plan, index) {
  const cfg = cellularOf(plan);
  const catalogue = dasCatalogue(plan);
  const models = antennaModels(plan);
  const carriers = contractCarriers(plan);
  const assumptions = [];
  const assignmentProblems = [];
  const components = [];
  const sources = [];
  const connectedPorts = new Set();
  for (const c of index.cables) {
    const from = index.ends.get(c.id)?.from;
    if (from?.port) connectedPorts.add(`${c.from}|${from.port.id}`);
  }
  for (const item of index.components.values()) {
    const ports = componentPorts(plan, item).map((p) => ({
      id: p.id,
      direction: p.direction,
      enabled: Boolean(p.enabled),
      ...(finite(p.fromMHz) && { fromMHz: p.fromMHz }),
      ...(finite(p.toMHz) && { toMHz: p.toMHz }),
      ...(finite(p.maxPowerW) && { maxPowerW: p.maxPowerW }),
    }));
    if (item.kind === "cellular") {
      const model = models[item.antennaModelId];
      const gainDbi = {};
      for (const carrier of carriers) if (finite(carrier.dlFreqMHz)) gainDbi[carrier.id] = antennaGainAt(model, carrier.dlFreqMHz);
      components.push({ id: item.id, type: "antenna", ...(finite(model?.maxPowerW) && { maxPowerW: model.maxPowerW }), ports, gainDbi });
      continue;
    }
    const type = TYPE[item.dasType];
    if (!type) continue;
    if (type === "bts") {
      components.push({ id: item.id, type, ports });
      continue;
    }
    const physical = componentPorts(plan, item);
    const transfer = resolveTransfer(item, catalogue, physical);
    const model = catalogue[{ splitter: "splitters", coupler: "couplers", combiner: "inline", riser: "risers" }[item.dasType]]?.[item.partId];
    if (transfer.legacy && physical.filter((p) => p.direction !== "in" && p.cableIds.length).length > 1)
      assumptions.push({ componentId: item.id, text: `${item.name}: the model has one generic insertion loss, applied to every connected output (legacy behaviour). Verify against the datasheet.` });
    if (transfer.kind === "matrix" && transfer.paths.some((p) => p.basis === "user-defined"))
      assumptions.push({ componentId: item.id, text: `${item.name}: uses a user-defined engineering transfer model, not manufacturer data.` });
    if (isRiser(item)) {
      const channelNodes = new Map();
      physical.forEach((port, i) => {
        const id = rfComponentId(item.id, port);
        const node = channelNodes.get(id) || {
          id, type, ports: [], transfer: transfer.kind === "matrix" ? { ...transfer, multiInput: false, paths: [] } : transfer,
          ...(port.primaryChannel && !item.logicalRiser && finite(model?.maxPowerW) && { maxPowerW: model.maxPowerW }),
        };
        node.ports.push(ports[i]);
        channelNodes.set(id, node);
      });
      for (const node of channelNodes.values()) {
        if (transfer.kind === "matrix")
          node.transfer.paths = transfer.paths.filter((path) => node.ports.some((port) => path.input === port.id));
        components.push(node);
      }
    } else components.push({ id: item.id, type, ...(finite(model?.maxPowerW) && { maxPowerW: model.maxPowerW }), ports, transfer });
  }

  // radio unit signals
  const extraCarriers = new Map();
  for (const item of index.components.values()) {
    if (item.kind !== "das" || item.dasType !== "source") continue;
    const ports = new Map(componentPorts(plan, item).map((p) => [p.id, p]));
    for (const raw of radioUnitsOf(item)) {
      const unit = normalizeRadioUnit(raw);
      const ranges = new Map(unit.ports.map((p) => [p.id, radioUnitPortRange(unit, p)]));
      const ratings = new Map(unit.ports.map((p) => [p.id, num(p.maxPowerW)]));
      const allocation = allocateRadioUnitPower(unit, { portRatings: ratings, portEnabled: (id) => ports.get(id)?.enabled !== false });
      for (const issue of allocation.issues)
        assignmentProblems.push({ level: issue.level, btsId: item.id, radioUnitId: unit.id, text: `${item.name} / ${unit.name || "radio unit"}: ${issue.text}` });
      for (const a of assignmentsOf(unit)) {
        const carrier = assignmentCarrier(plan, unit, a, cfg.carriers);
        const issues = assignmentIssues(plan, unit, a, { carriers: cfg.carriers, sectors: cfg.sectors, portRanges: ranges });
        const errors = issues.filter((i) => i.level === "error");
        for (const i of issues)
          assignmentProblems.push({ level: i.level, btsId: item.id, radioUnitId: unit.id, assignmentId: a.id, carrierId: a.carrierId || localCarrierId(unit),
            connected: (a.portIds || []).some((p) => connectedPorts.has(`${item.id}|${p}`)),
            text: `${item.name} / ${unit.name || "radio unit"} / ${carrier?.id && !carrier.local ? carrierLabel(cfg.carriers.find((x) => x.id === carrier.id)) : "documented carrier"}: ${i.text}` });
        if (carrier?.local && !extraCarriers.has(carrier.id))
          extraCarriers.set(carrier.id, { id: carrier.id, operator: carrier.operator, technology: carrier.technology, band: carrier.band,
            dlFreqMHz: carrier.dlFreqMHz, ulFreqMHz: carrier.ulFreqMHz, bandwidthMHz: carrier.bandwidthMHz, predictionSupported: false });
        for (const portId of a.portIds || []) {
          const pair = allocation.pairs.find((p) => p.assignmentId === a.id && p.portId === portId);
          const status = errors.length ? "invalid" : pair?.status || "invalid";
          sources.push({
            signalId: `${a.id}@${portId}`,
            carrierId: carrier?.id || a.carrierId || localCarrierId(unit),
            sectorId: a.sectorId || unit.sectorId || null,
            branch: a.branch || null,
            btsId: item.id,
            radioUnitId: unit.id,
            portId,
            origin: "radio-unit",
            configuredPowerDbm: pair?.configuredDbm ?? null,
            allocatedPowerDbm: status === "ok" ? pair.allocatedDbm : null,
            status,
            reasons: [...errors.map((e) => e.text), ...(pair?.reasons || [])],
            ...(a.sameCellCombining === "incoherent" && { sameCellCombining: "incoherent" }),
          });
        }
      }
    }
    // legacy BTS outputs: the BTS power of each carrier on every output (historical behaviour)
    const legacyOuts = [...ports.values()].filter((p) => !p.radioUnitId && p.direction !== "in" && p.cableIds.length);
    for (const carrier of carriers) {
      if (!legacyOuts.length) break;
      const stated = num(item.powerDbm?.[carrier.id]) ?? num(item.defaultPowerDbm);
      if (stated == null)
        assumptions.push({ componentId: item.id, carrierId: carrier.id, text: `${item.name}: no BTS power entered for ${carrierLabel(cfg.carriers.find((x) => x.id === carrier.id))}; the legacy default of ${DEFAULT_SOURCE_POWER_DBM} dBm is used on its legacy outputs.` });
      for (const p of legacyOuts)
        sources.push({ signalId: `legacy:${item.id}:${carrier.id}`, carrierId: carrier.id, sectorId: null, branch: null, btsId: item.id, radioUnitId: null,
          portId: p.id, origin: "legacy-bts", configuredPowerDbm: stated ?? DEFAULT_SOURCE_POWER_DBM, allocatedPowerDbm: stated ?? DEFAULT_SOURCE_POWER_DBM, status: "ok", reasons: [] });
    }
  }

  const cables = [];
  for (const c of index.cables) {
    const { from, to } = index.ends.get(c.id);
    if (!endpointOk(from) || !endpointOk(to)) continue;
    const model = catalogue.cables[c.cableId || "1/2"];
    cables.push({
      id: c.id,
      from: { componentId: rfComponentId(c.from, from.port), portId: from.port.id },
      to: { componentId: rfComponentId(c.to, to.port), portId: to.port.id },
      lengthM: cableLengthM(plan, c),
      estimated: cableLengthEstimated(plan, c),
      lossDbPer100m: model?.lossDbPer100m ?? null,
      connectors: Number.isFinite(Number(c.connectors)) ? Number(c.connectors) : 2,
      connectorLossDb: catalogue.connector?.lossDb ?? 0,
      ...(finite(num(c.extraLossDb)) && num(c.extraLossDb) > 0 && { extraLossDb: num(c.extraLossDb) }),
      ...(finite(model?.maxPowerW) && { maxPowerW: model.maxPowerW }),
    });
  }
  return {
    input: { contract: "rf-signal-flow", version: RF_ENGINE.contract, engineVersion: RF_ENGINE.version,
      carriers: [...carriers, ...extraCarriers.values()], sources, components, cables },
    meta: { assumptions, assignmentProblems },
  };
}

/**
 * The contract the worker gets for one carrier: every component and cable
 * (the topology), but only that carrier, its signals and its antenna gains,
 * so editing another carrier never makes this carrier's prediction stale.
 */
export function rfSignalContractFor(plan, carrierId) {
  const { input } = rfSignalContract(plan);
  return {
    ...input,
    carriers: input.carriers.filter((c) => c.id === carrierId),
    sources: input.sources.filter((s) => s.carrierId === carrierId),
    components: input.components.map((c) => (c.gainDbi ? { ...c, gainDbi: { [carrierId]: c.gainDbi[carrierId] ?? null } } : c)),
  };
}

// ---------------------------------------------------------------- evaluation

/** The evaluated network (all carriers, or only carrierIds), memoised per plan. */
export function rfSignalFlow(plan, { carrierIds = null } = {}) {
  const { input } = rfSignalContract(plan);
  const k = carrierIds ? [...carrierIds].sort().join("\u0000") : "*";
  let byKey = flowCache.get(input);
  if (!byKey) flowCache.set(input, (byKey = new Map()));
  if (!byKey.has(k)) byKey.set(k, evaluateSignalFlow(input, { carrierIds }));
  return byKey.get(k);
}
const flowCache = new WeakMap();

// ---------------------------------------------------------------- names

/** Display names of everything the engine reports by id. */
export function rfNames(plan) {
  const hit = namesCache.get(plan);
  if (hit) return hit;
  const names = new Map();
  for (const s of plan.sources || []) {
    if (s.name) names.set(s.id, s.name);
    if (isRiser(s)) for (const port of componentPorts(plan, s))
      if (!port.primaryChannel && port.direction === "in") names.set(rfComponentId(s.id, port), `${s.name} / ${port.name}`);
    for (const u of radioUnitsOf(s)) {
      const unit = normalizeRadioUnit(u);
      names.set(unit.id, unit.name || "radio unit");
      for (const p of unit.ports) names.set(p.id, `${unit.name || "RU"} ${p.name}`);
    }
  }
  for (const c of cellularOf(plan).carriers) names.set(c.id, carrierLabel(c));
  namesCache.set(plan, names);
  return names;
}
const namesCache = new WeakMap();

/** "BTS-01 / RU2 P1 · Airtel · 4G · 1800 MHz" */
export function signalLabel(plan, signal) {
  const names = rfNames(plan);
  const carrier = cellularOf(plan).carriers.find((c) => c.id === signal.carrierId);
  const where = signal.origin === "legacy-bts"
    ? `${names.get(signal.btsId) || "BTS"} (BTS power)`
    : `${names.get(signal.btsId) || "BTS"} / ${names.get(signal.portId) || signal.portId}`;
  const what = carrier ? carrierLabel(carrier) : [signal.operator, signal.technology, signal.band, signal.dlFreqMHz && `${signal.dlFreqMHz} MHz`, "(documented only)"].filter(Boolean).join(" · ");
  return `${where} · ${what}${signal.branch ? ` · branch ${signal.branch}` : ""}`;
}

/** An engine message with ids replaced by names. */
export function describe(plan, textValue) {
  const names = rfNames(plan);
  return String(textValue).replace(/[\w:.-]+@[\w:.-]+|legacy:[\w-]+:[\w-]+|[\w-]{6,}/g, (id) => {
    if (names.has(id)) return names.get(id);
    const at = id.indexOf("@");
    if (at > 0 && names.has(id.slice(at + 1))) return names.get(id.slice(at + 1));
    const legacy = /^legacy:(.+):(.+)$/.exec(id);
    if (legacy) return `${names.get(legacy[1]) || legacy[1]} ${names.get(legacy[2]) || ""}`.trim();
    return id;
  });
}

// ---------------------------------------------------------------- carriers

function legacyStep(step, cablesById) {
  if (step.kind === "source") return null;
  if (step.kind === "cable") {
    const cable = cablesById.get(step.cableId);
    return { kind: "cable", id: `${step.fromComponentId}->${step.toComponentId}`, edgeId: step.cableId, port: step.fromPortId, toPort: step.toPortId,
      cableId: cable?.cableId || "1/2", lengthM: step.lengthM, lossDb: step.lossDb, powerAfterDbm: step.powerAfterDbm };
  }
  if (step.kind === "connectors" || step.kind === "extra") {
    const cable = cablesById.get(step.cableId);
    return { kind: step.kind, id: cable ? `${cable.from}->${cable.to}` : step.cableId, edgeId: step.cableId, lossDb: step.lossDb, powerAfterDbm: step.powerAfterDbm };
  }
  return { kind: step.kind, id: step.componentId, inputPort: step.inputPort, port: step.outputPort, basis: step.basis, lossDb: step.lossDb, powerAfterDbm: step.powerAfterDbm };
}

/**
 * What one carrier puts on each antenna, with the combination rules applied:
 *   antennas: { id: feed } for every antenna that emits the carrier with an evaluated power
 *   emitting: Set of antenna ids physically fed with this carrier
 *   problems: blocking reasons (the carrier must not be predicted), warnings, assumptions
 * feed: { powerDbm, pathLossDb, gainDbi, eirpDbm, sectorId, sourceId, sourcePort, sourcePowerDbm,
 *         radioUnitId, signalIds, steps (legacy shape), chain (engine shape), estimated, combined? }
 */
export function carrierFeeds(plan, carrierId) {
  const flow = rfSignalFlow(plan, { carrierIds: [carrierId] });
  const hit = feedCache.get(flow);
  if (hit) return hit;
  const { meta } = rfSignalContract(plan);
  const cablesById = new Map(cellularOf(plan).cables.map((c) => [c.id, c]));
  const names = rfNames(plan);
  const name = (id) => names.get(id) || id;
  const problems = [];
  const warnings = [];
  const assumptions = meta.assumptions.filter((a) => !a.carrierId || a.carrierId === carrierId).map((a) => a.text);
  const antennas = {};
  const emitting = new Set();
  const sectors = cellularOf(plan).sectors;
  for (const p of meta.assignmentProblems.filter((x) => x.carrierId === carrierId))
    (p.level === "error" && p.connected ? problems : warnings).push(p.text);
  const connectedSignal = (s) => s.portIds.some((portId) => portIndex(plan).occupancy.get(`${s.btsId}\u0000${portId}`)?.length);
  for (const s of flow.signals) {
    if (!connectedSignal(s)) continue;
    if (["unsupported", "invalid", "unevaluated"].includes(s.status))
      problems.push(`${signalLabel(plan, s)}: ${describe(plan, s.reasons.join("; ") || s.status)}`);
  }
  for (const issue of flow.issues) {
    if (issue.level === "warning" && (!issue.carrierId || issue.carrierId === carrierId)) warnings.push(describe(plan, issue.text));
    if (issue.code === "loop" || issue.code === "invalid-cable") problems.push(describe(plan, issue.text));
  }
  for (const [antennaId, res] of Object.entries(flow.antennas)) {
    const entries = Object.entries(res.ports).flatMap(([portId, list]) => list.map((e) => ({ ...e, antennaPort: portId })));
    if (!entries.length) continue;
    emitting.add(antennaId);
    const antenna = plan.sources.find((x) => x.id === antennaId);
    const label = antenna?.name || antennaId;
    if (entries.some((e) => !e.evaluated)) {
      problems.push(`${label}: receives this carrier from a path that is not evaluated, so no power is calculated (the typed antenna power is not used in its place).`);
      continue;
    }
    const portsUsed = new Set(entries.map((e) => e.antennaPort));
    if (portsUsed.size > 1) {
      problems.push(`${label}: this carrier arrives on ${portsUsed.size} RF ports. Multi-port (MIMO) antennas are not supported by the prediction: connect one port per carrier.`);
      continue;
    }
    const sectorOf = (e) => e.sectorId || antenna?.sectorId || sectors[0]?.id;
    const sectorSet = new Set(entries.map(sectorOf));
    if (sectorSet.size > 1) {
      problems.push(`${label}: ${sectorSet.size} cells (sectors) of this carrier arrive at the same antenna; co-channel cells on one antenna are not calculated.`);
      continue;
    }
    let feed;
    if (entries.length === 1) {
      const e = entries[0];
      feed = { powerDbm: e.inputDbm, pathLossDb: e.pathLossDb, sourcePowerDbm: e.sourcePowerDbm, chain: e.chain };
    } else {
      const branches = new Set(entries.map((e) => e.branch || ""));
      const units = new Set(entries.map((e) => e.radioUnitId || e.signalId));
      const allowed = entries.every((e) => flow.signals.find((s) => s.signalId === e.signalId)?.sameCellCombining === "incoherent");
      if (branches.size > 1 || units.size < entries.length || !allowed) {
        problems.push(`${label}: ${entries.length} signals of the same cell arrive at one RF port (${entries.map((e) => name(e.radioUnitId || e.btsId)).join(", ")}). ` +
          (branches.size > 1 ? "Separate MIMO branches on one port are not calculated." : "Their phase relation is unknown, so their powers are not added. Mark each radio unit's assignment as incoherent combining if that is the engineering intent."));
        continue;
      }
      const mw = entries.reduce((sum, e) => sum + 10 ** (e.inputDbm / 10), 0);
      const power = 10 * Math.log10(mw);
      assumptions.push(`${label}: ${entries.length} radio units send the same cell; their powers are added as incoherent power (stated on each assignment).`);
      feed = { powerDbm: power, pathLossDb: null, sourcePowerDbm: null, chain: entries[0].chain, combined: entries.map((e) => ({ signalId: e.signalId, powerDbm: e.inputDbm })) };
    }
    const first = entries[0];
    const chain = feed.chain || [];
    antennas[antennaId] = {
      ...feed,
      gainDbi: first.gainDbi,
      eirpDbm: finite(first.gainDbi) ? feed.powerDbm + first.gainDbi : null,
      sectorId: sectorOf(first),
      sourceId: first.btsId,
      sourcePort: first.sourcePortId,
      radioUnitId: first.radioUnitId,
      origin: first.origin,
      signalIds: entries.map((e) => e.signalId),
      antennaPort: first.antennaPort,
      estimated: chain.some((s) => s.kind === "cable" && flow.cables[s.cableId]?.estimated),
      steps: chain.map((s) => legacyStep(s, cablesById)).filter(Boolean),
    };
  }
  const value = { carrierId, antennas, emitting, problems: [...new Set(problems)], warnings: [...new Set(warnings)], assumptions: [...new Set(assumptions)], flow };
  feedCache.set(flow, value);
  return value;
}
const feedCache = new WeakMap();

/**
 * The port-aware budget of one carrier in the legacy budget shape
 * ({ antennas, nodeInputDbm, cables, ratingsW, warnings, errors }) for the
 * existing link-budget, report and inspector consumers, plus `signalFlow`.
 */
export function portAwareBudget(plan, carrier) {
  const feeds = carrier ? carrierFeeds(plan, carrier.id) : null;
  const flow = feeds?.flow || rfSignalFlow(plan, { carrierIds: [] });
  const catalogue = dasCatalogue(plan);
  const cables = {};
  for (const c of cellularOf(plan).cables) {
    const entry = { lengthM: cableLengthM(plan, c), estimated: cableLengthEstimated(plan, c) };
    const signals = Object.values(flow.cables[c.id]?.signals || {});
    if (signals.length === 1) Object.assign(entry, { cableDb: signals[0].cableDb, connectorsDb: signals[0].connectorsDb, totalDb: signals[0].totalDb });
    cables[c.id] = entry;
  }
  const nodeInputDbm = {};
  for (const [id, comp] of Object.entries(flow.components)) if (finite(comp.compositeInDbm)) nodeInputDbm[id] = comp.compositeInDbm;
  const ratingsW = {};
  for (const item of plan.sources || []) {
    const group = { splitter: "splitters", coupler: "couplers", combiner: "inline", riser: "risers" }[item.dasType];
    const w = group && catalogue[group]?.[item.partId]?.maxPowerW;
    if (finite(w)) ratingsW[item.id] = w;
  }
  return {
    antennas: feeds?.antennas || {},
    nodeInputDbm,
    cables,
    ratingsW,
    warnings: [...(feeds?.warnings || []), ...(feeds?.assumptions || []).map((a) => `Assumption: ${a}`)],
    errors: feeds?.problems || [],
    portAware: true,
    engine: RF_ENGINE,
    signalFlow: flow,
  };
}

// ---------------------------------------------------------------- readiness

/** Everything that stops a prediction of one carrier on a port-aware network. */
export function portAwareRunProblems(plan, carrierId) {
  const c = cellularOf(plan);
  const carrier = c.carriers.find((x) => x.id === carrierId);
  if (!carrier) return ["Add a radio unit and band in the BTS settings (e.g. 3500 MHz)."];
  const out = [];
  const feeds = carrierFeeds(plan, carrierId);
  out.push(...feeds.problems.map((p) => `RF calculation: ${p}`));
  const models = antennaModels(plan);
  const fedIds = new Set(portIndex(plan).cables.map((x) => x.to));
  const antennas = cellularAntennas(plan).filter((a) => plan.floors.some((f) => f.id === a.floorId));
  if (!antennas.length) out.push("Place at least one antenna on the plan.");
  let sending = 0;
  for (const a of antennas) {
    const emits = feeds.emitting.has(a.id);
    const standalone = !fedIds.has(a.id);
    if (!emits && !standalone) continue;
    sending++;
    for (const m of bandProblems(models[a.antennaModelId], carrier.freqMHz)) out.push(`${a.name}: ${m}.`);
    if (standalone && !Number.isFinite(Number(a.inputPowerDbm))) out.push(`${a.name}: enter the power at the antenna port.`);
  }
  if (antennas.length && !sending) out.push("No antenna emits this carrier: connect a radio unit port that carries it, or place a standalone antenna.");
  return out;
}

/**
 * Everything that stops a cellular prediction of one carrier: the network
 * topology, then the carrier and its antennas (the legacy checks for a legacy
 * network, the port-aware feeds otherwise).
 */
export function cellularRunProblems(plan, carrierId) {
  const topology = rfTopologyProblems(plan);
  if (!usesPortAwareRf(plan)) return [...predictionProblems(plan, carrierId), ...topology];
  return topology.length ? topology : portAwareRunProblems(plan, carrierId);
}

export { rfReadiness, rfTopologyProblems };
