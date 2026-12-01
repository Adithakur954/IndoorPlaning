import { inside } from "../../utils/geometry.js";
import { floorRoutingInput } from "../core/planGeometry.js";
import { bandEntry, patternFileFor } from "./antennaPattern.js";
import { cableLengthM, cableProblem, dasCatalogue, dasPowers, newCable, outputPorts } from "./das.js";
import { cellularAntennas, cellularOf, newAntennaFields } from "./model.js";
import { confirmedFloorRoutes, dasObstructedRoom } from "./optimizerRoutes.js";
import { compatibleDasCables, dasBranchAlternatives, dasGroupedBranches, DAS_TERMINATION } from "./optimizerTopology.js";
import { dbmToMw } from "./engine/rf.js";
import { passiveOutputs, passivePortLossDb } from "./engine/ports.js";
import { allowedDasPart, dasPassivePool } from "./optimizerParts.js";

const MIN_SEPARATION_M = 1;

export function parseDasMounts(text) {
  const rows = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const mounts = new Map();
  for (const line of rows) {
    const fields = line.split(/[,\s]+/);
    const [x, z] = fields.map(Number);
    if (fields.length !== 2 || ![x, z].every(Number.isFinite))
      throw Error("Use one x, z coordinate pair in metres per line.");
    mounts.set(`${x},${z}`, { x, z });
  }
  return [...mounts.values()];
}

