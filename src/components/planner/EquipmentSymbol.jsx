// The editor's equipment symbol as SVG (shapes from infra/cellular/editorSymbols.js),
// drawn at (x, z) with radius r and line width stroke.
import React from "react";
import { symbolShapes } from "../../infra/cellular/editorSymbols.js";

const polyline = (d, x, z) => d.map((line) => line.map(([px, py], i) => `${i ? "L" : "M"}${x + px} ${z + py}`).join("")).join("");

export default function EquipmentSymbol({ item, part, x = 0, z = 0, r, stroke, ring = null, tint = null }) {
  return (
    <g>
      {symbolShapes(item, part, r, stroke, ring, tint).map((s, i) =>
        s.type === "circle" ? (
          <circle key={i} cx={x + s.cx} cy={z + s.cy} r={s.r} fill={s.fill} stroke={s.stroke} strokeWidth={s.width} />
        ) : s.type === "rect" ? (
          <rect key={i} x={x + s.x} y={z + s.y} width={s.w} height={s.h} rx={s.rx} fill={s.fill} stroke={s.stroke} strokeWidth={s.width} />
        ) : s.type === "path" ? (
          <path key={i} d={polyline(s.d, x, z)} stroke={s.stroke} strokeWidth={s.width} fill="none" />
        ) : (
          <text key={i} x={x + s.x} y={z + s.y} fontSize={s.size} fontWeight={700} fill={s.fill} textAnchor="middle" dominantBaseline="central" pointerEvents="none">
            {s.text}
          </text>
        ),
      )}
    </g>
  );
}
