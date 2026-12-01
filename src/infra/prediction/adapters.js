// Adapters between the prediction contract (contracts/prediction, version
// CONTRACT_VERSION) and the payloads the current Rust service and Python
// workers accept and return. The contract is the application's own model; the
// adapters keep the workers unchanged (backward compatible) until they speak
// the contract natively.
//
// Coordinates: the plan is x east, z south (metres), y up; building y = floor
// elevation + height above the floor. The Sionna scene is Z-up:
// scene(x, y, z) = (x, -z, y) (sceneExport.js toScene), so plan z = -scene y
// and building y = scene z.

import { boundaryAreas, pointsOf } from "../../utils/geometry.js";

export const CONTRACT_VERSION = "1.0.0";

export const COORDINATE_SYSTEM = Object.freeze({
  frame: "building",
  units: "m",
  up: "y",
  planAxes: "x-east,z-south",
  sceneTransform: "scene(x,y,z) = (x, -z, y)",
});

export const buildingToScene = ({ x, y, z }) => [x, -z, y];
export const sceneToBuilding = ([sx, sy, sz]) => ({ x: sx, y: sz, z: -sy });

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const round = (v, d = 4) => Math.round(v * 10 ** d) / 10 ** d;
const elevationOf = (plan, floorId) => num(plan.floors?.find((f) => f.id === floorId)?.elevation);

/** Prediction areas of a floor as contract polygons: the building outline (else the rooms), less excluded rooms. */
export function floorAreas(plan, floorId) {
  const ring = (pts) => pts.map((p) => ({ x: round(num(p.x)), z: round(num(p.z)) }));
  const outlines = boundaryAreas(plan, floorId);
  const rooms = (plan.rooms || []).filter((r) => r.floorId === floorId);
  const include = (outlines.length ? outlines : rooms.filter((r) => r.receiverGrid !== "excluded"))
    .map((a) => ({ id: a.id, outer: ring(pointsOf(a)), ...(a.holes?.length ? { holes: a.holes.map(ring) } : {}) }))
    .filter((p) => p.outer.length >= 3);
  const exclude = rooms
    .filter((r) => r.receiverGrid === "excluded")
    .map((r) => ({ id: r.id, outer: ring(pointsOf(r)) }))
    .filter((p) => p.outer.length >= 3);
  return { floorId, include, ...(exclude.length ? { exclude } : {}), source: outlines.length ? "boundary" : "rooms" };
}

// ---- Wi-Fi ---------------------------------------------------------------------------

const WIFI_NOISE_KEYS = { "2.4": "noiseFloor24Dbm", 5: "noiseFloor5Dbm", 6: "noiseFloor6Dbm" };

/**
 * The contract request of a Wi-Fi run from the plan and the run settings used
 * by useRayTracedPrediction (resolutionM, maxDepth, samplesPerTx, device,
 * noiseFloor*Dbm, weakThresholdDbm, receiverGainDbi ...). AP power is the
 * radio's conducted power; the worker adds the antenna gain (EIRP, isotropic).
 */
