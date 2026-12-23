// Routing emits logical cable runs that share one physical feeder identity.
import { cableEndpoints, componentPorts, networkIssues } from "./physicalPorts.js";
import { dasCatalogue } from "./dasCatalogue.js";
import { cableLengthEstimated, cableLengthM, newDasPart } from "./das.js";
import {
  floorsByElevation, isRiser, migratePhysicalShafts, physicalShafts, riserChannels,
  riserPortId, shaftEntries,
} from "./physicalShafts.js";

const cablesOf = (plan) => plan.cellular?.cables || [];
const floorName = (plan, id) => plan.floors?.find((f) => f.id === id)?.name || id;

function routeEntries(plan, from, to) {
  const floors = floorsByElevation(plan);
  const start = floors.findIndex((floor) => floor.id === from.floorId);
  const end = floors.findIndex((floor) => floor.id === to.floorId);
  if (start < 0 || end < 0) return [];
  const span = floors.slice(Math.min(start, end), Math.max(start, end) + 1);
  if (span.some((floor) => floor.elevation == null || floor.elevation === "" || !Number.isFinite(Number(floor.elevation)))) return [];
  return start <= end ? span : span.reverse();
}

function freeChannel(plan, entries, channel, cable, from, to) {
  if (channel.enabled === false) return false;
  const ends = cableEndpoints(plan, cable);
  return entries.every((entry) => {
    if (entry.locked) return false;
    const ports = componentPorts(plan, entry);
    return ["in", "out"].every((direction) => {
      const id = riserPortId(channel, direction);
      const port = ports.find((p) => p.id === id);
      if (!port?.enabled) return false;
      // When the cable already ends at a riser, leave its other connection intact.
      if (entry.id === from.id && direction === "in" || entry.id === to.id && direction === "out") return true;
      const existing = entry.id === from.id ? ends?.from : entry.id === to.id ? ends?.to : null;
      return (!existing?.port || existing.port.id === id) && port.cableIds.every((id) => id === cable.id);
    });
  });
}

export function needsShaft(plan, cable) {
  const a = plan.sources.find((s) => s.id === cable?.from);
  const b = plan.sources.find((s) => s.id === cable?.to);
  if (!a || !b || a.floorId === b.floorId) return false;
  if (!isRiser(a) || !isRiser(b)) return true;
  if (!a.shaftId || a.shaftId !== b.shaftId) return false;
  return routeEntries(plan, a, b).length > 2;
}

export function shaftChoices(plan, cable, { verifiedOnly = false } = {}) {
  const a = plan.sources.find((s) => s.id === cable?.from);
  const b = plan.sources.find((s) => s.id === cable?.to);
  if (!a || !b) return [];
  const span = routeEntries(plan, a, b);
  if (span.length < 2) return [];
  const own = [a, b].filter(isRiser);
  const entries = own.length ? own.slice(0, 1) : plan.sources.filter((s) =>
    isRiser(s) && (s.floorId === a.floorId || s.floorId === b.floorId));
  const seen = new Set();
  return entries.map((entry) => ({
    entry, distance: entry.floorId === a.floorId ? Math.hypot(entry.x - a.x, entry.z - a.z)
      : 1e6 + Math.hypot(entry.x - b.x, entry.z - b.z),
  })).sort((p, q) => p.distance - q.distance).flatMap(({ entry }) => {
    const shaft = physicalShafts(plan).find((item) => item.id === entry.shaftId);
    if (shaft?.status === "unavailable" || (verifiedOnly && shaft?.status !== "verified")) return [];
    const group = entry.shaftId ? shaftEntries(plan, entry.shaftId) : [entry];
    if (own.some((item) => !group.includes(item))) return [];
    const used = group.filter((item) => span.some((floor) => floor.id === item.floorId));
    if ((shaft?.channels && used.length !== span.length) ||
        (verifiedOnly && (used.length !== span.length || used.some((item) => item.positionStatus !== "verified")))) return [];
    if (seen.has(entry.shaftId || entry.id)) return [];
    seen.add(entry.shaftId || entry.id);
    return riserChannels(plan, entry).filter((channel) => freeChannel(plan, used, channel, cable, a, b))
      .map((channel) => ({ id: entry.id, channelId: channel.id,
        label: [entry.shaftName || entry.name, floorName(plan, entry.floorId), channel.name, shaft?.status || "proposed"].join(" · ") }));
  });
}

