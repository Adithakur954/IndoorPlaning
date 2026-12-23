// Entries live in plan.sources so the floor editors own their geometry. Shaft
// records own the channel definitions. Cable endpoints own occupancy.
export const RISER_CHANNEL_PRESETS = [2, 4, 6, 8, 12, 16, 24, 32];
export const MAX_RISER_CHANNELS = 64;
export const isRiser = (item) => item?.kind === "das" && item.dasType === "riser";
export const physicalShafts = (plan) => Array.isArray(plan.cellular?.physicalShafts) ? plan.cellular.physicalShafts : [];
export const shaftEntryLocked = (plan, item) => Boolean(isRiser(item) && (item.locked ||
  item.shaftId && physicalShafts(plan).some((shaft) => shaft.id === item.shaftId && shaft.positionLocked)));
export function physicalFeederGroups(cables) {
  const groups = new Map();
  for (const cable of cables) {
    const id = cable.continuousFeederId || cable.id;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(cable);
  }
  for (const segments of groups.values()) segments.sort((a, b) => a.feederSegment - b.feederSegment);
  return groups;
}
export const floorsByElevation = (plan) => [...(plan.floors || [])]
  .sort((a, b) => Number(a.elevation) - Number(b.elevation));
export const shaftEntries = (plan, shaftId) => {
  const order = new Map(floorsByElevation(plan).map((floor, index) => [floor.id, index]));
  return (plan.sources || []).filter((item) => isRiser(item) && item.shaftId === shaftId)
    .sort((a, b) => order.get(a.floorId) - order.get(b.floorId));
};

export const primaryChannel = (ownerId) => ({
  id: `${ownerId}:primary`, sequence: 1, name: "Feeder 1", enabled: true, primary: true,
});

export const riserChannels = (plan, item) =>
  physicalShafts(plan).find((shaft) => shaft.id === item.shaftId)?.channels ??
  item.riserChannels ?? [primaryChannel(item.shaftId || item.id)];

export const riserPortId = (channel, direction) =>
  channel.primary ? direction : `${direction}:${channel.id}`;

// Floor copies place new equipment, independent of a building shaft. Retain
// its port layout and assign fresh channels so pasted cables cannot reconnect
// to the original shaft or form a partial copy of a physical feeder.
export function copyRiser(part, channels, newId) {
  if (!isRiser(part) || !channels) return { part, ports: new Map() };
  const ports = new Map();
  const riserChannels = channels.map((channel) => {
    const next = { ...channel, id: channel.primary ? primaryChannel(part.id).id : newId() };
    for (const dir of ["in", "out"]) ports.set(riserPortId(channel, dir), riserPortId(next, dir));
    return next;
  });
  const remap = (record) => Object.fromEntries(Object.entries(record).map(([id, value]) => [ports.get(id) || id, value]));
  const { shaftId, shaftName, shaftMode, entryId, ...copy } = part;
  return { ports, part: {
    ...copy, riserChannels, positionStatus: "proposed",
    ...(part.portSettings && { portSettings: remap(part.portSettings) }),
    ...(part.connectors && { connectors: remap(part.connectors) }),
  } };
}

// The RF engines topologically sort components. Give each independent
// channel a graph node so upward and downward feeders can share entries.
export const rfComponentId = (componentId, port) =>
  port?.channelId && !port.primaryChannel
    ? JSON.stringify(["riser-channel", componentId, port.channelId])
    : componentId;

export function physicalComponentId(id) {
  if (typeof id !== "string" || !id.startsWith('["riser-channel",')) return id;
  try { return JSON.parse(id)[1]; } catch { return id; }
}

export function resizeChannels(channels, count, newId = () => crypto.randomUUID()) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_RISER_CHANNELS) return null;
  const resized = channels.slice(0, count);
  let sequence = Math.max(0, ...channels.map((channel) => channel.sequence));
  while (resized.length < count) {
    sequence++;
    resized.push({ id: newId(), sequence, name: `Feeder ${sequence}`, enabled: true });
  }
  return resized;
}

export function channelConnections(plan, entries, channel) {
  const ids = new Set(entries.map((entry) => entry.id));
  const input = riserPortId(channel, "in");
  const output = riserPortId(channel, "out");
  return (plan.cellular?.cables || []).filter((cable) =>
    (ids.has(cable.from) && (cable.port === output || ((!cable.port || cable.port === "out1") && channel.primary))) ||
    (ids.has(cable.to) && (cable.toPort === input || (!cable.toPort && channel.primary))));
}

function channelProblem(channels, previous, plan, entries) {
  if (!Array.isArray(channels) || !channels.length || channels.length > MAX_RISER_CHANNELS ||
      channels.some((c) => !c.id || !c.name?.trim() || !Number.isInteger(c.sequence) || c.sequence < 1) ||
      new Set(channels.map((c) => c.id)).size !== channels.length ||
      new Set(channels.map((c) => c.sequence)).size !== channels.length ||
      channels[0].id !== previous[0].id || !channels[0].primary ||
      channels.slice(1).some((c) => c.primary))
    return "Use unique feeder IDs, names and sequences, with the original primary channel first.";
  for (const channel of previous) {
    const next = channels.find((c) => c.id === channel.id);
    if ((!next || next.enabled === false) && channelConnections(plan, entries, channel).length)
      return `Disconnect ${channel.name} before removing or disabling it.`;
    if (next && next.sequence !== channel.sequence) return "Existing feeder sequences must stay the same.";
  }
  return null;
}

