// Traceable record of an Automatic DAS Design result (one floor, several floors
// or a repair), as CSV: what was asked, every change in order, each antenna's
// EIRP before and after per band, and the checks with the assumptions they
// used. Nothing here calculates: it writes down what the result holds.

import { eirpRows } from "./eirpOptimizer.js";
import { dasCatalogue } from "./das.js";
import { cellularOf } from "./model.js";

// a stable text of a value (keys sorted) and its FNV-1a hash: the same network gives the same hash
const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object"
  ? `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}` : JSON.stringify(v ?? null));
const fnv = (text) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
};
/** The DAS network of a plan (equipment, antennas, cables, bands, BTS settings) as data. */
export function dasNetwork(plan) {
  const c = cellularOf(plan);
  return {
    sources: plan.sources.filter((s) => s.kind === "das" || s.kind === "cellular"),
    cables: c.cables, carriers: c.carriers, sectors: c.sectors || [], radioUnits: c.radioUnits ?? null, settings: c.settings || {},
  };
}
export const networkHash = (plan) => fnv(stable(dasNetwork(plan)));
export const catalogueHash = (plan) => fnv(stable(dasCatalogue(plan)));

const q = (v) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const n1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : "");
const ASKED = [
  ["coveragePct", "Coverage (%)"], ["rsrpDbm", "Signal level (dBm)"], ["roomMinPct", "Every room at least (%)"],
  ["minEirpDbm", "Minimum EIRP (dBm)"], ["maxEirpDbm", "Maximum EIRP (dBm)"], ["balanceDb", "EIRP balance window (dB)"],
  ["sinrDb", "SINR at least (dB)"], ["leakDbm", "Leakage outside at most (dBm)"],
  ["uePowerDbm", "Phone power (dBm)"], ["btsNoiseFigureDb", "BTS noise figure (dB)"], ["ulSinrDb", "Uplink SINR needed (dB)"],
];

/**
 * kind: "repair" | "design" | "building". result: the object the panel shows.
 * before: the plan the result was made from. Returns the CSV text.
 */
export function optimiserReportCsv(before, result, kind, { now = new Date() } = {}) {
  const lines = [];
  const row = (...cells) => lines.push(cells.map(q).join(","));
  const floorName = (id) => before.floors.find((f) => f.id === id)?.name || id;
  const floorIds = result.floorIds || [result.floorId].filter(Boolean);
  row("Automatic DAS design record");
  row("Kind", { repair: "Repair (simplest changes first)", design: "Design of one floor", building: "Design of several floors" }[kind] || kind);
  row("Floors", floorIds.map(floorName).join("; "));
  row("Made", now.toISOString());
  row("Engine", result.engine?.name ? `${result.engine.name} ${result.engine.version || ""}`.trim() : "rf-core");
  row("Catalogue", catalogueHash(before));
  row("Input network", networkHash(before));
  if (result.plan) row("Result network", networkHash(result.plan));
  row();
  row("Asked", "Value");
  for (const [k, label] of ASKED) if (result.values?.[k] != null && result.values[k] !== "") row(label, result.values[k]);
  row();

  // the changes, in the order they were made
  const changes = kind === "building" ? result.repair?.changes || [] : result.changes || [];
  if (kind === "building") {
    row("Floor", "Fed from", "New antennas", "Coverage estimate (%)", "Lowest EIRP (dBm)", "Requirements met");
    for (const f of result.floors || []) row(f.name, f.feed, f.antennas, n1(f.coveragePct), f.problem || n1(f.minEirpDbm), f.met ? "yes" : "no");
    if (result.backbone) row("Backbone", result.backbone);
    row();
  }
  if (kind === "design" && result.design) {
    row("New parts", result.design.parts.length, "New antennas", result.design.antennas.length, "Cable (m)", n1(result.design.cableM));
    for (const t of result.shafts || []) row("Shaft", t);
    row();
  }
  const levels = kind === "building" ? result.repair?.levels : result.levels;
  if (levels?.length) {
    row("Repair level", "Name", "Result", "Short antenna/bands", "Changes");
    for (const l of levels) row(l.level, l.name, l.status, l.unmet, l.changes);
    row();
  }
  if (changes.length) {
    row("#", "Change", "Kind", "Level");
    changes.forEach((c, i) => row(i + 1, c.text, c.kind, c.level ?? ""));
    row();
  }

  // each antenna and band, before and after
  const scope = new Set(floorIds);
  const was = eirpRows(before).rows.filter((r) => scope.has(r.floorId));
  const now2 = result.plan ? eirpRows(result.plan).rows.filter((r) => scope.has(r.floorId)) : [];
  const after = new Map(now2.map((r) => [r.key, r]));
  const keys = [...new Set([...was.map((r) => r.key), ...now2.map((r) => r.key)])];
  const byKey = new Map([...was, ...now2].map((r) => [r.key, r]));
  row("Antenna", "Floor", "Band", "EIRP before (dBm)", "EIRP after (dBm)", "Port power after (dBm)");
  for (const k of keys) {
    const r = byKey.get(k);
    row(r.name, floorName(r.floorId), r.band, n1(was.find((x) => x.key === k)?.eirpDbm), n1(after.get(k)?.eirpDbm), n1(after.get(k)?.portDbm));
  }
  row();

  // the checks
  const net = result.network;
  row("Check", "Result", "Details");
  if (net) row("Network (link budget, every band)", net.verified ? "verified" : "not verified", (net.problems || []).join(" | "));
  const up = result.uplink;
  if (up?.rows?.length)
    row("Uplink", up.verified ? "balanced" : "uplink is the limit",
      `phone ${up.assumptions.uePowerDbm} dBm, BTS noise figure ${up.assumptions.btsNoiseFigureDb} dB, SINR ${up.assumptions.ulSinrDb} dB; lowest margin ${n1(Math.min(...up.rows.map((r) => r.marginDb)))} dB`);
  row("RF (real prediction)", "not part of this record", "Run the prediction on the applied design: only that verifies coverage, rooms, SINR and leakage.");
  return lines.join("\n") + "\n";
}

/**
 * The full record to reproduce a result: the input network, the catalogue (and
 * its hash), the engine, what was asked, the assumptions, every change with its
 * exact edits, and the checks. Applying the changes' patches to the input gives
 * the result network (its hash is in result.hash).
 */
export function optimiserRecordJson(before, result, kind, { now = new Date(), assumptions = {} } = {}) {
  const changes = (kind === "building" ? result.repair?.changes : result.changes) || [];
  return {
    record: "automatic-das", version: 1, kind, made: now.toISOString(),
    engine: result.engine || null,
    floors: (result.floorIds || [result.floorId]).filter(Boolean),
    asked: result.values || {},
    assumptions: { ...assumptions, uplink: result.uplink?.assumptions || null },
    catalogue: { hash: catalogueHash(before), parts: dasCatalogue(before) },
    input: { hash: networkHash(before), network: dasNetwork(before) },
    levels: (kind === "building" ? result.repair?.levels : result.levels) || null,
    changes: changes.map((c) => ({ key: c.key, kind: c.kind, level: c.level ?? null, text: c.text, patches: c.patches || null })),
    result: result.plan ? { hash: networkHash(result.plan), status: result.status ?? null, unmet: result.unmet || [] } : null,
    checks: { network: result.network || null, uplink: result.uplink || null },
  };
}
