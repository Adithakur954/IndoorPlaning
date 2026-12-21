import { boundaryAreas, pointsOf } from "../../utils/geometry.js";
import { floorRoutingInput } from "../core/planGeometry.js";
import { bandProblems, patternFor } from "./antennaPattern.js";
import { bandEntry, patternFileFor } from "./antennaPattern.js";
import { carrierLabel, resourceBlocksFor, rsrpOffsetDb } from "./bands.js";
import { dasCatalogue } from "./das.js";
import { rfCables } from "./physicalPorts.js";
import { rfSignalContractFor, usesPortAwareRf } from "./rfSignals.js";
import { syncEquipmentNames } from "./equipmentNames.js";
import { cellularOf, defaultAntennaModel, predictionFloorIds } from "./model.js";

export function parseDasMounts(text) {
  const mounts = new Map();
  for (const row of text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)) {
    const fields = row.split(/[,\s]+/);
    const [x, z] = fields.map(Number);
    if (fields.length !== 2 || ![x, z].every(Number.isFinite))
      throw Error("Use one x, z coordinate pair in metres per line.");
    mounts.set(`${x},${z}`, { x, z });
  }
  return [...mounts.values()];
}

const pair = ({ x, z }) => [Number(x), Number(z)];
const obstructed = (room) => room.installationAccess === "forbidden" ||
  /^(?:lift|elevator)(?:\s+shaft)?(?:\s+\d+)?$|^open\s+to\s+sky$/i.test(String(room.name || "").trim());

// The client serializes the existing plan geometry and catalogue. Route
// finding, RF budgets, candidate search and coverage scoring run in the worker.
// The DAS parts and antennas the RF worker evaluates. A BTS's equipment
// record and radio units (radioUnits.js), a part's port names, connectors and
// notes (portSettings) and an antenna's port count (rfPorts) are left out of
// these sources: their RF-relevant values (carriers, allocated power, enabled
// ports, passbands) reach the worker through rfSignalNetwork instead, and their
// documentation never changes a prediction or link budget. Which port a cable uses is in the cables
// (rfCables); a network the engine cannot evaluate is stopped before a
// request is built (physicalPorts.js rfReadiness).
export const rfNetworkSources = (plan) =>
  plan.sources
    .filter((item) => ["cellular", "das"].includes(item.kind))
    // eslint-disable-next-line no-unused-vars
    .map(({ bts, radioUnits, portSettings, rfPorts, ...item }) => item);

// The worker gets each model's pattern resolved (profile.patterns, gains), not
// the uploaded files themselves: they stay in the project, out of the request
// and of the run history that keeps it.
const withoutPatternFiles = (catalogue) => ({
  ...catalogue,
  antennas: Object.fromEntries(Object.entries(catalogue.antennas).map(([id, m]) => {
    const { patternFiles: _files, patternChoice: _choice, ...rest } = m; // eslint-disable-line no-unused-vars
    return [id, rest];
  })),
});

// a lock guides the design of a floor; a prediction (no floor) does not depend on it
const withoutLock = ({ locked: _locked, ...item }) => item; // eslint-disable-line no-unused-vars