// Each returned alternative makes one move or one addition. The caller predicts
// them and can extend the best candidate again. Antenna mounting points come
// from the engineer. A pathway vertex alone does not establish mount access.
export function dasLayoutAlternatives(plan, {
  floorId, carrierId, mounts, sectorId, target, allowMove = false, equipmentMounts = [], allowShaftEquipment = false,
  refinementOnly = false,
}) {
  if (!mounts.length) return [];
  const routes = confirmedFloorRoutes(plan, floorId);
  if (!routes.count) throw Error("Add confirmed pathways with endpoint access drops before refining the antenna layout.");
  const geometry = floorRoutingInput(plan, floorId, plan.cabling?.pathway);
  const cellular = cellularOf(plan);
  const policy = cellular.optimizationParts;
  const carrier = cellular.carriers.find((entry) => entry.id === carrierId);
  const sector = cellular.sectors.find((entry) => entry.id === sectorId);
  if (!carrier || !sector || (Array.isArray(carrier.sectorIds) && !carrier.sectorIds.includes(sectorId)))
    throw Error("Choose a sector that sends the selected carrier.");
  const catalogue = dasCatalogue(plan);
  const antennas = cellularAntennas(plan, floorId);
  const sendingBands = [carrier, ...cellular.carriers.filter((band) => band.id !== carrierId &&
    (!Array.isArray(band.sectorIds) || band.sectorIds.includes(sectorId)) && plan.sources.some((node) =>
      node.dasType === "source" && Number.isFinite(node.powerDbm?.[band.id] ?? node.defaultPowerDbm)))];
  const budgets = sendingBands.map((band) => ({ band, before: dasPowers(plan, band) }));
  const primary = budgets.find(({ band }) => band.id === carrierId).before;
  const items = new Map(plan.sources.map((item) => [item.id, item]));
  const localRooms = plan.rooms.filter((room) => room.floorId === floorId);
  const allowed = (p) => geometry.footprint(p.x, p.z) &&
    !localRooms.some((room) => (room.receiverGrid === "excluded" || dasObstructedRoom(room)) && inside(p.x, p.z, room));
  const feasible = mounts.filter(allowed);
  if (!feasible.length) throw Error("No supplied mounting point lies inside an accessible area of this floor.");
  const gain = (model, band) => patternFileFor(model, band.freqMHz)?.gainDbi ?? bandEntry(model, band.freqMHz)?.gainDbi;
  const isValid = (candidate, proposedAntennas) => {
    const changed = new Set(proposedAntennas.map(({ id }) => id));
    const totalMw = new Map();
    const nextConfig = cellularOf(candidate);
    const generated = candidate.sources.filter((node) => node.floorId === floorId && node.terminateUnusedOutputs);
    const valid = budgets.every(({ band, before }) => {
      const next = dasPowers(candidate, band);
      if (next.errors.length || next.warnings.some((warning) => !before.warnings.includes(warning) && !next.routeWarnings.includes(warning))) return false;
      for (const antenna of proposedAntennas) {
        const feed = next.antennas[antenna.id];
        const source = items.get(feed?.sourceId);
        const eirp = feed?.powerDbm + gain(catalogue.antennas[antenna.antennaModelId], band);
        if (!Number.isFinite(source?.powerDbm?.[band.id] ?? source?.defaultPowerDbm) || !Number.isFinite(eirp) ||
          (band.id === carrierId && target && (eirp < target.min - 1e-6 || eirp > target.max + 1e-6))) return false;
      }
      for (const node of generated) {
        const part = (node.dasType === "coupler" ? catalogue.couplers : catalogue.splitters)[node.partId];
        if (!part || !Number.isFinite(next.nodeInputDbm[node.id])) return false;
        const add = (key, power, rating) => {
          const mw = (totalMw.get(key) ?? 0) + dbmToMw(power);
          totalMw.set(key, mw);
          return !Number.isFinite(rating) || mw <= 1000 * rating;
        };
        const power = next.nodeInputDbm[node.id];
        if (!add(node.id, power, part.maxPowerW)) return false;
        const ports = passiveOutputs(part, node.dasType);
        const outgoing = nextConfig.cables.filter((edge) => edge.from === node.id);
        const used = new Set(outgoing.map((edge) => edge.port));
        if (used.size !== outgoing.length || [...used].some((port) => !ports.includes(port))) return false;
        for (const port of ports) {
          const output = power - passivePortLossDb(part, node.dasType, "in", port, band.freqMHz);
          if (!add(`${node.id}:${port}`, output, used.has(port) ? part.maxOutputPowerW : DAS_TERMINATION.maxPowerW)) return false;
        }
      }
      return Object.entries(before.antennas).every(([id, old]) => {
        if (changed.has(id)) return true;
        const after = next.antennas[id];
        if (!after || old.sourceId !== after.sourceId) return false;
        if (Math.abs(old.powerDbm - after.powerDbm) <= 1e-6) return true;
        const item = items.get(id);
        if (!target || item?.locked || item?.floorId !== floorId) return false;
        const antennaGain = gain(catalogue.antennas[item.antennaModelId], band);
        const rangeError = (p) => Math.max(0, target.min - p - antennaGain, p + antennaGain - target.max);
        return band.id === carrierId
          ? rangeError(after.powerDbm) <= rangeError(old.powerDbm) + 1e-6
          : Math.abs(old.powerDbm - after.powerDbm) <= 1;
      });
    });
    return valid;
  };
  const proximity = (p, id) => antennas.some((a) => a.id !== id && Math.hypot(p.x - a.x, p.z - a.z) < MIN_SEPARATION_M);
  const incoming = new Map(cellular.cables.map((edge) => [edge.to, edge]));
  const sourceSectors = new Map();
  for (const antenna of cellularAntennas(plan)) {
    const root = primary.antennas[antenna.id]?.sourceId;
    if (!root) continue;
    if (!sourceSectors.has(root)) sourceSectors.set(root, new Set());
    sourceSectors.get(root).add(antenna.sectorId || cellular.sectors[0].id);
  }
  const feeders = plan.sources.filter((node) => node.kind === "das" && node.floorId === floorId &&
    !node.locked && primary.nodeInputDbm[node.id] !== undefined && servingSector(node) === sectorId);
  const cabinetSites = (plan.infrastructure?.equipmentRooms || []).filter((site) => site.floorId === floorId &&
    site.status === "confirmed" && allowed(site));
  const shaftSites = allowShaftEquipment ? feeders.filter((node) => node.dasType === "riser") : [];
  const sites = [...new Map([...equipmentMounts.filter(allowed), ...cabinetSites, ...shaftSites]
    .map((site) => [`${site.x},${site.z}`, { ...site, floorId }])).values()];
  const cableTypes = compatibleDasCables(catalogue, sendingBands, false, policy);

  function rootId(id) {
    const seen = new Set();
    while (incoming.has(id) && !seen.has(id)) {
      seen.add(id);
      id = incoming.get(id).from;
    }
    return id;
  }

  function servingSector(node) {
    if (node.sectorId) return node.sectorId;
    const root = rootId(node.id);
    if (items.get(root)?.sectorId) return items.get(root).sectorId;
    const sectors = sourceSectors.get(root);
    if (sectors?.size === 1) return [...sectors][0];
    return !sectors?.size && cellular.sectors.length === 1 ? cellular.sectors[0].id : null;
  }

  const defaultFields = newAntennaFields(plan);
  const reference = antennas.find((antenna) => antenna.sectorId === sectorId);
  const modelIds = [reference?.antennaModelId, defaultFields.antennaModelId, ...(policy?.antennas || [])];
  const modelId = modelIds.find((id) => allowedDasPart(policy, "antennas", id) &&
    sendingBands.every((band) => Number.isFinite(gain(catalogue.antennas[id], band))));
  const antennaAt = (p) => ({
    ...defaultFields, ...p, floorId, sectorId, id: `das-opt-antenna-${floorId}-${p.x}-${p.z}`, optimizedAntenna: true,
    antennaModelId: modelId, mount: reference && reference.antennaModelId === modelId ? reference.mount : catalogue.antennas[modelId]?.type === "panel" ? "wall" : "ceiling",
    azimuthDeg: reference?.azimuthDeg ?? defaultFields.azimuthDeg,
    downtiltDeg: reference?.downtiltDeg ?? defaultFields.downtiltDeg,
    heightM: reference?.heightM ?? 3, name: `A${antennas.length + 1} (proposed)`,
  });
  const portsFor = (from) => outputPorts(plan, from).filter((port, i) =>
    from.dasType !== "source" || i < (from.outputCount ?? 1));
  const inputAt = (from, port) => {
    const type = from.dasType;
    const part = ({ splitter: catalogue.splitters, coupler: catalogue.couplers,
      riser: catalogue.risers, combiner: catalogue.inline })[type]?.[from.partId];
    try {
      const loss = part ? passivePortLossDb(part, type, "in", port.id, carrier.freqMHz) : 0;
      return primary.nodeInputDbm[from.id] - loss;
    } catch {
      return NaN;
    }
  };
  const alternatives = [];
  const pendingGroups = [];
  for (const p of feasible) {
    if (allowMove || refinementOnly) {
      for (const antenna of antennas.filter((item) => item.sectorId === sectorId && !item.locked &&
        (allowMove || item.optimizedAntenna))) {
        const edge = incoming.get(antenna.id);
        if (!edge || edge.locked || proximity(p, antenna.id) || Math.hypot(p.x - antenna.x, p.z - antenna.z) < MIN_SEPARATION_M) continue;
        const moved = { ...antenna, ...p };
        const points = routes.route(items.get(edge.from), moved);
        if (!points || catalogue.cables[edge.cableId]?.fixedLengthM ||
          !allowedDasPart(policy, "cables", edge.cableId)) continue;
        const candidate = {
          ...plan,
          sources: plan.sources.map((item) => item.id === antenna.id ? moved : item),
          cellular: { ...plan.cellular, cables: cellular.cables.map((cable) => cable.id === edge.id
            ? { ...cable, points, specifiedLengthM: undefined, optimizedRoute: "confirmed" } : cable) },
        };
        if (isValid(candidate, [moved])) {
          const cable = candidate.cellular.cables.find((run) => run.id === edge.id);
          alternatives.push({ plan: candidate, label: `Move ${antenna.name}`,
            mount: `${antenna.id}@${p.x},${p.z}`, metres: cableLengthM(candidate, cable) });
        }
      }
    }
    if (refinementOnly || proximity(p)) continue;
    const pointId = `${floorId}-${p.x}-${p.z}`;
    const antenna = antennaAt(p);
    if (items.has(antenna.id) || ![antenna.antennaModelId, antenna.mount].every(Boolean)) continue;
    pendingGroups.push(antenna);
    const next = { ...plan, sources: [...plan.sources, antenna] };
    for (const from of feeders) {
      const points = routes.route(from, antenna);
      const ports = portsFor(from);
      if (points && !cableProblem(next, from.id, antenna.id)) {
        for (const { id: port, cableId: occupied } of ports) {
          if (occupied) continue;
          for (const { id: cableId } of cableTypes) {
            const edge = newCable(next, from.id, antenna.id, `das-opt-cable-${pointId}`, { points, port, cableId });
            const candidate = {
              ...next,
              cellular: { ...next.cellular, cables: [...cellular.cables, { ...edge, optimizedRoute: "confirmed" }] },
            };
            if (isValid(candidate, [antenna]))
              alternatives.push({ plan: candidate, label: `Add ${antenna.name} from ${from.name}`,
                mount: antenna.id, metres: cableLengthM(candidate, edge), addedParts: 0 });
          }
        }
      }
      // Evaluate the passive insertion with the existing feeder port loss.
      for (const port of ports) {
        const options = dasBranchAlternatives(plan, {
          feeder: from, ports: [port], antenna, routes, sites, catalogue, bands: sendingBands, cableTypes, target, policy,
          gainDbi: gain(catalogue.antennas[antenna.antennaModelId], carrier),
          inputDbm: inputAt(from, port),
        });
        for (const candidate of options) if (isValid(candidate.plan, [antenna])) alternatives.push(candidate);
      }
    }
  }
  if (pendingGroups.length > 1) {
    const byId = new Map(pendingGroups.map((antenna) => [antenna.id, antenna]));
    for (const from of feeders) for (const port of portsFor(from)) {
      const groups = dasGroupedBranches(plan, {
        feeder: from, port, antennas: pendingGroups, firstNumber: antennas.length + 1, routes, sites, catalogue,
        bands: sendingBands, cableTypes, target, policy, gainDbi: gain(catalogue.antennas[modelId], carrier), inputDbm: inputAt(from, port),
      });
      const byMount = new Map();
      for (const group of groups) {
        if (!byMount.has(group.mount)) byMount.set(group.mount, []);
        byMount.get(group.mount).push(group);
      }
      for (const variants of byMount.values()) {
        variants.sort((a, b) => a.addedParts - b.addedParts || a.metres - b.metres);
        const chosen = variants.find((option) => isValid(option.plan, option.antennaIds.map((id) => byId.get(id))));
        if (chosen) alternatives.push(chosen);
      }
    }
  }
  if (refinementOnly && target) {
    const keep = (candidate, anchor, label) => {
      if (!isValid(candidate, [])) return;
      const evaluated = dasPowers(candidate, carrier).antennas;
      const improvement = antennas.reduce((sum, item) => sum +
        ((evaluated[item.id]?.powerDbm ?? 0) - (primary.antennas[item.id]?.powerDbm ?? 0)), 0);
      if (improvement <= 1e-6) return;
      alternatives.push({ plan: candidate, label, mount: `${anchor.id}@power`, metres: 0, powerIncrease: improvement });
    };
    for (const edge of cellular.cables) {
      const from = items.get(edge.from), to = items.get(edge.to);
      if (edge.locked || !to?.optimizedAntenna || to.locked || to.floorId !== floorId ||
        to.sectorId !== sectorId || from?.floorId !== floorId || catalogue.cables[edge.cableId]?.fixedLengthM) continue;
      for (const part of cableTypes.filter((entry) => entry.id !== edge.cableId)) {
        keep({
          ...plan, cellular: { ...plan.cellular, cables: cellular.cables.map((cable) =>
            cable.id === edge.id ? { ...cable, cableId: part.id } : cable) },
        }, to, `Rebalance ${to.name} using ${part.name}`);
      }
    }
    const parts = dasPassivePool(catalogue, sendingBands, policy);
    for (const node of feeders.filter((item) => item.terminateUnusedOutputs)) {
      const current = (node.dasType === "coupler" ? catalogue.couplers : catalogue.splitters)[node.partId];
      const anchor = antennas.find((antenna) => antenna.optimizedAntenna &&
        primary.antennas[antenna.id]?.steps.some((step) => step.id === node.id || step.id.startsWith(`${node.id}->`)));
      if (!current || !anchor) continue;
      for (const { part, type } of parts.filter(({ type }) => type === node.dasType)) {
        if (part.id === current.id || part.ways !== current.ways) continue;
        keep({
          ...plan, sources: plan.sources.map((item) => item.id === node.id ? { ...item, partId: part.id } : item),
        }, anchor, `Rebalance ${node.name} using ${part.name}`);
      }
    }
  }
  return alternatives.sort((a, b) => (b.powerIncrease ?? 0) - (a.powerIncrease ?? 0) ||
    (a.addedParts ?? 0) - (b.addedParts ?? 0) || a.metres - b.metres);
}
