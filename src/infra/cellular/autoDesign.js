// Automatic DAS Design of one floor: antennas, splitters, couplers and cables
// from the requirements the user types. The UI is AutoDasDesign.jsx.
// It is separate from EIRP Optimisation (eirpOptimizer.js), which tunes an existing design.
//
// Who does what (docs/ARCHITECTURE.md):
// - here (JavaScript): the floor, the catalogue and the requirements as one
//   request, and the answer turned into plan parts and cables;
// - the Rust RF engine (rfcore/src/autodesign.rs, WebAssembly in a Web Worker):
//   antenna places, cable routes and equipment.
// Every design is confirmed with the plan's own link budget (eirpRows) before it
// is shown. Coverage is an estimate until the prediction is run.
import { buildWalls } from "../../utils/wallGraph.js";
import { looseWallOpenings } from "../../utils/wallPieces.js";
import { wallThicknessOf } from "../../utils/wallSolids.js";
import { defaultLossDb, sanitizeOverrides, slabLossDb } from "../../utils/materialModel.js";
import { bbox, inside, pointsOf } from "../../utils/geometry.js";
import { floorRoutingInput, solidPieces } from "../core/planGeometry.js";
import { pointInPolygon } from "../core/pathway.js";
import { bandProblems, isOmni, patternFor } from "./antennaPattern.js";
import { carrierLabel, rsrpOffsetDb } from "./bands.js";
import { dasCatalogue, dasPowers, newCable, newDasPart } from "./das.js";
import { eirpRows } from "./eirpOptimizer.js";
import { cableLossDb } from "./engine/passive.js";
import { passivePortLossDb } from "./engine/ports.js";
import { nextEquipmentName } from "./equipmentNames.js";
import { cellularFloorArea } from "./mapStatistics.js";
import { antennaModels, cellularAntennas, cellularCoverageThreshold, cellularOf, defaultAntennaModel, newAntennaFields } from "./model.js";
import { allowedDasPart, dasPassiveIssue, dasPassivePool } from "./optimizerParts.js";
import { dasObstructedRoom } from "./optimizerRoutes.js";
import { buildConnection, componentPorts, withCable } from "./physicalPorts.js";
import { UPLINK_DEFAULTS, networkVerification, rfVerification, uplinkCheck } from "./dasVerify.js";
import { needsShaft, routeThroughShaft, shaftChoices } from "./shaftRouting.js";
import { bandsFromBts } from "./radioUnitCarrierLink.js";
import { orientationDeg } from "./request.js";

