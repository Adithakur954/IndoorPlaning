// The threshold editor's working copy: one colour and name per band, and the shared edges between neighbouring
// bands (as typed text), lowest band first.
export function thresholdDraft(ranges) {
  const edges = ranges.slice(0, -1).map((band, i) => {
    const edge = Number.isFinite(band.max) ? band.max : ranges[i + 1].min;
    return Number.isFinite(edge) ? String(edge) : "";
  });
  return {
    edges,
    colors: ranges.map((band) => band.color),
    names: ranges.map((band) => band.name || ""),
    gaps: ranges.slice(0, -1).some((band, i) => band.max !== ranges[i + 1].min),
  };
}

export function validateThresholdDraft({ edges, colors, names = [] }) {
  const numbers = edges.map((edge) =>
    String(edge).trim() === "" ? NaN : Number(edge),
  );
  if (
    colors.length < 2 ||
    numbers.length !== colors.length - 1 ||
    numbers.some((value) => !Number.isFinite(value))
  ) {
    throw Error("Enter a number for each threshold between bands.");
  }
  if (numbers.some((value, i) => i > 0 && value <= numbers[i - 1])) {
    throw Error(
      "Each band must start below where it ends: a higher band needs a higher threshold. Change the threshold or remove a band if two values are equal.",
    );
  }
  return colors.map((color, i) => {
    const name = String(names[i] ?? "")
      .trim()
      .slice(0, 24);
    return {
      min: numbers[i - 1] ?? -Infinity,
      max: numbers[i] ?? Infinity,
      color,
      ...(name ? { name } : {}),
    };
  });
}

// Splits band `i` in two: the new band (its own colour, no name yet) takes the upper part of that band's range, so
// the bands stay without gaps or overlaps wherever a band is added. An open-ended band is split one step from its
// finite edge (the neighbouring band's width, else 5).
export function splitDraftBand(draft, i, color = "#fb34fb") {
  const nums = draft.edges.map(Number);
  const names = draft.names || draft.colors.map(() => "");
  const lo = nums[i - 1],
    hi = nums[i];
  const width = (a, b) =>
    Number.isFinite(a) && Number.isFinite(b) && b > a ? b - a : 5;
  const edge =
    Number.isFinite(lo) && Number.isFinite(hi)
      ? (lo + hi) / 2
      : Number.isFinite(hi)
        ? hi - width(hi, nums[i + 1])
        : Number.isFinite(lo)
          ? lo + width(nums[i - 2], lo)
          : 0;
  return {
    ...draft,
    edges: [
      ...draft.edges.slice(0, i),
      String(Number(edge.toFixed(2))),
      ...draft.edges.slice(i),
    ],
    colors: [
      ...draft.colors.slice(0, i + 1),
      color,
      ...draft.colors.slice(i + 1),
    ],
    names: [...names.slice(0, i + 1), "", ...names.slice(i + 1)],
  };
}