export function wifiContractRequest(plan, settings, { floorIds = null, requestId, sceneSha256, receiverHeightM = 1.5, areas = null } = {}) {
  const floors = (plan.floors || []).filter((f) => !floorIds || floorIds.includes(f.id));
  const aps = (plan.sources || []).filter(
    (s) => s.kind !== "cellular" && s.kind !== "das" && floors.some((f) => f.id === s.floorId),
  );
  const carrierOf = (ap) => `wifi-${Number(ap.freqMHz || 2400)}-${Number(ap.bandwidthMHz) || 20}`;
  const carriers = new Map();
  for (const ap of aps) {
    const id = carrierOf(ap);
    if (!carriers.has(id))
      carriers.set(id, {
        id,
        technology: "wifi",
        frequencyMHz: Number(ap.freqMHz || 2400),
        bandwidthMHz: Number(ap.bandwidthMHz) || 20,
        channel: ap.channel ?? null,
      });
  }
  const noise = {};
  for (const [band, key] of Object.entries(WIFI_NOISE_KEYS)) if (Number.isFinite(Number(settings[key]))) noise[band] = Number(settings[key]);
  return {
    contractVersion: CONTRACT_VERSION,
    requestId: requestId || `wifi-${Date.now()}`,
    network: "wifi",
    coordinateSystem: { ...COORDINATE_SYSTEM },
    scene: {
      format: "sionna-xml-ply",
      ...(sceneSha256 ? { contentSha256: sceneSha256 } : {}),
      floorScope: floorIds ? "selected" : "all",
      floors: floors.map((f) => ({ id: f.id, name: f.name || f.id, elevationM: num(f.elevation) })),
    },
    carriers: [...carriers.values()].map((c) => {
      const band = c.frequencyMHz < 3000 ? "2.4" : c.frequencyMHz < 5925 ? "5" : "6";
      return noise[band] !== undefined ? { ...c, noiseFloor20MHzDbm: noise[band] } : c;
    }),
    transmitters: aps.map((ap) => {
      const h = num(ap.heightM, 2);
      return {
        id: ap.id,
        equipmentId: ap.id,
        name: ap.name || ap.id,
        floorId: ap.floorId,
        carrierId: carrierOf(ap),
        positionM: { x: num(ap.x), y: elevationOf(plan, ap.floorId) + h, z: num(ap.z) },
        mountingHeightM: h,
        ...(ap.heightM == null ? { mountingHeightEstimated: true } : {}),
        power: { reference: "conducted", dBm: num(ap.txPowerDbm, 20), source: "typed" },
        antenna: { gainDbi: num(ap.antennaGainDbi), patternId: null, gainIncludedInPower: false },
        feed: { kind: "direct" },
      };
    }),
    receivers: {
      gridSizeM: num(settings.resolutionM, 1),
      heightsM: [receiverHeightM],
      antennaGainDbi: num(settings.receiverGainDbi),
      areas: areas || floors.map((f) => floorAreas(plan, f.id)),
    },
    solver: {
      engine: "sionna-rt",
      maxDepth: num(settings.maxDepth, 5),
      samplesPerTx: num(settings.samplesPerTx, 1_000_000),
      reflection: true,
      refraction: settings.refraction !== false,
      diffraction: Boolean(settings.diffraction),
      device: settings.device || "auto",
      ...(settings.seed !== undefined ? { seed: num(settings.seed) } : {}),
      ...(settings.cpuThreads ? { cpuThreads: num(settings.cpuThreads) } : {}),
    },
    metrics: ["rssi", "snr", "bestAp"],
    ...(Number.isFinite(Number(settings.weakThresholdDbm)) ? { thresholds: { rssi: Number(settings.weakThresholdDbm) } } : {}),
  };
}

/**
 * The current service's Wi-Fi job settings (camelCase, service/src/settings.rs)
 * for a contract request. Options the current Wi-Fi worker cannot run are
 * returned as `unsupported` (never silently dropped).
 */
export function contractToWifiSettings(request) {
  const unsupported = [];
  const s = request.solver;
  const r = request.receivers;
  if (r.heightsM.length > 1) unsupported.push("multiple receiver heights");
  if (r.verticalSections?.length) unsupported.push("vertical prediction sections");
  if (s.diffuseReflection) unsupported.push("diffuse reflection (Wi-Fi job)");
  if (s.reflection === false) unsupported.push("turning specular reflection off");
  if (request.receivers.bodyLossDb) unsupported.push("receiver body loss (Wi-Fi job)");
  for (const m of request.metrics) if (!["rssi", "snr", "bestAp", "totalPower"].includes(m)) unsupported.push(`metric ${m}`);
  const settings = {
    device: s.device || "auto",
    resolutionM: r.gridSizeM,
    maxDepth: s.maxDepth,
    samplesPerTx: s.samplesPerTx,
    refraction: s.refraction !== false,
    diffraction: Boolean(s.diffraction),
    floorIds: request.scene.floorScope === "all" ? null : request.scene.floors.map((f) => f.id),
    receiverGainDbi: r.antennaGainDbi ?? 0,
    ...(request.thresholds?.rssi !== undefined ? { weakThresholdDbm: request.thresholds.rssi } : {}),
    ...(s.seed !== undefined ? { seed: s.seed } : {}),
    ...(s.cpuThreads ? { cpuThreads: s.cpuThreads } : {}),
  };
  for (const c of request.carriers) {
    if (c.noiseFloor20MHzDbm === undefined) continue;
    const band = c.frequencyMHz < 3000 ? "2.4" : c.frequencyMHz < 5925 ? "5" : "6";
    settings[WIFI_NOISE_KEYS[band]] = c.noiseFloor20MHzDbm;
  }
  return { settings, unsupported };
}

// ---- cellular --------------------------------------------------------------------------

