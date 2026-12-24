// What is wrong with a floor's DAS network, and why, in plain lines with the
// fix for each. Read only: it uses the plan's own link budget (dasPowers) and
// never changes the plan. Used by Automatic DAS Design (AutoDasDesign.jsx)
// before and after a design, so the user sees the CAUSE, not only "dB short".
//
// Every rule is general (no project-specific value): the thresholds are
// engineering limits a DAS designer would apply to any network.
import { carrierLabel } from "./bands.js";
import { dasCatalogue, dasPowers, isThickCable } from "./das.js";
import { allowedDasPart } from "./optimizerParts.js";
import { eirpRows } from "./eirpOptimizer.js";
import { cableLossDb } from "./engine/passive.js";
import { cellularAntennas, cellularOf } from "./model.js";
import { bandsFromBts } from "./radioUnitCarrierLink.js";
import { needsShaft } from "./shaftRouting.js";
import { networkIssues } from "./physicalPorts.js";

const SERIES_SPLITTERS = 4; // this many splitters/couplers before one antenna is a daisy chain
const SPREAD_DB = 10; // EIRP spread on one floor that means an unbalanced network
const THIN_CABLE_DB = 3; // one cable run losing this much is worth a thicker cable
const SAVE_DB = 1; // ...when the thicker cable saves at least this much
const fmt = (v) => (Number.isFinite(v) ? v.toFixed(1) : "–");

// one path step in one shape, from either link budget engine: the port-aware one
// (chain: componentId, cableId = cable record) or the tree one (steps: id,
// cable id "from->to", cableId = cable type)
function stepsOf(result, cables) {
  if (result.chain) return result.chain;
  return (result.steps || []).map((s) => {
    if (s.kind !== "cable") return { ...s, componentId: s.componentId ?? s.id };
    const [from, to] = String(s.id || "").split("->");
    const cable = cables.find((c) => c.from === from && c.to === to);
    return { ...s, cableId: cable?.id ?? s.id, fromComponentId: from, toComponentId: to };
  });
}

const sentCarriers = (plan) => {
  const bts = bandsFromBts(plan);
  return cellularOf(plan).carriers.filter((c) => !bts.hasRadioUnits || bts.senders.has(c.id));
};

/**
 * Problems of the network serving one floor: { causes: [{ level, text, fix, ids }], antennas: [{ id, name, eirpDbm, band }] }.
 * level "error" | "warn" (the network fails), "info", or "improve" (it works; an
 * optional saving, with kind "unused-combiner" | "thin-cable"); fix "rebuild" (redesign the cabling, keep the antennas),
 * "shaft" (route the cable through a shaft) or null.
 */
