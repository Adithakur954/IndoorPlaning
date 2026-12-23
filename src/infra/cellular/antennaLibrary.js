// The user's antenna library across projects: an antenna model with its
// uploaded pattern files is saved once in the app-wide equipment library
// (server table equipment_catalogue, category "antennas") and is then available
// in every project. Each project keeps its own copy of what it uses, so a
// later library change never alters a finished project's prediction silently:
// files are only ADDED to a project (never removed), and a file the project
// does not use yet never displaces the one it uses.
import { antennaModels, cellularOf } from "./model.js";

// (as patternUpload.js withAntennaEntry, without loading the pattern reader)
function withAntennaEntry(plan, id, entry) {
  const cur = plan.cellular || {};
  const catalogue = cur.catalogue || {};
  const { patternChoice: _c, ...clean } = entry; // eslint-disable-line no-unused-vars
  return { ...plan, cellular: { ...cur, catalogue: { ...catalogue, antennas: { ...(catalogue.antennas || {}), [id]: clean } } } };
}

const sameFreq = (a, b) => Math.abs(Number(a.freqMHz) - Number(b.freqMHz)) <= 0.5;

/** The library id of an antenna model (the server accepts letters, digits, . _ -). */
export const libraryIdOf = (model) =>
  String(model.libraryId || model.id || "antenna").replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 100) || "antenna";

/** The library record of a project's antenna model: its datasheet and pattern files. */
export function librarySpecOf(model) {
  const { patternChoice: _c, libraryRevision: _r, ...entry } = model; // eslint-disable-line no-unused-vars
  return { ...entry, id: libraryIdOf(model), modelId: model.id, name: model.name || model.model || model.id };
}

/**
 * The plan with every antenna of the library available: models the project
 * does not have are added; pattern files the project's model lacks are added
 * (unused when the project already uses a file at that frequency).
 * items: GET /api/equipment. Returns { plan, added: [text] }.
 */
export function withLibraryAntennas(plan, items) {
  let next = plan;
  const added = [];
  for (const item of items || []) {
    if (item?.category !== "antennas" || !item.spec) continue;
    const { id: _libId, modelId, ...spec } = item.spec; // eslint-disable-line no-unused-vars
    const id = modelId || item.id;
    const models = antennaModels(next);
    const own = models[id];
    if (!own) {
      next = withAntennaEntry(next, id, { ...spec, id, libraryId: item.id, libraryRevision: item.revision });
      added.push(`${spec.name || id} (from your library)`);
      continue;
    }
    const have = new Set((own.patternFiles || []).map((p) => p.file));
    const extra = (spec.patternFiles || []).filter((p) => !have.has(p.file));
    if (!extra.length) continue;
    const used = (own.patternFiles || []).filter((p) => !p.inactive);
    const files = [...(own.patternFiles || []), ...extra.map((p) => (used.some((u) => sameFreq(u, p)) ? { ...p, inactive: true } : p))];
    // a built-in model is stored in the project catalogue once it has files
    const { patternChoice: _c, ...entry } = cellularOf(next).catalogue.antennas[id] || own; // eslint-disable-line no-unused-vars
    next = withAntennaEntry(next, id, { ...entry, patternFiles: files.sort((a, b) => a.freqMHz - b.freqMHz), libraryId: item.id });
    added.push(`${extra.length} pattern file${extra.length === 1 ? "" : "s"} for ${own.name || id} (${extra.map((p) => p.file).join(", ")})`);
  }
  return { plan: next, added };
}

/**
 * Save a project's antenna model (with its pattern files) to the library.
 * api: services/api.js. Files already in the library that this project does
 * not have stay there; only the files named in `removed` leave the library.
 */
export async function saveAntennaToLibrary(api, model, { removed = [] } = {}) {
  const spec = librarySpecOf(model);
  let current = null;
  try {
    current = await api(`/equipment/${encodeURIComponent(spec.id)}`);
  } catch (e) {
    if (e.status !== 404) throw e;
  }
  const mine = new Set((spec.patternFiles || []).map((p) => p.file));
  const used = (spec.patternFiles || []).filter((p) => !p.inactive);
  const others = (current?.spec?.patternFiles || [])
    .filter((p) => !mine.has(p.file) && !removed.includes(p.file))
    .map((p) => (used.some((u) => sameFreq(u, p)) ? { ...p, inactive: true } : p));
  const files = [...(spec.patternFiles || []), ...others].sort((a, b) => a.freqMHz - b.freqMHz);
  const { patternFiles: _f, ...rest } = spec; // eslint-disable-line no-unused-vars
  return api(`/equipment/${encodeURIComponent(spec.id)}`, {
    method: "PUT",
    body: JSON.stringify({ category: "antennas", spec: { ...rest, ...(files.length ? { patternFiles: files } : {}) }, expectedRevision: current?.revision || 0 }),
  });
}
