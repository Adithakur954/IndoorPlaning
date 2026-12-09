// The Design Plan is a view of the physical DAS network, never a second copy
// of it. What it shows is derived from the canonical records:
//   plan.sources (kind "das" / "cellular")  every BTS, part and antenna
//   plan.cellular.cables                      every physical cable
//   plan.floors                               the floor bands (top floor first)
// plan.designPlan stores presentation only:
//   { version: 2,
//     pos:          { [itemId]: { floorId, x, dy } }  a dragged node: x in the
//                   drawing, dy from the top of its floor band (floor-relative)
//     hidden:       [itemId]    taken off the Design Plan (still in the network)
//     hiddenCables: [cableId]
//     feedColors:   { [btsId]: "#rrggbb" } }
// Version 1 (`ids` / `cableIds` lists of imported items, absolute `pos` {x, y})
// is migrated by migrateDesignPlan; nothing physical is ever changed by it.

import { cellularOf } from "./model.js";
import { btsNodeLines } from "./radioUnits.js";

export const COL_W = 210;
export const NODE_W = 140;
export const NODE_H = 46;
export const ROW_H = 76;
export const BAND_PAD = 18;
export const LABEL_W = 132;
/** Nodes never sit over the floor names on the left. */
export const MIN_X = LABEL_W + 12;
// A BTS box grows to list its radio units (at most five lines, then "+N more").
export const RU_LINE_H = 13;
const GAP = 6; // free space kept between two nodes

export const nodeLines = (s) => (s.kind === "das" && s.dasType === "source" ? btsNodeLines(s) : []);
export const nodeHeight = (s) => {
  const lines = nodeLines(s).length;
  return lines ? NODE_H + 4 + lines * RU_LINE_H : NODE_H;
};

/** DAS parts and antennas: the items a Design Plan shows (never Wi-Fi equipment). */
export const isDasItem = (s) => s?.kind === "das" || s?.kind === "cellular";
export const itemType = (s) => (s.kind === "cellular" ? "antenna" : s.dasType);

const finite = (v) => Number.isFinite(Number(v));
const floorsTopFirst = (plan) => [...(plan.floors || [])].sort((a, b) => (+b.elevation || 0) - (+a.elevation || 0));

// ---------------------------------------------------------------- visibility

/** Every DAS item on an existing floor, except the ones hidden from the Design Plan. */
export function designPlanIds(plan) {
  const floors = new Set((plan?.floors || []).map((f) => f.id));
  const hidden = new Set(plan?.designPlan?.version === 2 ? plan.designPlan.hidden || [] : []);
  return new Set((plan?.sources || []).filter((s) => isDasItem(s) && floors.has(s.floorId) && !hidden.has(s.id)).map((s) => s.id));
}

/** Every cable with both ends shown, except the hidden ones. */
export function designPlanCableIds(plan, shown = designPlanIds(plan)) {
  const hidden = new Set(plan?.designPlan?.version === 2 ? plan.designPlan.hiddenCables || [] : []);
  return new Set(cellularOf(plan).cables.filter((c) => shown.has(c.from) && shown.has(c.to) && !hidden.has(c.id)).map((c) => c.id));
}

/** Items and cables hidden from the Design Plan that still exist: { items, cables }. */
export function hiddenOnDesignPlan(plan) {
  const dp = currentDesignPlan(plan);
  const items = new Set((plan.sources || []).filter(isDasItem).map((s) => s.id));
  const cables = new Set(cellularOf(plan).cables.map((c) => c.id));
  return { items: (dp.hidden || []).filter((id) => items.has(id)), cables: (dp.hiddenCables || []).filter((id) => cables.has(id)) };
}

/** The design plan in the current version (migrated in memory when needed). */
export function currentDesignPlan(plan) {
  const dp = plan?.designPlan;
  if (dp?.version === 2) return dp;
  return migrateDesignPlan(plan).designPlan;
}

/**
 * The plan with items / cables hidden from or shown again on the Design Plan.
 * Presentation only: the network, its calculations and the floor plans are unchanged.
 */
