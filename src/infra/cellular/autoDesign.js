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
import { dasCatalogue, dasPowers, isThickCable, newCable, newDasPart } from "./das.js";
import { eirpRows } from "./eirpOptimizer.js";
import { cableLossDb } from "./engine/passive.js";
import { passivePortLossDb } from "./engine/ports.js";
import { nextEquipmentName, restartDasNumbers } from "./equipmentNames.js";
import { cellularFloorArea } from "./mapStatistics.js";
import { antennaModels, cellularAntennas, cellularCoverageThreshold, cellularOf, defaultAntennaModel, newAntennaFields } from "./model.js";
import { allowedDasPart, dasPassiveIssue, dasPassivePool } from "./optimizerParts.js";
import { dasObstructedRoom } from "./optimizerRoutes.js";
import { buildConnection, componentPorts, withCable } from "./physicalPorts.js";
import { UPLINK_DEFAULTS, networkVerification, rfVerification, uplinkCheck } from "./dasVerify.js";
import { needsShaft, routeThroughShaft, shaftChoices } from "./shaftRouting.js";
import { DROP_MAX_M, PART_APART_M, TURN_M, installationAudit } from "./designAudit.js";
import { isRiser } from "./physicalShafts.js";
import { rfSignalFlow } from "./rfSignals.js";
import { installerRoute } from "./cableTidy.js";
import { orthogonalElbow } from "./cableDrawing.js";
import { bypassPart } from "./issueFixes.js";
import { cableEndpoints } from "./physicalPorts.js";
import { bandsFromBts } from "./radioUnitCarrierLink.js";
import { orientationDeg } from "./request.js";

