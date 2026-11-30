import { cableLengthM, cableRoute3D } from "./das.js";
import { cableLossDb } from "./engine/passive.js";
import { passiveOutputs, passivePortLossDb } from "./engine/ports.js";
import { cellularOf } from "./model.js";
import { allowedDasPart, dasPassivePool } from "./optimizerParts.js";

const COLOCATED_M = 0.001;

export const DAS_TERMINATION = {
  id: "das-50ohm-n-25w",
  name: "50 Ω N-male termination, ≥25 W",
  source: "Design requirement. Confirm the termination SKU, frequency range and rating before procurement.",
  maxPowerW: 25,
};

const atSamePoint = (a, b) => Math.hypot(a.x - b.x, a.z - b.z) <= COLOCATED_M;

function optimizedCable(part, from, to, points, port, id) {
  return { id, from, to, points, port, cableId: part.id, extraM: 0,
    connectors: part.fixedLengthM ? 0 : 2, optimizedRoute: "confirmed" };
}

function optimizedPassive(plan, site, feeder, antenna, id, part, type) {
  return {
    id, floorId: antenna.floorId, x: site.x, z: site.z, heightM: site.heightM ?? feeder.heightM ?? 3,
    kind: "das", dasType: type, partId: part.id, sectorId: antenna.sectorId, optimizedMount: `${site.x},${site.z}`,
    name: `${type === "coupler" ? "CP" : "SP"}${plan.sources.filter((s) => s.floorId === antenna.floorId && s.dasType === type).length + 1}`,
    terminateUnusedOutputs: true,
  };
}

function jumperFits(plan, cable, length) {
  const points = cableRoute3D(plan, cable).points;
  const required = points.slice(1).reduce((sum, p, i) =>
    sum + Math.hypot(p.x - points[i].x, p.y - points[i].y, p.z - points[i].z), 0);
  return required <= length;
}

// Keep the incoming shaft feeds, locked items and any equipment that feeds
// another floor. Walk upstream so those retained items keep their link budget.
export function dasFloorSeed(plan, floorId) {
  const cables = cellularOf(plan).cables;
  const incoming = new Map(cables.map((edge) => [edge.to, edge.from]));
  const keep = new Set(plan.sources.filter((node) => node.floorId !== floorId ||
    node.locked || ["source", "riser"].includes(node.dasType) ||
    !["das", "cellular"].includes(node.kind)).map((node) => node.id));
  for (const edge of cables) if (edge.locked) {
    keep.add(edge.from);
    keep.add(edge.to);
  }
  for (const id of keep) if (incoming.has(id)) keep.add(incoming.get(id));
  return { ...plan, sources: plan.sources.filter((node) => keep.has(node.id)),
    cellular: { ...plan.cellular, cables: cables.filter((edge) => keep.has(edge.from) && keep.has(edge.to)) } };
}

export function compatibleDasCables(catalogue, bands, fixed = false, policy) {
  return Object.values(catalogue.cables).filter((part) => {
    if (Boolean(part.fixedLengthM) !== fixed || !allowedDasPart(policy, "cables", part.id)) return false;
    try {
      return bands.every(({ freqMHz }) => Number.isFinite(cableLossDb(part, 1, freqMHz)));
    } catch {
      return false;
    }
  });
}

