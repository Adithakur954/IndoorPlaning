// Snapshot undo / redo for plan edits.
//
// Every edit records the plan as it was *before* the edit. Edits closer than
// `gapMs` apart (the pointer moves of one drag, a typed number) are one step;
// `merge` makes an edit part of the previous step regardless of time (the
// topology commit that ends a drag). A topology transaction replaces the plan
// in one edit, so undo restores walls, rooms and openings together.

export function createHistory({ limit = 100, gapMs = 500 } = {}) {
  return { past: [], future: [], last: 0, limit, gapMs };
}

/** Note an edit about to replace `current`. Returns true when a new step began. */
export function recordEdit(
  h,
  current,
  { now = Date.now(), merge = false } = {},
) {
  let began = false;
  if (!merge && now - h.last > h.gapMs) {
    h.past.push(current);
    if (h.past.length > h.limit) h.past.shift();
    h.future = [];
    began = true;
  }
  h.last = now;
  return began;
}

/** Step back ("past") or forward ("future"); returns the plan to show or null. */
export function stepHistory(h, from, current) {
  const to = from === "past" ? "future" : "past";
  if (!h[from].length) return null;
  const target = h[from].pop();
  h[to].push(current);
  h.last = 0;
  return target;
}

export function resetHistory(h) {
  h.past = [];
  h.future = [];
  h.last = 0;
}