const MAX_CELLS = 2200;
const MAX_CANDIDATES = 450; // ceiling places, all omni models together up to 700
const MAX_WALL_PLACES = 350; // panels: places on the walls, all models together
const PANEL_OFF_WALL_M = 0.1;
const PANEL_CLEAR_M = 2; // free room a panel needs in front of it
const MAX_GRID = 7000;
const ROUTE_DB = 0.05;
// Installation rules every design keeps (planning practice, not a datasheet):
// a thin cable (1/2" class) is a drop to an antenna or a short jumper, so it is
// not used for a run longer than DROP_MAX_M when a thicker type is offered; a
// bend costs as much as TURN_M metres of cable, so runs go straight along the
// corridors instead of stepping; with no cable tray drawn, the corridors are
// the cable route (as cheap as a tray).
export { DROP_MAX_M, TURN_M } from "./designAudit.js";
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
    partSpacingM: PART_APART_M, // splitters and couplers: a layout choice, not a standard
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
  partSpacingM: ["Distance between splitters and couplers", 0, 50],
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
  // a design is numbered after the highest name in the plan (A1 when there is no antenna)
  if (start !== "new" && start !== "rebuild") return { plan: restartDasNumbers(plan), removed: [] };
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
  const left = {
    ...plan,
    sources: plan.sources.filter((s) => !gone.has(s.id)),
    cellular: { ...(plan.cellular || {}), cables: cables.filter((c) => !gone.has(c.from) && !gone.has(c.to)) },
  };
  return { removed, plan: restartDasNumbers(left) };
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
  // a room where no spot keeps the wall clearance (toilets with stalls, small stores):
  // its spot farthest from the walls, so it is not left without a possible antenna
  for (const r of rooms.filter((room) => !dasObstructedRoom(room))) {
    if (candidates.some(([x, z]) => inside(x, z, r))) continue;
    const b = bbox(r);
    const spots = [];
    for (let x = b.minX + 0.25; x < b.maxX; x += 0.5)
      for (let z = b.minZ + 0.25; z < b.maxZ; z += 0.5) {
        if (!inside(x, z, r) || !allowed(x, z)) continue;
        const d = distToWalls(walls, x, z);
        if (d >= MIN_CLEARANCE_M) spots.push([x, z, d]);
      }
    // the clearest spots, apart from each other (a few for a room cut up by partitions)
    const picked = [];
    for (const spot of spots.sort((u, v) => v[2] - u[2]))
      if (picked.length < MAX_TIGHT_SPOTS && picked.every((q) => Math.hypot(q[0] - spot[0], q[1] - spot[1]) >= TIGHT_APART_M)) picked.push(spot);
    candidates.push(...picked.map(([x, z]) => [x, z]));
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
  const trays = (geometry.trays || []).filter((t) => t.points?.length > 1);
  const corridorShapes = trays.length ? [] : panelRoomChoices(base, floorId).corridors
    .map((id) => pointsOf(rooms.find((r) => r.id === id))).filter((p) => p?.length >= 3);
  const nearTray = (x, z) => trays.some((t) => t.points.slice(1).some((q, i) =>
    distToWalls([{ a: [t.points[i].x, t.points[i].z], b: [q.x, q.z] }], x, z) <= cellM * 0.75)) ||
    corridorShapes.some((p) => pointInPolygon(x, z, p));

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
      cables.push({ id: c.id, lossPerM: freqs.map((f) => cableLossDb(c, 1, f)), baseDb: freqs.map(() => connectorDb), cost: isThickCable(c) ? 2 : 1, thick: isThickCable(c) });
    } catch { /* no data for a band: not used */ }
  }
  // thin cable only for drops, when a thick one is there for the long runs
  if (cables.some((c) => c.thick)) for (const c of cables) if (!c.thick) c.maxRunM = DROP_MAX_M;
  for (const c of cables) delete c.thick;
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
        minSpacingM: values.minSpacingM, partSpacingM: values.partSpacingM, maxAntennas: values.maxAntennas, maxRunM: values.maxRunM,
        roomMinPct: values.roomMinPct ?? null, balanceDb: values.balanceDb ?? null,
      },
      cellRoom,
      fillDb: FILL_DB[settings.rsrpCombining] ?? FILL_DB["sector-sum"], turnM: TURN_M,
      cells, zone: zones.length ? cells.map(([x, z]) => +zoneAt(x, z)) : [], candidates, walls, models: modelRows, existing, placed: placedRows, cables, splitters, couplers, attenuators,
      heightAboveReceiverM: Math.max(0.2, values.heightM - (Number(settings.receiverHeightM) || 1.5)),
      feeds: feedRows,
      // splitters, couplers and combiners already on the floor: new parts keep their distance
      keepClear: base.sources.filter((s) => s.kind === "das" && s.floorId === floorId && ["splitter", "coupler", "combiner"].includes(s.dasType) && !feeds.some((f) => f.componentId === s.id))
        .map((s) => ({ x: +s.x, z: +s.z })),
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
export async function autoDesign(plan, { floorId, values, feedKeys = null, marginDb = 0, boostDb = 0, onProgress } = {}) {
  const job = designRequest(plan, floorId, values, feedKeys, marginDb);
  if (job.problem) return job;
  let request = job.request;
  // designed for the power the floor needs (boostDb more than its outputs give now): the backbone is re-tuned after
  if (boostDb > 0) request = { ...request, feeds: request.feeds.map((f) => ({ ...f, powerDbm: f.powerDbm.map((p) => p + boostDb) })) };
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
    const short = values.minEirpDbm - boostDb - min;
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
      ...head, boostDb, plan: made, added, shafts, rows, network: networkVerification(made, floorId, values, job.carriers), uplink: uplinkCheck(made, [floorId], values, job.carriers), minEirpDbm: min, maxEirpDbm: Math.max(...rows.map((r) => r.eirpDbm)),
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

// the band whose lowest EIRP on these floors is the lowest (the one to predict first)
function weakestCarrier(plan, carriers, floorIds) {
  let best = null;
  for (const c of carriers) {
    let rows = [];
    try {
      rows = eirpRows(plan, { carriers: [c], floorIds }).rows;
    } catch { /* no budget for this band */ }
    const low = Math.min(...rows.map((r) => r.eirpDbm));
    if (!best || low < best.low) best = { c, low };
  }
  return best?.c || carriers[0] || null;
}

/**
 * What to draw on a floor for a several-floor design not in the plan yet: the
 * same shape as designPreview, from the difference between the plan now and
 * the design. A cable that changed is drawn as new (its old line is hidden).
 */
export function planDiffPreview(before, after, floorId) {
  if (!before || !after) return null;
  const was = new Set(before.sources.map((s) => s.id));
  const now = new Map(after.sources.map((s) => [s.id, s]));
  const oldCables = new Map(cellularOf(before).cables.map((c) => [c.id, JSON.stringify(c)]));
  const cables = cellularOf(after).cables;
  const same = new Set(cables.filter((c) => oldCables.get(c.id) === JSON.stringify(c)).map((c) => c.id));
  const here = (p) => p?.floorId === floorId;
  const fresh = after.sources.filter((s) => !was.has(s.id) && here(s));
  return {
    removed: new Set(before.sources.filter((s) => !now.has(s.id)).map((s) => s.id)),
    keptCables: same,
    antennas: fresh.filter((s) => s.kind === "cellular"),
    parts: fresh.filter((s) => s.kind === "das"),
    cables: cables.filter((c) => !same.has(c.id))
      .map((c) => ({ id: c.id, points: [now.get(c.from), ...(c.points || []), now.get(c.to)].filter(here).map((p) => ({ x: +p.x, z: +p.z })) }))
      .filter((c) => c.points.length > 1),
  };
}

/**
 * EIRP of each antenna on a floor at one band (the band chosen in Prediction,
 * else the first sent): { antennaId: dBm }. Antennas with no signal are left out.
 */
export function antennaEirps(plan, carrierId, floorId) {
  const carriers = sentCarriers(plan);
  const carrier = carriers.find((c) => c.id === carrierId) || carriers[0];
  if (!carrier) return {};
  try {
    const rows = eirpRows(plan, { carriers: [carrier], floorIds: [floorId] }).rows;
    return Object.fromEntries(rows.filter((r) => Number.isFinite(r.eirpDbm)).map((r) => [r.antennaId, r.eirpDbm]));
  } catch {
    return {};
  }
}

/** Whole-building starts: "auto" lets each floor choose (defaultStart). */
// the backbone stage: the margin over the engine's shortfall, and the most a floor may ask for
const BOOST_MARGIN_DB = 1;
const BOOST_MAX_DB = 20;

// the strongest single band at a port of the signal flow (as the output labels show it)
const bandDbm = (port) => {
  const v = Math.max(...(port?.signals || []).map((x) => x.powerDbm).filter(Number.isFinite));
  return Number.isFinite(v) ? v : null;
};

/** Cables of `after` that are not in `before`, on one floor and with no bends: given right-angled runs. */
export function squareNewCables(before, after) {
  const had = new Set(cellularOf(before).cables.map((c) => c.id));
  const byId = new Map(after.sources.map((s) => [s.id, s]));
  let changed = false;
  const cables = cellularOf(after).cables.map((c) => {
    const a = byId.get(c.from), b = byId.get(c.to);
    if (had.has(c.id) || c.points?.length || !a || !b || a.floorId !== b.floorId) return c;
    const straight = Math.abs(a.x - b.x) + Math.abs(a.z - b.z);
    const r = installerRoute(after, a.id, b.id);
    const points = r && r.points.length && r.lengthM <= straight * 1.5 + 2
      ? r.points
      : orthogonalElbow({ x: +a.x, z: +a.z }, { x: +b.x, z: +b.z }).map((p) => ({ floorId: a.floorId, ...p }));
    if (!points.length) return c;
    changed = true;
    return { ...c, points, routeMode: "orthogonal", specifiedLengthM: undefined };
  });
  return changed ? { ...after, cellular: { ...cellularOf(after), cables } } : after;
}

/** Each floor after the balance: { met: [floorIds], byFloor: Map(floorId -> { minEirpDbm, met }) }. */
function judge(plan, floors, values) {
  const carriers = sentCarriers(plan);
  const byFloor = new Map();
  for (const f of floors) {
    if (f.problem) { byFloor.set(f.floorId, { minEirpDbm: null, met: false }); continue; }
    const rows = eirpRows(plan, { carriers, floorIds: [f.floorId] }).rows;
    const low = rows.length ? Math.min(...rows.map((x) => x.eirpDbm)) : null;
    const covered = f.start === "kept" ? f.met : (f.coveragePct ?? 0) >= values.coveragePct - 0.05 || f.status === "covered";
    byFloor.set(f.floorId, { minEirpDbm: low, met: covered && (low == null || low >= values.minEirpDbm - 0.05) });
  }
  return { byFloor, met: [...byFloor].filter(([, o]) => o.met).map(([id]) => id) };
}

/**
 * Why a floor gets too little: its weakest antenna, how many dB short, and the
 * part on the way from the BTS that loses the most (the one to change first).
 */
export function upstreamDiagnosis(plan, floor, values, gapDb = null) {
  const carriers = sentCarriers(plan);
  const rows = eirpRows(plan, { carriers, floorIds: [floor.floorId] }).rows;
  if (!rows.length && !Number.isFinite(gapDb)) return null;
  const weakest = rows.length ? rows.reduce((a, b) => (b.eirpDbm < a.eirpDbm ? b : a)) : null;
  const gap = Number.isFinite(gapDb) ? gapDb : values.minEirpDbm - weakest.eirpDbm;
  let ports = {};
  try {
    ports = rfSignalFlow(plan).ports || {};
  } catch {
    /* no flow: the text names the shortfall only */
  }
  const items = new Map(plan.sources.map((s) => [s.id, s]));
  const cables = cellularOf(plan).cables;
  // from the floor's feed back to the BTS: the drop across each part on the way
  let id = floor.feedId;
  let outPort = floor.feedPort;
  const seen = new Set();
  let worst = null;
  while (id && !seen.has(id)) {
    seen.add(id);
    const into = cables.find((c) => c.to === id);
    if (!into) break;
    const part = items.get(id);
    const inDbm = bandDbm(ports[`${id}|${into.toPort}`]);
    const outDbm = outPort ? bandDbm(ports[`${id}|${outPort}`]) : null;
    if (part && Number.isFinite(inDbm) && Number.isFinite(outDbm) && ["splitter", "coupler", "combiner"].includes(part.dasType) && (!worst || inDbm - outDbm > worst.drop))
      worst = { name: part.name || id, drop: inDbm - outDbm, port: outPort };
    id = into.from;
    outPort = into.port;
  }
  const where = worst ? ` The biggest loss on the way from the BTS is ${worst.name} (${one(worst.drop)} dB at ${worst.port}): a stronger tap or split there, or feeding this floor from earlier in the backbone, gives it more.` : "";
  return `Needs about ${one(Math.max(0.1, gap))} dB more at its feed${weakest && !Number.isFinite(gapDb) ? `: its weakest antenna gets ${one(weakest.eirpDbm)} dBm EIRP` : ""}.${where} If no backbone change gives it, the building needs more BTS power or a second feed.`;
}

// the least room an antenna needs from a wall when the asked clearance fits nowhere in a room
const MIN_CLEARANCE_M = 0.3;
const MAX_TIGHT_SPOTS = 4;
const TIGHT_APART_M = 2.5;

export const BUILDING_STARTS = {
  auto: "Each floor as it is (keep networks, add what is missing)",
  rebuild: "Rebuild every floor's cabling (keep antennas)",
  new: "New design on every floor",
};
// new antennas this far (m) from the nearest free output: with the automatic
// start, the floor's cabling is rebuilt instead (a splitter near them, short drops)
export const FAR_RUN_M = 30;

const MAX_LINK_ROUNDS = 8;
const one = (v) => (Math.round(v * 10) / 10).toFixed(1);
const hasFedAntennas = (plan, floorId) => {
  const fed = new Set(cellularOf(plan).cables.map((c) => c.to));
  return cellularAntennas(plan, floorId).some((a) => fed.has(a.id));
};

/**
 * The shaft entries a floor's risers hang from whose feeder input has no cable:
 * [{ entry, portId, floorId (of the entry), toFloorId }]. Followed down the
 * shaft riser by riser (each feeder channel's own input and output).
 */
export function shaftLinks(plan, floorId) {
  const items = new Map(plan.sources.map((s) => [s.id, s]));
  const cables = cellularOf(plan).cables;
  const out = [];
  const seen = new Set();
  for (const r of plan.sources.filter((s) => isRiser(s) && s.floorId === floorId)) {
    for (const p of componentPorts(plan, r).filter((x) => x.direction === "in" && x.cableIds.length)) {
      let cable = cables.find((c) => c.id === p.cableIds[0]);
      for (let guard = 0; cable && guard < 64; guard++) {
        const from = items.get(cable.from);
        const to = items.get(cable.to);
        if (!isRiser(from) || !to || from.floorId === to.floorId) break; // not fed through the shaft
        const port = cableEndpoints(plan, cable).from?.port;
        const input = port?.pairedPortId && componentPorts(plan, from).find((x) => x.id === port.pairedPortId);
        if (!input) break;
        if (!input.cableIds.length) {
          const key = `${from.id}|${input.id}`;
          if (!seen.has(key)) {
            seen.add(key);
            out.push({ entry: from, portId: input.id, portName: input.name, floorId: from.floorId, toFloorId: floorId });
          }
          break;
        }
        cable = cables.find((c) => c.id === input.cableIds[0]);
      }
    }
  }
  return out;
}

/**
 * Where a new part beside `at` goes: the nearest spot inside a room of the
 * floor that is PART_APART_M from every splitter and coupler there and
 * clear of the other equipment (risers, BTS), else beside `at`.
 */
export function spotNear(plan, floorId, at, apartM = PART_APART_M) {
  const rooms = (plan.rooms || []).filter((r) => r.floorId === floorId && !dasObstructedRoom(r));
  const others = plan.sources.filter((s) => s.kind === "das" && s.floorId === floorId);
  const ok = (x, z) => (!rooms.length || rooms.some((r) => inside(x, z, r))) &&
    others.every((s) => Math.hypot(+s.x - x, +s.z - z) >= (["splitter", "coupler"].includes(s.dasType) ? apartM : 1.2) - 1e-6);
  for (const r of [1.5, 3, 4.5, 6, 8])
    for (let k = 0; k < 16; k++) {
      const a = (k * Math.PI) / 8;
      const x = +at.x + r * Math.cos(a), z = +at.z + r * Math.sin(a);
      if (ok(x, z)) return { x: Math.round(x * 10) / 10, z: Math.round(z * 10) / 10 };
    }
  return { x: +at.x + 1.5, z: +at.z };
}

// the smallest splitter (of those not unticked) with at least this many outputs
function backboneSplitter(plan, ways, values) {
  return Object.values(dasCatalogue(plan).splitters)
    .filter((m) => (m.ways ?? 2) >= ways && !(values.without?.splitters || []).includes(m.id))
    .sort((a, b) => (a.ways ?? 2) - (b.ways ?? 2))[0] || null;
}

/**
 * Feed these shaft entries (all on floor g) from floor g: free outputs with
 * signal there, else a backbone splitter beside the shaft entry, cut into the
 * strongest output or into the trunk cable. keepOne: floor g also needs an
 * output for its own network. Returns { plan, text } or { problem }.
 */
function feedShaftEntries(plan, g, links, keepOne, values, makeId) {
  const floorName = plan.floors.find((f) => f.id === g)?.name || g;
  const free = feedOptions(plan, g).filter((o) => !o.problem && o.floorId === g)
    .sort((a, b) => Math.min(...Object.values(b.power)) - Math.min(...Object.values(a.power)));
  const need = links.length + (keepOne ? 1 : 0);
  let current = plan;
  const connect = (from, link) => {
    const built = buildConnection(current, from, { componentId: link.entry.id, portId: link.portId }, makeId());
    if (built.problem) return built.problem;
    current = withCable(current, built.cable);
    return null;
  };
  const endpoint = (o) => ({ componentId: o.componentId, portId: o.portId, radioUnitId: o.radioUnitId });
  if (free.length >= need) {
    // the strongest go up the shaft (the longest way); one stays for the floor
    for (let i = 0; i < links.length; i++) {
      const problem = connect(endpoint(free[i]), links[i]);
      if (problem) return { problem };
    }
    return { plan: current, text: `${links.map((l) => `${l.entry.name} ${l.portName}`).join(", ")} fed from ${free.slice(0, links.length).map((o) => o.label).join(", ")}.` };
  }
  // one output (or the trunk cable) becomes a backbone splitter at the shaft
  const base = free[0] || null;
  const items = new Map(current.sources.map((s) => [s.id, s]));
  const trunk = base ? null : cellularOf(current).cables
    .filter((c) => !c.locked && items.get(c.from)?.floorId === g && items.get(c.to)?.floorId === g && ["source", "combiner", "riser", "splitter", "coupler"].includes(items.get(c.from)?.dasType))
    .sort((a, b) => (isRiser(items.get(b.to)) ? 1 : 0) - (isRiser(items.get(a.to)) ? 1 : 0))[0];
  if (!base && !trunk) return { problem: `No output with signal on ${floorName} to feed the shaft.` };
  const ways = need - Math.max(0, free.length - 1);
  const model = backboneSplitter(current, ways, values);
  if (!model) return { problem: `Feeding the shaft on ${floorName} needs a ${ways}-way splitter: add one to the equipment, or design fewer floors at a time.` };
  const at = links[0].entry;
  const id = makeId();
  const part = { ...newDasPart(current, "splitter", g, spotNear(current, g, at, values.partSpacingM), id, { partId: model.id }), backbone: true };
  current = { ...current, sources: [...current.sources, part] };
  if (base) {
    const built = buildConnection(current, endpoint(base), { componentId: id, portId: componentPorts(current, id).find((x) => x.direction === "in")?.id }, makeId());
    if (built.problem) return { problem: built.problem };
    current = withCable(current, built.cable);
  } else {
    // the trunk cable now ends at the splitter; one splitter output carries it on
    const input = componentPorts(current, id).find((x) => x.direction === "in")?.id;
    const rest = newCable(current, id, trunk.to, makeId(), { cableId: trunk.cableId });
    current = { ...current, cellular: { ...cellularOf(current), cables: cellularOf(current).cables.map((c) => (c.id === trunk.id ? { ...c, to: id, toPort: input, points: undefined, specifiedLengthM: undefined } : c)) } };
    current = withCable(current, { ...rest, toPort: trunk.toPort, routeMode: trunk.routeMode });
  }
  const outs = componentPorts(current, id).filter((x) => x.direction === "out" && !x.cableIds.length);
  for (let i = 0; i < links.length; i++) {
    const free2 = outs[i] || null;
    const from = free2 ? { componentId: id, portId: free2.id } : endpoint(free[i - outs.length + 1]);
    const problem = connect(from, links[i]);
    if (problem) return { problem };
  }
  return {
    plan: current,
    text: `${part.name} (${model.name}) beside ${at.name} on ${floorName} ${base ? `takes ${base.label}` : `is cut into the cable to ${items.get(trunk.to)?.name}`} and feeds ${links.map((l) => `${l.entry.name} ${l.portName}`).join(", ")}${keepOne ? ", one output for this floor" : ""}.`,
  };
}

/**
 * Design several floors (the ticked floors or the whole building) with one power
 * budget, the way it is installed:
 * 1. Each floor's own output (a riser entry or a network of its own) feeds it.
 * 2. A floor whose riser hangs from a shaft entry with no cable on its feeder
 *    input gets that input fed on the entry's floor: from a free output there,
 *    else a backbone splitter beside the entry. Repeated floor by floor, so a
 *    second shaft (fed on a floor the first one reaches) is fed as well.
 * 3. A floor no riser reaches may be fed through a verified building shaft;
 *    a cable that would change floor outside a shaft is never made: that floor
 *    reports what is missing.
 * 4. Floors are designed nearest the BTS first, with the start chosen
 *    (BUILDING_STARTS); with "auto", a floor whose new antennas would hang far
 *    from the nearest free output gets its cabling rebuilt instead.
 * 5. All floors are repaired together (dasRepair.js) against the one budget,
 *    and the installation rules are checked (designAudit.js).
 * Resolves to { problem } or { plan, floors: [{ floorId, name, status, problem,
 *   antennas, total, start, note, minEirpDbm, ... }], backbone (text or null),
 *   repair, network, uplink, audit, values, floorIds, carrier, status }.
 */
export async function designFloors(plan, floorIds, { values, onProgress, makeId = newId, start = "auto" } = {}) {
  const { repairFloors } = await import("./dasRepair.js");
  const floorOf = (id) => plan.floors.find((f) => f.id === id);
  const sourceFloor = floorOf(plan.sources.find((s) => s.kind === "das" && s.dasType === "source")?.floorId);
  const height = (id) => Number(floorOf(id)?.elevation) || 0;
  const ordered = [...floorIds].sort((a, b) => Math.abs(height(a) - height(sourceFloor?.id)) - Math.abs(height(b) - height(sourceFloor?.id)));
  const scope = new Set(ordered);
  let current = plan;
  const notes = [];
  const kindOf = (p, id) => p.sources.find((x) => x.id === id)?.dasType;
  const isBackbone = (p, id) => Boolean(p.sources.find((x) => x.id === id)?.backbone);
  // an output of its own weaker than the minimum EIRP cannot feed new antennas
  const strong = (o) => Math.min(...Object.values(o.power)) >= values.minEirpDbm;
  const ownFeed = (p, f) => feedOptions(p, f).find((o) => !o.problem && o.floorId === f && strong(o) && !["source", "combiner"].includes(kindOf(p, o.componentId)) && !isBackbone(p, o.componentId));
  const anyOwn = (p, f) => feedOptions(p, f).find((o) => !o.problem && o.floorId === f);
  // a floor that only gets antennas added to a network that works is not given a new feed up front
  const complete = (p, f) => hasFedAntennas(p, f) && networkVerification(p, f, values, sentCarriers(p)).verified;
  // a floor fed by a cable that changes floor outside the shaft: its cabling is redone
  const fedAcross = (p, f) => {
    const at = new Map(p.sources.map((s) => [s.id, s]));
    return cellularOf(p).cables.some((c) => {
      const a = at.get(c.from), b = at.get(c.to);
      // (a riser's input fed from another floor is the shaft's matter, not this floor's cabling)
      return a && b && b.floorId === f && a.floorId !== f && !isRiser(b);
    });
  };
  const startFor = (p, f) => {
    if (start === "auto") return fedAcross(p, f) && cellularAntennas(p, f).length ? "rebuild" : defaultStart(p, f);
    const antennas = cellularAntennas(p, f).length;
    if (start === "rebuild") return antennas ? "rebuild" : "add";
    return start === "new" ? "new" : defaultStart(p, f);
  };

  // 1-2. feed the shaft entries the floors hang from, nearest the BTS first
  for (let round = 0; round < MAX_LINK_ROUNDS; round++) {
    const byFloor = new Map();
    for (const f of ordered) {
      const how = startFor(current, f);
      if ((how === "add" && complete(current, f)) || anyOwn(designBase(current, f, how).plan, f)) continue;
      for (const link of shaftLinks(current, f)) {
        const list = byFloor.get(link.floorId) || [];
        if (!list.some((l) => l.entry.id === link.entry.id && l.portId === link.portId)) list.push(link);
        byFloor.set(link.floorId, list);
      }
    }
    let progress = false;
    for (const g of [...byFloor.keys()].sort((a, b) => Math.abs(height(a) - height(sourceFloor?.id)) - Math.abs(height(b) - height(sourceFloor?.id)))) {
      // a floor being designed with no network yet keeps one output for itself
      const keepOne = scope.has(g) && !hasFedAntennas(current, g);
      const r = feedShaftEntries(current, g, byFloor.get(g), keepOne, values, makeId);
      if (r.problem) {
        notes.push(r.problem);
        continue;
      }
      current = r.plan;
      notes.push(r.text);
      progress = true;
    }
    if (!progress) break;
  }

  // 3. floors still without an output: one each from the BTS floor, through a verified shaft
  const free = (p) => feedOptions(p, ordered[0]).filter((o) => !o.problem && ["source", "riser", "combiner"].includes(kindOf(p, o.componentId)));
  const needy = ordered.filter((f) => {
    const how = startFor(current, f);
    return !(how === "add" && complete(current, f)) && f !== sourceFloor?.id && !anyOwn(designBase(current, f, how).plan, f);
  });
  const outs = free(current);
  if (needy.length && needy.length > outs.length) {
    const o = outs[0];
    const cut = o ? null : cellularOf(current).cables.find((c) => kindOf(current, c.from) === "source" && !c.locked);
    if (o || cut) {
      const ways = needy.length - Math.max(0, outs.length - 1) + (cut ? 1 : 0);
      const model = backboneSplitter(current, ways, values);
      if (!model) return { problem: `${needy.length} floors from one output need a ${ways}-way splitter: add one to the equipment, or design fewer floors at a time.` };
      const at = current.sources.find((x) => x.id === (o ? o.componentId : cut.from));
      // beside the shaft entry on that floor when there is one, else beside the output
      const entry = current.sources.find((x) => isRiser(x) && x.floorId === at.floorId) || at;
      const id = makeId();
      const part = { ...newDasPart(current, "splitter", at.floorId, spotNear(current, at.floorId, entry, values.partSpacingM), id, { partId: model.id }), backbone: true };
      current = { ...current, sources: [...current.sources, part] };
      if (o) {
        current = withCable(current, { ...newCable(current, at.id, id, makeId(), { port: o.portId }), ...(o.radioUnitId && { fromUnitId: o.radioUnitId }) });
      } else {
        const input = componentPorts(current, id).find((x) => x.direction === "in")?.id;
        const rest = newCable(current, id, cut.to, makeId(), { cableId: cut.cableId });
        current = { ...current, cellular: { ...cellularOf(current), cables: cellularOf(current).cables.map((c) => (c.id === cut.id ? { ...c, to: id, toPort: input, points: undefined, specifiedLengthM: undefined } : c)) } };
        current = withCable(current, { ...rest, toPort: cut.toPort, points: cut.points, routeMode: cut.routeMode });
      }
      notes.push(`${part.name} (${model.name}) beside ${entry.name} ${o ? `takes ${o.label}` : `is cut into the cable from ${at.name}`} and feeds the floors no riser reaches, one output each, through the shaft.`);
    }
  }

  // 4. each floor
  const floors = [];
  const pick = (p, f) => {
    const options = feedOptions(p, f).filter((o) => !o.problem);
    const own = ownFeed(p, f);
    // this floor's own outputs first; one on another floor only through a shaft (checked after)
    const here = options.find((o) => isBackbone(p, o.componentId) && o.floorId === f);
    const there = options.find((o) => isBackbone(p, o.componentId) && o.floorId !== f);
    return own || here || anyOwn(p, f) || there || options.find((o) => o.floorId !== f && ["source", "riser", "combiner"].includes(kindOf(p, o.componentId))) || null;
  };
  const crossesOutside = (r) => {
    const made = new Map(r.plan.sources.map((s) => [s.id, s]));
    return cellularOf(r.plan).cables.filter((c) => r.added.cables.includes(c.id)).find((c) => {
      const a = made.get(c.from), b = made.get(c.to);
      return a && b && a.floorId !== b.floorId && (!(isRiser(a) && isRiser(b)) || needsShaft(r.plan, c));
    });
  };
  const design = async (p, f, how) => {
    const base = designBase(p, f, how).plan;
    const first = pick(base, f);
    if (!first) return { problem: "No output with signal reaches this floor: connect its riser to the shaft (or a shaft entry on this floor), then design again." };
    // every free output on the floor may feed it (as when one floor is designed alone), the BTS and combiners kept for the shaft
    const own = feedOptions(base, f).filter((o) => !o.problem && o.floorId === f && !["source", "combiner"].includes(kindOf(base, o.componentId)));
    const keys = own.some((o) => o.key === first.key) || !own.length ? [...new Set([first.key, ...own.map((o) => o.key)])] : [first.key];
    const r = await autoDesign(p, { floorId: f, values: { ...values, start: how }, feedKeys: keys, onProgress });
    const used = r.feeds?.length ? [...r.feeds].sort((x, y) => Math.max(...Object.values(y.power)) - Math.max(...Object.values(x.power))) : [first];
    const feed = { ...used[0], label: used[0].label + (used.length > 1 ? ` + ${used.length - 1} more` : "") };
    if (r.problem || !r.plan) return { ...r, feed };
    const outside = crossesOutside(r);
    if (outside)
      return { problem: `No riser or verified shaft carries the signal to this floor: the design would need a cable outside a shaft (${feed.label}). Connect the floor's riser to the shaft, or verify the building shaft, then design again.`, feed };
    return { ...r, feed };
  };
  // a design for more power than the floor's outputs give now (the backbone is re-tuned after)
  const designBoosted = async (p, f, how, boostDb) => {
    const base = designBase(p, f, how).plan;
    const own = feedOptions(base, f).filter((o) => !o.problem && o.floorId === f && !["source", "combiner"].includes(kindOf(base, o.componentId)));
    if (!own.length) return null;
    const r = await autoDesign(p, { floorId: f, values: { ...values, start: how }, feedKeys: own.map((o) => o.key), boostDb, onProgress }).catch(() => null);
    if (!r || r.problem || !r.plan || crossesOutside(r)) return null;
    const best = [...(r.feeds || own)].sort((x, y) => Math.max(...Object.values(y.power)) - Math.max(...Object.values(x.power)))[0];
    return { ...r, feed: { ...best, label: best.label + ((r.feeds?.length ?? 1) > 1 ? ` + ${r.feeds.length - 1} more` : "") } };
  };
  const met = (r) => !r.problem && (r.status === "covered" || ((r.design?.coveragePct ?? 0) >= values.coveragePct - 0.05 && (r.minEirpDbm ?? -Infinity) >= values.minEirpDbm - 0.05));
  for (const floorId of ordered) {
    const name = floorOf(floorId)?.name || floorId;
    const how = startFor(current, floorId);
    // nothing to re-cable (its antennas hang straight off the backbone): the floor stays as it is
    if (cablesOnly(how)) {
      const base = designBase(current, floorId, how).plan;
      const fed = new Set(cellularOf(base).cables.map((c) => c.to));
      if (!cellularAntennas(base, floorId).some((a) => !fed.has(a.id))) {
        const check = networkVerification(current, floorId, values, sentCarriers(current));
        const rows = eirpRows(current, { carriers: sentCarriers(current), floorIds: [floorId] }).rows;
        const low = rows.length ? Math.min(...rows.map((x) => x.eirpDbm)) : null;
        floors.push({ floorId, name, start: "kept", note: "Kept as it is: its antennas hang straight off the shaft backbone, there is no floor cabling to rebuild.",
          status: check.verified ? "ok" : "problem", problem: check.verified ? null : check.problems[0] || null, antennas: 0, coveragePct: null, minEirpDbm: low, feed: null,
          met: check.verified && (low == null || low >= values.minEirpDbm - 0.05) });
        continue;
      }
    }
    let r = await design(current, floorId, how);
    let used = how;
    let note = null;
    // new antennas far from any free output: rebuild the floor's cabling instead (antennas kept)
    const far = !r.problem && (r.design?.longestRunM ?? 0) > FAR_RUN_M;
    if (start === "auto" && how === "add" && (far || !met(r)) && hasFedAntennas(current, floorId)) {
      // the antennas the add-design places stay; their cabling and the floor's are redone together
      const withNew = r.plan && !r.problem ? r.plan : current;
      const again = await design(withNew, floorId, "rebuild").catch(() => null);
      if (again && !again.problem && met(again) && (!met(r) || (again.design?.longestRunM ?? Infinity) < r.design.longestRunM)) {
        note = far && met(r)
          ? `Cabling rebuilt (antennas kept): new antennas would have been ${one(r.design.longestRunM)} m from the nearest free output.`
          : "Cabling rebuilt (antennas kept): adding to the old cabling did not meet the requirements.";
        r = again;
        used = "rebuild";
      }
    }
    // the existing antennas cannot reach the target once fed through the shaft: a new design
    if (start === "auto" && used === "rebuild" && !r.problem && !met(r)) {
      const again = await design(current, floorId, "new").catch(() => null);
      // the new design is taken when it meets the target, or comes clearly closer to it
      if (again && !again.problem && (met(again) || (again.design?.coveragePct ?? 0) >= (r.design?.coveragePct ?? 0) + 1)) {
        note = `New design: with its old antennas, fed through the shaft, the floor reached only ${one(r.design?.coveragePct ?? 0)} % coverage.`;
        r = again;
        used = "new";
      }
    }
    if (start === "auto" && used === "rebuild" && !note && fedAcross(current, floorId))
      note = "Cabling rebuilt (antennas kept): the floor was fed by a cable that changed floor outside the shaft.";
    // short of coverage while the antennas already sit at the minimum EIRP: the feed has too little power
    const limited = !r.problem && !met(r) && Boolean(r.feed) && (r.status === "power" || (r.minEirpDbm ?? Infinity) < values.minEirpDbm + 1);
    if (limited) {
      note = (note ? note + " " : "") + `Limited by power: ${r.feed.label} gives too little to light more antennas at ${values.minEirpDbm} dBm EIRP. ` +
        "Feed this floor from a stronger output (a coupler with a stronger tap, or its own riser feeder) or lower the minimum EIRP.";
    }
    floors.push({
      floorId, name, start: used, note, status: r.problem ? "problem" : r.status, problem: r.problem || null, antennas: r.added?.antennas.length ?? 0,
      coveragePct: r.design?.coveragePct ?? r.coveragePct ?? null, minEirpDbm: r.minEirpDbm ?? null, shortDb: r.shortDb ?? null, wanted: r.wantedAntennas ?? null, feed: r.feed?.label || null,
      // what counts: the asked coverage (estimate) and the minimum EIRP
      met: met(r), limited, feedId: r.feed?.componentId || null, feedPort: r.feed?.portId || null,
    });
    if (r.plan && !r.problem) current = r.plan;
  }
  // a backbone splitter left with one used output is taken out (its two cables become one)
  for (const part of current.sources.filter((s) => s.backbone && s.dasType === "splitter" && scope.has(s.floorId))) {
    const cables = cellularOf(current).cables;
    if (cables.filter((c) => c.from === part.id).length !== 1 || cables.filter((c) => c.to === part.id).length !== 1) continue;
    const out = bypassPart(current, part.id);
    if (out.plan) {
      current = out.plan;
      notes.push(`${part.name || "The backbone splitter"} was taken out: only one of its outputs was still used.`);
    }
  }
  // cables this design made on one floor without a route (the backbone: combiner, splitter, riser)
  // run at right angles like the floor cabling, not as diagonal lines across the room
  current = squareNewCables(plan, current);
  // 5. one budget: the floors and the backbone balanced together
  const balanced = async (p) => {
    const rep = await repairFloors(p, ordered, values, { onProgress });
    return { repair: rep, plan: rep.plan && rep.status !== "blocked" && rep.changes?.length ? rep.plan : p };
  };
  let { repair, plan: done } = await balanced(current);
  let outcome = judge(done, floors, values);
  // 6. the backbone for what each floor needs: a floor short of power is designed for the power it needs
  //    (the engine's shortfall, plus a margin), then the backbone's couplers and splitters are re-tuned to give it
  const starved = floors.filter((f) => f.limited);
  if (starved.length) {
    let next = current;
    const redone = new Map();
    for (const f of starved) {
      const how = f.start === "new" ? "new" : "add";
      for (const extra of [BOOST_MARGIN_DB, BOOST_MARGIN_DB + 5]) {
        const boostDb = Math.min(BOOST_MAX_DB, (Number.isFinite(f.shortDb) ? f.shortDb : 4) + extra);
        const r = await designBoosted(next, f.floorId, how, boostDb);
        if (r && !r.problem && r.plan && (r.design?.coveragePct ?? 0) >= values.coveragePct - 0.05) {
          redone.set(f.floorId, { r, how, boostDb });
          next = r.plan;
          break;
        }
      }
    }
    if (redone.size) {
      const floorsB = floors.map((f) => {
        const d = redone.get(f.floorId);
        if (!d) return f;
        return { ...f, start: d.how === "new" ? "new" : f.start, antennas: (d.how === "add" ? f.antennas : 0) + (d.r.added?.antennas.length ?? 0), feedId: d.r.feed?.componentId || f.feedId, feedPort: d.r.feed?.portId || f.feedPort,
          coveragePct: d.r.design?.coveragePct ?? f.coveragePct, wanted: d.r.wantedAntennas ?? f.wanted, boostDb: d.boostDb, feed: d.r.feed?.label || f.feed, limited: false,
          note: `Designed for ${one(d.boostDb)} dB more than its outputs gave; the backbone was re-tuned to give it.` };
      });
      const b = await balanced(next);
      const outcomeB = judge(b.plan, floorsB, values);
      // taken only when more floors meet what was asked and none that met it loses it
      const lost = outcome.met.some((id) => !outcomeB.met.includes(id));
      if (!lost && outcomeB.met.length > outcome.met.length) {
        ({ repair, plan: done } = b);
        outcome = outcomeB;
        floors.splice(0, floors.length, ...floorsB);
        notes.push(`Backbone re-tuned for what each floor needs: ${[...redone.keys()].map((id) => floorOf(id)?.name || id).join(", ")} designed for the power they need, the couplers and splitters before them changed to give it.`);
      }
    }
  }
  current = done;
  // the power each floor's feed has now (the backbone may have changed it)
  let flowPorts = {};
  try {
    flowPorts = rfSignalFlow(current).ports || {};
  } catch {
    /* labels keep the power from the design */
  }
  for (const f of floors) {
    const now = f.feedId && f.feedPort ? bandDbm(flowPorts[`${f.feedId}|${f.feedPort}`]) : null;
    if (Number.isFinite(now) && f.feed) f.feed = f.feed.replace(/· -?[\d.]+ dBm/, `· ${one(now)} dBm`);
  }
  // each floor as it stands after the balance: lowest EIRP, met, and why a floor still falls short
  for (const f of floors) {
    const o = outcome.byFloor.get(f.floorId);
    if (!o || f.start === "kept") continue;
    f.minEirpDbm = o.minEirpDbm ?? f.minEirpDbm;
    f.met = o.met;
    if (!f.met && o.minEirpDbm != null && o.minEirpDbm < values.minEirpDbm - 0.05)
      f.note = [f.note, upstreamDiagnosis(current, f, values)].filter(Boolean).join(" ");
  }
  const carriers = sentCarriers(current);
  const each = ordered.map((f) => networkVerification(current, f, values, carriers)).filter((n) => n.antennas > 0);
  for (const f of floors) f.total = cellularAntennas(current, f.floorId).length;
  // the installation rules, on what this design made
  const before = new Set([...plan.sources.map((s) => s.id), ...cellularOf(plan).cables.map((c) => c.id)]);
  const madeIds = new Set([...current.sources.map((s) => s.id), ...cellularOf(current).cables.map((c) => c.id)].filter((id) => !before.has(id)));
  const kept = new Set([...current.sources.map((s) => s.id), ...cellularOf(current).cables.map((c) => c.id)].filter((id) => before.has(id)));
  // what was already in the plan and still breaks a rule (shown, never changed silently)
  const audit = { ...installationAudit(current, ordered, { only: madeIds, partApartM: values.partSpacingM }), existing: installationAudit(current, ordered, { only: kept, partApartM: values.partSpacingM }).problems };
  return {
    plan: current, floors, backbone: notes.length ? notes.join(" ") : null, repair, values, floorIds: ordered, start, audit,
    network: { verified: each.length > 0 && each.every((n) => n.verified), problems: [...new Set(each.flatMap((n) => n.problems))], bands: carriers.length },
    uplink: uplinkCheck(current, ordered, values, carriers),
    // for the heat map of the result: the band that arrives weakest, and whether every floor met what was asked
    carrier: weakestCarrier(current, carriers, ordered), status: floors.every((f) => f.met) ? "ok" : "short",
  };
}
