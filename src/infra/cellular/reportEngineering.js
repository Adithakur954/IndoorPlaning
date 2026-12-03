import { bandEntry, patternFileFor } from "./antennaPattern.js";

const groups = { splitter: "splitters", coupler: "couplers", combiner: "inline", riser: "risers" };
export const lossSections = [
  ["through", "Coupler through losses"], ["tap", "Coupler tap losses"],
  ["splitter", "Splitter losses"], ["cable", "RF cable attenuation"], ["other", "Other component losses"],
];

export function lossSection(step) {
  if (step.kind === "coupler") return step.port === "through" ? "through" : step.port === "tap" ? "tap" : "other";
  return step.kind === "splitter" || step.kind === "cable" ? step.kind : "other";
}

export function cableReportGeometry(points) {
  let horizontal = 0, vertical = 0, riser = 0, drops = 0, centreline = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const flat = Math.hypot(b.x - a.x, b.z - a.z);
    const rise = Math.abs(b.y - a.y);
    horizontal += flat;
    vertical += rise;
    centreline += Math.hypot(flat, rise);
    if (a.floorId !== b.floorId) riser += rise;
    else if (flat < 1e-6 && (i === 1 || i === points.length - 1)) drops += rise;
  }
  return points.length >= 2 ? { horizontal, vertical, riser, drops, centreline } : {};
}

