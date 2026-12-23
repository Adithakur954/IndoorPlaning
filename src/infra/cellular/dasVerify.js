// Two levels of check for a DAS design (passive DAS), kept apart on purpose:
//
// - Network verified: the plan's own link budget, for every band sent, gives
//   every antenna of the floor an EIRP inside the asked minimum/maximum; no
//   wiring errors on the floor; no part receives more than its power rating.
// - RF verified: the real prediction (heat map) of the design reaches the asked
//   coverage on the floor and, when asked, in every room.
//
// The design engine's coverage is an estimate (free space + walls on a straight
// line): it is never called verified. Only these checks are.

import { pointsOf } from "../../utils/geometry.js";
import { pointInPolygon } from "../core/pathway.js";
import { carrierLabel, rsrpOffsetDb } from "./bands.js";
import { dasPowers } from "./das.js";
import { eirpRows } from "./eirpOptimizer.js";
import { cellularCells, cellularPredictionCells } from "./mapCells.js";
import { cellularFloorArea } from "./mapStatistics.js";
import { cellularAntennas, cellularOf } from "./model.js";
import { dasObstructedRoom } from "./optimizerRoutes.js";
import { networkIssues } from "./physicalPorts.js";

const TOL = 0.05;
const one = (v) => (Number.isFinite(v) ? v.toFixed(1) : "–");
const wToDbm = (w) => 10 * Math.log10(w) + 30;

/**
 * Network check of one floor of a plan.
 * values: { minEirpDbm, maxEirpDbm (null = none) }; carriers: the bands sent.
 * Returns { verified, problems: [text], bands: n, antennas: n }.
 */
export function networkVerification(plan, floorId, values, carriers) {
  const problems = [];
  const antennas = cellularAntennas(plan).filter((a) => a.floorId === floorId);
  const here = new Set(plan.sources.filter((s) => s.floorId === floorId).map((s) => s.id));
  if (!carriers.length) problems.push("No band is sent: add a radio unit and band in the BTS settings.");
  if (!antennas.length) problems.push("This floor has no antennas.");
  const budget = eirpRows(plan, { carriers, floorIds: [floorId] });
  problems.push(...budget.errors);
  for (const c of carriers) {
    for (const a of antennas) {
      const row = budget.rows.find((r) => r.antennaId === a.id && r.carrierId === c.id);
      const name = a.name || a.id;
      if (!row) problems.push(`${name} gets no signal on ${carrierLabel(c)}.`);
      else if (row.eirpDbm == null) problems.push(`${name}: the antenna gain on ${carrierLabel(c)} is unknown.`);
      else if (row.eirpDbm < values.minEirpDbm - TOL) problems.push(`${name} on ${carrierLabel(c)}: ${one(row.eirpDbm)} dBm, below the ${values.minEirpDbm} dBm minimum.`);
      else if (values.maxEirpDbm != null && row.eirpDbm > values.maxEirpDbm + TOL) problems.push(`${name} on ${carrierLabel(c)}: ${one(row.eirpDbm)} dBm, above the ${values.maxEirpDbm} dBm maximum.`);
    }
  }
  // wiring errors that touch this floor
  const cables = new Map((plan.cellular?.cables || []).map((c) => [c.id, c]));
  for (const i of networkIssues(plan)) {
    if (i.level !== "error") continue;
    const c = i.cableId && cables.get(i.cableId);
    if ((c && (here.has(c.from) || here.has(c.to))) || (i.componentId && here.has(i.componentId)) || (!i.cableId && !i.componentId)) problems.push(i.text);
  }
  // all bands together must stay within each part's rating
  for (const [id, w] of budget.ratings) {
    const got = budget.inputW.get(id);
    if (here.has(id) && got > w * 1.0001) {
      const name = plan.sources.find((s) => s.id === id)?.name || id;
      problems.push(`${name} receives ${one(wToDbm(got))} dBm (all bands), above its ${w} W rating.`);
    }
  }
  return { verified: problems.length === 0, problems: [...new Set(problems)], bands: carriers.length, antennas: antennas.length };
}

