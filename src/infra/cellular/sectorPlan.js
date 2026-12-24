// Sectors and combiner outputs for the whole building: the request for the
// Rust engine (rfcore/src/sectors.rs) built from the plan, and its answer.
//
// The users of each floor come from its rooms: area ÷ area per person of the
// room's kind × the share of people using the network at the busy hour. These
// are planning defaults, not a standard: the user changes them when the
// operator or the client gives real figures (a mall, a conference hall).
//
// What each floor needs at its feed: when the floor has a working DAS, the power
// at its feed less what its weakest antenna has above the minimum EIRP; with no
// DAS yet, an estimate from its area (antennas needed × the minimum EIRP).

import { areaOf, pointsOf } from "../../utils/geometry.js";
import { carrierLabel } from "./bands.js";
import { dasCatalogue, isThickCable } from "./das.js";
import { tableLoss } from "./engine/signalFlow.js";
import { eirpRows } from "./eirpOptimizer.js";
import { cellularAntennas, cellularOf } from "./model.js";
import { dasObstructedRoom } from "./optimizerRoutes.js";
import { isRiser } from "./physicalShafts.js";
import { rfCall } from "./rfEngine.js";
import { antennaGainAt, rfSignalFlow } from "./rfSignals.js";

// m² per person by kind of room (planning defaults, editable)
export const ROOM_KINDS = {
  office: { label: "Office / work area", m2: 10 },
  meeting: { label: "Meeting / training room", m2: 3 },
  hall: { label: "Hall / canteen / auditorium", m2: 2 },
  retail: { label: "Shop / retail", m2: 5 },
  lobby: { label: "Lobby / reception", m2: 10 },
  corridor: { label: "Corridor / stairs", m2: 25 },
  toilet: { label: "Toilet / washroom", m2: 15 },
  storage: { label: "Store / plant / server", m2: 50 },
  parking: { label: "Car park", m2: 40 },
  other: { label: "Other", m2: 10 },
};
const KIND_WORDS = [
  ["meeting", /meet|conference|board|training|class/i],
  ["hall", /hall|canteen|cafeteria|cafe|dining|auditorium|food court|banquet/i],
  ["retail", /shop|retail|store front|showroom|mall/i],
  ["lobby", /lobby|reception|foyer|waiting/i],
  ["corridor", /corridor|passage|stair|lift|elevator|ramp/i],
  ["toilet", /toilet|wc|washroom|restroom|bath|pantry/i],
  ["storage", /store|storage|plant|server|electrical|elec|ups|dg|tank|riser|shaft|duct|chiller|hvac|ahu|janitor/i],
  ["parking", /parking|car park|basement/i],
  ["office", /office|work|cabin|desk|open plan|room/i],
];
export const CAPACITY_DEFAULTS = {
  busyHourPct: 20, // people using the network at the busy hour (%)
  sectorUsers: 150, // busy-hour users one sector serves (set the operator's figure)
  m2PerAntenna: 200, // a floor with no DAS yet: area one antenna covers (estimate)
  distributionDb: 6, // a floor with no DAS yet: cable and part loss from its feed to the antennas (estimate)
  couplerExcessDb: 0.5,
  kinds: Object.fromEntries(Object.entries(ROOM_KINDS).map(([k, v]) => [k, v.m2])),
  roomKinds: {}, // a room's kind chosen by the user: { roomId: kind }
};

/** The kind of a room: the user's choice, else from its name, else "other". */
export function roomKind(room, settings = CAPACITY_DEFAULTS) {
  const chosen = settings.roomKinds?.[room.id];
  if (chosen && ROOM_KINDS[chosen]) return chosen;
  const name = `${room.name || ""} ${room.usage || ""} ${room.type || ""}`;
  return KIND_WORDS.find(([, re]) => re.test(name))?.[0] || "other";
}

