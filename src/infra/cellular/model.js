// The cellular (IBS/DAS) part of a plan: plan.cellular. It is separate from
// everything Wi-Fi: Wi-Fi code never reads it, and the cellular code never
// changes Wi-Fi access points. The antennas themselves are plan.sources with
// kind "cellular" (so they are placed, moved and drawn like any source).
//
// plan.cellular = {
//   version: 1,
//   catalogue: { antennas: { id: entry } },   // models the project imported, besides the built-in ones
//   carriers: [{ id, name, operator, technology: "LTE"|"NR", band, freqMHz, bandwidthMHz, scsKHz, sectorIds, rsrpLegend }],
//   sectors:  [{ id, name }],
// A carrier is sent by every sector in sectorIds (null: all of them); each sector is its own cell on that
// carrier, so two sectors on one frequency interfere with each other where both reach.
//   settings: { ... see DEFAULT_SETTINGS; patternChoice: { modelId: "uploaded"|"default" } (patternUpload.js) },
//   prediction: { jobId, carrierId, at, settings } | undefined,
// }
// The antenna models are the built-in ones (builtInAntennas.js, from the supplied
// datasheets) plus any the project imported; carriers and targets are per project.

import { DEFAULT_CATALOGUE } from "./engine/catalogue.js";
import { BUILT_IN_ANTENNAS } from "./builtInAntennas.js";
import { bandCentreMHz, carrierProblems } from "./bands.js";
import { bandProblems } from "./antennaPattern.js";

export const DEFAULT_SETTINGS = {
  resolutionM: 1, // receiver grid step
  receiverHeightM: 1.5, // handset height above the floor
  maxDepth: 5,
  samplesPerTx: 1_000_000,
  diffraction: false,
  ueNoiseFigureDb: 7, // handset receiver noise figure, for SINR
  ueAntennaGainDbi: 0,
  ueBodyLossDb: 0,
  // what the RSRP map shows: "sector-sum" (all antennas of the serving cell
  // added: a DAS sends one cell) or "strongest-antenna" (best path / server)
  rsrpCombining: "sector-sum",
  defaultAntennaPowerDbm: 15, // power at a new antenna's port until the DAS network sets it
  defaultAntennaModelId: null, // antenna model of a new antenna (null: the built-in omni)
  rsrpTargetDbm: -95,
  rsrpMarginDb: 0,
  fastFadingMarginDb: 0,
  sinrTargetDb: 5,
  // The RSRP colours of every band: { edges, colors } set by the user (null: the default legend).
  // One legend for the whole project, so maps of different bands and frequencies compare directly.
  rsrpLegend: null,
  // Legacy project-wide RSRP settings (older projects), read until rsrpLegend is set.
  rsrpEdgesDbm: [-120, -114.78, -105.05, -99.78, -94.91, -84.78, -79.65, -74.52, -69.65, -60],
  rsrpColors: null, // null: RSRP_LEGEND.colors when the edges have its length
  sinrEdgesDb: [0, 5, 10, 20],
  sinrColors: null,
  // how the map is coloured: "smooth" blends the colours between the edges (as
  // the design tool's legend), "bands" gives one flat colour per band
  mapStyle: "smooth",
  // run a carrier's prediction again by itself a moment after the design changes (as Wi-Fi does)
  autoPredict: true,
};

export const IBWAVE_RECEIVER_PRESET = { ueAntennaGainDbi: 2.1, ueBodyLossDb: 3 };

// The floors a cellular prediction covers: the project's choice
// (cellular.settings.predictionFloorIds), keeping only floors that still exist,
// in building order of the plan; null when every floor is predicted.
export function predictionFloorIds(plan) {
  const wanted = plan?.cellular?.settings?.predictionFloorIds;
  if (!Array.isArray(wanted) || !wanted.length) return null;
  const ids = (plan.floors || []).map((f) => f.id).filter((id) => wanted.includes(id));
  return ids.length && ids.length < (plan.floors || []).length ? ids : null;
}

export function cellularCoverageThreshold(settings, metric) {
  if (metric === "sinr") return Number(settings.sinrTargetDb);
  return Number(settings.rsrpTargetDbm) + Math.max(0, Number(settings.rsrpMarginDb) || 0) +
    Math.max(0, Number(settings.fastFadingMarginDb) || 0);
}

// LTE RSRP report scale, lowest band first.
export const RSRP_LEGEND = {
  edges: DEFAULT_SETTINGS.rsrpEdgesDbm,
  colors: [
    "#2b2b2b", // < -120
    "#454545", // -120 .. -114.78
    "#3939c5",
    "#6187fa",
    "#50fffd",
    "#4dff4f",
    "#fffe54",
    "#fdd64e",
    "#fb8545",
    "#fa2f3f",
    "#fb34fb", // >= -60
  ],
};
// NR SS-RSRP report ticks are spaced 5 dB apart. The weak end uses blue
// instead of the LTE report's grey, and the strong end tops out at -75 dBm.
export const NR_RSRP_LEGEND = {
  edges: [-120, -115, -110, -105, -100, -95, -90, -85, -80, -75],
  colors: [
    "#24246e", "#3434c6", "#5b83ff", "#4afcff", "#4dff55", "#9cff40",
    "#fffa48", "#ffd64e", "#ff853f", "#ff2446", "#fb34fb",
  ],
};
// the simple 5-band scale (the first default)
export const SIMPLE_RSRP_EDGES = [-105, -95, -85, -75];

