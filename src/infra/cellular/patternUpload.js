// Measured antenna patterns the user uploads for an antenna model of the
// project: one .msi file (Planet format, as antenna vendors and iBwave publish
// it) or a .zip holding one per frequency. The files are read, checked and
// resampled by the RF engine in Rust (rfcore/src/pattern.rs); this module only
// unpacks the upload, stores the result on the project's catalogue entry and
// keeps the user's choice of pattern for the prediction.
//
// A stored pattern file (catalogue entry `patternFiles[]`):
//   { file, name, freqMHz, fromMHz?, toMHz?, make?, polarization?, comment?, gainDbi,
//     horizontal: [[deg, dB]], vertical: [[deg, dB]],
//     cuts: { gainDbi, h[360], v[181], maxAttDb, source }, summary, uploadedAt }
// The choice per antenna model (cellular.settings.patternChoice[modelId]):
//   "uploaded"  the uploaded file made for the band (its fromMHz-toMHz), else the
//               one closest in frequency (±15 %), else the datasheet
//   "default"   the datasheet values only, even when files are uploaded
// A model with files and no choice yet is asked about when Run is pressed; the
// pattern each run used is saved with the run (runPatterns).
import JSZip from "jszip";
import { rfPatternParseRust, rfReady } from "./rfEngine.js";
import { bandEntry, patternFileFor, patternFor } from "./antennaPattern.js";
import { antennaModels, cellularAntennas, cellularOf } from "./model.js";

export const PATTERN_FILE_TYPES = ".msi,.pln,.txt,.zip";
const PATTERN_NAME = /\.(msi|pln|txt)$/i;
const MAX_FILES = 64;

