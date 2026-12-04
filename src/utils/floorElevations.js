// Floor levels of the drawings being imported, bottom to top.
//
// Structural spacing (finished floor to finished floor) and clear height
// (floor to ceiling, what rooms and walls are built to) are different numbers:
// a 3.6 m storey can have a 2.7 m clear height under a 0.9 m slab and services.
//
// Levels stack from the ground floor: each floor sits one spacing above the
// floor below it (the basement spacing below ground), times the difference of
// their read levels (GF 0 -> F3 3 is three spacings when F1 and F2 are not in
// the set; a mezzanine at 0.5 is half a spacing). A row may override its own
// elevation, its spacing to the floor above, and its clear height.

const finite = (v) => v !== null && v !== "" && v !== undefined && Number.isFinite(Number(v));
const round = (v) => Math.round(v * 1000) / 1000;

export const DEFAULT_LEVELS = {
  groundElevationM: 0,
  floorSpacingM: 3.2,
  basementSpacingM: 3.2,
  clearHeightM: 3,
};

/**
 * rows: bottom to top, each { level?, kind?, elevationM? (override), floorToFloorM? (to the floor above), clearHeightM? }.
 * Returns [{ elevationM, floorToFloorM (to the next row, null at the top), clearHeightM, source }]
 * in the same order; source is "override" | "level" | "order".
 */
export function stackElevations(rows, settings = {}) {
  const s = { ...DEFAULT_LEVELS, ...Object.fromEntries(Object.entries(settings).filter(([, v]) => finite(v)).map(([k, v]) => [k, Number(v)])) };
  const n = rows.length;
  if (!n) return [];
  const level = (r) => (finite(r.level) ? Number(r.level) : null);
  // the anchor: the ground floor, else the lowest floor at or above ground, else the top row
  let anchor = rows.findIndex((r) => r.kind === "ground" || level(r) === 0);
  if (anchor < 0) anchor = rows.findIndex((r) => level(r) !== null && level(r) >= 0);
  if (anchor < 0) anchor = rows.findIndex((r) => level(r) === null || level(r) > 0);
  if (anchor < 0) anchor = n - 1;
  const out = rows.map(() => ({}));
  const anchorLevel = level(rows[anchor]);
  out[anchor] = finite(rows[anchor].elevationM)
    ? { elevationM: Number(rows[anchor].elevationM), source: "override" }
    : {
        // a set without a ground floor: F3 alone is three spacings up, B2 alone two below
        elevationM: s.groundElevationM + (anchorLevel === null ? 0 : anchorLevel >= 0 ? anchorLevel * s.floorSpacingM : anchorLevel * s.basementSpacingM),
        source: anchorLevel === null ? "order" : "level",
      };
  // the step between row i and the row above it, i + 1
  // (rows under the anchor without a level count as below ground)
  const step = (i) => {
    if (finite(rows[i].floorToFloorM)) return { gap: Number(rows[i].floorToFloorM), source: "override" };
    const a = level(rows[i]), b = level(rows[i + 1]);
    const levels = a !== null && b !== null && b > a ? b - a : 1;
    const below = a !== null ? a < 0 : i < anchor || out[i].elevationM < s.groundElevationM;
    return { gap: levels * (below ? s.basementSpacingM : s.floorSpacingM), source: a !== null && b !== null ? "level" : "order" };
  };
  for (let i = anchor + 1; i < n; i += 1) {
    const { gap, source } = step(i - 1);
    out[i] = finite(rows[i].elevationM)
      ? { elevationM: Number(rows[i].elevationM), source: "override" }
      : { elevationM: out[i - 1].elevationM + gap, source };
  }
  for (let i = anchor - 1; i >= 0; i -= 1) {
    const { gap, source } = step(i);
    out[i] = finite(rows[i].elevationM)
      ? { elevationM: Number(rows[i].elevationM), source: "override" }
      : { elevationM: out[i + 1].elevationM - gap, source };
  }
  return out.map((o, i) => ({
    elevationM: round(o.elevationM),
    floorToFloorM: i + 1 < n ? round(out[i + 1].elevationM - o.elevationM) : finite(rows[i].floorToFloorM) ? Number(rows[i].floorToFloorM) : null,
    clearHeightM: finite(rows[i].clearHeightM) ? Number(rows[i].clearHeightM) : s.clearHeightM,
    source: o.source,
  }));
}

/**
 * Problems with the levels, as { level: "error" | "warning", key?, text }.
 * entries: [{ key, name, elevationM, floorToFloorM, clearHeightM, splitLevel?, targetFloorId? }] bottom to top.
 * existing: the plan's floors. Two drawings on one level are an error unless one
 * is marked as a split level; a new floor on the level of an existing floor is a warning.
 */
export function elevationIssues(entries, existing = []) {
  const issues = [];
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  entries.forEach((e, i) => {
    if (!Number.isFinite(e.elevationM)) issues.push({ level: "error", key: e.key, text: `${e.name}: the elevation is not a number.` });
    if (!(e.clearHeightM > 0)) issues.push({ level: "error", key: e.key, text: `${e.name}: the clear height must be more than 0 m.` });
    if (e.clearHeightM > 0 && e.floorToFloorM > 1e-6 && e.clearHeightM > e.floorToFloorM + 1e-6)
      issues.push({ level: "warning", key: e.key, text: `${e.name}: the ${e.clearHeightM} m clear height does not fit the ${e.floorToFloorM} m to the floor above.` });
    if (e.floorToFloorM != null && e.floorToFloorM < -1e-6)
      issues.push({ level: "error", key: e.key, text: `${e.name} is above the floor listed after it: change the order or the elevations.` });
    for (const other of entries.slice(0, i))
      if (Number.isFinite(e.elevationM) && near(e.elevationM, other.elevationM) && !(e.splitLevel || other.splitLevel))
        issues.push({ level: "error", key: e.key, text: `${other.name} and ${e.name} are both at ${e.elevationM} m: change one, or mark it as a split level.` });
    if (!e.targetFloorId)
      for (const f of existing)
        if (near(Number(f.elevation) || 0, e.elevationM) && !e.splitLevel)
          issues.push({ level: "warning", key: e.key, text: `${e.name} would be a new floor at ${e.elevationM} m, where ${f.name} already is: use that floor, or mark a split level.` });
  });
  return issues;
}