/**
 * The contract request of a cellular run from buildCellularRequest's request
 * (src/infra/cellular/request.js). Antenna power there is the power at the
 * antenna port (DAS-derived where fed by the DAS); the pattern adds the gain.
 */
export function cellularContractRequest(plan, legacy, { requestId, dasFed = {}, sceneSha256, areas = null } = {}) {
  const c = legacy.carrier;
  const technology = c.technology === "LTE" ? "lte" : "nr";
  const floorIds = legacy.settings.floorIds;
  const floors = (plan.floors || []).filter((f) => !floorIds || floorIds.includes(f.id));
  const patterns = Object.fromEntries(
    Object.entries(legacy.patterns).map(([k, p]) => [k, { format: "cuts", ...p }]),
  );
  return {
    contractVersion: CONTRACT_VERSION,
    requestId: requestId || `cellular-${c.id}-${Date.now()}`,
    network: "cellular",
    coordinateSystem: { ...COORDINATE_SYSTEM },
    scene: {
      format: "sionna-xml-ply",
      ...(sceneSha256 ? { contentSha256: sceneSha256 } : {}),
      floorScope: floorIds ? "selected" : "all",
      floors: floors.map((f) => ({ id: f.id, name: f.name || f.id, elevationM: num(f.elevation) })),
    },
    carriers: [
      {
        id: c.id,
        label: c.label,
        technology,
        band: c.band ?? null,
        frequencyMHz: c.freqMHz,
        bandwidthMHz: c.bandwidthMHz,
        scsKHz: c.scsKHz,
        resourceBlocks: c.resourceBlocks,
        referenceSignal: { model: "equalSpread", offsetDb: c.rsrpOffsetDb },
      },
    ],
    transmitters: legacy.antennas.map((a) => {
      const p = sceneToBuilding(a.position);
      const fed = dasFed[a.id];
      return {
        id: a.id,
        equipmentId: a.id,
        name: a.name,
        floorId: a.floorId,
        carrierId: c.id,
        sectorId: a.sectorId,
        positionM: { x: round(p.x), y: round(p.y), z: round(p.z) },
        mountingHeightM: round(p.y - elevationOf(plan, a.floorId)),
        power: { reference: "antennaPort", dBm: a.powerDbm, source: fed ? "das" : "typed", ...(fed?.estimated ? { estimated: true } : {}) },
        antenna: {
          gainDbi: legacy.patterns[a.pattern]?.gainDbi ?? 0,
          patternId: a.pattern,
          // legacy (yaw, pitch, roll): yaw = -azimuth, pitch = downtilt (90 = ceiling, pointing down)
          azimuthDeg: round(-a.orientationDeg[0], 3) + 0,
          downtiltDeg: a.orientationDeg[1],
          gainIncludedInPower: false,
        },
        feed: fed ? { kind: "das", ...(fed.sourceId ? { sourceId: fed.sourceId } : {}), ...(fed.estimated ? { estimated: true } : {}) } : { kind: "direct" },
      };
    }),
    antennaPatterns: patterns,
    receivers: {
      gridSizeM: legacy.settings.resolutionM,
      heightsM: [legacy.settings.receiverHeightM],
      antennaGainDbi: legacy.settings.ueAntennaGainDbi ?? 0,
      bodyLossDb: legacy.settings.ueBodyLossDb ?? 0,
      noiseFigureDb: legacy.settings.ueNoiseFigureDb,
      areas: areas || floors.map((f) => floorAreas(plan, f.id)),
    },
    solver: {
      engine: "sionna-rt",
      maxDepth: legacy.settings.maxDepth,
      samplesPerTx: legacy.settings.samplesPerTx,
      reflection: true,
      refraction: true,
      diffraction: legacy.settings.diffraction,
    },
    sectors: legacy.sectors.map((x) => ({ id: x.id, ...(x.name != null ? { name: x.name } : {}) })),
    metrics: ["rsrp", "sinr", "bestServer", "bestAntenna"],
  };
}

/**
 * The current cellular worker request for a contract request: exactly the
 * shape buildCellularRequest produces (tested round trip). `sectors` come
 * from the transmitters' sectorId (with names when given).
 */