export function withDesignPlanVisibility(plan, { hide = [], show = [], hideCables = [], showCables = [], showAll = false } = {}) {
  const dp = currentDesignPlan(plan);
  const hidden = new Set(showAll ? [] : dp.hidden || []);
  const hiddenCables = new Set(showAll ? [] : dp.hiddenCables || []);
  for (const id of hide) hidden.add(id);
  for (const id of show) hidden.delete(id);
  for (const id of hideCables) hiddenCables.add(id);
  for (const id of showCables) hiddenCables.delete(id);
  return { ...plan, designPlan: { ...dp, hidden: [...hidden], hiddenCables: [...hiddenCables] } };
}

/** The plan with a node's schematic place set (or cleared: automatic again). */
export function withSchematicPosition(plan, id, place) {
  const dp = currentDesignPlan(plan);
  const pos = { ...(dp.pos || {}) };
  if (place) pos[id] = { floorId: place.floorId, x: Math.round(place.x), dy: Math.round(place.dy) };
  else delete pos[id];
  return { ...plan, designPlan: { ...dp, pos } };
}

/** References to items, cables or floors that no longer exist are dropped (never the items). */
export function cleanDesignPlan(plan) {
  const dp = currentDesignPlan(plan);
  const items = new Map((plan.sources || []).filter(isDasItem).map((s) => [s.id, s]));
  const cables = new Set(cellularOf(plan).cables.map((c) => c.id));
  const pos = Object.fromEntries(Object.entries(dp.pos || {}).filter(([id, p]) => items.get(id)?.floorId === p?.floorId));
  const out = {
    ...dp,
    pos,
    hidden: (dp.hidden || []).filter((id) => items.has(id)),
    hiddenCables: (dp.hiddenCables || []).filter((id) => cables.has(id)),
  };
  const same = JSON.stringify(out) === JSON.stringify(dp);
  return same && plan.designPlan === dp ? plan : { ...plan, designPlan: out };
}

// ---------------------------------------------------------------- layout

const overlaps = (a, b) => a.x < b.x + b.w + GAP && b.x < a.x + a.w + GAP && a.dy < b.dy + b.h + GAP && b.dy < a.dy + a.h + GAP;

/** A saved floor-relative place that still belongs to the item's floor, or null. */
export function savedPlace(plan, item) {
  const p = plan?.designPlan?.version === 2 ? plan.designPlan.pos?.[item.id] : null;
  if (!p || p.floorId !== item.floorId || !finite(p.x) || !finite(p.dy)) return null;
  return { x: Math.max(MIN_X, Number(p.x)), dy: Math.max(0, Number(p.dy)) };
}

/**
 * Where every shown node is drawn: floor bands top floor first, laid out as a
 * riser schematic (a cable to a lower floor runs straight down, a cable on the
 * same floor runs to the right; see placeAt). Dragged nodes keep their
 * floor-relative place; the others are placed automatically on free places,
 * so nothing overlaps; a band grows to hold everything on it.
 *   options.manual: false ignores dragged places (the automatic arrangement only)
 * Returns { items, pos: Map(id -> {x, y}), bands: [{ floor, y, h }], edges, height, manual: Set(id) }.
 */