// One topology expansion. A new passive can take a spare output or be
// inserted in an unlocked horizontal run and split that run at a verified site.
export function* dasBranchAlternatives(plan, {
  feeder, ports, antenna, routes, sites, catalogue, bands, cableTypes, target, gainDbi, inputDbm, policy,
}) {
  if (!target || !sites.length || !Number.isFinite(inputDbm)) return;
  const config = cellularOf(plan);
  const items = new Map(plan.sources.map((node) => [node.id, node]));
  const jumpers = compatibleDasCables(catalogue, bands, true, policy);
  const fromConnector = feeder.dasType === "combiner" ? "4.3-10" : "N";
  if (fromConnector !== "N") return;
  const pool = dasPassivePool(catalogue, bands, policy);

  for (const site of sites) {
    const same = atSamePoint(feeder, site);
    const trunk = routes.route(feeder, site);
    const drop = routes.route(site, antenna);
    if (!trunk || !drop) continue;
    const trunks = same ? jumpers : cableTypes;
    const siteKey = `${site.x},${site.z}`;
    const occupied = plan.sources.filter((node) => node.optimizedMount === siteKey).length;
    if (Number.isInteger(site.maxParts) && occupied >= site.maxParts) continue;
    for (const port of ports) {
      const existing = config.cables.find((edge) => edge.id === port.cableId);
      if (existing?.locked) continue;
      const oldEnd = existing ? items.get(existing.to) : null;
      if (existing && (oldEnd?.floorId !== antenna.floorId || oldEnd.locked)) continue;
      if (existing && !same && catalogue.cables[existing.cableId]?.fixedLengthM) continue;
      const oldRoute = existing && !same ? routes.route(site, oldEnd) : null;
      if (existing && !same && !oldRoute) continue;
      const branchId = `das-opt-branch-${feeder.id}-${port.id}`;
      if (items.has(branchId) && !existing) continue;
      const id = items.has(branchId) ? `${branchId}-${antenna.id}` : branchId;
      for (const { part, type } of pool) {
        const outputIds = passiveOutputs(part, type);
        for (const newPort of outputIds) {
          const oldPort = existing ? outputIds.find((p) => p !== newPort) : null;
          const passive = optimizedPassive(plan, site, feeder, antenna, id, part, type);
          const next = { ...plan, sources: [...plan.sources, passive, antenna] };
          for (const trunkType of trunks) {
            const feed = optimizedCable(trunkType, feeder.id, id, trunk, port.id, `${id}-feed`);
            const feedM = cableLengthM(next, feed);
            if (trunkType.fixedLengthM && !jumperFits(next, feed, feedM)) continue;
            for (const dropType of cableTypes) {
              const tail = optimizedCable(dropType, id, antenna.id, drop, newPort, `das-opt-cable-${antenna.id}`);
              const tailM = cableLengthM(next, tail);
              const freq = bands[0].freqMHz;
              let eirp;
              try {
                eirp = inputDbm - passivePortLossDb(part, type, "in", newPort, freq) + gainDbi -
                  cableLossDb(trunkType, feedM, freq) - cableLossDb(dropType, tailM, freq) -
                  (feed.connectors + tail.connectors) * (catalogue.connector?.lossDb ?? 0);
              } catch {
                continue;
              }
              if (eirp < target.min - 1e-6 || eirp > target.max + 1e-6) continue;
              const cables = config.cables.filter((edge) => edge !== existing && edge.id !== existing?.id);
              if (existing) cables.push({ ...existing, from: id, port: oldPort,
                ...(!same && { points: oldRoute, specifiedLengthM: undefined, optimizedRoute: "confirmed" }),
              });
              yield {
                plan: { ...next, cellular: { ...next.cellular, cables: [...cables, feed, tail] } },
                label: `${existing ? "Insert" : "Add"} ${part.name} and feed ${antenna.name} via ${newPort}`,
                mount: antenna.id, metres: feedM + tailM, addedParts: 1,
              };
            }
          }
        }
      }
    }
  }
}