export function diagnoseFloor(plan, floorId, { minEirpDbm = null } = {}) {
  const c = cellularOf(plan);
  const minEirp = minEirpDbm ?? c.settings?.eirpTarget?.min ?? 10;
  const byId = new Map(plan.sources.map((s) => [s.id, s]));
  const name = (id) => byId.get(id)?.name || "?";
  const here = cellularAntennas(plan, floorId);
  const hereIds = new Set(here.map((a) => a.id));
  const causes = [];
  const add = (level, text, fix = null, ids = [], locate = null, extra = null) => {
    if (!causes.some((x) => x.text === text)) causes.push({ level, text, fix, ids, ...(locate && { locate }), ...extra });
  };
  const catalogue = dasCatalogue(plan);
  // the thick feeder the project may use (the approved list, when there is one)
  // ...with loss data for every band sent, so a change never breaks another band's budget
  const sentFreqs = sentCarriers(plan).map((x) => Number(x.freqMHz));
  const hasData = (x) => sentFreqs.every((f) => {
    try {
      return Number.isFinite(cableLossDb(x, 1, f));
    } catch {
      return false;
    }
  });
  const thicks = Object.values(catalogue.cables).filter((x) => isThickCable(x) && !x.fixedLengthM && allowedDasPart(c.optimizationParts, "cables", x.id) && hasData(x));
  // the thick feeder with loss data at this band that saves the most
  const thickFor = (lengthM, freqMHz) => thicks.map((x) => {
    try {
      return { x, db: cableLossDb(x, lengthM, freqMHz) };
    } catch {
      return null;
    }
  }).filter((t) => t && Number.isFinite(t.db)).sort((a, b) => a.db - b.db)[0] || null;

  const fed = new Set(c.cables.map((x) => x.to));
  const loose = here.filter((a) => !fed.has(a.id));
  if (loose.length) add("warn", `${loose.length} antenna${loose.length === 1 ? " has" : "s have"} no cable (${loose.map((a) => a.name).join(", ")}): they get no signal.`, "rebuild", loose.map((a) => a.id));

  // the weakest band decides
  const worst = new Map(); // antennaId -> { eirpDbm, band, chain }
  for (const carrier of sentCarriers(plan)) {
    const budget = dasPowers(plan, carrier);
    const eirp = new Map(eirpRows(plan, { carriers: [carrier], floorIds: [floorId] }).rows.map((r) => [r.antennaId, r.eirpDbm]));
    for (const e of budget.errors || []) add("error", `${carrierLabel(carrier)}: ${e}`);
    for (const a of here) {
      const r = budget.antennas?.[a.id];
      if (!r || !Number.isFinite(r.powerDbm)) continue;
      const e = eirp.get(a.id) ?? r.powerDbm;
      const cur = worst.get(a.id);
      if (!cur || e < cur.eirpDbm) worst.set(a.id, { eirpDbm: e, powerDbm: r.powerDbm, band: carrierLabel(carrier), freqMHz: Number(carrier.freqMHz), chain: stepsOf(r, c.cables) });
    }
  }
  const antennas = [...worst.entries()].map(([id, w]) => ({ id, name: name(id), ...w })).sort((a, b) => a.eirpDbm - b.eirpDbm);

  // antennas too weak: the effect
  const weak = antennas.filter((a) => a.eirpDbm < minEirp - 0.05);
  const negative = antennas.filter((a) => a.eirpDbm < 0);
  if (negative.length)
    add("error", `${negative.length} antenna${negative.length === 1 ? " has" : "s have"} an EIRP below 0 dBm (${negative.map((a) => `${a.name} ${fmt(a.eirpDbm)}`).join(", ")}): almost no signal leaves them.`, "rebuild", negative.map((a) => a.id));
  else if (weak.length)
    add("warn", `${weak.length} antenna${weak.length === 1 ? " is" : "s are"} below the ${minEirp} dBm minimum EIRP (${weak.map((a) => `${a.name} ${fmt(a.eirpDbm)}`).join(", ")}).`, "rebuild", weak.map((a) => a.id));
  if (antennas.length >= 2) {
    const spread = antennas.at(-1).eirpDbm - antennas[0].eirpDbm;
    // a spread only matters when it starves an antenna
    if (spread > SPREAD_DB && weak.length)
      add("warn", `Unbalanced: ${antennas.at(-1).name} has ${fmt(antennas.at(-1).eirpDbm)} dBm EIRP but ${antennas[0].name} only ${fmt(antennas[0].eirpDbm)} dBm (${fmt(spread)} dB apart). The first antennas on the chain take most of the power.`, "rebuild");
  }

  // the causes along each path
  const seenCable = new Set();
  const chained = [];
  for (const a of antennas) {
    const steps = a.chain;
    const passives = steps.filter((s) => s.kind === "splitter" || s.kind === "coupler");
    // a chain is only a fault when it starves the antenna (sized couplers in a row are a good design)
    if (passives.length >= SERIES_SPLITTERS && a.eirpDbm < minEirp - 0.05)
      chained.push({ a, passives, db: passives.reduce((t, s) => t + (Number(s.lossDb) || 0), 0) });
    for (const s of steps) {
      if (s.kind === "combiner") {
        const used = c.cables.filter((x) => x.to === s.componentId).length;
        const part = byId.get(s.componentId);
        // not a fault: the network may meet everything with it; an optional saving
        if (used <= 1 && Number(s.lossDb) >= 1 && part?.role !== "attenuator" && !part?.keepSingleInput)
          add("improve", `${name(s.componentId)} is a combiner with only one input used: it costs ${fmt(s.lossDb)} dB for nothing. Remove it and connect the cable straight through, or connect the second source.`, null, [s.componentId], null,
            { kind: "unused-combiner", componentId: s.componentId, savedDb: Number(s.lossDb) });
      }
      if (s.kind === "cable" && !seenCable.has(s.cableId) && Number(s.lossDb) >= THIN_CABLE_DB) {
        seenCable.add(s.cableId);
        const cable = c.cables.find((x) => x.id === s.cableId);
        const best = cable && !isThickCable(catalogue.cables[cable.cableId]) ? thickFor(s.lengthM, a.freqMHz) : null;
        if (best && cable.cableId !== best.x.id && !cable.keepType && !cable.continuousFeederId && !catalogue.cables[cable.cableId]?.fixedLengthM) {
          const thick = best.x;
          const saved = s.lossDb - best.db;
          if (saved >= SAVE_DB)
            add("improve", `Cable ${name(s.fromComponentId)} → ${name(s.toComponentId)} (${fmt(s.lengthM)} m ${catalogue.cables[cable.cableId]?.name || cable.cableId}) loses ${fmt(s.lossDb)} dB; ${thick.name || "7/8\""} would save ${fmt(saved)} dB.`, null, [cable.id], null,
              { kind: "thin-cable", cableId: cable.id, toCableId: thick.id, savedDb: saved });
        }
      }
    }
  }

  if (chained.length) {
    const [first, ...rest] = chained.sort((x, y) => y.passives.length - x.passives.length);
    add("error", `Daisy chain: ${first.a.name} is after ${first.passives.length} splitters/couplers in a row (${first.passives.map((s) => name(s.componentId)).join(" → ")}), losing ${fmt(first.db)} dB in them` +
      `${rest.length ? `; ${rest.map((x) => `${x.a.name} after ${x.passives.length}`).join(", ")}` : ""}. Each splitter halves the power again. A splitter tree, or couplers sized to each tap, gives every antenna its share.`,
      "rebuild", chained.map((x) => x.a.id));
  }

  // cables of this floor that change floor without a shaft
  for (const x of c.cables) {
    const a = byId.get(x.from), b = byId.get(x.to);
    if (!a || !b || (a.floorId !== floorId && b.floorId !== floorId)) continue;
    if (needsShaft(plan, x))
      add("warn", `Cable ${a.name} → ${b.name} changes floor without a shaft: its length is a guess. Select the cable and press "Route through shaft".`, "shaft", [x.id]);
  }
  const cableById = new Map(c.cables.map((cable) => [cable.id, cable]));
  for (const issue of networkIssues(plan)) {
    if (!/^(shaft-|feeder-|cable-length)/.test(issue.code || "")) continue;
    const cable = cableById.get(issue.cableId);
    if (cable ? [cable.from, cable.to].some((id) => byId.get(id)?.floorId === floorId)
      : byId.get(issue.componentId)?.floorId === floorId)
      add(issue.level === "warning" ? "warn" : issue.level, issue.text, null, [],
        cable ? { type: "dascable", id: cable.id } : { type: "source", id: issue.componentId });
  }
  for (const a of here) if (!worst.has(a.id) && fed.has(a.id) && hereIds.has(a.id))
    add("warn", `${a.name} has a cable but no signal reaches it: check that its chain goes back to the BTS.`, null, [a.id]);

  const order = { error: 0, warn: 1, info: 2, improve: 3 };
  return { causes: causes.sort((x, y) => order[x.level] - order[y.level]), antennas };
}

/** Why a chosen output is weak, in one line: the parts its signal passed. */
export function feedWeakness(plan, componentId) {
  const byId = new Map(plan.sources.map((s) => [s.id, s]));
  const c = cellularOf(plan);
  const path = [];
  let id = componentId;
  for (let i = 0; i < 100 && id; i++) {
    const s = byId.get(id);
    if (!s || s.dasType === "source") break;
    if (s.dasType === "splitter" || s.dasType === "coupler") path.push(s.name);
    id = c.cables.find((x) => x.to === id)?.from;
  }
  return path.length ? `it is after ${path.length} splitter${path.length === 1 ? "" : "s"}/coupler${path.length === 1 ? "" : "s"} (${path.reverse().join(" → ")})` : "";
}
