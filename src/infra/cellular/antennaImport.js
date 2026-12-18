// Antenna models from another project: the datasheet (bands, gain, ports) and
// the uploaded measured pattern files travel together, with the other project's
// choice of pattern (uploaded or datasheet) for the prediction. And moving the
// antennas of one model to another in one step (all floors or one floor), refused
// when the new model would leave an antenna without a valid RF feed.
import { cellularOf } from "./model.js";
import { dasPowers } from "./das.js";

/** The antenna models a project brings: [{ id, name, model, vendor, type, patterns, choice, inUse, entry }]. */
export function projectAntennaModels(otherPlan) {
  const c = cellularOf(otherPlan);
  const choice = c.settings?.patternChoice || {};
  const antennas = (otherPlan?.sources || []).filter((s) => s.kind === "cellular");
  return Object.entries(c.catalogue?.antennas || {}).map(([id, entry]) => ({
    id,
    name: entry.name || id,
    model: entry.model || "",
    vendor: entry.vendor || entry.manufacturer || "",
    type: entry.type || "",
    patterns: entry.patternFiles?.length || 0,
    choice: choice[id] || null,
    inUse: antennas.filter((a) => a.antennaModelId === id).length,
    entry,
  }));
}

/**
 * The plan with the chosen models of the other project copied into its catalogue.
 * A model already in this project under the same id is replaced by the copy.
 * Returns { plan, added: [names], replaced: [names] }.
 */
export function importAntennaModels(plan, otherPlan, ids, { projectName = "" } = {}) {
  const wanted = new Set(ids);
  const picked = projectAntennaModels(otherPlan).filter((m) => wanted.has(m.id));
  const cur = cellularOf(plan);
  const have = cur.catalogue?.antennas || {};
  const added = [], replaced = [];
  const antennas = { ...have };
  const patternChoice = { ...(cur.settings?.patternChoice || {}) };
  const at = new Date().toISOString();
  for (const m of picked) {
    (have[m.id] ? replaced : added).push(m.name);
    antennas[m.id] = {
      ...structuredClone(m.entry),
      imported: true,
      importedFrom: { project: projectName || null, at },
    };
    if (m.patterns && m.choice) patternChoice[m.id] = m.choice;
    else delete patternChoice[m.id];
  }
  return {
    plan: {
      ...plan,
      cellular: {
        ...(plan.cellular || {}),
        catalogue: { ...(cur.catalogue || {}), antennas },
        settings: { ...(cur.settings || {}), patternChoice },
      },
    },
    added,
    replaced,
  };
}

// the first problem the RF calculation reports for any band, or null
const feedProblem = (plan) => {
  for (const carrier of cellularOf(plan).carriers) {
    const errors = dasPowers(plan, carrier).errors || [];
    if (errors.length) return errors[0];
  }
  return null;
};

/**
 * The antennas of model `fromModelId` (null: every antenna) on `floorId` (null:
 * every floor) moved to model `toModelId`. Returns { plan, count } or
 * { error } when the new model breaks a feed that worked before.
 */
export function reassignAntennas(plan, { fromModelId = null, toModelId, floorId = null }) {
  if (!toModelId) return { error: "Choose the model the antennas should use." };
  const hit = (s) => s.kind === "cellular" && s.antennaModelId !== toModelId
    && (!fromModelId || s.antennaModelId === fromModelId) && (!floorId || s.floorId === floorId);
  const count = (plan.sources || []).filter(hit).length;
  if (!count) return { plan, count: 0 };
  const next = { ...plan, sources: plan.sources.map((s) => (hit(s) ? { ...s, antennaModelId: toModelId } : s)) };
  const before = feedProblem(plan);
  const after = feedProblem(next);
  if (after && after !== before) return { error: `Not changed: ${after}` };
  return { plan: next, count };
}