/** The capacity settings of a plan, with the defaults for what is not set. */
export function capacitySettings(plan) {
  const saved = cellularOf(plan).settings?.capacity || {};
  return { ...CAPACITY_DEFAULTS, ...saved, kinds: { ...CAPACITY_DEFAULTS.kinds, ...(saved.kinds || {}) }, roomKinds: { ...(saved.roomKinds || {}) } };
}

/** People and busy-hour users of a floor, room by room. */
export function floorUsers(plan, floorId, settings = capacitySettings(plan)) {
  const rooms = (plan.rooms || []).filter((r) => r.floorId === floorId && !dasObstructedRoom(r) && pointsOf(r)?.length >= 3);
  const rows = rooms.map((r) => {
    const kind = roomKind(r, settings);
    const area = areaOf(r);
    const people = settings.kinds[kind] > 0 ? area / settings.kinds[kind] : 0;
    return { roomId: r.id, name: r.name || "Room", kind, areaM2: area, people };
  });
  const people = rows.reduce((n, r) => n + r.people, 0);
  return { rooms: rows, areaM2: rows.reduce((n, r) => n + r.areaM2, 0), people, users: (people * settings.busyHourPct) / 100 };
}

// the weakest band of a port of the signal flow
const weakestDbm = (port) => {
  const v = Math.min(...(port?.signals || []).map((x) => x.powerDbm).filter(Number.isFinite));
  return Number.isFinite(v) ? v : null;
};
const sentCarriers = (plan) => cellularOf(plan).carriers || [];

/**
 * What a floor needs at its feed (weakest band): { requiredDbm, basis }.
 * basis "design": from the floor's working DAS; "estimate": from its area.
 */
export function floorNeed(plan, floorId, minEirpDbm, settings = capacitySettings(plan), flow = null) {
  const antennas = cellularAntennas(plan, floorId);
  let rows = [];
  try {
    rows = eirpRows(plan, { floorIds: [floorId] }).rows.filter((r) => Number.isFinite(r.eirpDbm));
  } catch {
    rows = [];
  }
  if (antennas.length && rows.length) {
    const items = new Map(plan.sources.map((s) => [s.id, s]));
    // the floor's feeds: cables into it from a riser or from another floor
    const into = cellularOf(plan).cables.filter((c) => {
      const a = items.get(c.from), b = items.get(c.to);
      return a && b && b.floorId === floorId && !isRiser(b) && (isRiser(a) || a.floorId !== floorId);
    });
    const powers = into.map((c) => weakestDbm(flow?.ports?.[`${c.from}|${c.port}`])).filter(Number.isFinite);
    if (powers.length) {
      const headroom = Math.min(...rows.map((r) => r.eirpDbm)) - minEirpDbm;
      return { requiredDbm: Math.max(...powers) - headroom, basis: "design" };
    }
  }
  const { areaM2 } = floorUsers(plan, floorId, settings);
  const n = Math.max(1, Math.ceil(areaM2 / Math.max(1, settings.m2PerAntenna)));
  const models = dasCatalogue(plan).antennas || {};
  const gains = Object.values(models).flatMap((m) => sentCarriers(plan).map((c) => antennaGainAt(m, Number(c.freqMHz)))).filter(Number.isFinite);
  const gain = gains.length ? Math.max(...gains) : 2;
  return { requiredDbm: minEirpDbm - gain + 10 * Math.log10(n) + settings.distributionDb, basis: "estimate", antennas: n };
}