// Evaluate a splitter as a group of connected outputs. A preceding coupler
// can lower the splitter input before any antenna needs to meet its limit.
export function* dasGroupedBranches(plan, {
  feeder, port, antennas, firstNumber, routes, sites, catalogue, bands, cableTypes, target, gainDbi, inputDbm, policy,
}) {
  if (!target || port.cableId || feeder.dasType === "combiner" || antennas.length < 2 ||
    !Number.isFinite(gainDbi) || !Number.isFinite(inputDbm)) return;
  const pool = dasPassivePool(catalogue, bands, policy);
  const splitters = pool.filter(({ type }) => type === "splitter").map(({ part }) => part);
  if (!splitters.length) return;
  const couplers = pool.filter(({ type }) => type === "coupler").map(({ part }) => part);
  const jumpers = compatibleDasCables(catalogue, bands, true, policy);
  const feedId = `das-opt-group-${feeder.id}-${port.id}`;
  if (plan.sources.some((node) => node.id === feedId)) return;
  const frequency = bands[0].freqMHz;
  const cableBudget = (design, edge, part) => {
    const metres = cableLengthM(design, edge);
    return { metres, loss: cableLossDb(part, metres, frequency) + edge.connectors * (catalogue.connector?.lossDb ?? 0) };
  };
  const portLoss = (part, type, output) => {
    try {
      return passivePortLossDb(part, type, "in", output, frequency);
    } catch {
      return Infinity;
    }
  };
  const inRange = (eirp) => eirp >= target.min - 1e-6 && eirp <= target.max + 1e-6;
  const existing = cellularOf(plan).cables;
  for (const site of sites) {
    const trunk = routes.route(feeder, site);
    if (!trunk) continue;
    const drops = antennas.map((antenna) => ({ antenna, points: routes.route(site, antenna) }))
      .filter(({ points }) => points);
    if (drops.length < 2) continue;
    const occupied = plan.sources.filter((node) => node.optimizedMount === `${site.x},${site.z}`).length;
    const capacity = Number.isInteger(site.maxParts) ? site.maxParts - occupied : Infinity;
    const trunks = atSamePoint(feeder, site) ? jumpers : cableTypes;
    for (const coupler of [null, ...couplers]) {
      const partCount = coupler ? 2 : 1;
      if (partCount > capacity || (coupler && !jumpers.length)) continue;
      for (const splitter of splitters) {
        const outputs = passiveOutputs(splitter, "splitter");
        if (outputs.length < 2) continue;
        const ref = drops[0].antenna;
        const split = optimizedPassive(plan, site, feeder, ref, coupler ? `${feedId}-split` : feedId, splitter, "splitter");
        const tap = coupler && optimizedPassive(plan, site, feeder, ref, feedId, coupler, "coupler");
        const newNodes = tap ? [tap, split] : [split];
        const design = { ...plan, sources: [...plan.sources, ...newNodes, ...drops.map(({ antenna }) => antenna)] };
        for (const trunkType of trunks) {
          const lead = optimizedCable(trunkType, feeder.id, feedId, trunk, port.id, `${feedId}-feed`);
          const feed = cableBudget(design, lead, trunkType);
          if (trunkType.fixedLengthM && !jumperFits(design, lead, feed.metres)) continue;
          const interconnects = tap ? jumpers : [null];
          for (const jumper of interconnects) {
            const link = jumper && optimizedCable(jumper, tap.id, split.id, [], "tap", `${feedId}-jumper`);
            const between = link ? cableBudget(design, link, jumper) : { loss: 0, metres: 0 };
            const splitInput = inputDbm - feed.loss - between.loss - (tap ? portLoss(coupler, "coupler", "tap") : 0);
            const options = outputs.map((output) => drops.flatMap(({ antenna, points }) => {
              const generated = cableTypes.map((part) => {
                const edge = optimizedCable(part, split.id, antenna.id, points, output, `das-opt-cable-${antenna.id}`);
                const { loss, metres } = cableBudget(design, edge, part);
                return { antenna, edge, metres, eirp: splitInput - portLoss(splitter, "splitter", output) - loss + gainDbi };
              }).filter(({ eirp }) => inRange(eirp));
              generated.sort((a, b) => Math.abs(a.eirp - (target.min + target.max) / 2) - Math.abs(b.eirp - (target.min + target.max) / 2));
              return generated.slice(0, 1);
            }).sort((a, b) => a.metres - b.metres));
            // Try several first-output choices; on each following output use
            // the shortest compatible drop that serves a distinct mounting point.
            for (const first of options[0].slice(0, 6)) {
              const selected = [first];
              for (const offers of options.slice(1)) {
                const next = offers.find(({ antenna }) => selected.every(({ antenna: other }) =>
                  Math.hypot(antenna.x - other.x, antenna.z - other.z) >= 1));
                if (next) selected.push(next);
              }
              if (selected.length < 2) continue;
              const added = selected.map(({ antenna }, i) => ({ ...antenna, name: `A${firstNumber + i} (proposed)` }));
              const antennaIds = added.map(({ id }) => id);
              const edges = [lead, ...(link ? [link] : []), ...selected.map(({ edge }) => edge)];
              yield {
                plan: {
                  ...plan, sources: [...plan.sources, ...newNodes, ...added],
                  cellular: { ...plan.cellular, cables: [...existing, ...edges] },
                },
                label: `${coupler ? `${coupler.name} tap → ` : ""}${splitter.name} feeds ${added.length} antennas`,
                mount: [...antennaIds].sort().join("|"), antennaIds, addedParts: partCount,
                metres: feed.metres + between.metres + selected.reduce((sum, { metres }) => sum + metres, 0),
              };
            }
          }
        }
      }
    }
  }
}