export function routeThroughShaft(plan, cableId, {
  riserId = null, channelId = null, newId = () => crypto.randomUUID(),
} = {}) {
  const c = cablesOf(plan).find((item) => item.id === cableId);
  if (!c) return { problem: "Cable not found." };
  const a = plan.sources.find((s) => s.id === c.from);
  const b = plan.sources.find((s) => s.id === c.to);
  if (!a || !b) return { problem: "The cable is missing one of its ends." };
  if (c.locked || a.locked || b.locked) return { problem: "The cable or its equipment is locked. Unlock it before routing." };
  if (c.continuousFeederId) return { problem: "Edit the continuous feeder as a whole." };
  if (a.floorId === b.floorId) return { problem: "This cable stays on one floor." };
  const span = routeEntries(plan, a, b);
  if (span.length < 2) return { problem: "Set valid elevations for each crossed floor." };
  if (dasCatalogue(plan).cables[c.cableId]?.fixedLengthM)
    return { problem: "Select a bulk cable type before routing a continuous feeder." };
  if ((c.points || []).some((point) => ![a.floorId, b.floorId].includes(point.floorId ?? a.floorId)))
    return { problem: "Review the cable's intermediate-floor bends before using this shaft route." };

  const sourceAnchor = isRiser(a) ? a : isRiser(b) ? b : null;
  let anchor = sourceAnchor || plan.sources.find((s) => s.id === riserId);
  if (riserId && riserId !== "new" && (!isRiser(anchor) || sourceAnchor && riserId !== sourceAnchor.id))
    return { problem: "Choose a shaft entry on this cable's route." };
  if (isRiser(a) && isRiser(b) && (!a.shaftId || a.shaftId !== b.shaftId))
    return { problem: "Assign both risers to the same physical shaft first." };
  const entriesAdded = [];
  const addEntry = (floorId, position) => {
    const entry = {
      ...newDasPart({ ...plan, sources: [...plan.sources, ...entriesAdded] }, "riser", floorId, position, newId()),
      logicalRiser: true, positionStatus: "proposed",
    };
    entriesAdded.push(entry);
    return entry;
  };
  if (!anchor) anchor = addEntry(a.floorId, { x: Number(a.x) + 1, z: Number(a.z) });
  if (!anchor.shaftId && anchor.riserChannels?.length > 1)
    return { problem: "Create a building shaft from this Multi-Port Riser before routing across floors." };
  if (!span.some((floor) => floor.id === anchor.floorId)) return { problem: "Choose a shaft along the crossed floors." };
  const shaft = physicalShafts(plan).find((item) => item.id === anchor.shaftId);
  if (shaft?.status === "unavailable") return { problem: "This shaft is unavailable." };
  const group = anchor.shaftId ? shaftEntries(plan, anchor.shaftId) : [anchor];
  const matches = span.map((floor) => group.filter((entry) => entry.floorId === floor.id));
  if (matches.some((entries) => entries.length > 1)) return { problem: "Resolve duplicate shaft entries before routing." };
  if (shaft?.channels && matches.some((entries) => !entries.length))
    return { problem: "Add the missing shaft entries before routing this feeder." };

  const channels = riserChannels(plan, anchor).filter((channel) =>
    (!channelId || channel.id === channelId) && freeChannel(plan, matches.flat().filter((entry) =>
      !entriesAdded.includes(entry)), channel, c, a, b));
  if (!channels.length) return { problem: "This shaft already carries a feeder on the selected channel, or an entry is locked." };
  if (channels.length > 1) return { problem: "Choose the feeder channel for this shaft route." };
  const [channel] = channels;
  const catalogue = dasCatalogue(plan);
  const modeledJoint = matches.flat().find((entry) => {
    const loss = catalogue.risers[entry.partId]?.lossDb;
    return channel.primary && !entry.logicalRiser && loss != null && loss !== 0;
  });
  if (modeledJoint) return { problem: `${modeledJoint.name} has a modeled insertion loss. Review the physical joint before routing a continuous feeder.` };

  const entries = matches.map(([entry], index) => entry || addEntry(span[index].id, anchor));
  const shaftId = anchor.shaftId || newId();
  const shaftName = anchor.shaftName || `Shaft ${anchor.name}`;
  const entryIds = new Set(entries.map((entry) => entry.id));
  const sources = [...plan.sources, ...entriesAdded].map((item) => entryIds.has(item.id) ? {
    ...item, entryId: item.entryId || item.id, shaftId, shaftName, shaftMode: "assigned",
    positionStatus: item.positionStatus || "proposed",
  } : item);
  const originalEnds = cableEndpoints(plan, c);
  const chain = [a, ...entries.filter((entry) => entry.id !== a.id && entry.id !== b.id), b];
  const connectors = Number(c.connectors ?? 2);
  if (!Number.isInteger(connectors) || connectors < 0) return { problem: "Use a valid physical connector count." };
  const runs = chain.slice(0, -1).map((from, index) => {
    const to = chain[index + 1];
    const first = index === 0;
    const last = index === chain.length - 2;
    const points = (c.points || []).filter((point) => (point.floorId ?? a.floorId) === from.floorId ||
      (last && point.floorId === b.floorId && b.floorId !== from.floorId));
    const port = isRiser(from) ? riserPortId(channel, "out") : originalEnds?.from?.port?.id || c.port;
    const toPort = isRiser(to) ? riserPortId(channel, "in") : originalEnds?.to?.port?.id || c.toPort;
    return {
      id: first ? c.id : newId(), from: from.id, to: to.id, port, toPort,
      continuousFeederId: c.id, feederSegment: index + 1, feederSegmentCount: chain.length - 1,
      cableId: c.cableId, connectors: first && last ? connectors : (first ? Math.min(1, connectors) : last ? Math.max(0, connectors - 1) : 0),
      extraM: first ? Number(c.extraM) || 0 : 0,
      ...(first && (originalEnds?.from?.radioUnitId || c.fromUnitId) && { fromUnitId: originalEnds?.from?.radioUnitId || c.fromUnitId }),
      ...(first && c.fromConnector && { fromConnector: c.fromConnector }),
      ...(last && c.toConnector && { toConnector: c.toConnector }),
      ...(first && c.extraLossDb && { extraLossDb: c.extraLossDb }),
      ...(c.routeMode && { routeMode: c.routeMode }),
      ...(c.routeHeightM != null && points.length && { routeHeightM: c.routeHeightM }),
      ...(points.length && { points }),
    };
  });
  const next = migratePhysicalShafts({
    ...plan, sources, cellular: { ...plan.cellular, cables: [...cablesOf(plan).filter((item) => item.id !== c.id), ...runs] },
  });
  const routeIds = new Set(runs.map((run) => run.id));
  const priorIssues = new Set(networkIssues(plan).filter((item) => item.level === "error").map((item) => item.text));
  const issue = networkIssues(next).find((item) => item.level === "error" &&
    (routeIds.has(item.cableId) || !priorIssues.has(item.text)));
  if (issue) return { problem: issue.text };

  const changes = [
    `Route ${a.name} → ${b.name} through ${shaftName} on ${channel.name} (${runs.length} logical segments, ${connectors} physical connectors).`,
    `Total cable length: ${runs.reduce((sum, run) => sum + cableLengthM(next, run), 0).toFixed(2)} m${runs.some((run) => cableLengthEstimated(next, run)) ? " (estimated)" : ""}.`,
    ...entriesAdded.map((entry) => `Proposed entry on ${floorName(plan, entry.floorId)} at X ${entry.x}, Z ${entry.z}. Verify its position on the floor plan.`),
  ];
  if (Number.isFinite(c.specifiedLengthM)) changes.push(`Replace the specified length (${c.specifiedLengthM} m) with the measured shaft route.`);
  return { plan: next, changes };
}