export function reportRsrpLegend(carrier) {
  return carrier?.technology === "NR" ? NR_RSRP_LEGEND : RSRP_LEGEND;
}

const HIGH_IS_GOOD = ["#dc2626", "#f97316", "#eab308", "#84cc16", "#16a34a"];

// n colours from bad to good: the 5-colour scale, interpolated when more bands are asked for
function scale(n) {
  if (n <= HIGH_IS_GOOD.length) return HIGH_IS_GOOD.slice(HIGH_IS_GOOD.length - n);
  const rgb = HIGH_IS_GOOD.map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
  return Array.from({ length: n }, (_, i) => {
    const t = (i / (n - 1)) * (rgb.length - 1);
    const a = Math.floor(t);
    const b = Math.min(a + 1, rgb.length - 1);
    const f = t - a;
    return `#${rgb[a].map((v, k) => Math.round(v + (rgb[b][k] - v) * f).toString(16).padStart(2, "0")).join("")}`;
  });
}

const isMidBand = (c) => /^n7[78]$/i.test(c.band || "") || (Number(c.freqMHz) >= 3300 && Number(c.freqMHz) <= 3800);

// The band whose technology picks the default legend: the 3.5 GHz NR band
// (n77/n78), otherwise the first NR band, otherwise the first band.
export function legendCarrier(carriers) {
  return carriers.find((c) => c.technology === "NR" && isMidBand(c)) || carriers.find((c) => c.technology === "NR") || carriers[0] || null;
}

// The RSRP legend of the project: the same for every band and frequency.
// carrierId is accepted for older callers and no longer changes the result.
// fallbackTechnology: the default legend when the project has no band ("NR"
// gives the 3.5 GHz design legend; otherwise the LTE one).
// eslint-disable-next-line no-unused-vars
export function rsrpLegendFor(plan, carrierId, fallbackTechnology) {
  const { carriers, settings } = cellularOf(plan);
  if (Array.isArray(settings.rsrpLegend?.edges)) return settings.rsrpLegend;

  // Older projects kept a legend on a band: the one the user set applies to every band.
  const custom = carriers.find((c) => Array.isArray(c.rsrpLegend?.edges));
  if (custom) return custom.rsrpLegend;

  // Existing custom project legends (before band legends) still apply.
  const { rsrpEdgesDbm: edges, rsrpColors: colors } = settings;
  if (Array.isArray(edges) && (colors || edges.join() !== RSRP_LEGEND.edges.join())) return { edges, colors };
  return reportRsrpLegend(legendCarrier(carriers) || { technology: fallbackTechnology });
}

// Colour bands of a cellular map from the project's RSRP legend (the same for
// every band) or its SINR settings.
export function mapRanges(plan, metric, carrierId, fallbackTechnology) {
  const { settings: s } = cellularOf(plan);
  const unit = metric === "sinr" ? "dB" : "dBm";
  const sinr = metric === "sinr";
  const legend = sinr ? { edges: s.sinrEdgesDb, colors: s.sinrColors } : rsrpLegendFor(plan, carrierId, fallbackTechnology);
  const edges = legend.edges.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  const own = legend.colors;
  const preset = edges.join() === NR_RSRP_LEGEND.edges.join() ? NR_RSRP_LEGEND : RSRP_LEGEND;
  const colors =
    Array.isArray(own) && own.length === edges.length + 1
      ? own
      : !sinr && edges.length === preset.edges.length
        ? preset.colors
        : scale(edges.length + 1);
  return colors.map((color, i) => {
    const min = i === 0 ? -Infinity : edges[i - 1];
    const max = i === edges.length ? Infinity : edges[i];
    const label = i === 0 ? `< ${max} ${unit}` : i === edges.length ? `≥ ${min} ${unit}` : `${min} to ${max} ${unit}`;
    return { min, max, color, label, smooth: s.mapStyle !== "bands" };
  });
}