/**
 * RF check of one floor from a real prediction map (one band).
 * values: { rsrpDbm, coveragePct, roomMinPct (null = none) }.
 * Returns null without a map, else
 * { verified, coveredPct, shortDb, rooms: [{ id, name, coveredPct, short }], problems: [text] }.
 */
export function rfVerification(plan, floorId, map, values) {
  if (!map) return null;
  const cells = cellularPredictionCells(map, cellularFloorArea(plan, floorId), { metric: "rsrp", threshold: values.rsrpDbm });
  if (!cells.length) return null;
  const dbm = cells.map((c) => (Number.isFinite(c.dbm) ? c.dbm : -200));
  const sorted = [...dbm].sort((a, b) => b - a);
  const at = sorted[Math.min(sorted.length - 1, Math.ceil((values.coveragePct / 100) * sorted.length) - 1)];
  const coveredPct = (100 * dbm.filter((v) => v >= values.rsrpDbm).length) / dbm.length;
  const shortDb = Math.max(0, values.rsrpDbm - at);
  const rooms = (plan.rooms || [])
    .filter((r) => r.floorId === floorId && !dasObstructedRoom(r))
    .map((r) => [r, pointsOf(r)])
    .filter(([, p]) => p?.length >= 3)
    .map(([r, p]) => {
      const inRoom = cells.map((c, i) => (pointInPolygon(c.x, c.z, p) ? dbm[i] : null)).filter((v) => v != null);
      if (!inRoom.length) return null;
      const pct = (100 * inRoom.filter((v) => v >= values.rsrpDbm).length) / inRoom.length;
      return { id: r.id, name: r.name || "Unnamed room", coveredPct: pct, short: values.roomMinPct != null && pct < values.roomMinPct - TOL };
    })
    .filter(Boolean);
  const problems = [];
  // SINR (interference from the other cells the prediction knows), when asked
  let sinrPct = null;
  if (values.sinrDb != null && map.bestSinrDb) {
    const s = cellularPredictionCells(map, cellularFloorArea(plan, floorId), { metric: "sinr", threshold: values.sinrDb });
    sinrPct = s.length ? (100 * s.filter((c) => Number.isFinite(c.dbm) && c.dbm >= values.sinrDb).length) / s.length : null;
    if (sinrPct != null && sinrPct < values.coveragePct - TOL) problems.push(`SINR ≥ ${values.sinrDb} dB on ${one(sinrPct)} % of the floor, ${values.coveragePct} % asked.`);
  } else if (values.sinrDb != null) problems.push("The prediction has no SINR map: SINR not checked.");
  // leakage: the strongest signal predicted outside the building outline (inside the predicted extent)
  let leakDbm = null;
  if (values.leakDbm != null) {
    const xs = map.xCentersM, zs = map.zCentersM;
    const box = { shape: "polygon", polygonPoints: [{ x: xs[0], z: zs[0] }, { x: xs.at(-1), z: zs[0] }, { x: xs.at(-1), z: zs.at(-1) }, { x: xs[0], z: zs.at(-1) }] };
    const building = (cellularFloorArea(plan, floorId).include || []).map(({ outer, holes }) => ({ shape: "polygon", polygonPoints: outer, holes }));
    const out = cellularCells(map, [box], building, { metric: "rsrp", threshold: values.leakDbm }).filter((c) => c.hasPrediction);
    leakDbm = out.length ? Math.max(...out.map((c) => c.dbm)) : null;
    if (leakDbm == null) problems.push("The prediction does not reach outside the building: leakage not checked.");
    else if (leakDbm > values.leakDbm + TOL) problems.push(`Signal outside the building reaches ${one(leakDbm)} dBm, above the ${values.leakDbm} dBm leakage limit.`);
  }
  if (coveredPct < values.coveragePct - TOL) problems.push(`${one(coveredPct)} % of the floor ≥ ${values.rsrpDbm} dBm, ${values.coveragePct} % asked (${one(shortDb)} dB short).`);
  const short = rooms.filter((r) => r.short);
  if (short.length) problems.push(`${short.length} room${short.length === 1 ? "" : "s"} below ${values.roomMinPct} %: ${short.slice(0, 5).map((r) => `${r.name} ${one(r.coveredPct)} %`).join(", ")}${short.length > 5 ? ", …" : ""}.`);
  return { verified: problems.length === 0, coveredPct, shortDb, rooms, sinrPct, leakDbm, problems };
}