export function designPlanLayout(plan, shown, shownCables, { manual: useManual = true } = {}) {
  const cables = cellularOf(plan).cables.filter((c) => shownCables.has(c.id));
  const floors = floorsTopFirst(plan);
  const floorIds = new Set(floors.map((f) => f.id));
  const items = (plan.sources || []).filter((s) => isDasItem(s) && shown.has(s.id) && floorIds.has(s.floorId));
  const byId = new Map(items.map((s) => [s.id, s]));
  const children = new Map();
  const parent = new Map();
  for (const c of cables) {
    if (!byId.has(c.from) || !byId.has(c.to)) continue;
    if (!children.has(c.from)) children.set(c.from, []);
    children.get(c.from).push(c);
    parent.set(c.to, c.from);
  }
  // ---- automatic places: a riser schematic on a grid of columns and rows.
  // A cable to a floor below runs straight down: the part it feeds keeps the
  // column (first row of its floor) when that column is clear on every floor
  // it passes, else the first clear column to the right. A cable on the same
  // floor goes one column to the right; its siblings take the rows below.
  // A vertical run keeps its column free on the floors it passes, so no line
  // crosses a part.
  const level = new Map(floors.map((f, i) => [f.id, i])); // 0 = top floor
  const cells = new Map(floors.map((f) => [f.id, new Map()])); // floor -> column -> rows taken
  const runs = new Map(floors.map((f) => [f.id, new Map()])); // floor -> column -> first row a vertical run passes
  const nextRow = new Map(floors.map((f) => [f.id, 0]));
  const span = (s) => Math.max(1, Math.ceil((nodeHeight(s) + (ROW_H - NODE_H)) / ROW_H));
  const isFree = (f, col, row, n = 1) => {
    const run = runs.get(f).get(col);
    const taken = cells.get(f).get(col);
    for (let r = row; r < row + n; r++) if ((run != null && r >= run) || taken?.has(r)) return false;
    return true;
  };
  // nothing in this column at or below fromRow, and no vertical run in it yet
  const clearBelow = (f, col, fromRow = 0) => !runs.get(f).has(col) && ![...(cells.get(f).get(col) || [])].some((r) => r >= fromRow);
  const occupy = (f, col, row, n) => {
    if (!cells.get(f).has(col)) cells.get(f).set(col, new Set());
    for (let r = row; r < row + n; r++) cells.get(f).get(col).add(r);
    nextRow.set(f, Math.max(nextRow.get(f), row + n));
  };
  // the first free place at or below row in this column; a column a vertical run
  // passes further down is left for the next one to the right
  const freePlace = (f, col, row, n) => {
    for (let k = col; ; k++) {
      const run = runs.get(f).get(k) ?? Infinity;
      for (let r = row; r + n <= run; r++) if (isFree(f, k, r, n)) return { col: k, row: r };
    }
  };
  const reserve = (f, col, fromRow) => runs.get(f).set(col, Math.min(runs.get(f).get(col) ?? Infinity, fromRow));
  const passes = (from, to) => floors.filter((f) => level.get(f.id) > level.get(from) && level.get(f.id) < level.get(to)).map((f) => f.id);
  const byPort = (a, b) => String(a.port ?? "").localeCompare(String(b.port ?? ""), undefined, { numeric: true });
  const grid = new Map(); // id -> { col, row }
  const placedFrom = new Map(); // id -> the part it was laid out from

  // returns the row after everything this part and its same-floor branch take
  const placeAt = (id, col, row) => {
    const s = byId.get(id);
    grid.set(id, { col, row });
    occupy(s.floorId, col, row, span(s));
    let end = row + span(s);
    const out = (children.get(id) || []).filter((c) => byId.has(c.to));
    const below = (c) => level.get(byId.get(c.to).floorId) > level.get(s.floorId);
    // on this floor (or above): one column to the right, siblings on the rows below
    let cursor = row;
    for (const c of out.filter((c) => !below(c)).sort(byPort)) {
      if (grid.has(c.to)) continue;
      const t = byId.get(c.to);
      const same = t.floorId === s.floorId;
      const at = freePlace(t.floorId, col + 1, same ? cursor : 0, span(t));
      placedFrom.set(c.to, id);
      const after = placeAt(c.to, at.col, at.row);
      if (same) {
        cursor = after;
        end = Math.max(end, after);
      }
    }
    // to a floor below: straight down, nearest floor first
    const down = out.filter(below).sort((a, b) => level.get(byId.get(a.to).floorId) - level.get(byId.get(b.to).floorId) || byPort(a, b));
    for (const c of down) {
      if (grid.has(c.to)) continue;
      const t = byId.get(c.to);
      const mid = passes(s.floorId, t.floorId);
      const fits = (k) => clearBelow(s.floorId, k, row + span(s)) && mid.every((f) => clearBelow(f, k)) && isFree(t.floorId, k, 0, span(t));
      let k = col;
      while (!fits(k) && k < col + 500) k++;
      reserve(s.floorId, k, row + span(s));
      for (const f of mid) reserve(f, k, 0);
      placedFrom.set(c.to, id);
      placeAt(c.to, k, 0);
    }
    return end;
  };
  // the trees from each BTS first, then parts not fed yet in the free places
  const roots = items.filter((s) => !parent.has(s.id));
  roots.sort((a, b) => (a.dasType === "source" ? -1 : 0) - (b.dasType === "source" ? -1 : 0) || level.get(a.floorId) - level.get(b.floorId));
  const placeRoot = (s) => {
    const at = freePlace(s.floorId, 0, 0, span(s));
    return placeAt(s.id, at.col, at.row);
  };
  for (const s of roots) if (!grid.has(s.id)) placeRoot(s);
  for (const s of items) if (!grid.has(s.id)) placeRoot(s); // only inside a loop

  const gridX = (id) => MIN_X + 12 + grid.get(id).col * COL_W;
  // within each band: dragged nodes first, then the automatic ones on their grid places
  const rel = new Map(); // id -> { x, dy }
  const manual = new Set();
  const bandHeight = new Map();
  for (const f of floors) {
    const onFloor = items.filter((s) => s.floorId === f.id);
    const rects = [];
    let bottom = 0;
    for (const s of onFloor) {
      const p = useManual ? savedPlace(plan, s) : null;
      if (!p) continue;
      manual.add(s.id);
      rel.set(s.id, p);
      rects.push({ x: p.x, dy: p.dy, w: NODE_W, h: nodeHeight(s) });
      bottom = Math.max(bottom, p.dy + nodeHeight(s));
    }
    let rows = nextRow.get(f.id) || 0;
    const auto = onFloor.filter((s) => !manual.has(s.id)).sort((a, b) => grid.get(a.id).row - grid.get(b.id).row || grid.get(a.id).col - grid.get(b.id).col);
    for (const s of auto) {
      const { row: r0 } = grid.get(s.id);
      // a part laid out from a dragged one keeps its place beside / under it
      const from = placedFrom.get(s.id);
      const shift = from && rel.has(from) ? rel.get(from).x - gridX(from) : 0;
      const x = Math.max(MIN_X, gridX(s.id) + shift);
      const h = nodeHeight(s);
      const at = (r) => ({ x, dy: BAND_PAD + r * ROW_H + (ROW_H - NODE_H) / 2, w: NODE_W, h });
      let r = r0;
      let rect = at(r);
      if (rects.some((o) => overlaps(rect, o))) {
        // a dragged node is in the way: the first free row below everything
        r = Math.max(rows, Math.ceil((bottom - BAND_PAD) / ROW_H));
        rect = at(r);
        while (rects.some((o) => overlaps(rect, o))) rect = at(++r);
        rows = Math.max(rows, r + Math.ceil((h + (ROW_H - NODE_H)) / ROW_H));
      }
      rects.push(rect);
      rel.set(s.id, { x: rect.x, dy: rect.dy });
      bottom = Math.max(bottom, rect.dy + h);
    }
    bandHeight.set(f.id, Math.max(Math.max(1, rows) * ROW_H + BAND_PAD * 2, bottom + BAND_PAD));
  }

  let y = 0;
  const bands = floors.map((f) => {
    const band = { floor: f, y, h: bandHeight.get(f.id) };
    y += band.h;
    return band;
  });
  const bandOf = new Map(bands.map((b) => [b.floor.id, b]));
  const pos = new Map();
  for (const s of items) {
    const p = rel.get(s.id);
    pos.set(s.id, { x: p.x, y: bandOf.get(s.floorId).y + p.dy });
  }
  const edges = cables.filter((c) => pos.has(c.from) && pos.has(c.to));
  return { items, pos, bands, edges, height: Math.max(y, 120), manual };
}