const MAX_CELLS = 2200;
const MAX_CANDIDATES = 450; // ceiling places, all omni models together up to 700
const MAX_WALL_PLACES = 350; // panels: places on the walls, all models together
const PANEL_OFF_WALL_M = 0.1;
const PANEL_CLEAR_M = 2; // free room a panel needs in front of it
const MAX_GRID = 7000;
const ROUTE_DB = 0.05;
// The coverage estimate against the planner's own predictions of ten designs
// (two buildings, 1825 and 3500 MHz): free space and walls match the strongest
// antenna (Best path), the sum of the antennas (Total) is 2 dB per decade
// stronger. 1 dB per decade is kept back, so a design rather has too much.
const FILL_DB = { "strongest-antenna": -1, "sector-sum": 1 };
const blank = (v) => v == null || v === "";
const newId = () => globalThis.crypto?.randomUUID?.() || `auto-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export const DESIGN_STARTS = {
  add: "Keep what is there, add what is missing",
  placed: "Cable the antennas already placed",
  rebuild: "Fix the cabling (keep antennas, new splitters and cables)",
  new: "New design (replaces this floor's DAS)",
};
/** Starts that keep the antennas where they stand and only design their cabling. */
export const cablesOnly = (start) => start === "placed" || start === "rebuild";

/** How a floor's design starts unless the user chooses: its antennas without cables, else added to, else new. */
export function defaultStart(plan, floorId) {
  const fed = new Set(cellularOf(plan).cables.map((c) => c.to));
  const antennas = cellularAntennas(plan, floorId);
  if (antennas.some((a) => !fed.has(a.id))) return "placed";
  return antennas.length && !feedOptions(plan, floorId).some((o) => o.floorId === floorId && !o.problem) ? "new" : "add";
}

/** The requirements the form starts with; what the user typed last time wins. */
export function designRequirements(plan) {
  const { settings } = cellularOf(plan);
  const saved = settings.autoDesign || {};
  return {
    rsrpDbm: cellularCoverageThreshold(settings, "rsrp"),
    coveragePct: 95,
    minEirpDbm: settings.eirpTarget?.min ?? 10,
    maxEirpDbm: "", // no limit unless the user types one
    roomMinPct: "", // no per-room minimum unless the user types one
    balanceDb: "", // no EIRP balance window unless the user types one
    sinrDb: "", // checked on the prediction only when typed
    leakDbm: "", // checked on the prediction only when typed
    ...UPLINK_DEFAULTS,
    minSpacingM: 5,
    wallClearanceM: 1,
    maxAntennas: "",
    maxRunM: "",
    heightM: 3,
    ...saved,
    // before it was the user's choice, minimum + 10 was filled in and saved: not a typed limit
    ...(!saved.maxEirpTyped && { maxEirpDbm: "" }),
    antennaModelIds: saved.antennaModelIds || [saved.antennaModelId || defaultAntennaModel(plan)?.id].filter(Boolean),
    // equipment the user unticked: { splitters: [id], couplers: [id], cables: [id], attenuators: [id] }
    without: saved.without || {},
  };
}

// label, lowest, highest, may be empty
const LIMITS = {
  rsrpDbm: ["Signal level", -140, -40],
  coveragePct: ["Coverage", 1, 100],
  minEirpDbm: ["Minimum EIRP", -30, 40],
  maxEirpDbm: ["Maximum EIRP", -30, 60, true],
  roomMinPct: ["Every room at least", 1, 100, true],
  balanceDb: ["EIRP balance window", 0, 40, true],
  sinrDb: ["SINR at least", -10, 40, true],
  leakDbm: ["Leakage outside at most", -150, -40, true],
  uePowerDbm: ["Phone power", 0, 33],
  btsNoiseFigureDb: ["BTS noise figure", 0, 15],
  ulSinrDb: ["Uplink SINR needed", -10, 30],
  minSpacingM: ["Distance between antennas", 0, 100],
  wallClearanceM: ["Distance from walls", 0, 10],
  maxAntennas: ["Most antennas", 1, 200, true],
  maxRunM: ["Longest cable run", 1, 2000, true],
  heightM: ["Antenna height", 1, 30],
};
/** The typed requirements as numbers: { values } or { problem }. */
export function readRequirements(form) {
  const values = { start: DESIGN_STARTS[form.start] ? form.start : "add", antennaModelIds: form.antennaModelIds || [], without: form.without || {} };
  values.panelUse = form.panelUse || null;
  values.panelRooms = form.panelRooms || {};
  if (!cablesOnly(values.start) && !values.antennaModelIds.length) return { problem: "Tick at least one antenna." };
  for (const [key, [label, low, high, optional]] of Object.entries(LIMITS)) {
    if (blank(form[key])) {
      if (!optional) return { problem: `Enter: ${label}.` };
      values[key] = null;
      continue;
    }
    const v = Number(form[key]);
    if (!Number.isFinite(v) || v < low || v > high) return { problem: `${label}: enter ${low} to ${high}.` };
    values[key] = v;
  }
  if (values.maxEirpDbm != null && values.maxEirpDbm < values.minEirpDbm) return { problem: "The maximum EIRP is below the minimum." };
  return { values };
}

const sentCarriers = (plan) => {
  const bts = bandsFromBts(plan);
  return cellularOf(plan).carriers.filter((c) => !bts.hasRadioUnits || bts.senders.has(c.id));
};

/**
 * What a design can choose from, for the tick lists: the built-in equipment and
 * what the project imported. { antennas, splitters, couplers, cables, attenuators }
 * of { id, name, imported, omni, problem (why it cannot be used) }.
 */
export function designEquipment(plan) {
  const { catalogue: own, optimizationParts: policy } = cellularOf(plan);
  const catalogue = dasCatalogue(plan);
  const bands = sentCarriers(plan).map((c) => ({ id: c.id, freqMHz: Number(c.freqMHz) }));
  const row = (group, item, problem, more) => ({ id: item.id, name: item.name || item.id, imported: Boolean(own[group]?.[item.id]), problem: problem || null, ...more });
  const listed = (group, items, problemOf) => Object.values(items).filter((x) => allowedDasPart(policy, group, x.id)).map((x) => row(group, x, problemOf(x)));
  const cableProblem = (c) => {
    try {
      bands.forEach((b) => cableLossDb(c, 1, b.freqMHz));
      return null;
    } catch (e) {
      return e.message;
    }
  };
  return {
    antennas: Object.values(antennaModels(plan)).filter((m) => allowedDasPart(policy, "antennas", m.id))
      .map((m) => row("antennas", m, bands.map((b) => bandProblems(m, b.freqMHz)[0]).find(Boolean), { omni: isOmni(m) })),
    splitters: listed("splitters", catalogue.splitters, (p) => dasPassiveIssue(p, bands)),
    couplers: listed("couplers", catalogue.couplers, (p) => dasPassiveIssue(p, bands)),
    cables: listed("cables", Object.fromEntries(Object.entries(catalogue.cables).filter(([, c]) => !c.fixedLengthM)), cableProblem),
    attenuators: Object.values(catalogue.inline).filter((p) => p.attenuator && Number(p.lossDb) > 0).map((p) => row("inline", p)),
  };
}

/** Rooms of a floor a panel could serve, and the ones that look like corridors (long and narrow). */
export function panelRoomChoices(plan, floorId) {
  const rooms = (plan.rooms || []).filter((r) => r.floorId === floorId && !dasObstructedRoom(r));
  const corridors = rooms.filter((r) => {
    const b = bbox(r);
    const [short, long] = [b.maxX - b.minX, b.maxZ - b.minZ].sort((x, y) => x - y);
    return short >= 1.2 && long >= 10 && ((short <= 5 && long / short >= 4) ||
      (short <= 6 && long / short >= 2 && /corridor|circulation|passage|hallway|lobby|gallery/i.test(r.name || "")));
  }).map((r) => r.id);
  return { rooms, corridors };
}

/**
 * Where the panels of a mixed design go: the rooms the user ticked (corridors
 * unless changed), or null: anywhere, when a panel saves antennas.
 */
export function panelRoomIds(plan, floorId, form) {
  const { rooms, corridors } = panelRoomChoices(plan, floorId);
  if ((form.panelUse || (corridors.length ? "rooms" : "auto")) !== "rooms") return null;
  const asked = form.panelRooms?.[floorId] || corridors;
  return rooms.filter((r) => asked.includes(r.id)).map((r) => r.id);
}

/**
 * The plan a design starts from. "new": without this floor's own DAS. What
 * stays: the BTS, risers and combiners, anything locked, and every part that
 * also feeds another floor (with all that is before it).
 */
export function designBase(plan, floorId, start) {
  if (start !== "new" && start !== "rebuild") return { plan, removed: [] };
  // "rebuild" keeps this floor's antennas where they stand (only their cabling is new)
  const keepAntenna = (s) => start === "rebuild" && s.kind === "cellular";
  const cables = cellularOf(plan).cables;
  const byId = new Map(plan.sources.map((s) => [s.id, s]));
  const keep = new Set(plan.sources.filter((s) => s.floorId !== floorId || s.locked || keepAntenna(s) || !["cellular", "das"].includes(s.kind) ||
    (s.kind === "das" && !["splitter", "coupler"].includes(s.dasType) && s.role !== "attenuator")).map((s) => s.id));
  for (const c of cables) if (c.locked || c.continuousFeederId) { keep.add(c.from); keep.add(c.to); }
  const lockedFrom = new Set(cables.filter((c) => c.locked || c.continuousFeederId).map((c) => c.from));
  // a riser or combiner that feeds nothing keeps nothing before it alive
  const feedsOn = new Set([...keep].filter((id) => {
    const s = byId.get(id);
    return s.floorId !== floorId || s.locked || lockedFrom.has(id) || (["riser", "combiner", "source"].includes(s.dasType) && s.role !== "attenuator");
  }));
  const stack = [...feedsOn];
  while (stack.length) {
    const id = stack.pop();
    for (const c of cables) if (c.to === id && !keep.has(c.from)) { keep.add(c.from); stack.push(c.from); }
      else if (c.to === id && !feedsOn.has(c.from)) { feedsOn.add(c.from); stack.push(c.from); }
  }
  const removed = plan.sources.filter((s) => !keep.has(s.id)).map((s) => s.id);
  const gone = new Set(removed);
  return {
    removed,
    plan: {
      ...plan,
      sources: plan.sources.filter((s) => !gone.has(s.id)),
      cellular: { ...(plan.cellular || {}), cables: cables.filter((c) => !gone.has(c.from) && !gone.has(c.to)) },
    },
  };
}

// power leaving a free output, per band: a test antenna joined to it without any loss
function outputPower(plan, item, port, carriers) {
  const probe = { ...newAntennaFields(plan), id: "__probe", floorId: item.floorId, x: item.x, z: item.z, heightM: item.heightM };
  const withProbe = { ...plan, sources: [...plan.sources, probe] };
  const input = componentPorts(withProbe, probe).find((p) => p.direction !== "out");
  const { cable, problem } = buildConnection(withProbe, { componentId: item.id, portId: port.id, radioUnitId: port.radioUnitId },
    { componentId: probe.id, portId: input?.id }, "__probe-cable", { connectors: 0 });
  if (problem) return { problem };
  const test = withCable(withProbe, { ...cable, specifiedLengthM: 0 });
  const power = {};
  const errors = [];
  for (const c of carriers) {
    const budget = dasPowers(test, c);
    const dbm = budget.antennas?.__probe?.powerDbm;
    if (Number.isFinite(dbm)) power[c.id] = dbm;
    else errors.push(...(budget.errors || []));
  }
  return { power, problem: Object.keys(power).length ? null : errors[0] || "No band reaches this output." };
}

/**
 * The free outputs a design can start from, the best first: this floor before
 * others, then the strongest. [{ key, label, componentId, portId, radioUnitId, floorId, power, problem }]
 */
export function feedOptions(plan, floorId) {
  const carriers = sentCarriers(plan);
  const floorName = (id) => plan.floors.find((f) => f.id === id)?.name || id;
  const out = [];
  for (const item of plan.sources.filter((s) => s.kind === "das")) {
    // on another floor only the BTS and the shaft, not a splitter in a corridor
    if (item.floorId !== floorId && !["source", "riser", "combiner"].includes(item.dasType) && !item.backbone) continue;
    const ports = componentPorts(plan, item);
    const units = ports.some((p) => p.radioUnitId);
    for (const port of ports) {
      if (port.direction === "in" || !port.enabled || port.cableIds.length >= port.maxCables || (units && !port.radioUnitId)) continue;
      const { power = {}, problem = null } = outputPower(plan, item, port, carriers);
      const best = Math.max(...Object.values(power), -Infinity);
      out.push({
        key: `${item.id}|${port.id}|${port.radioUnitId || ""}`, componentId: item.id, portId: port.id, radioUnitId: port.radioUnitId || null,
        floorId: item.floorId, power, problem,
        label: `${item.name} ${[port.unitName, port.name].filter(Boolean).join(" ")}${item.floorId === floorId ? "" : ` (${floorName(item.floorId)})`}${
          Number.isFinite(best) ? ` · ${best.toFixed(1)} dBm` : ""}`,
      });
    }
  }
  const rank = (o) => [o.problem ? 1 : 0, o.floorId === floorId ? 0 : 1, -Math.max(...Object.values(o.power), -999)];
  return out.sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  });
}

/**
 * The outputs a design uses: the ticked ones, else every one on this floor
 * (or, with none here, the best of another floor). All must carry the bands of the first.
 */
export function chosenFeeds(options, floorId, keys = null) {
  const ok = options.filter((o) => !o.problem);
  const picked = keys ? ok.filter((o) => keys.includes(o.key)) : ok.filter((o) => o.floorId === floorId);
  const list = picked.length || keys ? picked : ok.slice(0, 1);
  const bands = Object.keys(list[0]?.power || {});
  return list.filter((o) => bands.every((b) => Number.isFinite(o.power[b])));
}

/** The walls of a floor with their loss (dB) at each frequency, door gaps left open. */
export function floorWallLosses(plan, floorId, freqsMHz) {
  const { overrides } = sanitizeOverrides(plan.materialOverrides);
  const loss = new Map();
  const lossOf = (material, thickness) => {
    const key = `${material}|${thickness}`;
    if (!loss.has(key)) {
      const o = overrides[material] || {};
      const t = o.thicknessM ?? thickness;
      loss.set(key, freqsMHz.map((f) => {
        if (o.lossDb != null) return (o.lossDb * t) / (o.referenceThicknessM || t);
        if (o.permittivity != null) return slabLossDb(o.permittivity, o.conductivity, t, f);
        return defaultLossDb(material, t, f);
      }).map((v) => Math.min(60, Math.max(0, v))));
    }
    return loss.get(key);
  };
  const merged = buildWalls({ doors: [], windows: [], interiorWalls: [], boundaries: [], ...plan }, floorId);
  const loose = (plan.interiorWalls || []).filter((w) => w.floorId === floorId && [w.x1, w.z1, w.x2, w.z2].map(Number).every(Number.isFinite))
    .map((w) => ({ ...w, a: { x: +w.x1, z: +w.z1 }, b: { x: +w.x2, z: +w.z2 }, openings: looseWallOpenings(w, plan.doors, plan.windows) }));
  return [...merged, ...loose].flatMap((w) => {
    const lossDb = lossOf(w.material || "drywall", wallThicknessOf(w, plan));
    return solidPieces(w).map((p) => ({ a: [p.a.x, p.a.z], b: [p.b.x, p.b.z], lossDb, material: w.material || "drywall", thicknessM: wallThicknessOf(w, plan) }));
  });
}

/**
 * Places for a panel: on both faces of every wall that is not glass, facing
 * straight into the room, with room in front. [[x, z, azimuthDeg]]
 */
export function wallPlaces(walls, allowed, most, within = null) {
  const hit = (p, q) => walls.some(({ a, b }) => {
    const side = (o, u, v) => (u[0] - o[0]) * (v[1] - o[1]) - (u[1] - o[1]) * (v[0] - o[0]);
    return side(a, b, p) > 0 !== side(a, b, q) > 0 && side(p, q, a) > 0 !== side(p, q, b) > 0;
  });
  const at = (step) => walls.flatMap(({ a, b, material, thicknessM = 0.2, blocked }) => {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (blocked || length < 0.8 || /glass/i.test(material || "")) return [];
    const n = Math.max(1, Math.round(length / step));
    return Array.from({ length: n }, (_, k) => (k + 0.5) / n).flatMap((t) => [1, -1].flatMap((s) => {
      const out = [(-s * (b[1] - a[1])) / length, (s * (b[0] - a[0])) / length];
      const off = thicknessM / 2 + PANEL_OFF_WALL_M;
      const [x, z] = [a[0] + t * (b[0] - a[0]) + out[0] * off, a[1] + t * (b[1] - a[1]) + out[1] * off];
      const front = [x + out[0] * PANEL_CLEAR_M, z + out[1] * PANEL_CLEAR_M];
      if (!allowed(x, z) || (within && !within(x, z)) || !allowed(...front) || hit([x, z], front)) return [];
      return [[x, z, (Math.round((Math.atan2(out[1], out[0]) * 1800) / Math.PI) / 10 + 360) % 360]];
    }));
  });
  let places = [];
  for (let step = 2; step < 30; step *= 1.3) {
    places = at(step);
    if (places.length <= most) return places;
  }
  // very many short walls: evenly thinned
  return places.filter((_, i) => Math.floor((i * most) / places.length) !== Math.floor(((i - 1) * most) / places.length));
}

const inArea = (area, x, z) => {
  const hit = (poly) => pointInPolygon(x, z, poly.outer) && !(poly.holes || []).some((h) => pointInPolygon(x, z, h));
  return (area.include || []).some(hit) && !(area.exclude || []).some(hit);
};

const distToWalls = (walls, x, z) => walls.reduce((best, { a, b }) => {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)));
  return Math.min(best, Math.hypot(x - a[0] - t * dx, z - a[1] - t * dz));
}, Infinity);

/**
 * The floor, the feed, the parts and the requirements as the engine's request.
 * Returns { request, base, removed, carriers, feeds, values } or { problem }.
 */
export function designRequest(plan, floorId, values, feedKeys = null, marginDb = 0) {
  const { plan: base, removed } = designBase(plan, floorId, values.start);
  const options = feedOptions(base, floorId);
  const feeds = chosenFeeds(options, floorId, feedKeys);
  if (!options.length) return { problem: "No free output to start from. Place a BTS or riser on this floor, or free a splitter output." };
  if (!feeds.length) return { problem: feedKeys && !options[0].problem ? "Tick at least one output to start from." : options[0].problem };
  const carriers = sentCarriers(base).filter((c) => Number.isFinite(feeds[0].power[c.id]));
  const freqs = carriers.map((c) => Number(c.freqMHz));
  const bands = carriers.map((c) => ({ id: c.id, freqMHz: Number(c.freqMHz) }));
  const { settings, optimizationParts: policy } = cellularOf(base);
  const catalogue = dasCatalogue(base);

  // antenna models: the ticked ones first, then those of the antennas already there
  const models = antennaModels(base);
  const here = cellularAntennas(base, floorId);
  const fedIds = new Set(cellularOf(base).cables.map((c) => c.to));
  // antennas without a cable are fed where they stand; with the other starts new ones fill the gaps
  const placed = here.filter((a) => !fedIds.has(a.id));
  if (cablesOnly(values.start) && !placed.length) return { problem: values.start === "rebuild" ? "This floor has no antennas to cable. Place the antennas first, or choose another start." : "Every antenna on this floor already has a cable. Place the antennas first, or choose another start." };
  const modelIds = [];
  const modelRows = [];
  const modelIndex = (id) => {
    const at = modelIds.indexOf(id);
    if (at >= 0) return at;
    const patterns = freqs.map((f) => patternFor(models[id], f));
    modelRows.push({
      gainDbi: patterns.map((p) => p.gainDbi), vertical: patterns.map((p) => p.v.map((v) => Math.min(v, p.maxAttDb))),
      ...(!isOmni(models[id]) && { horizontal: patterns.map((p) => p.h), maxAttDb: patterns.map((p) => p.maxAttDb) }),
    });
    return modelIds.push(id) - 1;
  };
  // which model, and where it points (as the prediction turns it)
  const aimed = (a) => {
    const [yaw, tiltDeg] = orientationDeg(a, models[a.antennaModelId]);
    return { model: modelIndex(a.antennaModelId), azimuthDeg: -yaw, tiltDeg };
  };
  const usable = cablesOnly(values.start) ? [] : values.antennaModelIds.filter((id) => models[id] && allowedDasPart(policy, "antennas", id));
  if (!cablesOnly(values.start) && !usable.length) return { problem: "Tick at least one antenna." };
  try {
    usable.forEach(modelIndex);
  } catch (e) {
    return { problem: e.message };
  }

  // the floor: coverage cells, places for antennas, the grid cables follow
  const geometry = floorRoutingInput(base, floorId, base.cabling?.pathway);
  const area = cellularFloorArea(base, floorId);
  if (!geometry || !area.include?.length) return { problem: "This floor has no rooms or building outline yet." };
  const walls = floorWallLosses(base, floorId, freqs);
  for (const w of geometry.walls) if (w.policy === "blocked") walls.push({ a: [w.a.x, w.a.z], b: [w.b.x, w.b.z], lossDb: freqs.map(() => 0), blocked: true });
  const rooms = (base.rooms || []).filter((r) => r.floorId === floorId);
  const closed = [
    ...rooms.filter(dasObstructedRoom).map(pointsOf),
    ...(base.infrastructure?.restrictedAreas || []).filter((a) => a.floorId === floorId).map((a) => a.polygon),
  ].filter((p) => p?.length >= 3);
  const allowed = (x, z) => geometry.footprint(x, z) && !closed.some((p) => pointInPolygon(x, z, p));
  const { minX, maxX, minZ, maxZ } = geometry.bounds;
  const size = (maxX - minX) * (maxZ - minZ);
  const gridOf = (step) => {
    const nx = Math.max(1, Math.ceil((maxX - minX) / step - 1e-9));
    const nz = Math.max(1, Math.ceil((maxZ - minZ) / step - 1e-9));
    return { nx, nz, at: (i) => [minX + ((i % nx) + 0.5) * step, minZ + (Math.floor(i / nx) + 0.5) * step] };
  };
  const points = (step) => {
    const g = gridOf(step);
    return Array.from({ length: g.nx * g.nz }, (_, i) => g.at(i));
  };
  const cellStep = Math.max(0.5, Math.sqrt(size / MAX_CELLS));
  const cells = points(cellStep).filter(([x, z]) => inArea(area, x, z)).map(([x, z]) => [x, z, cellStep ** 2]);
  if (!cells.length) return { problem: "This floor has no area to cover." };
  // which room each coverage cell is in (-1: none), for the per-room minimum
  const roomShapes = rooms.filter((r) => !dasObstructedRoom(r)).map((r) => [r, pointsOf(r)]).filter(([, p]) => p?.length >= 3);
  const cellRoom = cells.map(([x, z]) => roomShapes.findIndex(([, p]) => pointInPolygon(x, z, p)));
  const roomIds = roomShapes.map(([r]) => r.id);
  const wallRoom = (x, z) => allowed(x, z) && distToWalls(walls, x, z) >= values.wallClearanceM - 1e-9;
  const omnis = usable.filter((id) => isOmni(models[id]));
  const panels = usable.filter((id) => !isOmni(models[id]));
  const most = Math.min(MAX_CANDIDATES, Math.floor(700 / Math.max(1, omnis.length)));
  let candStep = Math.max(1, Math.sqrt(size / (most * 1.6)));
  let candidates = points(candStep).filter(([x, z]) => wallRoom(x, z));
  while (candidates.length > most) candidates = points((candStep *= 1.15)).filter(([x, z]) => wallRoom(x, z));
  // the middle of each room is always a possible place
  for (const r of rooms) {
    const b = bbox(r);
    const [x, z] = [(b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2];
    if (inside(x, z, r) && wallRoom(x, z)) candidates.push([x, z]);
  }
  // an omni goes on the ceiling, a panel on a wall facing the room: in the rooms kept for panels, or anywhere
  const kept = omnis.length && panels.length ? panelRoomIds(base, floorId, values) : null;
  const perPanel = Math.floor(MAX_WALL_PLACES / Math.max(1, panels.length));
  let zones = rooms.filter((r) => kept?.includes(r.id));
  const zoneAt = (x, z) => zones.some((r) => inside(x, z, r));
  const onWalls = !panels.length ? [] : wallPlaces(walls, allowed, perPanel, kept && zoneAt);
  // a room without a wall for a panel gets omnis like the others
  zones = zones.filter((r) => onWalls.some(([x, z]) => inside(x, z, r)));
  // not on top of equipment that stays
  const stays = base.sources.filter((s) => s.floorId === floorId && s.kind === "das");
  const freeOf = ([x, z]) => stays.every((s) => Math.hypot(+s.x - x, +s.z - z) >= 1.2);
  candidates = [
    ...omnis.flatMap((id) => candidates.filter(([x, z]) => !zoneAt(x, z)).map(([x, z]) => [x, z, modelIndex(id), 0, 0])),
    ...panels.flatMap((id) => onWalls.map(([x, z, az]) => [x, z, modelIndex(id), az, kept ? 1 : 0])),
  ].filter(freeOf);
  const cellM = Math.max(0.5, Math.sqrt(size / MAX_GRID));
  const grid = gridOf(cellM);
  const all = points(cellM);
  const nearTray = (x, z) => (geometry.trays || []).some((t) => t.points?.slice(1).some((q, i) =>
    distToWalls([{ a: [t.points[i].x, t.points[i].z], b: [q.x, q.z] }], x, z) <= cellM * 0.75));

  // equipment with data for every band (the engine keeps each part within its power rating)
  const ticked = (group, id) => !(values.without[group] || []).includes(id);
  const splitters = [], couplers = [];
  for (const { part, type } of dasPassivePool(catalogue, bands, policy)) {
    if (!ticked(`${type}s`, part.id)) continue;
    const loss = (out) => freqs.map((f) => passivePortLossDb(part, type, "in", out, f));
    try {
      if (type === "coupler") couplers.push({ id: part.id, throughDb: loss("through"), tapDb: loss("tap"), maxPowerW: part.maxPowerW });
      else splitters.push({ id: part.id, ways: part.ways ?? 2, lossDb: loss("out1"), maxPowerW: part.maxPowerW });
    } catch { /* no data for a band: not used */ }
  }
  const attenuators = Object.values(catalogue.inline).filter((p) => p.attenuator && Number(p.lossDb) > 0 && ticked("attenuators", p.id))
    .map((p) => ({ id: p.id, lossDb: freqs.map(() => Number(p.lossDb)), maxPowerW: p.maxPowerW }));
  const connectorDb = 2 * (catalogue.connector?.lossDb ?? 0);
  const cables = [];
  let offered = false;
  for (const c of Object.values(catalogue.cables)) {
    if (c.fixedLengthM || !allowedDasPart(policy, "cables", c.id) || !ticked("cables", c.id)) continue;
    offered = true;
    try {
      const thick = /7\/8/.test(`${c.id} ${c.name}`) || /7\/8/.test(c.model || "");
      cables.push({ id: c.id, lossPerM: freqs.map((f) => cableLossDb(c, 1, f)), baseDb: freqs.map(() => connectorDb), cost: thick ? 2 : 1 });
    } catch { /* no data for a band: not used */ }
  }
  if (!offered) return { problem: "Tick at least one cable." };
  if (!splitters.length && !couplers.length && (cablesOnly(values.start) ? placed.length : values.maxAntennas) !== 1) return { problem: "Tick at least one splitter or coupler that has data for every band." };
  if (!cables.length) return { problem: `No cable type has loss values for every band (${carriers.map(carrierLabel).join(", ")}).` };

  const level = (id) => Number(base.floors.find((f) => f.id === id)?.elevation) || 0;
  const feedRows = feeds.map((feed, i) => {
    const item = base.sources.find((s) => s.id === feed.componentId);
    const height = level(feed.floorId) + (blank(item.heightM) ? values.heightM : Number(item.heightM));
    return {
      key: `f${i}`, x: +item.x, z: +item.z, powerDbm: carriers.map((c) => feed.power[c.id]),
      extraM: Math.abs(height - level(floorId) - values.heightM),
    };
  });
  // antennas that keep working, with the EIRP they have
  const rows = eirpRows(base, { carriers, floorIds: [floorId] }).rows;
  const existing = here.filter((a) => fedIds.has(a.id)).flatMap((a) => {
    const eirpDbm = carriers.map((c) => rows.find((r) => r.antennaId === a.id && r.carrierId === c.id)?.eirpDbm ?? -999);
    try {
      return [{ x: +a.x, z: +a.z, ...aimed(a), eirpDbm }];
    } catch {
      return [];
    }
  });
  let placedRows;
  try {
    placedRows = placed.map((a) => ({ id: a.id, x: +a.x, z: +a.z, ...aimed(a) }));
  } catch (e) {
    return { problem: e.message };
  }
  return {
    base, removed, carriers, feeds, values, modelIds, omnis, roomIds,
    request: {
      op: "dasAutoDesign", fill: !cablesOnly(values.start),
      bands: carriers.map((c) => ({
        freqMHz: Number(c.freqMHz),
        offsetDb: rsrpOffsetDb(c) - (Number(settings.ueAntennaGainDbi) || 0) + (Number(settings.ueBodyLossDb) || 0),
      })),
      target: {
        rsrpDbm: values.rsrpDbm + marginDb, coveragePct: values.coveragePct, minEirpDbm: values.minEirpDbm, maxEirpDbm: values.maxEirpDbm,
        minSpacingM: values.minSpacingM, maxAntennas: values.maxAntennas, maxRunM: values.maxRunM,
        roomMinPct: values.roomMinPct ?? null, balanceDb: values.balanceDb ?? null,
      },
      cellRoom,
      fillDb: FILL_DB[settings.rsrpCombining] ?? FILL_DB["sector-sum"],
      cells, zone: zones.length ? cells.map(([x, z]) => +zoneAt(x, z)) : [], candidates, walls, models: modelRows, existing, placed: placedRows, cables, splitters, couplers, attenuators,
      heightAboveReceiverM: Math.max(0.2, values.heightM - (Number(settings.receiverHeightM) || 1.5)),
      feeds: feedRows,
      grid: { x0: minX, z0: minZ, cellM, nx: grid.nx, nz: grid.nz, open: all.map(([x, z]) => +allowed(x, z)), tray: all.map(([x, z]) => +nearTray(x, z)) },
    },
  };
}

/** The design as plan parts, antennas and cables: { plan, added: { antennas, parts, cables } }. */
export function designedPlan(job, design, floorId, makeId = newId) {
  const { base, feeds, values, modelIds, omnis } = job;
  let plan = base;
  const ids = new Map(feeds.map((f, i) => [`f${i}`, f.componentId]));
  const added = { antennas: [], parts: [], cables: [] };
  const sector = base.sources.find((s) => s.id === feeds[0].componentId)?.sectorId;
  for (const a of design.antennas) {
    if (a.placedId) {
      ids.set(a.id, a.placedId);
      continue;
    }
    const model = modelIds[a.model];
    const item = {
      id: makeId(), floorId, ...newAntennaFields(plan), name: nextEquipmentName(plan, { kind: "cellular" }), x: a.x, z: a.z,
      heightM: values.heightM, antennaModelId: model, ...(omnis.includes(model) ? { mount: "ceiling" } : { mount: "wall", azimuthDeg: Math.round(a.azimuthDeg) }), ...(sector && { sectorId: sector }),
    };
    plan = { ...plan, sources: [...plan.sources, item] };
    ids.set(a.id, item.id);
    added.antennas.push(item.id);
  }
  for (const p of design.parts) {
    const pad = p.type === "attenuator";
    const made = newDasPart(plan, pad ? "combiner" : p.type, floorId, p, makeId(), { partId: p.partId });
    const item = {
      ...made, partId: p.partId, heightM: values.heightM,
      ...(pad && { role: "attenuator", name: nextEquipmentName(plan, { kind: "das", dasType: "combiner", role: "attenuator" }) }),
    };
    plan = { ...plan, sources: [...plan.sources, item] };
    ids.set(p.id, item.id);
    added.parts.push(item.id);
  }
  for (const c of design.cables) {
    const from = ids.get(c.from);
    const to = ids.get(c.to);
    const feed = c.port ? null : feeds[Number(c.from.slice(1))];
    const outs = componentPorts(plan, from).filter((p) => p.direction !== "in");
    const port = feed ? feed.portId : (outs.find((p) => p.id === c.port) || (outs.length === 1 && outs[0]))?.id;
    const input = componentPorts(plan, to).find((p) => p.direction !== "out" && p.enabled && !p.cableIds.length);
    const points = c.points.map(([x, z]) => ({ floorId, x, z }));
    // from another floor the cable comes down (or up) at the feed, then along this floor
    const start = plan.sources.find((s) => s.id === from);
    if (start.floorId !== floorId) points.unshift({ floorId, x: +start.x, z: +start.z });
    const { cable, problem } = buildConnection(plan, { componentId: from, portId: port, radioUnitId: feed?.radioUnitId || null },
      { componentId: to, portId: input?.id }, makeId(), { cableId: c.cableId, points, routeMode: "orthogonal" });
    if (problem) throw Error(problem);
    plan = withCable(plan, cable);
    added.cables.push(cable.id);
  }
  return { plan, added };
}

/**
 * A designed cable that comes from another floor goes through a shaft when
 * the building has one on those floors (the nearest), as a designer would
 * run it; with no shaft it stays and the network check says so.
 */
export function throughShafts({ plan, added }) {
  let made = plan;
  const cables = [...added.cables];
  const shafts = [];
  for (const id of added.cables) {
    const cable = cellularOf(made).cables.find((c) => c.id === id);
    if (!cable || !needsShaft(made, cable)) continue;
    const choice = shaftChoices(made, cable, { verifiedOnly: true })[0];
    if (!choice) {
      shafts.push("No verified shaft with a free continuous channel spans the proposed cable.");
      continue;
    }
    const before = new Set(cellularOf(made).cables.map((c) => c.id));
    const r = routeThroughShaft(made, id, { riserId: choice.id, channelId: choice.channelId, newId });
    if (r.problem) continue;
    made = r.plan;
    cables.push(...cellularOf(made).cables.filter((c) => !before.has(c.id)).map((c) => c.id));
    shafts.push(...r.changes);
  }
  return { plan: made, added: { ...added, cables }, shafts };
}

// its own worker: an EIRP Optimisation that is running goes on undisturbed
let running = null;
export function cancelAutoDesign() {
  running?.stop();
}
async function callEngine(request, onProgress) {
  if (typeof Worker === "undefined") {
    const { rfCall, rfReady } = await import("./rfEngine.js");
    await rfReady;
    return rfCall(request);
  }
  running?.stop();
  const worker = new Worker(new URL("./rfWorker.js", import.meta.url), { type: "module" });
  return new Promise((resolve, reject) => {
    const end = (fn, v) => {
      worker.terminate();
      if (running?.worker === worker) running = null;
      fn(v);
    };
    running = { worker, stop: () => end(reject, new DOMException("Stopped", "AbortError")) };
    worker.onmessage = ({ data }) => {
      if (data.progress != null) onProgress?.(data.progress);
      else if (data.error) end(reject, new Error(data.error));
      else end(resolve, data.result);
    };
    worker.onerror = (e) => end(reject, new Error(e.message || "The design engine failed."));
    worker.postMessage({ id: 1, request });
  });
}

// the band to check first: the one that arrives weakest at the same distance
function hardestCarrier(carriers, design) {
  const strength = (c, i) => Math.min(...(design?.antennas || []).map((a) => a.eirpDbm[i])) - rsrpOffsetDb(c) - 20 * Math.log10(Number(c.freqMHz));
  return carriers.map((c, i) => [c, strength(c, i)]).sort((a, b) => a[1] - b[1])[0][0];
}

/** A design's real prediction against what was asked (dasVerify.js): { verified, coveredPct, shortDb, rooms, problems }. */
export const predictedResult = rfVerification;

/**
 * Design one floor. Resolves to
 * { problem } or { status, shortDb, wantedAntennas, design, plan, added, removed,
 *   alternative (a lower minimum EIRP the power does reach), carriers, feeds, floorId, minEirpDbm, maxEirpDbm, weak, cableM, engine }.
 *   status  "ok" | "covered" (nothing to add) | "coverage" | "power" | "route" | "length"
 */
export async function autoDesign(plan, { floorId, values, feedKeys = null, marginDb = 0, onProgress } = {}) {
  const job = designRequest(plan, floorId, values, feedKeys, marginDb);
  if (job.problem) return job;
  let request = job.request;
  for (let pass = 0; ; pass++) {
    const answer = await callEngine(request, onProgress);
    if (answer.error) return { problem: answer.error };
    const head = {
      ...answer, modelIds: job.modelIds, floorId, removed: job.removed, carriers: job.carriers, feeds: job.feeds, values, marginDb,
      carrier: hardestCarrier(job.carriers, answer.design), rooms: roomResults(plan, job.roomIds, answer.design, values),
    };
    if (!answer.design) return head;
    const { plan: made, added, shafts } = throughShafts(designedPlan(job, answer.design, floorId));
    // the plan's own link budget decides: the engine's EIRP must come out the same
    const ids = new Set([...answer.design.antennas.map((a) => a.placedId).filter(Boolean), ...added.antennas]);
    const check = eirpRows(made, { carriers: job.carriers, floorIds: [floorId] });
    if (check.errors.length) return { problem: check.errors[0] };
    const rows = check.rows.filter((r) => ids.has(r.antennaId));
    if (rows.length !== ids.size * job.carriers.length) return { problem: "The link budget could not be calculated for every new antenna." };
    const min = Math.min(...rows.map((r) => r.eirpDbm));
    const short = values.minEirpDbm - min;
    const over = values.maxEirpDbm == null || answer.maxEirpMissed ? 0 : Math.max(...rows.map((r) => r.eirpDbm)) - values.maxEirpDbm;
    if (over > ROUTE_DB && pass < 2 && request.target.maxEirpDbm - over - 0.05 > values.minEirpDbm) {
      // or a little less: keep that much further below the maximum
      request = { ...request, target: { ...request.target, maxEirpDbm: request.target.maxEirpDbm - over - 0.05 } };
      continue;
    }
    if (answer.status !== "power" && short > ROUTE_DB && pass < 2) {
      // real cable lengths cost a little more than the grid: ask for that much more
      request = { ...request, feeds: request.feeds.map((f) => ({ ...f, powerDbm: f.powerDbm.map((p) => p - short - 0.05) })) };
      continue;
    }
    return {
      ...head, plan: made, added, shafts, rows, network: networkVerification(made, floorId, values, job.carriers), uplink: uplinkCheck(made, [floorId], values, job.carriers), minEirpDbm: min, maxEirpDbm: Math.max(...rows.map((r) => r.eirpDbm)),
      weak: new Set(rows.filter((r) => r.eirpDbm < values.minEirpDbm - ROUTE_DB).map((r) => r.antennaId)).size,
    };
  }
}

/** Each room's estimated coverage: [{ id, name, coveredPct, short }], short when below the per-room minimum. */
function roomResults(plan, roomIds, design, values) {
  const pct = design?.roomCoveragePct || [];
  const byId = new Map((plan.rooms || []).map((r) => [r.id, r]));
  return roomIds.map((id, i) => ({
    id, name: byId.get(id)?.name || "Unnamed room", coveredPct: pct[i] ?? 0,
    short: values.roomMinPct != null && (pct[i] ?? 0) < values.roomMinPct - 0.05,
  }));
}

/** What to draw on the floor for a design that is not in the plan yet (Plan2D). */
export function designPreview(result, floorId) {
  if (!result?.plan || result.floorId !== floorId) return null;
  const byId = new Map(result.plan.sources.map((s) => [s.id, s]));
  const added = new Set(result.added.cables);
  const at = (id) => byId.get(id);
  const here = (p) => p.floorId === floorId;
  return {
    removed: new Set(result.removed),
    keptCables: new Set(cellularOf(result.plan).cables.map((c) => c.id)),
    antennas: result.added.antennas.map(at),
    parts: result.added.parts.map(at),
    cables: cellularOf(result.plan).cables.filter((c) => added.has(c.id))
      .map((c) => ({ id: c.id, points: [at(c.from), ...(c.points || []), at(c.to)].filter(here).map((p) => ({ x: +p.x, z: +p.z })) })),
  };
}

/**
 * Design several floors (the ticked floors or the whole building) with one power
 * budget. The floors nearest the BTS first; each floor's design goes into the
 * plan before the next. When there are fewer free outputs than floors, a
 * backbone splitter beside the strongest output feeds one floor from each of
 * its outputs (the cables go through the shaft). At the end the floors are
 * repaired together (dasRepair.js), so the backbone and every floor are balanced
 * against the one budget.
 * Resolves to { problem } or { plan, floors: [{ floorId, name, status, problem, antennas, minEirpDbm }],
 *   backbone (text or null), repair, network, uplink, values, floorIds }.
 */
export async function designFloors(plan, floorIds, { values, onProgress, makeId = newId } = {}) {
  const { repairFloors } = await import("./dasRepair.js");
  const floorOf = (id) => plan.floors.find((f) => f.id === id);
  const sourceFloor = floorOf(plan.sources.find((s) => s.kind === "das" && s.dasType === "source")?.floorId);
  const height = (id) => Number(floorOf(id)?.elevation) || 0;
  const ordered = [...floorIds].sort((a, b) => Math.abs(height(a) - height(sourceFloor?.id)) - Math.abs(height(b) - height(sourceFloor?.id)));
  let current = plan;
  let backbone = null;
  const kindOf = (p, id) => p.sources.find((x) => x.id === id)?.dasType;
  const free = (p) => feedOptions(p, ordered[0]).filter((o) => !o.problem && ["source", "riser", "combiner"].includes(kindOf(p, o.componentId)));
  // floors with a network of their own are fed by it; the others need an output
  // (an output of its own weaker than the minimum EIRP cannot feed new antennas)
  const strong = (o) => Math.min(...Object.values(o.power)) >= values.minEirpDbm;
  const ownFeed = (p, f) => feedOptions(p, f).find((o) => !o.problem && o.floorId === f && strong(o) && !["source", "combiner"].includes(kindOf(p, o.componentId)) && !p.sources.find((x) => x.id === o.componentId)?.backbone);
  const needy = ordered.filter((f) => !ownFeed(current, f));
  const outs = free(current);
  if (needy.length > outs.length) {
    const catalogue = dasCatalogue(plan);
    const splitter = (ways) => Object.values(catalogue.splitters)
      .filter((m) => (m.ways ?? 2) >= ways && !(values.without?.splitters || []).includes(m.id))
      .sort((a, b) => (a.ways ?? 2) - (b.ways ?? 2))[0];
    const o = outs[0];
    // no free output: cut the splitter into the cable that leaves the BTS
    const cut = o ? null : cellularOf(current).cables.find((c) => kindOf(current, c.from) === "source" && !c.locked);
    if (!o && !cut) return { problem: "No output of the BTS is free or can be shared: connect a radio unit output first." };
    const ways = needy.length - Math.max(0, outs.length - 1) + (cut ? 1 : 0);
    const model = splitter(ways);
    if (!model) return { problem: `${needy.length} floors from one output need a ${ways}-way splitter: add one to the equipment, or design fewer floors at a time.` };
    const at = current.sources.find((x) => x.id === (o ? o.componentId : cut.from));
    const id = makeId();
    const part = { ...newDasPart(current, "splitter", at.floorId, { x: +at.x + 1, z: +at.z }, id, { partId: model.id }), backbone: true };
    current = { ...current, sources: [...current.sources, part] };
    if (o) {
      current = withCable(current, { ...newCable(current, at.id, id, makeId(), { port: o.portId }), ...(o.radioUnitId && { fromUnitId: o.radioUnitId }) });
    } else {
      const input = componentPorts(current, id).find((x) => x.direction === "in")?.id;
      const rest = newCable(current, id, cut.to, makeId(), { cableId: cut.cableId });
      current = { ...current, cellular: { ...cellularOf(current), cables: cellularOf(current).cables.map((c) => (c.id === cut.id ? { ...c, to: id, toPort: input, points: undefined, specifiedLengthM: undefined } : c)) } };
      current = withCable(current, { ...rest, toPort: cut.toPort, points: cut.points, routeMode: cut.routeMode });
    }
    backbone = `${part.name} (${model.name}) ${o ? `beside ${at.name}` : `cut into the cable from ${at.name}`} feeds the floors without a network of their own, one output each.`;
  }
  const floors = [];
  for (const floorId of ordered) {
    const options = feedOptions(current, floorId).filter((o) => !o.problem);
    const own = ownFeed(current, floorId);
    const spine = options.find((o) => current.sources.find((x) => x.id === o.componentId)?.backbone);
    const feed = own || spine || options[0];
    const name = floorOf(floorId)?.name || floorId;
    if (!feed) {
      floors.push({ floorId, name, status: "route", problem: "No free output left for this floor." });
      continue;
    }
    const r = await autoDesign(current, { floorId, values: { ...values, start: defaultStart(current, floorId) }, feedKeys: [feed.key], onProgress });
    floors.push({
      floorId, name, status: r.problem ? "problem" : r.status, problem: r.problem || null, antennas: r.design?.antennas.length ?? 0,
      coveragePct: r.design?.coveragePct ?? r.coveragePct ?? null, minEirpDbm: r.minEirpDbm ?? null, shortDb: r.shortDb ?? null, wanted: r.wantedAntennas ?? null, feed: feed.label,
      // what counts: the asked coverage (estimate) and the minimum EIRP
      met: !r.problem && (r.status === "covered" || ((r.design?.coveragePct ?? 0) >= values.coveragePct - 0.05 && (r.minEirpDbm ?? -Infinity) >= values.minEirpDbm - 0.05)),
    });
    if (r.plan && !r.problem) current = r.plan;
  }
  // one budget: the floors and the backbone balanced together
  const repair = await repairFloors(current, ordered, values, { onProgress });
  if (repair.plan && repair.status !== "blocked" && repair.changes?.length) current = repair.plan;
  const carriers = sentCarriers(current);
  const each = ordered.map((f) => networkVerification(current, f, values, carriers)).filter((n) => n.antennas > 0);
  return {
    plan: current, floors, backbone, repair, values, floorIds: ordered,
    network: { verified: each.length > 0 && each.every((n) => n.verified), problems: [...new Set(each.flatMap((n) => n.problems))], bands: carriers.length },
    uplink: uplinkCheck(current, ordered, values, carriers),
  };
}