/** The pattern files of an upload: the file itself, or every .msi/.pln/.txt in a .zip. */
export async function readPatternUpload(file) {
  if (!/\.zip$/i.test(file.name)) return [{ name: file.name, text: await file.text() }];
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const entries = Object.values(zip.files).filter((e) => !e.dir && PATTERN_NAME.test(e.name) && !/(^|\/)__MACOSX\//.test(e.name));
  if (!entries.length) throw new Error(`${file.name} holds no .msi pattern file.`);
  if (entries.length > MAX_FILES) throw new Error(`${file.name} holds ${entries.length} pattern files; at most ${MAX_FILES} can be uploaded at once.`);
  return Promise.all(entries.map(async (e) => ({ name: e.name.split("/").pop(), text: await e.async("string") })));
}

/** { patterns, rejected: [{ file, error }] } from the Rust engine. */
export async function parsePatternFiles(files) {
  await rfReady;
  return rfPatternParseRust(files);
}

const sameFreq = (a, b) => Math.abs(a.freqMHz - b.freqMHz) <= 0.5;

/**
 * The antenna entry with the parsed patterns stored. A file is never dropped by
 * an upload: a new file at the frequency (±0.5 MHz) of one already there
 * becomes the one used and the older one is kept, not used (inactive), until
 * the user removes it. Only the same file name uploaded again replaces itself.
 * Returns { entry, replaced, keptOlder }.
 */
export function withPatterns(entry, patterns, uploadedAt = new Date().toISOString()) {
  let kept = [...(entry.patternFiles || [])];
  const replaced = [];
  const keptOlder = [];
  for (const { warnings: _w, ...p } of patterns) { // eslint-disable-line no-unused-vars
    replaced.push(...kept.filter((q) => q.file === p.file).map((q) => q.file));
    kept = kept.filter((q) => q.file !== p.file).map((q) => {
      if (!sameFreq(q, p) || q.inactive) return q;
      keptOlder.push(q.file);
      return { ...q, inactive: true };
    });
    kept.push({ ...p, uploadedAt });
  }
  return { entry: { ...entry, patternFiles: kept.sort((a, b) => a.freqMHz - b.freqMHz) }, replaced, keptOlder };
}

/** The entry with `file` used at its frequency and the other files there kept, not used. */
export function withActivePattern(entry, file) {
  const chosen = (entry.patternFiles || []).find((p) => p.file === file);
  if (!chosen) return entry;
  return {
    ...entry,
    patternFiles: entry.patternFiles.map((p) => {
      if (p.file === file) { const { inactive: _i, ...rest } = p; return rest; } // eslint-disable-line no-unused-vars
      return sameFreq(p, chosen) ? { ...p, inactive: true } : p;
    }),
  };
}

/** The entry without `file`; when it was the one used, the newest other file at that frequency takes over. */
export const withoutPattern = (entry, file) => {
  const gone = (entry.patternFiles || []).find((p) => p.file === file);
  let patternFiles = (entry.patternFiles || []).filter((p) => p.file !== file);
  if (gone && !gone.inactive) {
    const next = patternFiles.filter((p) => sameFreq(p, gone)).sort((a, b) => String(b.uploadedAt || "").localeCompare(String(a.uploadedAt || "")))[0];
    if (next) patternFiles = withActivePattern({ patternFiles }, next.file).patternFiles;
  }
  const { patternFiles: _old, ...rest } = entry; // eslint-disable-line no-unused-vars
  return patternFiles.length ? { ...rest, patternFiles } : rest;
};

export const patternChoiceOf = (plan, modelId) => {
  const v = cellularOf(plan).settings?.patternChoice?.[modelId];
  return v === "uploaded" || v === "default" ? v : null;
};

/** Antenna models placed in the project that have uploaded pattern files, with the choice. */
export function patternChoiceRows(plan) {
  const models = antennaModels(plan);
  const used = [...new Set(cellularAntennas(plan).map((a) => a.antennaModelId))];
  return used
    .map((id) => models[id])
    .filter((m) => m?.patternFiles?.length)
    .map((m) => ({
      id: m.id,
      name: m.name || m.id,
      files: m.patternFiles.map((p) => ({ file: p.file, freqMHz: p.freqMHz, fromMHz: p.fromMHz, toMHz: p.toMHz })),
      antennas: cellularAntennas(plan).filter((a) => a.antennaModelId === m.id).length,
      choice: patternChoiceOf(plan, m.id),
    }));
}

/** Models still waiting for the user to choose Uploaded or Default. */
export const pendingPatternChoices = (plan) => patternChoiceRows(plan).filter((r) => !r.choice);

/** The plan with the choices set ({ modelId: "uploaded" | "default" }). */
export function withPatternChoices(plan, choices) {
  const cur = plan.cellular || {};
  const settings = cur.settings || {};
  return { ...plan, cellular: { ...cur, settings: { ...settings, patternChoice: { ...(settings.patternChoice || {}), ...choices } } } };
}

/**
 * What the prediction uses for a model at each frequency, as the run will see
 * it (the choice applied): { freqMHz, source: "uploaded" | "datasheet" | "none", file? }.
 */
export function patternUse(model, freqs) {
  return freqs.map((freqMHz) => {
    const file = patternFileFor(model, freqMHz);
    if (file) return { freqMHz, source: "uploaded", file: file.file, fileMHz: file.freqMHz,
      ...(file.fromMHz && file.toMHz && { fileBand: `${file.fromMHz}-${file.toMHz} MHz` }) };
    return { freqMHz, source: bandEntry(model, freqMHz) ? "datasheet" : "none" };
  });
}

// zenith angle of the worker's vertical cut for a vertical angle of the file's
// convention (0 = horizon in front, 90 = down, 180 = horizon behind, 270 = up)
const zenithOf = (e) => (e <= 90 ? 90 + e : e < 270 ? 270 - e : e - 270);

/**
 * The two cuts to draw, in the file's convention, one value per degree:
 * horizontal clockwise from boresight, vertical from the horizon in front
 * downward. Uploaded files are drawn from their own points; a datasheet
 * pattern from the values the prediction uses.
 */
export function displayCuts(model, freqMHz) {
  const file = patternFileFor(model, freqMHz);
  if (file && !file.cuts) return null;
  let p;
  try {
    p = file ? file.cuts : patternFor(model, freqMHz);
  } catch {
    return null;
  }
  const sample = (points) => {
    const pts = [...points].map(([a, v]) => [((a % 360) + 360) % 360, v]).sort((x, y) => x[0] - y[0]);
    return Array.from({ length: 360 }, (_, x) => {
      for (let i = 0; i + 1 < pts.length; i++)
        if (x >= pts[i][0] && x <= pts[i + 1][0])
          return pts[i + 1][0] === pts[i][0] ? pts[i][1] : pts[i][1] + ((pts[i + 1][1] - pts[i][1]) * (x - pts[i][0])) / (pts[i + 1][0] - pts[i][0]);
      const last = pts[pts.length - 1], first = [pts[0][0] + 360, pts[0][1]];
      const t = x < pts[0][0] ? x + 360 : x;
      return last[1] + ((first[1] - last[1]) * (t - last[0])) / (first[0] - last[0]);
    });
  };
  if (file)
    return { gainDbi: file.gainDbi, horizontal: sample(file.horizontal), vertical: sample(file.vertical), source: "uploaded", label: p.source, summary: file.summary };
  return {
    gainDbi: p.gainDbi,
    horizontal: Array.from({ length: 360 }, (_, a) => p.h[(360 - a) % 360]),
    vertical: Array.from({ length: 360 }, (_, e) => p.v[zenithOf(e)]),
    source: "datasheet",
    label: p.source,
  };
}

/** The pattern of each antenna model a run used, saved with the run. */
export function runPatterns(plan, profilePatterns) {
  const used = new Set(cellularAntennas(plan).map((a) => a.antennaModelId));
  return Object.entries(profilePatterns || {})
    .filter(([id]) => used.has(id))
    .map(([id, p]) => ({
      modelId: id,
      model: p.model || id,
      source: String(p.source || "").startsWith("pattern file") ? "uploaded" : "datasheet",
      text: p.source || "",
    }));
}

/**
 * One upload (an .msi or a .zip of them) for an antenna model: read by the RF
 * engine and stored on the model. Returns { entry, message } or throws with
 * the reason no pattern could be read.
 */
export async function uploadPatternFile(model, file) {
  const { patterns, rejected } = await parsePatternFiles(await readPatternUpload(file));
  const notes = [
    ...rejected.map((r) => `${r.file} not used: ${r.error.replace(`${r.file}: `, "")}`),
    ...patterns.flatMap((p) => p.warnings || []),
  ];
  if (!patterns.length) throw new Error(`No pattern was read from ${file.name}. ${notes.join(" ")}`.trim());
  const { patternChoice: _c, ...clean } = model; // eslint-disable-line no-unused-vars
  const { entry, replaced, keptOlder } = withPatterns(clean, patterns);
  const bands = patterns.map((p) => (p.fromMHz && p.toMHz ? `${p.fromMHz}-${p.toMHz}` : `${p.freqMHz}`) + " MHz").join(", ");
  return {
    entry,
    message: `${patterns.length} pattern file${patterns.length === 1 ? "" : "s"} (${bands}) attached to ${entry.name || entry.id}` +
      `${replaced.length ? `, updating ${replaced.join(", ")}` : ""}.` +
      (keptOlder.length ? ` Older file${keptOlder.length === 1 ? "" : "s"} ${keptOlder.join(", ")} kept (not used; choose "Use this one" to switch back).` : "") +
      (notes.length ? ` ${notes.join(" ")}` : ""),
  };
}

/** The plan with an antenna model's entry stored in the project catalogue. */
export function withAntennaEntry(plan, id, entry) {
  const cur = plan.cellular || {};
  const catalogue = cur.catalogue || {};
  const { patternChoice: _c, ...clean } = entry; // eslint-disable-line no-unused-vars
  return { ...plan, cellular: { ...cur, catalogue: { ...catalogue, antennas: { ...(catalogue.antennas || {}), [id]: clean } } } };
}