/** The floor band under a node drawn at y with height h (its centre decides), or null. */
export function bandAt(bands, y, h = NODE_H) {
  const c = y + h / 2;
  return bands.find((b) => c >= b.y && c < b.y + b.h) || (c < 0 ? bands[0] : c >= (bands.at(-1)?.y ?? 0) + (bands.at(-1)?.h ?? 0) ? bands.at(-1) : null) || null;
}

/** Where a node dropped at (x, y) lands: { floorId, x, dy } inside the band under its centre. */
export function schematicDrop(bands, item, x, y) {
  const h = nodeHeight(item);
  const band = bandAt(bands, y, h);
  if (!band) return null;
  return { floorId: band.floor.id, x: Math.max(MIN_X, x), dy: Math.min(Math.max(0, y - band.y), Math.max(0, band.h - h)) };
}

// ---------------------------------------------------------------- migration

/**
 * Version 1 → 2. Old saved places were absolute drawing coordinates over the
 * bands of the items imported then; they are rebuilt from that layout and kept
 * only when the node's centre was inside its own floor's band. A place that
 * was on another floor's band is dropped (laid out automatically again): it is
 * never taken as a move to that floor. Returns { designPlan, changes: [text] }.
 */
export function migrateDesignPlan(plan) {
  const dp = plan?.designPlan || {};
  if (dp.version === 2) return { designPlan: dp, changes: [] };
  const changes = [];
  const sources = new Map((plan?.sources || []).filter(isDasItem).map((s) => [s.id, s]));
  const pos = {};
  const legacy = Object.entries(dp.pos || {}).filter(([id, p]) => sources.has(id) && finite(p?.x) && finite(p?.y));
  if (legacy.length) {
    // the bands as version 1 drew them: imported items only, automatic rows only
    const oldIds = new Set((dp.ids || []).filter((id) => sources.has(id)));
    const oldCables = cellularOf(plan).cables.filter((c) => oldIds.has(c.from) && oldIds.has(c.to));
    const kept = Array.isArray(dp.cableIds) ? new Set(dp.cableIds) : null;
    const oldCableIds = new Set(oldCables.filter((c) => !kept || kept.has(c.id)).map((c) => c.id));
    const { bands } = designPlanLayout({ ...plan, designPlan: { version: 2 } }, oldIds, oldCableIds, { manual: false });
    let dropped = 0;
    for (const [id, p] of legacy) {
      const s = sources.get(id);
      const band = bandAt(bands, Number(p.y), nodeHeight(s));
      if (band && band.floor.id === s.floorId) pos[id] = { floorId: s.floorId, x: Math.max(MIN_X, Math.round(Number(p.x))), dy: Math.max(0, Math.round(Number(p.y) - band.y)) };
      else dropped += 1;
    }
    if (dropped) changes.push(`Design plan: ${dropped} saved position${dropped === 1 ? " was" : "s were"} over another floor's band and ${dropped === 1 ? "is" : "are"} arranged automatically again (installation floors unchanged).`);
  }
  if (Array.isArray(dp.ids) && sources.size > dp.ids.length) changes.push("Design plan: every DAS part, antenna and cable is now shown automatically.");
  const { ids, cableIds, ...rest } = dp; // eslint-disable-line no-unused-vars
  return { designPlan: { ...rest, version: 2, pos, hidden: [], hiddenCables: [] }, changes };
}