// Review an existing chain end to end. The user supplies the real connector
// count and confirms that each intervening riser is a geometric entry.
export function reviewLegacyFeeder(plan, cableId, connectors) {
  const cables = cablesOf(plan);
  const initial = cables.find((cable) => cable.id === cableId);
  if (!initial || initial.continuousFeederId) return { problem: "Select a legacy shaft cable." };
  if (!Number.isInteger(connectors) || connectors < 0) return { problem: "Enter the actual physical connector count." };
  const byId = new Map(plan.sources.map((item) => [item.id, item]));
  const seen = new Set([initial.id]);
  const path = [initial];
  const entries = new Set();
  for (const side of ["from", "to"]) {
    const opposite = side === "from" ? "to" : "from";
    let segment = initial;
    while (isRiser(byId.get(segment[side]))) {
      const id = segment[side];
      const entry = byId.get(id);
      const ports = componentPorts(plan, entry);
      const port = cableEndpoints(plan, segment)?.[side]?.port;
      const paired = ports.find((item) => item.id === port?.pairedPortId && item.cableIds.length === 1);
      const next = paired && cables.find((cable) => cable.id === paired.cableIds[0] && cable[opposite] === id);
      if (!entry.shaftId || !port?.primaryChannel || !next || seen.has(next.id) || entry.locked)
        return { problem: "Review the shaft identity, connected primary channels and locks before conversion." };
      entries.add(id);
      seen.add(next.id);
      segment = next;
      if (side === "from") path.unshift(next);
      else path.push(next);
    }
  }
  if (path.some((cable) => cable.locked || cable.continuousFeederId ||
      dasCatalogue(plan).cables[cable.cableId]?.fixedLengthM || cable.cableId !== initial.cableId))
    return { problem: "Use one bulk cable type throughout the unlocked legacy path before conversion." };
  const vertical = path.filter((cable) => byId.get(cable.from)?.floorId !== byId.get(cable.to)?.floorId);
  if (!vertical.length || vertical.some((cable) => {
    const a = byId.get(cable.from), b = byId.get(cable.to);
    return !entries.has(a?.id) || !entries.has(b?.id) || a.shaftId !== b.shaftId || routeEntries(plan, a, b).length !== 2;
  })) return { problem: "The legacy cable must follow a shared shaft through every crossed floor before conversion." };
  const first = path[0];
  const replacements = new Map(path.map((cable, i) => [cable.id, {
    ...cable, continuousFeederId: first.id, feederSegment: i + 1, feederSegmentCount: path.length,
    connectors: i === 0 ? Math.min(1, connectors) : i === path.length - 1 ? Math.max(0, connectors - 1) : 0,
    ...(i > 0 && { fromConnector: undefined }),
    ...(i < path.length - 1 && { toConnector: undefined }),
  }]));
  const next = {
    ...plan,
    sources: plan.sources.map((item) => entries.has(item.id) ? { ...item, logicalRiser: true } : item),
    cellular: { ...plan.cellular, cables: cables.map((cable) => replacements.get(cable.id) || cable) },
  };
  const issue = networkIssues(next).find((item) => item.level === "error" && seen.has(item.cableId));
  if (issue) return { problem: issue.text };
  const oldCount = path.reduce((sum, cable) => sum + Number(cable.connectors ?? 2), 0);
  return { plan: next, changes: [
    `Combine ${path.length} logical runs into one physical feeder with ${connectors} connectors (previously ${oldCount}).`,
    `Remove modeled transition losses at ${[...entries].map((id) => byId.get(id).name).join(", ")}.`,
    "Review the resulting link budget and cable lengths before installation.",
  ] };
}