export function dasDesignInput(plan, carrierId, floorId, options = {}) {
  const config = cellularOf(plan);
  const carrier = config.carriers.find((item) => item.id === carrierId);
  if (!carrier) throw Error("Select a cellular carrier.");
  const routing = floorId ? floorRoutingInput(plan, floorId, plan.cabling?.pathway) : null;
  const rooms = plan.rooms.filter((r) => r.floorId === floorId);
  const outlines = floorId ? boundaryAreas(plan, floorId) : [];
  const catalogue = dasCatalogue(plan);
  const bands = config.carriers.map((band) => ({ ...band, freqMHz: Number(band.freqMHz) }));
  const patterns = {}, gains = {};
  for (const band of bands) {
    gains[band.id] = {};
    for (const [id, model] of Object.entries(catalogue.antennas)) {
      const gain = patternFileFor(model, band.freqMHz)?.gainDbi ?? bandEntry(model, band.freqMHz)?.gainDbi ?? model.gainDbi;
      if (Number.isFinite(gain)) gains[band.id][id] = gain;
      if (band.id === carrierId && !bandProblems(model, band.freqMHz).length)
        patterns[id] = { ...patternFor(model, band.freqMHz), model: model.name || model.id };
    }
  }
  const s = config.settings;
  return {
    ...options, floorId, catalogue: withoutPatternFiles(catalogue), gains, carriers: bands, policy: config.optimizationParts,
    network: floorId
      ? { sources: rfNetworkSources(plan), cables: rfCables(plan) }
      : { sources: rfNetworkSources(plan).map(withoutLock), cables: rfCables(plan).map(withoutLock) },
    // a network with radio unit ports or multi-input equipment: the canonical
    // RF contract (contracts/rf-signal-flow) the worker evaluates for antenna
    // powers. Absent for a legacy network, so its request and stamp are unchanged.
    ...(usesPortAwareRf(plan) && { rfSignalNetwork: rfSignalContractFor(plan, carrierId) }),
    floors: plan.floors.map(({ id, elevation }) => ({ id, elevation })), sectors: config.sectors,
    equipmentRooms: plan.infrastructure?.equipmentRooms || [], defaultModel: defaultAntennaModel(plan)?.id,
    newCellHeightM: Number(plan.rf?.newCellHeightM) || 3, carrierSectors: carrier.sectorIds,
    receiverRooms: plan.rooms.map((room) => ({
      id: room.id, name: room.name, floorId: room.floorId, height: room.height,
      receiverGrid: room.receiverGrid, dasCoveragePct: room.dasCoveragePct, points: pointsOf(room).map(pair),
    })),
    receiverBoundaries: outlines.map((outline) => pointsOf(outline).map(pair)),
    geometry: {
      areas: (outlines.length ? outlines : rooms).map(pointsOf),
      walls: routing?.walls || [],
      pathways: [...(plan.infrastructure?.pathways || []), ...(routing?.trays || [])]
        .filter((p) => p.floorId === floorId && p.status === "confirmed" && p.points?.length > 1 &&
          p.points.every((q) => Number.isFinite(q.x) && Number.isFinite(q.z)))
        .map((p) => p.points.map(pair)),
      zones: [
        ...(routing?.noGo || []), ...rooms.filter(obstructed).map(pointsOf),
        ...(plan.infrastructure?.restrictedAreas || []).filter((area) => area.floorId === floorId).map((area) => area.polygon),
        ...(routing?.columns || []).map(({ x0, z0, x1, z1 }) =>
          [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }]),
      ].filter((poly) => poly?.length >= 3),
      mountZones: rooms.filter((room) => room.receiverGrid === "excluded").map(pointsOf),
    },
    profile: {
      carrier: {
        id: carrier.id, label: carrierLabel(carrier), technology: carrier.technology,
        band: carrier.band || null, freqMHz: Number(carrier.freqMHz), bandwidthMHz: Number(carrier.bandwidthMHz),
        scsKHz: carrier.technology === "LTE" ? 15 : Number(carrier.scsKHz) || 30, resourceBlocks: resourceBlocksFor(carrier),
        rsrpOffsetDb: Number(rsrpOffsetDb(carrier).toFixed(3)),
      },
      patterns,
      settings: {
        resolutionM: Number(s.resolutionM), receiverHeightM: Number(s.receiverHeightM), maxDepth: Number(s.maxDepth),
        samplesPerTx: Number(s.samplesPerTx), diffraction: Boolean(s.diffraction), ueNoiseFigureDb: Number(s.ueNoiseFigureDb),
        ueAntennaGainDbi: Number(s.ueAntennaGainDbi), ueBodyLossDb: Number(s.ueBodyLossDb),
        floorIds: floorId ? [floorId] : predictionFloorIds(plan),
      },
    },
  };
}

export function applyDasDesign(plan, design) {
  // the worker's design does not carry a BTS's equipment record or radio
  // units: keep them from the plan, by part id
  const kept = new Map(plan.sources.filter((s) => s.bts || s.radioUnits).map((s) => [s.id, s]));
  const sources = design.sources.map((item) => {
    const old = kept.get(item.id);
    if (!old || item.kind !== "das" || item.dasType !== "source") return item;
    return { ...item, ...(old.bts ? { bts: old.bts } : {}), ...(old.radioUnits ? { radioUnits: old.radioUnits } : {}) };
  });
  return syncEquipmentNames(plan, {
    ...plan,
    sources: [...plan.sources.filter((item) => !["cellular", "das"].includes(item.kind)), ...sources],
    cellular: { ...plan.cellular, cables: design.cables },
  });
}

export function dasBudgetInput(plan, carrier) {
  return {
    carrier: carrier ? { id: carrier.id, freqMHz: Number(carrier.freqMHz) } : null,
    network: {
      sources: rfNetworkSources(plan),
      cables: rfCables(plan),
    },
    floors: plan.floors.map(({ id, elevation }) => ({ id, elevation })),
    catalogue: withoutPatternFiles(dasCatalogue(plan)),
  };
}
