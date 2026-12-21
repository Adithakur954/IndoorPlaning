// Correct the size of a floor after import: two known lengths on its drawing, as at import
// (A-B across, C-D up-down). Everything on the floor follows; other floors only when ticked.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { floorExtent, floorScaleFactors } from "../../utils/floorScale.js";
import { floorsInOrder } from "../../utils/moveFloorContents.js";
import { pointsOf } from "../../utils/geometry.js";
import { formatLength, metresToUnit, unitToMetres, useMeasurementUnit } from "../../utils/measurementUnits.jsx";

const COLOURS = { A: "#0d7662", B: "#0d7662", C: "#a66112", D: "#a66112" };
const linesOn = (b) => ({
  A: { x: b.x, z: b.z + b.depth * 0.5 },
  B: { x: b.x + b.width, z: b.z + b.depth * 0.5 },
  C: { x: b.x + b.width * 0.5, z: b.z },
  D: { x: b.x + b.width * 0.5, z: b.z + b.depth },
});

/** start: { floorId, box?: {x,z,width,depth} the lines lie on, ab?, cd?: real lengths in metres } */
export default function FloorSizeDialog({ plan, start, onApply, onClose }) {
  const unit = useMeasurementUnit();
  const floorId = start.floorId;
  const floor = plan.floors.find((f) => f.id === floorId);
  const extent = useMemo(() => floorExtent(plan, floorId), [plan, floorId]);
  const [pts, setPts] = useState(() => (extent ? linesOn(start.box || extent) : null));
  const shown = (m) => (m > 0 ? String(+Number(metresToUnit(m, unit)).toFixed(3)) : "");
  const [typed, setTyped] = useState({ ab: shown(start.ab), cd: shown(start.cd) });
  const [also, setAlso] = useState([]);
  const [dragging, setDragging] = useState(null);
  const [error, setError] = useState("");
  const svg = useRef(null);
  useEffect(() => {
    const key = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  const image = plan.images?.[floorId];
  const view = useMemo(() => {
    if (!extent) return null;
    const im = image?.widthM > 0 ? { x: image.offsetX || 0, z: image.offsetZ || 0, width: image.widthM, depth: image.heightM } : extent;
    const x0 = Math.min(extent.x, im.x), z0 = Math.min(extent.z, im.z);
    const w = Math.max(extent.x + extent.width, im.x + im.width) - x0, d = Math.max(extent.z + extent.depth, im.z + im.depth) - z0;
    const m = Math.max(w, d) * 0.03;
    return { x: x0 - m, z: z0 - m, w: w + 2 * m, d: d + 2 * m };
  }, [extent, image]);

  const metres = (v) => (Number(v) > 0 ? Number(unitToMetres(Number(v), unit)) : 0);
  const ab = metres(typed.ab), cd = metres(typed.cd);
  const k = pts && floorScaleFactors({ ...pts, ab, cd });
  const now = (a, b) => (pts ? Math.hypot(pts[b].x - pts[a].x, pts[b].z - pts[a].z) : 0);
  const after = (a, b) => (k ? Math.hypot((pts[b].x - pts[a].x) * k.kx, (pts[b].z - pts[a].z) * k.kz) : now(a, b));
  const changes = k && (Math.abs(k.kx - 1) > 1e-4 || Math.abs(k.kz - 1) > 1e-4);
  const size = (e, f = { kx: 1, kz: 1 }) => `${formatLength(e.width * f.kx, unit)} × ${formatLength(e.depth * f.kz, unit)}`;
  const others = floorsInOrder(plan.floors).filter((f) => f.id !== floorId).map((f) => ({ ...f, extent: floorExtent(plan, f.id) })).filter((f) => f.extent);

  const place = (e) => {
    const p = svg.current.createSVGPoint();
    p.x = e.clientX;
    p.y = e.clientY;
    const q = p.matrixTransform(svg.current.getScreenCTM().inverse());
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    return { x: clamp(q.x, view.x, view.x + view.w), z: clamp(q.y, view.z, view.z + view.d) };
  };
  const submit = (e) => {
    e.preventDefault();
    if (!changes) return;
    setError(onApply({ floorIds: [floorId, ...also], factors: k }) || "");
  };
  const r = view ? Math.max(view.w, view.d) / 75 : 1;
  const handle = (key) => (
    <g key={key} style={{ cursor: "move" }} data-scale-point={key}
      onPointerDown={(e) => { e.preventDefault(); svg.current.setPointerCapture?.(e.pointerId); setDragging(key); }}>
      <circle cx={pts[key].x} cy={pts[key].z} r={r} fill={COLOURS[key]} />
      <text x={pts[key].x} y={pts[key].z + r * 0.42} textAnchor="middle" fontSize={r * 1.25} fontWeight="700" fill="#fff" pointerEvents="none">{key}</text>
    </g>
  );
  const field = (name, label, a, b) => (
    <label className="add-floor-field">
      {label} ({unit}), now {formatLength(now(a, b), unit)}
      <input type="number" min="0" step="any" value={typed[name]} autoFocus={name === "ab"} aria-label={`Real length ${a}-${b}`}
        placeholder={k ? shown(after(a, b)) : "real length"}
        onChange={(e) => { setError(""); setTyped((t) => ({ ...t, [name]: e.target.value })); }} />
    </label>
  );

  return (
    <div className="das-import-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="add-floor-dialog floor-size-dialog" role="dialog" aria-modal="true" aria-label="Correct floor size" onSubmit={submit} data-floor-size>
        <header>
          <strong>Correct floor size: {floor?.name}</strong>
          <button type="button" aria-label="Close" onClick={onClose}>×</button>
        </header>
        <div className="add-floor-body">
          {!extent ? <p className="hint">There is nothing drawn on this floor.</p> : <>
            <p className="hint">Drag the points onto a length you know, then type its real length.</p>
            <svg ref={svg} className="floor-size-drawing" viewBox={`${view.x} ${view.z} ${view.w} ${view.d}`}
              onPointerMove={(e) => { if (dragging) { const q = place(e); setPts((p) => ({ ...p, [dragging]: q })); } }}
              onPointerUp={() => setDragging(null)} onPointerCancel={() => setDragging(null)}>
              {image?.url && <image href={image.url} x={image.offsetX || 0} y={image.offsetZ || 0} width={image.widthM} height={image.heightM} preserveAspectRatio="none" opacity=".75"
                transform={`rotate(${image.rotationDeg || 0} ${(image.offsetX || 0) + image.widthM / 2} ${(image.offsetZ || 0) + image.heightM / 2})`} />}
              {(plan.rooms || []).filter((x) => x.floorId === floorId).map((x) => (
                <polygon key={x.id} points={pointsOf(x).map((p) => `${p.x},${p.z}`).join(" ")} fill="none" stroke="#5b746d" strokeWidth={r * 0.12} />
              ))}
              {(plan.interiorWalls || []).filter((x) => x.floorId === floorId).map((w) => (
                <line key={w.id} x1={w.x1} y1={w.z1} x2={w.x2} y2={w.z2} stroke="#1f3a33" strokeWidth={r * 0.2} />
              ))}
              {[["A", "B"], ["C", "D"]].map(([a, b]) => (
                <line key={a} x1={pts[a].x} y1={pts[a].z} x2={pts[b].x} y2={pts[b].z} stroke={COLOURS[a]} strokeWidth={r * 0.3} />
              ))}
              {["A", "B", "C", "D"].map(handle)}
            </svg>
            <div className="add-floor-row floor-size-lengths">
              {field("ab", "A–B", "A", "B")}
              {field("cd", "C–D", "C", "D")}
            </div>
            <p className="hint" data-floor-size-result>
              Whole floor: {size(extent)}{changes ? <> → <strong>{size(extent, k)}</strong></> : null}
              {changes && !(ab && cd) ? ". One length typed: both directions change alike." : ""}
              {(ab || cd) && !k ? " Place A–B across and C–D up-down." : ""}
            </p>
            {others.length > 0 && (
              <div className="add-floor-copy floor-size-others">
                <span>Same correction on other floors (leave off if their size is right or different)</span>
                {others.map((f) => (
                  <label key={f.id} className="add-floor-check">
                    <input type="checkbox" checked={also.includes(f.id)}
                      onChange={(e) => setAlso((list) => (e.target.checked ? [...list, f.id] : list.filter((x) => x !== f.id)))} />
                    <span>{f.name}</span>
                    <small>{size(f.extent)}{changes && also.includes(f.id) ? ` → ${size(f.extent, k)}` : ""}</small>
                  </label>
                ))}
              </div>
            )}
            {error && <p className="error" role="alert">{error}</p>}
          </>}
        </div>
        <footer>
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={!changes} data-floor-size-apply>Resize {also.length ? `${also.length + 1} floors` : "floor"}</button>
        </footer>
      </form>
    </div>
  );
}