/** Enrich the worker's ordered trace with snapshot catalogue and route identities. */
export function engineeringPath({ node, carrier, budget, catalogue, cablesById, cablesByEndpoints, nodes, sectors, incoming }) {
  const feed = budget.antennas[node.id];
  const model = catalogue.antennas[node.antennaModelId];
  const band = bandEntry(model, carrier.freqMHz);
  const pattern = patternFileFor(model, carrier.freqMHz);
  const gain = pattern?.gainDbi ?? band?.gainDbi ?? (!model?.bands?.length ? model?.gainDbi : undefined);
  const power = feed?.powerDbm ?? (!incoming ? node.inputPowerDbm : undefined);
  const sourceNode = nodes.get(feed?.sourceId);
  const sourcePower = feed?.sourcePowerDbm ?? budget.nodeInputDbm?.[feed?.sourceId] ??
    (Number.isFinite(feed?.powerDbm) && Number.isFinite(feed?.pathLossDb) ? feed.powerDbm + feed.pathLossDb : undefined);
  const sourceEstimated = Boolean(feed && (feed.sourcePowerEstimated ?? ![sourceNode?.powerDbm?.[carrier.id], sourceNode?.defaultPowerDbm].some(Number.isFinite)));
  const steps = (feed?.steps || []).map((step) => {
    const cable = cablesById.get(step.edgeId) || cablesByEndpoints.get(step.id);
    const component = nodes.get(step.id);
    const partId = step.kind === "cable" ? step.cableId || cable?.cableId
      : step.kind === "connectors" ? catalogue.connector?.id : component?.partId;
    const part = step.kind === "cable" ? catalogue.cables[partId]
      : step.kind === "connectors" ? catalogue.connector : catalogue[groups[step.kind]]?.[partId];
    const quantity = step.kind === "connectors" ? Number(cable?.connectors ?? 2) : 1;
    const lossDb = Number.isFinite(step.lossDb) ? Math.max(0, step.lossDb) : undefined;
    const gainDb = step.gainDb ?? (Number.isFinite(step.lossDb) ? Math.max(0, -step.lossDb) : undefined);
    const label = cable ? `${cable.fromNode?.name || cable.from} to ${cable.toNode?.name || cable.to}` : component?.name || step.id;
    const net = Number.isFinite(lossDb) && Number.isFinite(gainDb) ? lossDb - gainDb : undefined;
    return { ...step, label, partId, model: part?.model || part?.name, manufacturer: part?.manufacturer || part?.vendor,
      partNumber: part?.partNumber || part?.mpn, componentId: cable?.id || step.id, quantity,
      fromFloorId: cable?.fromNode?.floorId ?? component?.floorId, toFloorId: cable?.toNode?.floorId ?? component?.floorId,
      lengthBasis: step.kind === "cable" ? budget.cables?.[cable?.id]?.estimated ? "Estimated route" : cable?.lengthBasis : undefined,
      port: step.port || cable?.port, inputPort: step.inputPort || (step.kind === "cable" ? step.port || cable?.port : undefined),
      destinationPort: step.kind === "cable" ? cable?.toPort || (cable?.toNode?.kind === "cellular" ? "ant" : "in") : undefined,
      lossDb, gainDb,
      inputPower: Number.isFinite(net) && Number.isFinite(step.powerAfterDbm) ? step.powerAfterDbm + net : undefined,
      cumulativeLoss: Number.isFinite(sourcePower) && Number.isFinite(step.powerAfterDbm) ? sourcePower - step.powerAfterDbm : undefined };
  });
  const eirp = Number.isFinite(power) && Number.isFinite(gain) ? power + gain : undefined;
  const sector = sectors.find((item) => item.id === (node.sectorId || sectors[0]?.id));
  const loss = feed?.pathLossDb;
  const totals = Object.fromEntries(lossSections.map(([key]) => [key, feed ? 0 : undefined]));
  let activeGain = feed ? 0 : undefined;
  for (const step of steps) {
    const key = lossSection(step);
    totals[key] = Number.isFinite(totals[key]) && Number.isFinite(step.lossDb) ? totals[key] + step.lossDb : undefined;
    activeGain = Number.isFinite(activeGain) && Number.isFinite(step.gainDb) ? activeGain + step.gainDb : undefined;
  }
  const passiveLoss = feed && Object.values(totals).every(Number.isFinite) ? Object.values(totals).reduce((a, b) => a + b, 0) : undefined;
  const rated = [...steps.filter((step) => !["cable", "connectors"].includes(step.kind)).map((step) => ({
    label: step.label, watts: budget.ratingsW?.[step.id], input: step.inputPower,
  })), { label: node.name, watts: model?.maxPowerW, input: power }];
  const assessed = rated.filter((item) => item.watts > 0 && Number.isFinite(item.input));
  const exceeded = assessed.filter((item) => item.input > 30 + 10 * Math.log10(item.watts));
  const equipmentCheck = exceeded.length ? "Over catalogue rating" : assessed.length === rated.length ? "Within recorded ratings" :
    assessed.length ? "Partial ratings" : "Ratings unavailable";
  const reconciled = [loss, passiveLoss, activeGain, sourcePower, power].every(Number.isFinite)
    && Math.abs(passiveLoss - activeGain - loss) < 1e-6 && Math.abs(sourcePower - loss - power) < 1e-6;
  const warnings = [
    ...(!feed ? [Number.isFinite(power) ? "Direct antenna input entered in plan" : "No evaluated DAS feed"] : []),
    ...(sourceEstimated ? ["BTS power uses the worker default"] : []),
    ...(steps.some((step) => step.lengthBasis === "Estimated route") ? ["Estimated route lengths"] : []),
    ...(!Number.isFinite(gain) ? ["Antenna gain unavailable for this carrier"] : []),
    ...(feed && !reconciled ? ["Path totals do not reconcile"] : []),
    ...exceeded.map((item) => `${item.label}: input exceeds catalogue rating`),
  ];
  return { node, model, gain, power, eirp, source: sourceNode?.name, sourceId: feed?.sourceId,
    sourcePort: feed?.sourcePort || steps.find((step) => step.kind === "cable")?.port, sourcePower,
    sector: sector?.name ?? node.sectorId, sourceEstimated, loss, steps, totals, activeGain, passiveLoss, warnings, equipmentCheck,
    pathId: JSON.stringify([carrier.id, node.id, feed?.sourceId ?? null, feed?.sourcePort ?? null]),
  };
}