const uid = () =>
  globalThis.crypto?.randomUUID?.() || `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

// A project saved with the first default RSRP scale (never edited) gets the
// current default, so it shows the design legend too.
function upgradeSettings(s) {
  const old = Array.isArray(s.rsrpEdgesDbm) && s.rsrpEdgesDbm.join() === SIMPLE_RSRP_EDGES.join() && !s.rsrpColors;
  return old ? { ...s, rsrpEdgesDbm: DEFAULT_SETTINGS.rsrpEdgesDbm } : s;
}

export function cellularOf(plan) {
  const c = plan?.cellular || {};
  const approval = c.optimizationParts;
  return {
    version: 1,
    // imported models: antennas, and DAS parts (splitters, couplers, combiners)
    catalogue: {
      antennas: { ...(c.catalogue?.antennas || {}) },
      splitters: { ...(c.catalogue?.splitters || {}) },
      couplers: { ...(c.catalogue?.couplers || {}) },
      inline: { ...(c.catalogue?.inline || {}) },
      risers: { ...(c.catalogue?.risers || {}) },
      cables: { ...(c.catalogue?.cables || {}) },
    },
    carriers: Array.isArray(c.carriers) ? c.carriers : [],
    sectors: Array.isArray(c.sectors) && c.sectors.length ? c.sectors : [{ id: "sector-1", name: "Sector 1" }],
    // DAS cables between parts (plan sources of kind "das") and antennas, see das.js
    cables: Array.isArray(c.cables) ? c.cables : [],
    ...(Array.isArray(c.physicalShafts) && { physicalShafts: c.physicalShafts }),
    ...(approval && { optimizationParts: {
      mode: approval.mode === "approved" ? "approved" : "catalogue",
      ...Object.fromEntries(["antennas", "splitters", "couplers", "cables"].map((group) =>
        [group, Array.isArray(approval[group]) ? approval[group].filter((id) => typeof id === "string") : []])),
    } }),
    settings: upgradeSettings({ ...DEFAULT_SETTINGS, ...(c.settings || {}) }),
    prediction: c.prediction,
  };
}

// The project's antenna models: the built-in ones and the project's imported
// ones (an import with the same id replaces the built-in entry). An old generic
// placeholder stays available only while an antenna still uses it.
export function antennaModels(plan) {
  const used = {};
  for (const s of plan?.sources || [])
    if (s.kind === "cellular" && DEFAULT_CATALOGUE.antennas[s.antennaModelId])
      used[s.antennaModelId] = DEFAULT_CATALOGUE.antennas[s.antennaModelId];
  const all = { ...BUILT_IN_ANTENNAS, ...used, ...cellularOf(plan).catalogue.antennas };
  // the pattern chosen for the prediction: "default" turns the uploaded files off
  // (antennaPattern.js patternFileFor); nothing is set while no choice is made
  const choice = cellularOf(plan).settings?.patternChoice || {};
  for (const [id, m] of Object.entries(all))
    if (m.patternFiles?.length && (choice[id] === "default" || choice[id] === "uploaded")) all[id] = { ...m, patternChoice: choice[id] };
  return all;
}

export const cellularAntennas = (plan, floorId) =>
  (plan?.sources || []).filter((s) => s.kind === "cellular" && (!floorId || s.floorId === floorId));

export function newCarrier(technology = "NR", band = "n78") {
  const nr = technology === "NR";
  return {
    id: uid(),
    name: "",
    operator: "",
    technology,
    band,
    freqMHz: bandCentreMHz(technology, band) ?? 3500,
    bandwidthMHz: 20,
    scsKHz: nr ? 30 : 15,
    sectorIds: null,
  };
}

export function newSector(existing) {
  const n = Math.max(0, ...existing.map((sector) => Number(/^Sector\s+(\d+)$/i.exec(sector.name?.trim())?.[1]) || 0)) + 1;
  return { id: uid(), name: `Sector ${n}` };
}

// Fields a new cellular antenna starts with (it is a plan source of kind "cellular").
// The model a new antenna gets: the selected default, else the first omni.
export function defaultAntennaModel(plan) {
  const models = antennaModels(plan);
  return (
    models[cellularOf(plan).settings.defaultAntennaModelId] ||
    Object.values(models).find((m) => m.type === "omni") ||
    Object.values(models)[0] ||
    null
  );
}

export function newAntennaFields(plan) {
  const c = cellularOf(plan);
  const model = defaultAntennaModel(plan);
  return {
    kind: "cellular",
    name: "Antenna",
    technology: null,
    antennaModelId: model?.id || null,
    sectorId: c.sectors[0]?.id || "sector-1",
    // a panel goes on a wall facing the room, an omni on the ceiling
    mount: model?.type === "panel" ? "wall" : "ceiling",
    azimuthDeg: 0,
    downtiltDeg: 0,
    inputPowerDbm: c.settings.defaultAntennaPowerDbm,
  };
}

// Everything that stops a cellular prediction of one carrier, in words.
export function predictionProblems(plan, carrierId) {
  const c = cellularOf(plan);
  const carrier = c.carriers.find((x) => x.id === carrierId);
  if (!carrier) return ["Add a radio unit and band in the BTS settings (e.g. 3500 MHz)."];
  const out = carrierProblems(carrier).map((m) => `Band: ${m}.`);
  const antennas = cellularAntennas(plan).filter((a) => plan.floors.some((f) => f.id === a.floorId));
  if (!antennas.length) out.push("Place at least one antenna on the plan.");
  const models = antennaModels(plan);
  for (const a of antennas) {
    for (const m of bandProblems(models[a.antennaModelId], carrier.freqMHz)) out.push(`${a.name}: ${m}.`);
    if (!Number.isFinite(Number(a.inputPowerDbm))) out.push(`${a.name}: enter the power at the antenna port.`);
  }
  return out;
}