/**
 * Uplink defaults, editable in the requirements. Sources (docs/RESEARCH.md):
 * phone power 23 dBm = power class 3 (3GPP TS 36.101, TS 38.101-1); BTS noise
 * figure 5 dB and the uplink SINR needed at the cell edge are planning
 * assumptions, not measured values.
 */
export const UPLINK_DEFAULTS = { uePowerDbm: 23, btsNoiseFigureDb: 5, ulSinrDb: -3 };

/**
 * Uplink check of the antennas on the floors (passive DAS: the same loss both ways).
 * The phone at the downlink coverage edge (RSRP = the asked signal level) must
 * reach the BTS with the asked uplink SINR on one resource block:
 *   downlink edge path loss = EIRP − RS offset + UE gain − body loss − RSRP asked
 *   uplink max path loss    = phone power + UE gain − body loss + antenna gain − passive loss − BTS sensitivity
 *   BTS sensitivity         = −174 dBm/Hz + 10·log10(12 · SCS) + noise figure + SINR needed
 * margin = uplink max − downlink edge; below 0 the uplink is the limit.
 * Returns { verified, rows: [{ antennaId, name, band, lossDb, marginDb }], problems }.
 */
export function uplinkCheck(plan, floorIds, values, carriers) {
  const scope = new Set([floorIds].flat());
  const s = cellularOf(plan).settings;
  const ueGain = Number(s.ueAntennaGainDbi) || 0, body = Number(s.ueBodyLossDb) || 0;
  const v = { ...UPLINK_DEFAULTS, ...Object.fromEntries(Object.entries(values).filter(([k, x]) => k in UPLINK_DEFAULTS && x != null)) };
  // the downlink edge is where the signal level target is met: without one there is nothing to balance against
  if (!Number.isFinite(Number(values.rsrpDbm)) || values.rsrpDbm === "" || values.rsrpDbm == null)
    return { verified: false, rows: [], problems: ["Uplink not checked: no signal level target."], assumptions: v };
  const byId = new Map(plan.sources.map((x) => [x.id, x]));
  const budget = eirpRows(plan, { carriers });
  const rows = [];
  for (const c of carriers) {
    const flow = dasPowers(plan, c);
    const scsHz = (Number(c.scsKHz) || 15) * 1000;
    const sens = -174 + 10 * Math.log10(12 * scsHz) + v.btsNoiseFigureDb + v.ulSinrDb;
    for (const r of budget.rows.filter((x) => x.carrierId === c.id && scope.has(byId.get(x.antennaId)?.floorId) && x.eirpDbm != null)) {
      const steps = flow.antennas?.[r.antennaId]?.chain || flow.antennas?.[r.antennaId]?.steps || [];
      const src = steps.find((x) => x.kind === "source")?.powerAfterDbm;
      const lossDb = Number.isFinite(src) ? src - r.portDbm : steps.reduce((n, x) => n + (Number(x.lossDb) || 0), 0);
      const gain = r.eirpDbm - r.portDbm;
      const dlEdge = r.eirpDbm - rsrpOffsetDb(c) + ueGain - body - values.rsrpDbm;
      const ulMax = v.uePowerDbm + ueGain - body + gain - lossDb - sens;
      rows.push({ antennaId: r.antennaId, name: r.name, band: carrierLabel(c), lossDb, marginDb: ulMax - dlEdge });
    }
  }
  const short = rows.filter((r) => r.marginDb < -TOL);
  const problems = short.map((r) => `${r.name} on ${r.band}: the uplink reaches ${one(-r.marginDb)} dB less far than the downlink (passive loss ${one(r.lossDb)} dB).`);
  return { verified: rows.length > 0 && !short.length, rows, problems, assumptions: v };
}
