// Floor names read from drawing file names ("Tower_B2_rev3.pdf", "GF.png",
// "Floor_01.jpg", "First Floor.pdf", "Level 3.png", "Roof.pdf"). The result is
// only a suggestion: every name, level and the order stay editable, and the
// order the files were chosen in is never taken as their height order.
//
// level: storeys above ground (GF 0, F1 1, B1 -1; LGF -0.5, UGF / mezzanine +0.5;
// terrace / roof above the highest numbered floor, set by orderFloors).

const ORDINALS = [
  "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth",
  "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth",
  "eighteenth", "nineteenth", "twentieth",
];

const stem = (fileName) =>
  String(fileName || "")
    .replace(/\.[a-z0-9]{2,5}$/i, "")
    .trim();

// separators become spaces; "B-1" -> "b 1", "Floor_01" -> "floor 01"
const words = (text) => ` ${text.toLowerCase().replace(/[_\-.,()[\]{}+]+/g, " ").replace(/\s+/g, " ").trim()} `;

const result = (name, level, kind, confidence = "high") => ({ name, level, kind, confidence });

/**
 * { name, level, kind, confidence } from a file name, or a name without a level
 * (kind "unknown", confidence "none") when nothing floor-like is in it.
 * kind: basement | lower-ground | ground | upper-ground | mezzanine | floor | podium | terrace | roof | unknown.
 */
export function parseFloorName(fileName) {
  const raw = stem(fileName);
  const lower = raw.toLowerCase();
  const t = words(raw);
  let m;
  // "Level -1", "L-2", "Floor -1": below ground
  if ((m = /\b(?:level|lvl|floor|flr|l)\s*-\s*0*(\d{1,2})\b/.exec(lower)) && +m[1] > 0)
    return result(`B${+m[1]}`, -m[1], "basement");
  if ((m = / (?:basement|cellar|bsmt) ?0*(\d{1,2}) /.exec(t))) return result(`B${+m[1]}`, -m[1], "basement");
  if ((m = / (?:lower|upper) (?:basement) /.exec(t))) return result(m[0].includes("lower") ? "B2" : "B1", m[0].includes("lower") ? -2 : -1, "basement", "medium");
  if (/ (?:basement|cellar|bsmt) /.test(t)) return result("B1", -1, "basement", "medium");
  if ((m = / b ?0*(\d{1,2}) /.exec(t)) && +m[1] > 0) return result(`B${+m[1]}`, -m[1], "basement");
  if (/ (?:lgf|lg|lower ground(?: floor)?) /.test(t)) return result("LGF", -0.5, "lower-ground");
  if (/ (?:ugf|ug|upper ground(?: floor)?) /.test(t)) return result("UGF", 0.5, "upper-ground");
  if ((m = / (?:mz|mezz|mezzanine) ?0*(\d{0,2}) /.exec(t))) {
    const n = +m[1] || 0;
    return result(n ? `MZ${n}` : "MZ", n ? n + 0.5 : 0.5, "mezzanine");
  }
  if (/ (?:roof ?top|rooftop|roof) /.test(t)) return result("Roof", null, "roof");
  if (/ (?:terrace) /.test(t)) return result("Terrace", null, "terrace");
  if ((m = / (?:podium|pod) ?0*(\d{0,2}) /.exec(t))) return result(m[1] ? `Podium ${+m[1]}` : "Podium", null, "podium", "low");
  if (/ (?:gf|g|grd|ground(?: floor)?|level 0+|lvl 0+|l ?0+|floor 0+|f ?0+|0f|00) /.test(t)) return result("GF", 0, "ground");
  if ((m = / (\d{1,3}) ?(?:st|nd|rd|th) (?:floor|flr|fl|level)? ?/.exec(t)) && +m[1] > 0) return result(`F${+m[1]}`, +m[1], "floor");
  for (let i = 0; i < ORDINALS.length; i += 1)
    if (new RegExp(` ${ORDINALS[i]} (?:floor|level|storey|story) `).test(t)) return result(`F${i + 1}`, i + 1, "floor");
  if ((m = / (?:floor|flr|fl|level|lvl|storey|story|f|l) ?0*(\d{1,3}) /.exec(t)) && +m[1] > 0)
    return result(`F${+m[1]}`, +m[1], "floor");
  if ((m = / 0*(\d{1,3}) ?(?:f|fl|flr|floor) /.exec(t)) && +m[1] > 0) return result(`F${+m[1]}`, +m[1], "floor");
  return result(raw || "Floor", null, "unknown", "none");
}

/** Natural order of names: "F2" before "F10", case and accents ignored. */
export const naturalCompare = (a, b) =>
  String(a ?? "").localeCompare(String(b ?? ""), undefined, { numeric: true, sensitivity: "base" });

/**
 * Drawings bottom to top by their read level, ties and unknown levels in natural
 * order of the file name and page. Terrace and roof go above the highest floor
 * (their level is set here). Returns new objects; the input is not changed.
 */
export function orderFloors(rows) {
  const known = rows.filter((r) => Number.isFinite(r.level));
  const top = known.length ? Math.max(...known.map((r) => r.level)) : 0;
  const withLevel = rows.map((r) => {
    if (r.kind === "terrace" && !Number.isFinite(r.level)) return { ...r, level: Math.floor(top) + 1 };
    if (r.kind === "roof" && !Number.isFinite(r.level))
      return { ...r, level: Math.floor(top) + (rows.some((x) => x.kind === "terrace") ? 2 : 1) };
    return r;
  });
  const key = (r) => [r.fileName, String(r.page ?? 0).padStart(4, "0")].join(" ");
  return withLevel.toSorted((a, b) => {
    const la = Number.isFinite(a.level), lb = Number.isFinite(b.level);
    if (la && lb && a.level !== b.level) return a.level - b.level;
    if (la !== lb) return la ? -1 : 1;
    return naturalCompare(key(a), key(b));
  });
}

/** A name not already used (by the plan's floors or the other drawings): "F3", "F3 (2)". */
export function uniqueName(name, taken) {
  const used = new Set([...taken].map((n) => String(n).trim().toLowerCase()));
  const base = String(name || "Floor").trim() || "Floor";
  if (!used.has(base.toLowerCase())) return base;
  for (let i = 2; ; i += 1) if (!used.has(`${base} (${i})`.toLowerCase())) return `${base} (${i})`;
}

/**
 * A run of identical floors named in the file ("Typical Floor 3-10", "L5 to L9",
 * "Floors 3–10"): { from, to } storeys, or null. Only a suggestion for the
 * typical-floor option.
 */
export function typicalRange(fileName) {
  const t = stem(fileName).toLowerCase();
  const m = /(?:typical|typ\b|floors?|levels?|\bl|\bf)\s*0*(\d{1,3})\s*(?:-|–|to|_)\s*(?:l|f|floor|level)?\s*0*(\d{1,3})\b/.exec(t);
  if (!m) return null;
  const from = +m[1], to = +m[2];
  return to > from && to - from <= 200 ? { from, to } : null;
}