export function contractToCellularRequest(request) {
  const unsupported = [];
  const c = request.carriers[0];
  if (request.carriers.length > 1) unsupported.push("more than one carrier per run");
  if (request.receivers.heightsM.length > 1) unsupported.push("multiple receiver heights");
  if (request.receivers.verticalSections?.length) unsupported.push("vertical prediction sections");
  if (request.solver.diffuseReflection) unsupported.push("diffuse reflection (cellular job)");
  if (c.referenceSignal && c.referenceSignal.model !== "equalSpread")
    unsupported.push(`reference-signal model ${c.referenceSignal.model}`);
  for (const m of request.metrics) if (!["rsrp", "sinr", "bestServer", "bestAntenna"].includes(m)) unsupported.push(`metric ${m}`);
  const sectorIds = [...new Set(request.transmitters.map((t) => t.sectorId).filter(Boolean))];
  const settings = {
    resolutionM: request.receivers.gridSizeM,
    receiverHeightM: request.receivers.heightsM[0],
    maxDepth: request.solver.maxDepth,
    samplesPerTx: request.solver.samplesPerTx,
    diffraction: Boolean(request.solver.diffraction),
    ueNoiseFigureDb: request.receivers.noiseFigureDb,
    floorIds: request.scene.floorScope === "all" ? null : request.scene.floors.map((f) => f.id),
    ...(request.receivers.antennaGainDbi ? { ueAntennaGainDbi: request.receivers.antennaGainDbi } : {}),
    ...(request.receivers.bodyLossDb ? { ueBodyLossDb: request.receivers.bodyLossDb } : {}),
  };
  const patterns = Object.fromEntries(
    Object.entries(request.antennaPatterns || {}).map(([k, { format: _f, ...p }]) => [k, p]),
  );
  return {
    unsupported,
    request: {
      carrier: {
        id: c.id,
        label: c.label,
        technology: c.technology === "lte" ? "LTE" : "NR",
        band: c.band ?? null,
        freqMHz: c.frequencyMHz,
        bandwidthMHz: c.bandwidthMHz,
        scsKHz: c.scsKHz,
        resourceBlocks: c.resourceBlocks,
        rsrpOffsetDb: c.referenceSignal?.offsetDb ?? round(10 * Math.log10(12 * c.resourceBlocks), 3),
      },
      sectors: request.sectors?.length
        ? request.sectors.filter((x) => sectorIds.includes(x.id)).map((x) => ({ id: x.id, name: x.name }))
        : sectorIds.map((id) => ({ id, name: id })),
      antennas: request.transmitters.map((t) => ({
        id: t.id,
        name: t.name,
        floorId: t.floorId,
        sectorId: t.sectorId,
        position: buildingToScene(t.positionM).map((v) => round(v) + 0),
        orientationDeg: [round(-(t.antenna.azimuthDeg ?? 0), 3) + 0, t.antenna.downtiltDeg ?? 0, 0],
        powerDbm: t.power.dBm,
        pattern: t.antenna.patternId,
      })),
      patterns,
      settings,
    },
  };
}

// ---- results ---------------------------------------------------------------------------

const flat = (grid) => (Array.isArray(grid?.[0]) ? grid.flat() : grid || []);

/**
 * A worker radio map (maps/<floor>__<f>MHz.json, Wi-Fi or cellular) as a
 * contract radio map. Values are copied as simulated (no interpolation);
 * an index grid is null where no signal reached the cell.
 */