// ---------------------------------------------------------------- filters

/** Everything a set of items feeds (downstream over cables), the items included. */
export function downstreamOf(plan, ids) {
  const out = new Set(ids);
  const next = new Map();
  for (const c of cellularOf(plan).cables) (next.get(c.from) || next.set(c.from, []).get(c.from)).push(c.to);
  const stack = [...out];
  while (stack.length) for (const to of next.get(stack.pop()) || []) if (!out.has(to)) out.add(to), stack.push(to);
  return out;
}

/** The network branch of one item: the path up to its source(s) and everything it feeds. */
export function networkBranch(plan, id) {
  const out = downstreamOf(plan, [id]);
  const prev = new Map();
  for (const c of cellularOf(plan).cables) (prev.get(c.to) || prev.set(c.to, []).get(c.to)).push(c.from);
  const stack = [id];
  while (stack.length) for (const from of prev.get(stack.pop()) || []) if (!out.has(from)) out.add(from), stack.push(from);
  return out;
}

// The notes under the Design plan. "X: estimated cable route height" (no
// mounting height recorded, the default height is used) is not a fault: the
// cables concerned are counted in one information line instead of filling the
// warning box, which keeps real errors and warnings.
const ESTIMATED_HEIGHT = /: estimated cable route height$/;
export function designPlanNotices(budget) {
  const warnings = budget?.warnings || [];
  const estimated = warnings.filter((w) => ESTIMATED_HEIGHT.test(w)).length;
  return {
    problems: [...(budget?.errors || []), ...warnings.filter((w) => !ESTIMATED_HEIGHT.test(w))],
    info: estimated
      ? `${estimated} cable length${estimated === 1 ? " uses" : "s use"} the default mounting height (no height set on the part). Set the heights for exact lengths.`
      : "",
  };
}
