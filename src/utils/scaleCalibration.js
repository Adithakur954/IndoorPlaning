// Scale of an imported floor-plan picture from two known lengths: A-B (usually across) and C-D (usually up-down).
// A picture can be stretched (resized without keeping its proportions): then it has one scale across and another
// up-down, and one length alone cannot show it. Each length mixes both scales by its direction:
//   (dx / kx)^2 + (dy / ky)^2 = L^2
// so two lengths in different directions give both. Same calculation as the worker (printed_scale.two_length_scale).

/** { xPxPerM, yPxPerM, stretchPct } or null (missing input, or the two lines run in nearly the same direction). */
export function twoLengthScale(pointA, pointB, lengthM, pointC, pointD, heightM) {
  if (!pointA || !pointB || !pointC || !pointD || !(lengthM > 0) || !(heightM > 0)) return null;
  const x1 = pointB[0] - pointA[0];
  const y1 = pointB[1] - pointA[1];
  const x2 = pointD[0] - pointC[0];
  const y2 = pointD[1] - pointC[1];
  if (Math.hypot(x1, y1) < 5 || Math.hypot(x2, y2) < 5) return null;
  const det = x1 * x1 * y2 * y2 - y1 * y1 * x2 * x2;
  if (Math.abs(det) < 0.25 * (x1 * x1 + y1 * y1) * (x2 * x2 + y2 * y2)) return null;
  const u = (lengthM * lengthM * y2 * y2 - y1 * y1 * heightM * heightM) / det;
  const v = (x1 * x1 * heightM * heightM - lengthM * lengthM * x2 * x2) / det;
  if (!(u > 0) || !(v > 0)) return null;
  const xPxPerM = 1 / Math.sqrt(u);
  const yPxPerM = 1 / Math.sqrt(v);
  return { xPxPerM, yPxPerM, stretchPct: 100 * Math.abs(xPxPerM / yPxPerM - 1) };
}

/**
 * What the scale step starts with once the drawing has been read: the longest printed size across (A-B) and up-down
 * (C-D) that fits the scale found, in original pixels. A direction without one gets a line of its own, with the length
 * that scale gives it, so no field is ever empty when the scale is known.
 */
export function startingPoints(printedLines, calibration, pixelWidth, pixelHeight) {
  const { xPxPerM: kx, yPxPerM: ky } = calibration || {};
  if (!(kx > 0 && ky > 0)) return pointsFromPrinted(printedLines);
  const fits = (l) => {
    const px = Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]);
    // a very short line is a poor one to set a whole sheet from
    const sheet = (l.horizontal ? pixelWidth : pixelHeight) || 0;
    return l.agrees !== false && px >= 0.1 * sheet && Math.abs(px / l.metres / (l.horizontal ? kx : ky) - 1) <= 0.08;
  };
  const found = pointsFromPrinted((Array.isArray(printedLines) ? printedLines : []).filter(fits));
  const w = pixelWidth || 0, h = pixelHeight || 0;
  return {
    ab: found.ab || (w ? { a: [0.1 * w, 0.95 * h], b: [0.9 * w, 0.95 * h], metres: (0.8 * w) / kx, text: null } : null),
    cd: found.cd || (h ? { a: [0.05 * w, 0.1 * h], b: [0.05 * w, 0.9 * h], metres: (0.8 * h) / ky, text: null } : null),
  };
}

/** Points for the scale step from the sizes the worker found printed on the drawing (original picture pixels):
 * the longest horizontal one becomes A-B, the longest vertical one C-D. */
export function pointsFromPrinted(printedLines) {
  const lines = Array.isArray(printedLines) ? printedLines : [];
  const longest = (list) =>
    list.reduce((best, l) => (!best || Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]) > Math.hypot(best.b[0] - best.a[0], best.b[1] - best.a[1]) ? l : best), null);
  const across = longest(lines.filter((l) => l.horizontal));
  const upDown = longest(lines.filter((l) => !l.horizontal));
  return {
    ab: across ? { a: across.a, b: across.b, metres: across.metres, text: across.text } : null,
    cd: upDown ? { a: upDown.a, b: upDown.b, metres: upDown.metres, text: upDown.text } : null,
  };
}
