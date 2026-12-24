// The equipment symbols of the floor plan editor, as plain shapes, so every
// drawing of the project uses the very same pictogram: the editor (SVG), the
// design plan (SVG and its PNG / PDF export), the report PDF (pdf-lib) and the
// report floor images (canvas).
//
//   antenna:  white circle with an X (a wall panel also shows where it points)
//   BTS:      blue box with "BTS"
//   shaft:    dark box with an up arrow
//   combiner: grey box with its "2x1"
//   coupler:  dark flat box with its coupling dB
//   splitter: dark circle, one input and one line per output (2, 3, 4 ... ways)
//
// Shapes are centred on (0, 0), y down, for a symbol of radius r and line
// width w. Each is one of
//   { type: "circle", cx, cy, r, fill, stroke, width }
//   { type: "rect", x, y, w, h, rx, fill, stroke, width }
//   { type: "path", d: [[[x, y], [x, y], ...], ...], stroke, width }   (polylines)
//   { type: "text", x, y, text, size, fill }                           (centred, bold)

import { dasCatalogue } from "./das.js";

export const SYMBOL_INK = "#111827";
export const SYMBOL_COLORS = {
  antenna: SYMBOL_INK,
  source: "#1e3a8a",
  riser: SYMBOL_INK,
  combiner: "#374151",
  coupler: SYMBOL_INK,
  splitter: SYMBOL_INK,
  wifi: "#7c3aed",
};

// The catalogue entry of a DAS part (splitter ways, coupler dB, combiner ports).
export function symbolPart(item, catalogue) {
  if (!item || item.kind !== "das" || !catalogue) return null;
  const group = { splitter: "splitters", coupler: "couplers", combiner: "inline", riser: "risers" }[item.dasType];
  return group ? catalogue[group]?.[item.partId] || null : null;
}
export const symbolPartIn = (plan, item) => symbolPart(item, dasCatalogue(plan));

// What the symbol is, for legends: { key, label }
export function symbolKind(item, part) {
  if (item?.kind === "cellular") return item.mount === "wall" ? { key: "antenna-wall", label: "Wall antenna" } : { key: "antenna", label: "Ceiling antenna" };
  if (item?.kind !== "das") return { key: "wifi", label: "Access point" };
  if (item.dasType === "splitter") {
    const ways = part?.ways || 2;
    return { key: `splitter${ways}`, label: `${ways}-way splitter` };
  }
  if (item.dasType === "coupler") return { key: `coupler${part?.couplingDb ?? ""}`, label: part?.couplingDb != null ? `${part.couplingDb} dB coupler` : "Coupler" };
  if (item.dasType === "combiner") return { key: "combiner", label: "Combiner" };
  if (item.dasType === "riser") return { key: "riser", label: "Shaft / riser" };
  if (item.dasType === "source") return { key: "source", label: "BTS / source" };
  return { key: "other", label: "Equipment" };
}

// The shapes of one symbol. ring: outline colour when selected (else the usual one).
// tint: one colour for the whole symbol (a design not in the plan yet), else the usual ones.
export function symbolShapes(item, part, r = 1, w = r * 0.25, ring = null, tint = null) {
  if (item?.kind !== "cellular" && item?.kind !== "das")
    return [{ type: "circle", cx: 0, cy: 0, r, fill: SYMBOL_COLORS.wifi, stroke: ring || "white", width: w }];
  const k = r * 0.62;
  const ink = tint || SYMBOL_INK;
  if (item.kind === "cellular") {
    const out = [
      { type: "circle", cx: 0, cy: 0, r, fill: "white", stroke: ring || ink, width: w },
      { type: "path", d: [[[-k, -k], [k, k]], [[k, -k], [-k, k]]], stroke: ink, width: w * 0.9 },
    ];
    if (item.mount === "wall") {
      const az = ((Number(item.azimuthDeg) || 0) * Math.PI) / 180;
      out.push({ type: "path", d: [[[0, 0], [Math.cos(az) * r * 1.9, Math.sin(az) * r * 1.9]]], stroke: ink, width: w });
    }
    return out;
  }
  const box = (fill) => ({ type: "rect", x: -r, y: -r, w: r * 2, h: r * 2, rx: r * 0.25, fill, stroke: ring || "white", width: w });
  const label = (text, size) => ({ type: "text", x: 0, y: 0, text: String(text), size: r * size, fill: "white" });
  if (item.dasType === "source") return [box(tint || SYMBOL_COLORS.source), label("BTS", 0.9)];
  if (item.dasType === "riser")
    return [
      box(ink),
      { type: "path", d: [[[0, k], [0, -k]], [[-k * 0.6, -k * 0.3], [0, -k], [k * 0.6, -k * 0.3]]], stroke: "white", width: w },
    ];
  if (item.dasType === "combiner")
    return [
      box(tint || SYMBOL_COLORS.combiner),
      label(part?.inputs && part?.outputs ? `${part.inputs}x${part.outputs}` : part?.name?.match(/\d\s*[x×]\s*\d/i)?.[0] || "CB", 0.75),
    ];
  if (item.dasType === "coupler")
    return [
      { type: "rect", x: -r, y: -r * 0.7, w: r * 2, h: r * 1.4, rx: r * 0.2, fill: ink, stroke: ring || "white", width: w },
      ...(part?.couplingDb != null ? [label(part.couplingDb, 0.95)] : []),
    ];
  // splitter (and anything else): one input on the left, one line per output
  const ways = part?.ways || 2;
  const fan = Array.from({ length: ways }, (_, i) => {
    const t = ways === 1 ? 0 : (i / (ways - 1)) * 2 - 1;
    return [[-k * 0.1, 0], [k, t * k * 0.8]];
  });
  return [
    { type: "circle", cx: 0, cy: 0, r, fill: ink, stroke: ring || "white", width: w },
    { type: "path", d: [[[-k, 0], [-k * 0.1, 0]], ...fan], stroke: "white", width: w * 0.9 },
  ];
}

// ---------- canvas ----------
export function drawSymbolCanvas(ctx, item, part, cx, cy, r, w = r * 0.25) {
  ctx.save();
  for (const s of symbolShapes(item, part, r, w)) {
    ctx.lineWidth = s.width;
    if (s.type === "circle" || s.type === "rect") {
      ctx.beginPath();
      if (s.type === "circle") ctx.arc(cx + s.cx, cy + s.cy, s.r, 0, Math.PI * 2);
      else if (ctx.roundRect) ctx.roundRect(cx + s.x, cy + s.y, s.w, s.h, s.rx);
      else ctx.rect(cx + s.x, cy + s.y, s.w, s.h);
      ctx.fillStyle = s.fill;
      ctx.fill();
      ctx.strokeStyle = s.stroke;
      ctx.stroke();
    } else if (s.type === "path") {
      ctx.beginPath();
      for (const [[x, y], ...rest] of s.d) {
        ctx.moveTo(cx + x, cy + y);
        for (const [px, py] of rest) ctx.lineTo(cx + px, cy + py);
      }
      ctx.strokeStyle = s.stroke;
      ctx.lineCap = "round";
      ctx.stroke();
    } else if (s.type === "text") {
      ctx.font = `700 ${s.size}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = s.fill;
      ctx.fillText(s.text, cx + s.x, cy + s.y);
    }
  }
  ctx.restore();
}
