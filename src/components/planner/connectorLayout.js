// Where the connectors of a DAS part or antenna are drawn on the floor plan
// while the Cable tool is on (plan metres). The cable preview starts at the
// chosen connector and port snapping measures to these spots, so both use the
// same geometry as the drawing.
//
// A part being joined (big) opens out into a bar: its inputs at the left end,
// a coupler's through output (or a part's only output) at the right end, other
// outputs above and below the bar in turn (a coupler's tap below). Otherwise
// inputs sit left of the symbol and outputs right of it, stacked.

/**
 * item: { x, z, kind, dasType }; choices: portChoices() of the item.
 * sizes: { apR, endSize, k (symbol scale), bar (draw as a bar) }.
 * Returns { bar: { bx, by, barL, barH, above, below } | null,
 *           spots: [{ choice, x, z, side: "left" | "right" | "above" | "below" }] }.
 */
export function connectorLayout(item, choices, { apR, endSize, k = 1, bar = false }) {
  const x = +item.x;
  const z = +item.z;
  const ins = choices.filter((c) => c.dir === "in");
  const outs = choices.filter((c) => c.dir !== "in");
  const stack = (list, i) => z + (i - (list.length - 1) / 2) * endSize * 1.5;
  if (!bar) {
    return {
      bar: null,
      spots: [
        ...ins.map((choice, i) => ({ choice, x: x - apR * k - endSize * 0.9, z: stack(ins, i), side: "left" })),
        ...outs.map((choice, i) => ({ choice, x: x + apR * k + endSize * 0.9, z: stack(outs, i), side: "right" })),
      ],
    };
  }
  const coupler = item.dasType === "coupler";
  const endOut = (coupler ? outs.find((o) => o.id === "through") : outs.length === 1 ? outs[0] : null) || null;
  const rest = outs.filter((o) => o !== endOut);
  const above = coupler ? [] : rest.filter((_, i) => i % 2 === 0);
  const below = coupler ? rest : rest.filter((_, i) => i % 2 === 1);
  const gap = endSize * 2.6;
  const barH = apR * 1.35;
  const barL = Math.max(apR * 5.5, apR * 3.2 + Math.max(below.length, above.length) * gap);
  const bx = x - barL / 2;
  const by = z - barH / 2;
  const sideX = (list, i) => bx + barL - apR * 0.9 - (list.length - 1 - i) * gap;
  return {
    bar: { bx, by, barL, barH, above, below, endOut, sideX },
    spots: [
      ...ins.map((choice, i) => ({ choice, x: bx - endSize * 0.55, z: stack(ins, i), side: "left" })),
      ...(endOut ? [{ choice: endOut, x: bx + barL + endSize * 0.55, z, side: "right" }] : []),
      ...above.map((choice, i) => ({ choice, x: sideX(above, i), z: by - endSize * 1.4, side: "above" })),
      ...below.map((choice, i) => ({ choice, x: sideX(below, i), z: by + barH + endSize * 1.4, side: "below" })),
    ],
  };
}

/**
 * The compatible connector nearest the pointer within `tolerance` metres
 * (screen pixels × metres per pixel, so it is as easy to hit at any zoom), or null.
 * spots: [{ componentId, choice, x, z }]
 */
export function nearestPort(spots, p, tolerance) {
  let best = null;
  for (const s of spots) {
    if (s.choice.status !== "compatible") continue;
    const d = Math.hypot(s.x - p.x, s.z - p.z);
    if (d <= tolerance && (!best || d < best.d)) best = { ...s, d };
  }
  return best;
}