export function legacyMapToContract(map, { network, carrierId = null, jobId = null, modelVersion = null } = {}) {
  const cellular = network === "cellular" || map.network === "cellular";
  const [nz, nx] = map.shape || [map.zCentersM.length, map.xCentersM.length];
  const metrics = {};
  const definitions = {};
  const labels = {};
  const power = flat(map.bestDbm);
  const reached = (i) => power[i] !== null && power[i] !== undefined;
  const indexGrid = (grid) => flat(grid).map((v, i) => (reached(i) && Number.isInteger(v) ? v : null));
  if (cellular) {
    metrics.rsrp = { unit: "dBm", kind: "continuous", values: power };
    definitions.rsrp = map.quantity || "RSRP of the best cell (dBm per resource element).";
    if (map.bestSinrDb) metrics.sinr = { unit: "dB", kind: "continuous", values: flat(map.bestSinrDb) };
    labels.sectors = (map.sectors || map.accessPoints || []).map((s) => ({ id: s.id, name: s.name || s.id }));
    labels.antennas = (map.antennas || []).map((a) => ({ id: a.id, name: a.name || a.id, sectorId: a.sectorId ?? null }));
    if (map.bestApIndex) metrics.bestServer = { unit: "index", kind: "categorical", labelSet: "sectors", values: indexGrid(map.bestApIndex) };
    if (map.bestAntennaIndex)
      metrics.bestAntenna = { unit: "index", kind: "categorical", labelSet: "antennas", values: indexGrid(map.bestAntennaIndex) };
  } else {
    metrics.rssi = { unit: "dBm", kind: "continuous", values: power };
    definitions.rssi = map.quantity || "Predicted received power of the strongest AP (dBm).";
    if (map.bestSnrDb) {
      metrics.snr = { unit: "dB", kind: "continuous", values: flat(map.bestSnrDb) };
      if (map.snr?.definition) definitions.snr = map.snr.definition;
    }
    if (map.totalDbm) metrics.totalPower = { unit: "dBm", kind: "continuous", values: flat(map.totalDbm) };
    labels.accessPoints = (map.accessPoints || []).map((a) => ({ id: a.id, name: a.name || a.id }));
    if (map.bestApIndex) metrics.bestAp = { unit: "index", kind: "categorical", labelSet: "accessPoints", values: indexGrid(map.bestApIndex) };
  }
  const perTx = cellular ? map.perSectorRsrpDbm : map.perApDbm;
  return {
    contractVersion: CONTRACT_VERSION,
    floorId: map.floorId,
    ...(map.floorName ? { floorName: map.floorName } : {}),
    carrierId: carrierId ?? map.carrier?.id ?? null,
    technology: cellular ? (map.carrier?.technology === "LTE" ? "lte" : "nr") : "wifi",
    frequencyMHz: map.frequencyMHz,
    receiverHeightM: map.planeHeightM,
    grid: {
      cellSizeM: map.cellSizeM,
      nx,
      nz,
      xCentersM: map.xCentersM,
      zCentersM: map.zCentersM,
      order: "row-major:z,x",
    },
    metrics,
    labels,
    ...(perTx ? { perTransmitter: { metric: cellular ? "rsrp" : "rssi", labelSet: cellular ? "sectors" : "accessPoints", values: perTx.map(flat) } } : {}),
    definitions,
    provenance: {
      adaptedFrom: cellular ? "cellular_worker map v0" : "sionna_worker map v0",
      ...(modelVersion ? { modelVersion } : {}),
      ...(jobId ? { jobId } : {}),
    },
  };
}

/** A worker result.json (Wi-Fi or cellular) as a contract result. */
export function legacyResultToContract(result, { network, jobId = null, requestId = null } = {}) {
  const cellular = network === "cellular" || result.network === "cellular";
  const carrier = cellular && result.carrier
    ? {
        id: result.carrier.id,
        label: result.carrier.label,
        technology: result.carrier.technology === "LTE" ? "lte" : "nr",
        frequencyMHz: result.carrier.frequencyMHz,
        bandwidthMHz: result.carrier.bandwidthMHz,
        resourceBlocks: result.carrier.resourceBlocks ?? null,
      }
    : null;
  const metrics = cellular ? ["rsrp", "sinr", "bestServer", "bestAntenna"] : ["rssi", "snr", "bestAp", "totalPower"];
  return {
    contractVersion: CONTRACT_VERSION,
    requestId,
    jobId,
    status: result.status === "ok" ? "ok" : "failed",
    network: cellular ? "cellular" : "wifi",
    carrier,
    model: { modelVersion: result.model?.modelVersion || "unknown", worker: cellular ? "cellular_worker" : "sionna_worker", engine: result.versions || {} },
    backend: result.backend || null,
    maps: (result.floors || []).map((f) => ({
      floorId: f.floorId,
      carrierId: carrier?.id ?? null,
      frequencyMHz: f.frequencyMHz ?? carrier?.frequencyMHz,
      receiverHeightM: null, // the map file carries the plane height
      metrics,
      file: f.file,
      cells: f.cells,
      summary: Object.fromEntries(Object.entries(f).filter(([k]) => !["floorId", "frequencyMHz", "file", "cells", "solveSeconds"].includes(k))),
      solveSeconds: f.solveSeconds ?? null,
    })),
    provenance: {
      sceneSha256: result.sceneSha256 ?? null,
      settings: result.settings || {},
      assumptions: result.assumptions || [],
      warnings: [...(result.exportWarnings || []), ...(result.warnings || [])],
      materialOverrides: result.materialOverrides ?? null,
      adaptedFrom: cellular ? "cellular_worker result v0" : "sionna_worker result v0",
    },
    resources: result.resources || null,
  };
}
