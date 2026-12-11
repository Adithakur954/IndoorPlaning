import test from "node:test";
import assert from "node:assert/strict";
import { aroundCandidates, labelSize, layoutLabels } from "../src/utils/labelLayout.js";

const box = (spot, text, fontSize) => {
  const { w, h } = labelSize(text, fontSize);
  return {
    x0: spot.x - w / 2,
    y0: spot.y - h / 2,
    x1: spot.x + w / 2,
    y1: spot.y + h / 2,
  };
};
const hit = (a, b) =>
  Math.min(a.x1, b.x1) > Math.max(a.x0, b.x0) &&
  Math.min(a.y1, b.y1) > Math.max(a.y0, b.y0);

test("an AP name and a column name on the same spot do not overlap", () => {
  const column = { x0: 4.8, y0: 5.8, x1: 5.2, y1: 6.2 };
  const ap = { x0: 4.56, y0: 5.56, x1: 5.44, y1: 6.44 };
  const labels = [
    { id: "f", text: "Column 10", fontSize: 0.4, priority: 1, preferred: { x: 5, y: 6 }, anchor: column },
    { id: "a", text: "AP4", fontSize: 0.4, priority: 2, preferred: null, anchor: ap },
  ];
  const spots = layoutLabels(labels, [
    { ...column, owner: "f" },
    { ...ap, owner: "a" },
  ]);
  const f = box(spots.f, "Column 10", 0.4),
    a = box(spots.a, "AP4", 0.4);
  assert.equal(hit(f, a), false);
  assert.equal(hit(a, column), false, "AP name stays off the column");
  assert.equal(hit(a, ap), false, "AP name stays off its own marker");
});

test("two APs next to each other get separate names", () => {
  const rect = (x, z) => ({ x0: x - 0.44, y0: z - 0.44, x1: x + 0.44, y1: z + 0.44 });
  const labels = ["AP-1", "AP-2"].map((id, i) => ({
    id,
    text: id,
    fontSize: 0.55,
    priority: 2,
    preferred: null,
    anchor: rect(i * 0.5, 0),
  }));
  const spots = layoutLabels(labels, []);
  assert.equal(hit(box(spots["AP-1"], "AP-1", 0.55), box(spots["AP-2"], "AP-2", 0.55)), false);
});

test("the spatial collision index preserves deterministic naive placements", () => {
  let seed = 17;
  const random = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const labels = Array.from({ length: 110 }, (_, i) => {
    const x = random() * 60, y = random() * 45;
    const anchor = { x0: x - 0.45, y0: y - 0.4, x1: x + 0.45, y1: y + 0.4 };
    return {
      id: `label-${i}`,
      text: `AP-${i}`,
      fontSize: 0.35 + random() * 0.4,
      priority: i % 3,
      preferred: i % 2 ? { x, y } : null,
      anchor,
    };
  });
  const obstacles = Array.from({ length: 180 }, (_, i) => {
    const x = random() * 60, y = random() * 45, r = 0.1 + random() * 0.8;
    return { x0: x - r, y0: y - r, x1: x + r, y1: y + r, owner: `label-${i}` };
  });
  const ordered = [...labels].sort((a, b) => a.priority - b.priority);
  const placed = [], expected = {};
  for (const label of ordered) {
    const { w, h } = labelSize(label.text, label.fontSize);
    const candidates = [
      ...(label.preferred ? [label.preferred] : []),
      ...(label.anchor ? aroundCandidates(label.anchor, w, h) : []),
    ];
    let best = null;
    for (const candidate of candidates) {
      const candidateBox = box(candidate, label.text, label.fontSize);
      let cost = 0;
      for (const prior of placed) cost += overlapArea(candidateBox, prior);
      for (const obstacle of obstacles)
        if (obstacle.owner !== label.id) cost += overlapArea(candidateBox, obstacle);
      if (cost === 0) { best = { candidate, candidateBox }; break; }
      if (!best || cost < best.cost) best = { candidate, candidateBox, cost };
    }
    expected[label.id] = best.candidate;
    placed.push(best.candidateBox);
  }
  assert.deepEqual(layoutLabels(labels, obstacles), expected);
});

function overlapArea(a, b) {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return w > 0 && h > 0 ? w * h : 0;
}