/** The Rust request and what the answer is read with: { request, floors } or { problem }. */
export function sectorRequest(plan, { minEirpDbm = 10, settings = capacitySettings(plan) } = {}) {
  if (!sentCarriers(plan).length) return { problem: "No band is sent: give the BTS radio units an operator, 4G/5G and a band first." };
  const floors = [...plan.floors].sort((a, b) => (Number(a.elevation) || 0) - (Number(b.elevation) || 0));
  let flow = null;
  try {
    flow = rfSignalFlow(plan);
  } catch {
    flow = null;
  }
  const btss = plan.sources.filter((s) => s.kind === "das" && s.dasType === "source");
  if (!btss.length) return { problem: "Place the BTS first: the plan needs its power." };
  // what one combiner input gets: the strongest BTS output on its weakest band
  const ids = new Set(btss.map((b) => b.id));
  const outs = cellularOf(plan).cables.filter((c) => ids.has(c.from)).map((c) => weakestDbm(flow?.ports?.[`${c.from}|${c.port}`])).filter(Number.isFinite);
  const typed = btss.flatMap((b) => Object.values(b.powerDbm || {}).map(Number)).filter(Number.isFinite);
  const outputDbm = outs.length ? Math.max(...outs) : typed.length ? Math.min(...typed) : null;
  const catalogue = dasCatalogue(plan);
  const combiners = Object.values(catalogue.inline || {}).filter((c) => !c.attenuator && Number(c.inputs) > 1).map((c) => {
    const nm = /(\d+)\s*[x×]\s*(\d+)/i.exec(c.name || c.model || "");
    return { id: c.id, name: c.name || c.id, inputs: Number(c.inputs) || (nm ? +nm[1] : 2), outputs: Number(c.outputs) || (nm ? +nm[2] : 1), lossDb: Number(c.lossDb) || 0 };
  });
  // the riser cable: the thick feeder, at the highest band sent
  const top = Math.max(...sentCarriers(plan).map((c) => Number(c.freqMHz)).filter(Number.isFinite));
  const thick = Object.values(catalogue.cables).filter((c) => isThickCable(c) && Array.isArray(c.lossDbPer100m));
  const riser = thick.find((c) => /7\/8/.test(`${c.id} ${c.name}`)) || thick[0];
  const per100 = riser && Number.isFinite(top) ? tableLoss(riser.lossDbPer100m, top).loss : null;
  const rows = floors.map((f, i) => {
    const u = floorUsers(plan, f.id, settings);
    const need = floorNeed(plan, f.id, minEirpDbm, settings, flow);
    const below = floors[i - 1];
    return {
      id: f.id, name: f.name || f.id, users: Math.round(u.users * 10) / 10, people: Math.round(u.people), areaM2: Math.round(u.areaM2),
      requiredDbm: Math.round(need.requiredDbm * 10) / 10, basis: need.basis,
      riserM: below ? Math.round(Math.max(0, (Number(f.elevation) || 0) - (Number(below.elevation) || 0)) * 100) / 100 : 0,
    };
  }).filter((f) => f.areaM2 > 0);
  if (!rows.length) return { problem: "No floor has rooms yet: draw the rooms (or the building outline) first." };
  return {
    floors: rows, outputDbm,
    request: {
      op: "sectorPlan", floors: rows.map(({ id, name, users, requiredDbm, riserM }) => ({ id, name, users, requiredDbm, riserM })),
      sectorUsers: settings.sectorUsers, outputDbm, signals: Math.max(1, outs.length || btss.length), couplerExcessDb: settings.couplerExcessDb,
      riserDbPerM: Number.isFinite(per100) ? per100 / 100 : 0.07, combiners,
    },
    bands: sentCarriers(plan).map(carrierLabel),
  };
}

/** The sector plan of a building: { floors, sectors, warnings, outputDbm } or { problem }. */
export function sectorPlan(plan, options = {}) {
  const job = sectorRequest(plan, options);
  if (job.problem) return job;
  let answer;
  try {
    answer = rfCall(job.request);
  } catch (err) {
    return { problem: err.message };
  }
  return { ...answer, floors: job.floors, outputDbm: job.outputDbm, bands: job.bands, request: job.request };
}

/** How the plan's antennas are grouped now: { floorId: [sector names] }. */
export function drawnSectors(plan) {
  const names = new Map((cellularOf(plan).sectors || []).map((s) => [s.id, s.name || s.id]));
  const out = {};
  for (const a of cellularAntennas(plan)) {
    const name = names.get(a.sectorId) || (a.sectorId ? a.sectorId : "no sector");
    out[a.floorId] = [...new Set([...(out[a.floorId] || []), name])];
  }
  return out;
}
