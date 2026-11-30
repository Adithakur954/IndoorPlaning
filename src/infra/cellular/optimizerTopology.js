import { cableLengthM, cableRoute3D } from "./das.js";
import { cableLossDb } from "./engine/passive.js";
import { passiveOutputs, passivePortLossDb } from "./engine/ports.js";
import { cellularOf } from "./model.js";

const COLOCATED_M = 0.001;

export const DAS_TERMINATION = {
  id: "das-50ohm-n-25w",
  name: "50 Ω N-male termination, ≥25 W",
  source: "Design requirement. Confirm the termination SKU, frequency range and rating before procurement.",
  maxPowerW: 25,
};

const atSamePoint = (a, b) => Math.hypot(a.x - b.x, a.z - b.z) <= COLOCATED_M;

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

export function compatibleDasCables(catalogue, bands, fixed = false) {
  return Object.values(catalogue.cables).filter((part) => {
    if (Boolean(part.fixedLengthM) !== fixed) return false;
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
  feeder, ports, antenna, routes, sites, catalogue, bands, cableTypes, target, gainDbi, inputDbm,
}) {
  if (!target || !sites.length || !Number.isFinite(inputDbm)) return;
  const config = cellularOf(plan);
  const items = new Map(plan.sources.map((node) => [node.id, node]));
  const jumpers = compatibleDasCables(catalogue, bands, true);
  const fromConnector = feeder.dasType === "combiner" ? "4.3-10" : "N";
  if (fromConnector !== "N") return;
  const pool = [
    ...Object.values(catalogue.couplers).map((part) => ({ part, type: "coupler" })),
    ...Object.values(catalogue.splitters).map((part) => ({ part, type: "splitter" })),
  ].filter(({ part }) => part.connectorFamily === "N" && Number.isFinite(part.maxPowerW) &&
    bands.every(({ freqMHz }) => freqMHz >= part.fromMHz && freqMHz <= part.toMHz));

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
      const connectorCount = (part) => part.fixedLengthM ? 0 : 2;
      const outCable = (cable, from, to, points, portId, cableId) => ({
        id: cableId, from, to, points, port: portId, cableId: cable.id,
        extraM: 0, connectors: connectorCount(cable), optimizedRoute: "confirmed",
      });
      for (const { part, type } of pool) {
        const outputIds = passiveOutputs(part, type);
        for (const newPort of outputIds) {
          const oldPort = existing ? outputIds.find((p) => p !== newPort) : null;
          const passive = {
            id, floorId: antenna.floorId, x: site.x, z: site.z, heightM: site.heightM ?? feeder.heightM ?? 3,
            kind: "das", dasType: type, partId: part.id, sectorId: antenna.sectorId, optimizedMount: siteKey,
            name: `${type === "coupler" ? "CP" : "SP"}${plan.sources.filter((s) => s.floorId === antenna.floorId && s.dasType === type).length + 1}`,
            terminateUnusedOutputs: true,
          };
          const next = { ...plan, sources: [...plan.sources, passive, antenna] };
          for (const trunkType of trunks) {
            const feed = outCable(trunkType, feeder.id, id, trunk, port.id, `${id}-feed`);
            const feedM = cableLengthM(next, feed);
            if (trunkType.fixedLengthM) {
              const route = cableRoute3D(next, feed).points;
              const required = route.slice(1).reduce((length, node, i) =>
                length + Math.hypot(node.x - route[i].x, node.y - route[i].y, node.z - route[i].z), 0);
              if (required > feedM) continue;
            }
            for (const dropType of cableTypes) {
              const tail = outCable(dropType, id, antenna.id, drop, newPort, `das-opt-cable-${antenna.id}`);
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