// Legacy components and cables remain byte-for-byte compatible. Only explicit
// shared IDs are migrated. Spatial and name suggestions remain in shaftIdentity.
export function migratePhysicalShafts(plan) {
  const stored = physicalShafts(plan);
  const known = new Set(stored.map((shaft) => shaft.id));
  const ids = new Set((plan.sources || []).filter(isRiser).map((item) => item.shaftId).filter(Boolean));
  const added = [];
  for (const id of ids) {
    if (known.has(id)) continue;
    const entries = shaftEntries(plan, id);
    added.push({
      id, name: entries[0].shaftName || id, status: "proposed",
      startFloorId: entries[0].floorId, endFloorId: entries.at(-1).floorId,
    });
  }
  return added.length
    ? { ...plan, cellular: { ...plan.cellular, physicalShafts: [...stored, ...added] } }
    : plan;
}

export function configureRiserChannels(plan, entryId, channels) {
  const entry = (plan.sources || []).find((item) => item.id === entryId);
  if (!isRiser(entry)) return { problem: "Select a riser entry." };
  const previous = riserChannels(plan, entry);
  const entries = entry.shaftId ? shaftEntries(plan, entry.shaftId) : [entry];
  const problem = channelProblem(channels, previous, plan, entries);
  if (problem) return { problem };
  if (entries.some((item) => item.locked)) return { problem: "Unlock the riser entries before editing their channels." };
  if (entry.shaftId) {
    const migrated = migratePhysicalShafts(plan);
    return { plan: { ...migrated, cellular: { ...migrated.cellular,
      physicalShafts: physicalShafts(migrated).map((shaft) =>
        shaft.id === entry.shaftId ? { ...shaft, channels } : shaft),
    } } };
  }
  return { plan: { ...plan, sources: plan.sources.map((item) =>
    item.id === entryId ? { ...item, riserChannels: channels } : item) } };
}

export function savePhysicalShaft(plan, shaft, entries, { adoptEntryId } = {}) {
  const before = physicalShafts(plan).find((item) => item.id === shaft.id);
  const adopt = plan.sources.find((entry) => entry.id === adoptEntryId && isRiser(entry) && !entry.shaftId);
  const oldEntries = [...shaftEntries(plan, shaft.id), ...(adopt ? [adopt] : [])];
  const floors = floorsByElevation(plan);
  const start = floors.findIndex((floor) => floor.id === shaft.startFloorId);
  const end = floors.findIndex((floor) => floor.id === shaft.endFloorId);
  const allowed = new Set(floors.slice(start, end + 1).map((floor) => floor.id));
  if (!shaft.id || !shaft.name.trim() || start < 0 || end < start || !entries.length ||
      new Set(entries.map((entry) => entry.floorId)).size !== entries.length ||
      new Set(entries.map((entry) => entry.id)).size !== entries.length ||
      entries.some((entry) => !entry.id || !isRiser(entry) || !allowed.has(entry.floorId) ||
        ![entry.x, entry.z, entry.heightM].every(Number.isFinite) || entry.heightM < 0 ||
        plan.sources.some((item) => item.id === entry.id && item !== adopt && (!isRiser(item) || item.shaftId !== shaft.id))))
    return { problem: "Specify a shaft name and one valid entry per selected floor within its floor range." };
  if (!["proposed", "verified", "unavailable"].includes(shaft.status) ||
      ["widthM", "depthM", "usableAreaM2", "maxFeeders"].some((key) =>
        shaft[key] != null && (!Number.isFinite(shaft[key]) || shaft[key] <= 0)) ||
      (shaft.maxFeeders != null && !Number.isInteger(shaft.maxFeeders)))
    return { problem: "Check the shaft status and physical specifications." };
  const previous = before?.channels ?? (adopt ? riserChannels(plan, adopt) : [primaryChannel(shaft.id)]);
  const problem = channelProblem(shaft.channels, previous, plan, oldEntries);
  if (problem) return { problem };
  for (const entry of oldEntries) {
    const next = entries.find((item) => item.id === entry.id);
    const moved = !next || ["floorId", "x", "z", "heightM"].some((key) => next[key] !== entry[key]);
    const cables = (plan.cellular?.cables || []).filter((c) => c.from === entry.id || c.to === entry.id);
    if (moved && (entry.locked || before?.positionLocked || cables.some((c) => c.locked)))
      return { problem: `${entry.name} or its route is locked.` };
    if (!next && cables.length) return { problem: `Disconnect ${entry.name} before removing it.` };
    if (next && next.floorId !== entry.floorId && cables.length)
      return { problem: `Disconnect ${entry.name} before changing its floor.` };
  }
  const oldIds = new Set(oldEntries.map((entry) => entry.id));
  const revised = new Map(entries.map((entry) => [entry.id, {
    ...entry, entryId: entry.entryId || entry.id, shaftId: shaft.id, shaftName: shaft.name,
    shaftMode: "assigned",
  }]));
  const sources = plan.sources.flatMap((item) =>
    oldIds.has(item.id) ? [...(revised.has(item.id) ? [revised.get(item.id)] : [])] : [item]);
  for (const [id, entry] of revised) if (!oldIds.has(id)) sources.push(entry);
  const shafts = physicalShafts(plan);
  return { plan: { ...plan, sources, cellular: { ...plan.cellular,
    physicalShafts: before ? shafts.map((item) => item.id === shaft.id ? shaft : item) : [...shafts, shaft],
  } } };
}
