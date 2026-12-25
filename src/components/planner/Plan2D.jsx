import { wifiApLabels } from "../../utils/wifiApNames.js";
import React, { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { useViewport2D } from "./viewport/useViewport2D.js";
import { clampPan } from "./viewport/viewportMath.js";
import EquipmentSymbol from "./EquipmentSymbol.jsx";
import {
  areaOf,
  bbox,
  boundaryAreas,
  edgeMeasures,
  pointsOf,
} from "../../utils/geometry.js";
import { formatArea, formatLength, unitToMetres, useMeasurementUnit } from "../../utils/measurementUnits.jsx";
import { buildWalls } from "../../utils/wallGraph.js";
import { floorWallSegments, wallFootprints } from "../../utils/wallSolids.js";
import { dimensionPoints, dimensionValue } from "../../utils/measure.js";
import { snapPoint, snapSettings, snapTargets, typedPoint } from "../../utils/cadSnap.js";
import { addWalls } from "../../utils/geometryTopology.js";
import { arcPoints, radiusFromSagitta, wallChainVertices } from "../../utils/cadTools.js";
import { curvedWallRuns, wallArcPath } from "../../utils/wallCurves.js";
import { materialColors } from "../../config/materialColors.js";
import PlanCompass from "./PlanCompass.jsx";
import PredictionTooltip from "./PredictionTooltip.jsx";
import { Heatmap2D } from "./SmoothHeatmap.jsx";
import { layoutLabels } from "../../utils/labelLayout.js";
import { floorImageTiles } from "../../utils/floorRegistration.js";
import { wifiFloorCableTransitions, wifiRiserCableCount, wifiRiserServedFloors } from "../../infra/wifi/floorPlanOverlay.js";
import {
  getFloorLogs,
  getLogGridCells,
  getMetricColor,
  getMetricRanges,
} from "../../utils/logOverlay.js";

import { floorAntennaMarkers } from "../../infra/cellular/floorAntennaMarkers.js";
import { floorCableDisplay } from "../../infra/cellular/floorCableDisplay.js";
import { dasCatalogue } from "../../infra/cellular/das.js";
import {
  PORT_SNAP_PX,
  constrainPoint,
  draftLengthM,
  moveRouteSegment,
  portChoices,
  previewPath,
  routeBends,
  routeFlags,
  routingMode,
} from "../../infra/cellular/cableDrawing.js";
import { connectorLayout, nearestPort } from "./connectorLayout.js";
import { CableContextToolbar, CableDraftStatus, CablePortPicker, NearestConnections, cableTypeLabel } from "./CableDrawingControls.jsx";
import { tidyCablePoints } from "../../infra/cellular/cableTidy.js";

const AP_FONT = 0.4;
const RF_MIN_M = 0.38; // the smallest an antenna symbol gets on the plan (radius, m)

// SVG path of a room outline with its holes (even-odd fill leaves holes open)
const ringPath = (pts) => (pts.length ? `M${pts.map((p) => `${p.x},${p.z}`).join("L")}Z` : "");
export const roomPath = (room) => [pointsOf(room), ...(room.holes || [])].map(ringPath).join("");

// tools drawn corner by corner (rooms, the building outline, prediction regions)
const POLY_TOOLS = ["polygon", "boundary", "predarea", "predexclude"];

// tools whose clicks are CAD picks (snapped like wall drawing)
const CAD_PICK_TOOLS = ["arcwall", "trim", "extend", "offset", "mirror", "align", "measure", "measureangle", "measurearea"];

const SNAP_LABELS = {
  endpoint: "Endpoint",
  intersection: "Intersection",
  midpoint: "Midpoint",
  perpendicular: "Perpendicular",
  nearest: "On wall",
  extension: "Extension",
  parallel: "Parallel",
  angle: "Angle",
  grid: "Grid",
  ortho: "Straight",
};

// The wall being drawn: rubber band, its length and angle, the snap marker,
// alignment guide, typed dimensions and the rooms it would enclose.
export function WallDrawPreview({ start, cursor, typed, preview, unit, mPerPx }) {
  if (!cursor && !start) return null;
  const s = Math.max(0.12, 7 * mPerPx);
  const stroke = Math.max(0.04, 1.6 * mPerPx);
  const font = Math.max(0.28, 12 * mPerPx);
  const marker = (c) => {
    const { x, z } = c;
    switch (c.kind) {
      case "endpoint":
        return <rect x={x - s / 2} y={z - s / 2} width={s} height={s} fill="none" stroke="#16a34a" strokeWidth={stroke} />;
      case "midpoint":
        return (
          <polygon
            points={`${x},${z - s * 0.6} ${x + s * 0.55},${z + s * 0.4} ${x - s * 0.55},${z + s * 0.4}`}
            fill="none"
            stroke="#16a34a"
            strokeWidth={stroke}
          />
        );
      case "intersection":
        return (
          <path d={`M${x - s / 2},${z - s / 2}L${x + s / 2},${z + s / 2}M${x + s / 2},${z - s / 2}L${x - s / 2},${z + s / 2}`} stroke="#16a34a" strokeWidth={stroke} />
        );
      case "perpendicular":
        return (
          <path d={`M${x - s / 2},${z + s / 2}L${x + s / 2},${z + s / 2}M${x},${z + s / 2}L${x},${z - s / 2}`} stroke="#2563eb" strokeWidth={stroke} fill="none" />
        );
      case "nearest":
        return (
          <path d={`M${x - s / 2},${z - s / 2}L${x + s / 2},${z - s / 2}L${x - s / 2},${z + s / 2}L${x + s / 2},${z + s / 2}Z`} stroke="#16a34a" strokeWidth={stroke} fill="none" />
        );
      default:
        return <circle cx={x} cy={z} r={s * 0.3} fill="#e8790a" />;
    }
  };
  const length = start && cursor ? Math.hypot(cursor.x - start.x, cursor.z - start.z) : 0;
  const angle = start && cursor ? ((Math.atan2(-(cursor.z - start.z), cursor.x - start.x) * 180) / Math.PI + 360) % 360 : 0;
  return (
    <g className="wall-draw-preview" pointerEvents="none">
      {(preview || []).map((r, i) => (
        <g key={`pv-${i}`}>
          <path d={[r.points, ...(r.holes || [])].map(ringPath).join("")} fill="#22c55e" fillOpacity=".18" fillRule="evenodd" stroke="#16a34a" strokeWidth={stroke} strokeDasharray={`${stroke * 4} ${stroke * 3}`} />
          <text x={r.label.x} y={r.label.z} fontSize={font} textAnchor="middle" dominantBaseline="middle" fill="#166534">
            {r.name ? `${r.name} · ` : ""}
            {formatArea(r.area, unit, 1)}
          </text>
        </g>
      ))}
      {cursor?.guide && (
        <line x1={cursor.guide.a.x} y1={cursor.guide.a.z} x2={cursor.guide.b.x} y2={cursor.guide.b.z} stroke="#2563eb" strokeWidth={stroke * 0.7} strokeDasharray={`${stroke * 3} ${stroke * 3}`} />
      )}
      {start && cursor && (
        <>
          <line x1={start.x} y1={start.z} x2={cursor.x} y2={cursor.z} stroke="#e8790a" strokeWidth={Math.max(0.1, 4 * mPerPx)} strokeOpacity=".85" />
          <text x={(start.x + cursor.x) / 2} y={(start.z + cursor.z) / 2 - font * 0.8} fontSize={font} textAnchor="middle" fill="#9a3412" className="plan-label">
            {formatLength(length, unit)} · {angle.toFixed(1)}°
          </text>
        </>
      )}
      {start && <circle cx={start.x} cy={start.z} r={Math.max(0.1, 4 * mPerPx)} fill="#e8790a" />}
      {cursor && marker(cursor)}
      {cursor && cursor.kind !== "grid" && cursor.kind !== "free" && (
        <text x={cursor.x + s} y={cursor.z - s} fontSize={font * 0.85} fill="#166534" className="plan-label">
          {SNAP_LABELS[cursor.kind] || cursor.kind}
          {cursor.kind === "angle" && cursor.angleDeg !== undefined ? ` ${Math.round((360 - cursor.angleDeg) % 360)}°` : ""}
        </text>
      )}
      {typed && cursor && (
        <g>
          <rect x={cursor.x + s} y={cursor.z + s * 0.4} width={Math.max(font * 4, font * 0.62 * (typed.length + 2))} height={font * 1.5} rx={font * 0.2} fill="#fff" stroke="#e8790a" strokeWidth={stroke} />
          <text x={cursor.x + s + font * 0.4} y={cursor.z + s * 0.4 + font * 1.05} fontSize={font} fill="#111">
            {typed}
          </text>
        </g>
      )}
    </g>
  );
}

function MeasureDrawPreview({ start, cursor, unit, mPerPx }) {
  const colour = "#1d4ed8";
  const stroke = 1.5 * mPerPx;
  const length = cursor ? Math.hypot(cursor.x - start.x, cursor.z - start.z) : 0;
  return (
    <g className="measure-draw-preview" pointerEvents="none">
      <circle cx={start.x} cy={start.z} r={4 * mPerPx} fill={colour} />
      {length > 0 && (
        <>
          <line x1={start.x} y1={start.z} x2={cursor.x} y2={cursor.z} stroke={colour} strokeWidth={stroke}
            strokeDasharray={`${5 * mPerPx} ${3 * mPerPx}`} />
          <circle cx={cursor.x} cy={cursor.z} r={4 * mPerPx} fill="#fff" stroke={colour} strokeWidth={stroke} />
          <text
            x={(start.x + cursor.x) / 2}
            y={(start.z + cursor.z) / 2 - 9 * mPerPx}
            textAnchor="middle"
            fontSize={12 * mPerPx}
            fontWeight="600"
            fill={colour}
            stroke="#fff"
            strokeWidth={3 * mPerPx}
            strokeLinejoin="round"
            paintOrder="stroke"
          >
            {formatLength(length, unit)}
          </text>
        </>
      )}
    </g>
  );
}

function FloorDrawing({ image }) {
  const imageId = useId();
  const x = image.offsetX || 0, z = image.offsetZ || 0;
  const transform = `rotate(${image.rotationDeg || 0} ${x + image.widthM / 2} ${z + image.heightM / 2})`;
  if (!image.registration) {
    return <image href={image.url} x={x} y={z} width={image.widthM} height={image.heightM}
      transform={transform} opacity=".35" preserveAspectRatio="none" pointerEvents="none" />;
  }
  return (
    <g transform={transform} opacity=".35" pointerEvents="none">
      <defs>
        <image id={imageId} href={image.url} width="1" height="1" preserveAspectRatio="none" />
      </defs>
      {floorImageTiles(image).map((tile) => (
        <svg key={tile.viewBox} x={tile.x} y={tile.z} width={tile.width} height={tile.height}
          viewBox={tile.viewBox} preserveAspectRatio="none" overflow="hidden">
          <use href={`#${imageId}`} />
        </svg>
      ))}
    </g>
  );
}



// tools that place one item per click: a click on an existing antenna, AP or DAS part
// selects it instead of putting a new item (or a circle room) on top of it
const DAS_PLACING_TOOLS = ["dassource", "splitter", "coupler", "combiner", "riser", "cellular", "wifi", "circle"];


// One connector of a DAS part or antenna while drawing a cable: a small square,
// green when free and compatible, grey when used or switched off, red with a
// cross when it cannot take this cable, orange for the cable's start. The
// invisible hit square is sized in screen pixels (hit), so ports stay easy to
// click at any zoom without changing the drawn equipment.
export const CONNECTOR_COLORS = {
  compatible: ["#16a34a", "#15803d"],
  occupied: ["#9ca3af", "#6b7280"],
  disabled: ["#d1d5db", "#9ca3af"],
  incompatible: ["#dc2626", "#b91c1c"],
  start: ["#e8790a", "#c2410c"],
};
function Connector({ x, z, size, hit, status, label, title, side, font, stroke, selected, onPick }) {
  const [fill, text] = CONNECTOR_COLORS[status] || CONNECTOR_COLORS.occupied;
  const h = Math.max(size, hit || 0);
  return (
    <g
      className={onPick && status === "compatible" ? "das-end" : undefined}
      data-port-status={status}
      style={onPick ? { cursor: status === "compatible" || status === "start" ? "pointer" : "not-allowed" } : undefined}
      onPointerDown={
        onPick
          ? (e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              onPick();
            }
          : undefined
      }
    >
      {title && <title>{title}</title>}
      {/* a wider invisible square: easy to hit */}
      {onPick && <rect x={x - h} y={z - h} width={h * 2} height={h * 2} fill="transparent" />}
      {selected && <rect x={x - size * 1.05} y={z - size * 1.05} width={size * 2.1} height={size * 2.1} rx={size * 0.3} fill="none" stroke={fill} strokeWidth={stroke * 1.3} />}
      <rect
        x={x - size / 2}
        y={z - size / 2}
        width={size}
        height={size}
        rx={size * 0.15}
        fill={fill}
        stroke="white"
        strokeWidth={stroke * 0.6}
      />
      {status === "incompatible" && (
        <path d={`M${x - size * 0.25} ${z - size * 0.25}L${x + size * 0.25} ${z + size * 0.25}M${x + size * 0.25} ${z - size * 0.25}L${x - size * 0.25} ${z + size * 0.25}`} stroke="white" strokeWidth={stroke * 0.7} pointerEvents="none" />
      )}
      {label && (
        <text
          x={side === "left" ? x - size : side === "below" || side === "above" ? x : x + size}
          y={side === "below" ? z + size * 0.75 : side === "above" ? z - size * 0.75 : z}
          fontSize={font}
          fontWeight={700}
          fill={text}
          textAnchor={side === "left" ? "end" : side === "below" || side === "above" ? "middle" : "start"}
          dominantBaseline={side === "below" ? "hanging" : side === "above" ? "auto" : "middle"}
          className="plan-label"
          pointerEvents="none"
        >
          {label}
        </text>
      )}
    </g>
  );
}

// Plan symbols: the shared editor symbols (infra/cellular/editorSymbols.js), so
// the design plan and every export draw the same pictogram.
// a design that is not in the plan yet: the same symbols, in green
const PREVIEW_INK = "#15803d";
function SourceSymbol({ s, part, r, stroke, selected }) {
  return <EquipmentSymbol item={s} part={part} x={+s.x} z={+s.z} r={r} stroke={stroke} ring={selected ? "#e8790a" : null} />;
}

export default function Plan2D({
  plan,
  floorId,
  tool,
  snap,
  isStatic = true,
  showRoomNames = true,
  showFurnitureNames = true,
  showWifiNames = true,
  showDasNames = true,
  showAntennaPortPower = true,
  showAntennaEirp = true,
  showDasCableLengths = false,
  showMeasurements = false,
  cables = null,
  racks = null,
  risers = [],
  wifiCablingVisible = false,
  wifiCablingMessage = "",
  selected,
  onSelect,
  onPlace,
  onMove,
  onMoveShapePart,
  onCurveEdit,
  predictions,
  probeMetric,
  overlay,
  heatmap,
  heatmapOpacity = 0.8,
  logsVisible,
  logGrid,
  metric,
  gridSize,
  aggregation,
  draft,
  hiddenLayers = [],
  zoom: propZoom = 1,
  onZoom,
  onZoomCommit,
  // DAS network (cellular): cables drawn on this floor, the part a new cable starts from
  dasCables = [],
  // Fix EIRP: the parts and cables its changes touch ({ sources, cables: Map id -> change key, affected, active })
  eirpMarks = null,
  designPreview = null, // an automatic DAS design not in the plan yet (autoDesign.js designPreview)
  onConnectNear = null,
  nearConnections = null, // Cable tool: the parts the cable could go to, best first
  cableFrom = null,
  // the cable being drawn: { x, z } of its start on this floor and its bends here
  cableDraft = null,
  // port power per antenna at the chosen band, and used / free outputs per DAS part
  antennaPowers = {},
  antennaEirps = {},
  dasPorts = {},
  // hover text of DAS parts and antennas: ports, connections, connector
  portInfo = {},
  // Cable tool: the item whose end is being chosen, and the chosen start end
  cablePick = null,
  cableStartPort = null,
  // every confirmed bend of the cable being drawn (all floors), the DAS tool
  // options (routing mode, cable type), and the ways out of a draft
  cablePoints = [],
  cableOptions = null,
  onCableOptionsChange,
  onCableUndoPoint,
  onSnapChange,
  onCableCancel,
  onItemContextMenu,
  onCableUnpick,
  // the whole route of a drawn cable replaced (an orthogonal segment moved)
  onCableRoute,
  onCableDelete,
  // bumped by the shared tool switch (Cursor, V): unfinished drawing is dropped
  drawingReset = 0,
  // reshape a drawn cable: (cableId, "insert" | "move" | "remove", index in its bends, point)
  onCableBend,
  tidyRequest,
  // walls lit while the pointer is on a button that uses them (merge, make room)
  highlightWalls = [],
  // a wall waiting for the click that says where to split it
  splitWallId = null,
  onSplitWallAt,
  onSplitWallCancel,
  // a drag of walls (or of a room found from walls) ended: commit its topology
  onDragEnd,
  onWifiDrag,
  wifiHeatmap,
  // snapping grid in metres (the Snap option turns all snapping on or off)
  snapGrid = 0.5,
  // several selected items ({ type, id }), Shift+click toggles, Shift+drag a box
  multi = [],
  selectionMode = "default",
  onSelectionModeChange,
  onToggleMulti,
  onBoxSelect,
  onWallBoxSelect,
  onRfBoxSelect,
  // the points a CAD tool (curved wall, mirror line ...) has collected so far
  cadPick = null,
  // a stored dimension's point dragged: (id, index, point, continuing)
  onDimensionPoint,
}) {
  const unit = useMeasurementUnit();
  const shown = (id) => !hiddenLayers.includes(id);
  const svg = useRef(),
    drag = useRef(null),
    wallClickPoint = useRef(null),
    pendingRoom = useRef(null),
    rfBoxDraft = useRef(null),
    rfMarquee = useRef(null),
    [wallStart, setWallStart] = useState(null),
    // continuous wall drawing: where the chain began, the snapped pointer, typed dimensions
    [chainStart, setChainStart] = useState(null),
    [wallCursor, setWallCursor] = useState(null),
    [measureCursor, setMeasureCursor] = useState(null),
    [arcCursor, setArcCursor] = useState(null),
    [typed, setTyped] = useState(""),
    [poly, setPoly] = useState([]),
    [polyCursor, setPolyCursor] = useState(null),
    // rectangle being drawn: press at one corner, drag to the opposite corner
    [rectDraft, setRectDraft] = useState(null),
    // the DAS part or antenna under the pointer while drawing a cable
    [hoverId, setHoverId] = useState(null),
    // where the wall being split would be cut, under the pointer
    [splitCursor, setSplitCursor] = useState(null),
    // Cable tool: the pointer (snapped) and the compatible port it is pulled onto
    [cableCursor, setCableCursor] = useState(null),
    [routePreview, setRoutePreview] = useState(null),
    [tidyPreview, setTidyPreview] = useState(null),
    [cableEditMode, setCableEditMode] = useState("move");
  const root = useRef(null);
  const cableKeys = useRef(null);
  const cancelMarquee = () => {
    for (const gesture of [pendingRoom.current, rfBoxDraft.current]) {
      const target = gesture?.target || svg.current;
      if (gesture && target?.hasPointerCapture?.(gesture.pointerId)) target.releasePointerCapture(gesture.pointerId);
    }
    pendingRoom.current = null;
    rfBoxDraft.current = null;
    if (rfMarquee.current) rfMarquee.current.style.display = "none";
  };
  const rooms = plan.rooms.filter((r) => r.floorId === floorId),
    doors = plan.doors.filter((d) => d.floorId === floorId),
    windows = plan.windows.filter((w) => w.floorId === floorId),
    walls = plan.interiorWalls.filter((w) => w.floorId === floorId),
    splitTarget = splitWallId ? walls.find((w) => w.id === splitWallId) : null,
    sources = plan.sources.filter((s) => s.floorId === floorId),
    furniture = plan.furniture.filter((f) => f.floorId === floorId);
  const apLabels = wifiApLabels(plan.sources);
  const sourceLabels = new Map(sources.map((source) => {
    const count = source.dasType === "riser" ? dasPorts?.[source.id]?.total : 0;
    return [source.id, source.kind === "wifi" ? apLabels.get(source.id) :
      count > 1 ? `${source.name} · ${count} ch` : source.name];
  }));
  const equipment = useMemo(() => dasCatalogue(plan), [plan]);
  const cableLabelText = (c) => [`${c.isTap ? "tap " : ""}${formatLength(c.lengthM, unit)}`, c.floorLink].filter(Boolean).join(" · ");
  useEffect(() => {
    cancelMarquee();
    if (tool !== "polygon" && tool !== "boundary") {
      setPoly([]);
      setPolyCursor(null);
    }
    if (tool !== "wall") {
      setWallStart(null);
      setChainStart(null);
      setWallCursor(null);
      setTyped("");
    }
    if (tool !== "rectangle") setRectDraft(null);
    if (tool !== "measure") setMeasureCursor(null);
    if (tool !== "arcwall") setArcCursor(null);
    if (tool !== "dascable") setCableCursor(null);
  }, [tool]);
  useEffect(() => {
    cancelMarquee();
    setMeasureCursor(null);
    setArcCursor(null);
  }, [floorId]);
  // the shared tool switch (footer Cursor, V, the ribbon) drops what is unfinished,
  // even when the tool itself does not change
  useEffect(() => {
    if (!drawingReset) return;
    setWallStart(null);
    setChainStart(null);
    setWallCursor(null);
    setMeasureCursor(null);
    setArcCursor(null);
    setTyped("");
    setPoly([]);
    setPolyCursor(null);
    setRectDraft(null);
    setCableCursor(null);
    setHoverId(null);
  }, [drawingReset]);
  const rawLogs = getFloorLogs(plan, floorId);
  const floorImage = plan.images[floorId];
  // 100 % zoom frames what is drawn on this floor (rooms, walls, equipment) with a
  // small margin, so the building fills the screen; the imported drawing sheet
  // is framed only while nothing is drawn yet, else it stays reachable by panning
  // (bounds.extent). An empty floor shows a default 30 x 22 m area.
  const boxOf = (points) => {
    const finite = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.z));
    return finite.length
      ? {
          minX: Math.min(...finite.map((p) => p.x)),
          maxX: Math.max(...finite.map((p) => p.x)),
          minZ: Math.min(...finite.map((p) => p.z)),
          maxZ: Math.max(...finite.map((p) => p.z)),
        }
      : null;
  };
  const contentPoints = [
    ...rooms.flatMap((r) => pointsOf(r)),
    ...boundaryAreas(plan, floorId).flatMap((r) => pointsOf(r)),
    ...walls.flatMap((w) => [{ x: +w.x1, z: +w.z1 }, { x: +w.x2, z: +w.z2 }]),
    ...sources.map((s) => ({ x: +s.x, z: +s.z })),
    ...furniture.flatMap((f) => [
      { x: +f.x, z: +f.z },
      { x: +f.x + +f.width, z: +f.z + +f.depth },
    ]),
    ...(draft?.rooms || []).flatMap((r) => [
      { x: +r.x, z: +r.z },
      { x: +r.x + +r.width, z: +r.z + +r.depth },
    ]),
  ];
  const imagePoints = [];
  if (floorImage) {
    const ox = floorImage.offsetX || 0,
      oz = floorImage.offsetZ || 0;
    const w = floorImage.widthM,
      h = floorImage.heightM;
    const turn = ((floorImage.rotationDeg || 0) * Math.PI) / 180;
    for (const [cx, cz] of [
      [0, 0],
      [w, 0],
      [w, h],
      [0, h],
    ]) {
      const dx = cx - w / 2,
        dz = cz - h / 2;
      imagePoints.push({
        x: ox + w / 2 + dx * Math.cos(turn) - dz * Math.sin(turn),
        z: oz + h / 2 + dx * Math.sin(turn) + dz * Math.cos(turn),
      });
    }
  }
  const drawnBox = boxOf(contentPoints);
  const imageBox = boxOf(imagePoints);
  const box = drawnBox || imageBox || { minX: 0, maxX: 30, minZ: 0, maxZ: 22 };
  const spanX = Math.max(box.maxX - box.minX, 8),
    spanZ = Math.max(box.maxZ - box.minZ, 6);
  const margin = Math.max(1, Math.max(spanX, spanZ) * 0.04);
  const minX = (box.minX + box.maxX) / 2 - spanX / 2 - margin,
    minZ = (box.minZ + box.maxZ) / 2 - spanZ / 2 - margin,
    width = spanX + 2 * margin,
    height = spanZ + 2 * margin;
  const extent = drawnBox && imageBox ? imageBox : null;
  // AP markers and their names keep a readable size on screen (at least 14 px dot, 12 px text) on any size of
  // building: a fixed size in metres becomes a speck on a 190 m factory
  const [svgPx, setSvgPx] = useState({ w: 900, h: 600 });
  useEffect(() => {
    const el = svg.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(() => setSvgPx({ w: el.clientWidth || 900, h: el.clientHeight || 600 }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const viewport = useViewport2D({
    svgRef: svg,
    bounds: { minX, minZ, width, height, extent },
    zoom: propZoom,
    onZoom,
    onZoomCommit,
    floorId,
  });
  const { zoom, pan, setPan, viewBox: currentViewBox } = viewport;
  useEffect(() => {
    if (pendingRoom.current || rfBoxDraft.current) cancelMarquee();
  }, [currentViewBox]);
  useEffect(() => {
    const cancelOnBlur = () => cancelMarquee();
    window.addEventListener("blur", cancelOnBlur);
    return () => window.removeEventListener("blur", cancelOnBlur);
  }, []);
  const viewWidth = width / zoom,
    viewHeight = height / zoom,
    // the scroll bars cover the same range as dragging (the drawing sheet too)
    panLow = clampPan({ minX, minZ, width, height, extent }, zoom, { x: -Infinity, z: -Infinity }),
    panHigh = clampPan({ minX, minZ, width, height, extent }, zoom, { x: Infinity, z: Infinity });
  const mPerPx = Math.max(viewWidth / Math.max(svgPx.w, 1), viewHeight / Math.max(svgPx.h, 1));
  // RF marks (antennas, parts, their labels) keep one size on screen, as CAD
  // symbols do: sized from the settled zoom (the zoom state is committed once
  // after a wheel gesture, so they follow the floor during the gesture and
  // snap back after it), never smaller than RF_MIN_M on the plan. Sized from
  // the whole plan instead, a large building got symbols metres wide that
  // covered each other at every zoom.
  const apR = Math.max(RF_MIN_M, 7 * mPerPx);
  const antennaMarkers = floorAntennaMarkers(sources, apR);
  const apFont = Math.max(AP_FONT, 12 * mPerPx);
  const apStroke = Math.max(0.12, 2 * mPerPx);
  const displayCables = useMemo(() => floorCableDisplay(dasCables, apStroke * 4), [dasCables, apStroke]);
  // ---- Cable tool: ports, their connectors and port snapping ------------------
  const drawingCable = tool === "dascable";
  const selectedCable = selected?.type === "dascable" && tool === "select" ? displayCables.find((c) => c.id === selected.id) : null;
  const processedTidyRequest = useRef(null);
  useEffect(() => {
    if (!tidyRequest || tidyRequest === processedTidyRequest.current || selectedCable?.id !== tidyRequest.id) return;
    processedTidyRequest.current = tidyRequest;
    const points = tidyCablePoints(plan, tidyRequest.id);
    if (points) setTidyPreview({ id: tidyRequest.id, points });
  }, [plan, selectedCable, tidyRequest]);
  const cableToolbarState = tidyPreview && selectedCable && tidyPreview.id === selectedCable.id ? "preview" : drawingCable ? "drawing" : selectedCable ? "editing" : null;
  useEffect(() => {
    setTidyPreview((v) => v && v.id !== selected?.id ? null : v);
    if (tool !== "select" || selected?.type !== "dascable") setCableEditMode("move");
  }, [tool, selected?.id, selected?.type]);
  const transformSelectedCable = (mode, first = cableOptions?.routeFirst) => {
    const c = selectedCable && plan.cellular?.cables?.find((item) => item.id === selectedCable.id);
    const a = plan.sources.find((item) => item.id === c?.from), b = plan.sources.find((item) => item.id === c?.to);
    if (!c || !a || !b) return;
    onCableRoute?.(c.id, routeBends(mode, { floorId: a.floorId, x: +a.x, z: +a.z }, c.points || [], { floorId: b.floorId, x: +b.x, z: +b.z }, { first }));
  };
  cableKeys.current = { cableOptions, cablePoints, cableCursor, onCableOptionsChange, onCableUndoPoint, onCableCancel, onPlace };
  useEffect(() => {
    if (!drawingCable) return undefined;
    const onKey = (e) => {
      const k = cableKeys.current || {};
      const t = e.target;
      if (t?.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t?.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (t?.closest?.('[aria-modal="true"], dialog')) return;
      if ((e.key === "Tab" || e.key === "Enter") && t?.closest?.(".ribbon")) return;
      const key = e.key.toLowerCase();
      if (["d", "m", "o"].includes(key)) { e.preventDefault(); k.onCableOptionsChange?.({ routeMode: ({ d: "direct", m: "manual", o: "orthogonal" })[key] }); }
      else if (e.key === "Tab" && routingMode(k.cableOptions?.routeMode) === "orthogonal") { e.preventDefault(); k.onCableOptionsChange?.({ routeFirst: k.cableOptions?.routeFirst === "vertical" ? "horizontal" : "vertical" }); }
      else if (e.key === "Backspace" && k.cablePoints?.length) { e.preventDefault(); k.onCableUndoPoint?.(); }
      else if (e.key === "Escape") { e.preventDefault(); k.onCableCancel?.(); }
      else if (e.key === "Enter" && k.cableCursor?.spot?.choice?.status === "compatible" && k.cableCursor?.spot?.componentId) { e.preventDefault(); k.onPlace?.("dascable", { id: k.cableCursor.spot.componentId }); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [drawingCable]);
  // what a click on each port of each item on this floor would do (portChoices:
  // free / used / not for this cable), relative to the cable's start
  const cableChoices = useMemo(() => {
    if (!drawingCable) return null;
    return new Map(
      plan.sources
        .filter((s) => s.floorId === floorId && (s.kind === "das" || s.kind === "cellular"))
        .map((s) => [s.id, portChoices(plan, s.id, cableStartPort)]),
    );
  }, [drawingCable, plan, floorId, cableStartPort]);
  // the connectors as drawn: the item being picked, the start and the one under
  // the pointer open out; each spot keeps its port
  const cableGeometry = new Map();
  const cableSpots = [];
  if (cableChoices) {
    for (const source of sources) {
      const choices = cableChoices.get(source.id);
      if (!choices?.length) continue;
      const s = antennaMarkers.get(source.id) || source;
      const picking = cablePick === s.id;
      const big = picking || hoverId === s.id || cableFrom === s.id;
      const k = picking ? 1.9 : big ? 1.5 : 1;
      const endSize = apR * (picking ? 1.0 : big ? 0.75 : 0.5);
      const layout = connectorLayout(s, choices, { apR, endSize, k, bar: big && s.kind === "das" });
      for (const spot of layout.spots) {
        spot.componentId = s.id;
        spot.key = `${s.id}|${spot.choice.id}`;
        cableSpots.push(spot);
      }
      cableGeometry.set(s.id, { choices, layout, big, k, endSize });
    }
  }
  // a port is easy to hit at any zoom: its hit square is sized in screen pixels
  const portHit = (PORT_SNAP_PX / 2) * mPerPx;
  const portArgs = (spot) => ({ id: spot.componentId, port: spot.choice.id, dir: spot.choice.dir, radioUnitId: spot.choice.radioUnitId });
  // where the cable's start connector is drawn on this floor (the item's point otherwise)
  const startSpot = cableStartPort ? cableSpots.find((x) => x.componentId === cableStartPort.id && x.choice.id === cableStartPort.port) : null;
  const startItem = cableFrom ? plan.sources.find((x) => x.id === cableFrom) : null;
  const cableStart = startItem
    ? { floorId: startItem.floorId, ...(startSpot ? { x: startSpot.x, z: startSpot.z } : { x: +startItem.x, z: +startItem.z }) }
    : null;
  const lastDraftPoint = (() => {
    const last = cablePoints[cablePoints.length - 1] || cableStart;
    return last && last.floorId === floorId ? last : null;
  })();
  // the preview: the routing mode shapes the last leg to the pointer or the port
  const draftTarget = cableCursor?.spot || null;
  const draftPath =
    drawingCable && cableStart
      ? previewPath({ mode: cableOptions?.routeMode, first: cableOptions?.routeFirst, start: cableStart, points: cablePoints, cursor: cableCursor, floorId })
      : [];
  // what the chip beside the pointer says: the start, the port it would join (or
  // why not), the length, the cable type, the routing mode and route checks
  const draftInfo = (() => {
    if (!drawingCable || !cableFrom || !cableCursor || !startItem) return null;
    const mode = routingMode(cableOptions?.routeMode);
    const startChoice = portChoices(plan, startItem.id).find((c) => c.id === cableStartPort?.port);
    const info = {
      from: `${startItem.name} ${startChoice?.label || ""}`.trim(),
      fromFloor: startItem.floorId !== floorId ? plan.floors.find((f) => f.id === startItem.floorId)?.name : null,
      mode,
      cable: cableTypeLabel(plan, cableOptions?.cable),
      bends: cablePoints.length,
      target: null,
      flags: [],
    };
    const at = (x) => ({ floorId: x.floorId, x: +x.x, z: +x.z });
    if (draftTarget) {
      const other = plan.sources.find((x) => x.id === draftTarget.componentId);
      const out = cableStartPort.dir === "out";
      const fromId = out ? startItem.id : other.id;
      const toId = out ? other.id : startItem.id;
      const bends = routeBends(mode, at(startItem), cablePoints, at(other), { first: cableOptions?.routeFirst });
      const points = out ? bends : [...bends].reverse();
      info.target = { name: `${other.name} ${draftTarget.choice.label}`, ok: true };
      info.lengthM = draftLengthM(plan, { from: fromId, to: toId, points, cableId: cableOptions?.cable === "auto" ? null : cableOptions?.cable });
      info.flags = routeFlags(plan, { from: fromId, to: toId, points, mode });
    } else {
      const hoverChoice = hoverId && hoverId !== startItem.id ? cableChoices?.get(hoverId) : null;
      if (hoverChoice && !hoverChoice.some((c) => c.status === "compatible"))
        info.target = { name: plan.sources.find((x) => x.id === hoverId)?.name, ok: false, reason: (hoverChoice.find((c) => c.status === "incompatible") || hoverChoice[0])?.reason };
      info.lengthM = draftLengthM(plan, { from: startItem.id, points: cablePoints, cursor: cableCursor, floorId });
    }
    return info;
  })();
  // plan metres to pixels inside the plan box (for the chip and the port picker)
  const toScreen = (p) => {
    const el = svg.current;
    const box = root.current;
    const m = el?.getScreenCTM?.();
    if (!m || !box || !p) return null;
    const r = box.getBoundingClientRect();
    return { left: m.a * p.x + m.c * p.z + m.e - r.left, top: m.b * p.x + m.d * p.z + m.f - r.top };
  };
  const grid = Number(snapGrid) > 0 ? Number(snapGrid) : 0.5;
  const onGrid = (v) => Math.round(v / grid) * grid;
  const point = (e, shouldSnap = snap) => {
    const p = svg.current.createSVGPoint();
    p.x = e.clientX;
    p.y = e.clientY;
    const q = p.matrixTransform(svg.current.getScreenCTM().inverse());
    // Alt held: no snapping for this click
    const on = shouldSnap && !e.altKey;
    return {
      x: on ? onGrid(q.x) : q.x,
      z: on ? onGrid(q.y) : q.y,
    };
  };
  const updateRfMarquee = (start, end) => {
    const el = rfMarquee.current;
    if (!el) return;
    el.setAttribute("x", String(Math.min(start.x, end.x)));
    el.setAttribute("y", String(Math.min(start.z, end.z)));
    el.setAttribute("width", String(Math.abs(end.x - start.x)));
    el.setAttribute("height", String(Math.abs(end.z - start.z)));
    el.style.display = "block";
  };
  const beginSelectionMarquee = (e, { general = false, wallsOnly = false, modeOverride = false } = {}) => {
    const raw = point(e, false);
    rfBoxDraft.current = {
      start: raw, end: raw, general, wallsOnly, modeOverride,
      startClient: { x: e.clientX, y: e.clientY }, target: svg.current, pointerId: e.pointerId,
    };
    updateRfMarquee(raw, raw);
    svg.current.setPointerCapture(e.pointerId);
  };
  // ---- CAD snapping (walls, polygon rooms, boundary) -----------------------------
  const targets = useMemo(
    () => snapTargets(plan, floorId),
    [plan.interiorWalls, plan.rooms, plan.boundaries, floorId], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const settings = useMemo(() => snapSettings({ snap, snapGrid: grid }), [snap, grid]);
  // equipment (APs, antennas, DAS parts) and cable bends snap like drawing;
  // cable bends also onto equipment
  const equipmentTargets = useMemo(
    () => snapTargets(plan, floorId, { equipment: true }),
    [plan.interiorWalls, plan.rooms, plan.boundaries, plan.sources, floorId], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // onEquipment: also onto other equipment (cable bends); a placed or moved
  // part snaps to the building only, so parts are never stacked by accident
  const equipmentPoint = (raw, e, onEquipment = false) => {
    if (!snap || e.altKey) return raw;
    const t = onEquipment ? equipmentTargets : targets;
    const s = snapPoint(raw, t, { settings, metresPerPixel: mPerPx });
    return { x: s.x, z: s.z };
  };
  // the snapped point for a drawing tool; Shift draws straight (0 / 90 degrees),
  // Alt turns snapping off while held
  const cadPoint = (e, from) =>
    snapPoint(point(e, false), targets, {
      settings,
      metresPerPixel: mPerPx,
      from,
      ortho: e.shiftKey,
      disabled: e.altKey,
    });
  const lastCadPoint = cadPick?.points?.at(-1) ?? null;
  const measureStart = tool === "measure" && cadPick?.tool === tool ? lastCadPoint : null;
  const arcPick = tool === "arcwall" && cadPick?.tool === tool ? cadPick.points : null;
  // the Cable tool's pointer: pulled onto a compatible port within a few screen
  // pixels first (ports beat the grid); otherwise snapped like a bend (walls,
  // equipment, grid); Shift draws straight from the last point; Alt: no snapping
  // Over an item's body there is no pull: a click there means the item (its only
  // port, or the picker), never a guessed port; its ports are clicked directly.
  const cablePointAt = (e) => {
    const raw = point(e, false);
    const overBody = Boolean(e.target?.closest?.("[data-source-id]") && !e.target.closest("[data-port-status]"));
    const spot = e.altKey || overBody ? null : nearestPort(cableSpots, raw, PORT_SNAP_PX * mPerPx);
    if (spot) return { x: spot.x, z: spot.z, spot };
    let p = equipmentPoint(raw, e, true);
    if (e.shiftKey && cableFrom && lastDraftPoint) p = constrainPoint(lastDraftPoint, p);
    return { x: p.x, z: p.z, spot: null };
  };
  // the rooms the wall being drawn would create or reshape (computed on the
  // real topology engine, nothing is committed)
  const previewKey = wallStart && wallCursor ? `${wallStart.x},${wallStart.z},${wallCursor.x.toFixed(3)},${wallCursor.z.toFixed(3)}` : "";
  // the preview is one full topology transaction: it runs at low priority
  // (never delays the pointer), and on a large floor only once the pointer
  // rests for a moment
  const deferredPreviewKey = useDeferredValue(previewKey);
  const largeFloor = walls.length > 300;
  const [restingKey, setRestingKey] = useState("");
  useEffect(() => {
    if (!largeFloor) return undefined;
    const t = setTimeout(() => setRestingKey(deferredPreviewKey), 120);
    return () => clearTimeout(t);
  }, [deferredPreviewKey, largeFloor]);
  const usedPreviewKey = largeFloor ? (restingKey === previewKey ? restingKey : "") : deferredPreviewKey;
  const roomPreview = useMemo(() => {
    if (!usedPreviewKey) return null;
    const [sx, sz, cx, cz] = usedPreviewKey.split(",").map(Number);
    let n = 0;
    try {
      const result = addWalls(
        plan,
        [{ id: "__preview-wall", floorId, x1: sx, z1: sz, x2: cx, z2: cz, material: "drywall" }],
        () => `__preview-${++n}`,
      );
      if (!result.added) return null;
      const changed = new Set([...result.created.map((r) => r.id), ...result.updated]);
      return result.plan.rooms
        .filter((r) => changed.has(r.id))
        .map((r) => {
          const b = bbox(r);
          return {
            points: pointsOf(r),
            holes: r.holes,
            area: areaOf(r),
            name: r.id.startsWith("__preview") ? "" : r.name,
            label: { x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2 },
          };
        });
    } catch {
      return null;
    }
  }, [usedPreviewKey, plan, floorId]); // eslint-disable-line react-hooks/exhaustive-deps
  const endChain = () => {
    wallClickPoint.current = null;
    setWallStart(null);
    setChainStart(null);
    setTyped("");
  };
  // place the next wall of the chain; the chain ends where it closes on its start
  const placeWallTo = (end) => {
    if (!wallStart) return;
    if (Math.hypot(end.x - wallStart.x, end.z - wallStart.z) < 0.015) return;
    onPlace("wall", { x1: wallStart.x, z1: wallStart.z, x2: end.x, z2: end.z });
    setTyped("");
    if (chainStart && Math.hypot(end.x - chainStart.x, end.z - chainStart.z) < 1e-6) endChain();
    else setWallStart({ x: end.x, z: end.z });
  };
  const wallClick = (e) => {
    const p = wallClickPoint.current;
    wallClickPoint.current = null;
    if (tool !== "wall" || !p) return;
    if (e.detail > 1) {
      endChain();
      return;
    }
    if (wallStart) placeWallTo(p);
    else {
      setWallStart(p);
      setChainStart(p);
    }
  };
  // keys while drawing walls: type a length ("4.5"), length and angle ("4.5<30")
  // or an offset ("@3,2") and Enter; Backspace edits it; Esc ends the chain
  const drawKeys = useRef();
  drawKeys.current = { active: tool === "wall" && Boolean(wallStart), typed, wallStart, wallCursor, placeWallTo, endChain, unit };
  useEffect(() => {
    const onKey = (e) => {
      const k = drawKeys.current;
      const target = e.target;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      const take = () => {
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      if (e.key === "Escape" && (pendingRoom.current || rfBoxDraft.current)) {
        take();
        const pointer = pendingRoom.current || rfBoxDraft.current;
        pendingRoom.current = null;
        rfBoxDraft.current = null;
        if (rfMarquee.current) rfMarquee.current.style.display = "none";
        if (pointer.target?.hasPointerCapture?.(pointer.pointerId)) pointer.target.releasePointerCapture(pointer.pointerId);
        else if (svg.current?.hasPointerCapture?.(pointer.pointerId)) svg.current.releasePointerCapture(pointer.pointerId);
        return;
      }
      if (!k.active) return;
      if (e.key === "Escape") {
        take();
        if (k.typed) setTyped("");
        else k.endChain();
      } else if (e.key === "Enter") {
        take();
        const p = typedPoint(k.typed, k.wallStart, k.wallCursor, (v) => unitToMetres(v, k.unit));
        if (p) k.placeWallTo(p);
      } else if (e.key === "Backspace") {
        if (!k.typed) return;
        take();
        setTyped((t) => t.slice(0, -1));
      } else if (/^[\d.,<@ -]$/.test(e.key) && !e.ctrlKey && !e.metaKey) {
        take();
        setTyped((t) => (t + e.key).slice(0, 24));
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  const entity = (type, id) => ({ type, id });
  const down = (e, type, id, fromEdge = false) => {
    e.stopPropagation();
    // Room-body gestures wait for a 5 CSS-pixel move before becoming a
    // marquee. Static locks room movement only; they do not block selection.
    if (tool === "select" && type === "room" && e.button !== 0) return;
    if (tool === "select" && e.button === 0 && selectionMode !== "default") {
      beginSelectionMarquee(e, { general: true, wallsOnly: selectionMode === "walls", modeOverride: true });
      return;
    }
    if (tool === "select" && e.button === 0 && e.shiftKey && e.altKey && onWallBoxSelect) {
      beginSelectionMarquee(e, { general: true, wallsOnly: true });
      return;
    }
    const moveSelectedRoom = type === "room" && !isStatic && e.altKey && selected?.type === "room" && selected.id === id;
    if (tool === "select" && type === "room" && e.button === 0 && !fromEdge && !moveSelectedRoom) {
      pendingRoom.current = {
        id,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        pointerId: e.pointerId,
        startClient: { x: e.clientX, y: e.clientY },
        start: point(e, false),
        target: svg.current,
      };
      svg.current.setPointerCapture(e.pointerId);
      return;
    }
    // Shift+click adds to / removes from the selection (Shift on an edge drags the shape)
    if (
      tool === "select" &&
      e.shiftKey &&
      !fromEdge &&
      onToggleMulti &&
      ["wall", "room", "furniture", "source"].includes(type)
    ) {
      onToggleMulti(entity(type, id));
      return;
    }
    // the Cable tool joins the part or antenna clicked first to the one clicked next
    if (tool === "dascable" && type === "source") {
      if (e.button !== 0) return;
      // its only compatible port, or the port picker (PlannerPage: resolvePortClick)
      onPlace("dascable", { id });
      return;
    }
    // with a placing tool, a click on an existing antenna or part selects it
    // (its properties open) instead of placing something on top of it;
    // Shift + drag moves it without going back to the Select tool
    const placingMove = DAS_PLACING_TOOLS.includes(tool) && type === "source" && e.button === 0 && e.shiftKey;
    if (DAS_PLACING_TOOLS.includes(tool) && type === "source" && !placingMove) {
      onSelect(entity(type, id));
      return;
    }
    if (tool !== "select" && !placingMove) {
      background(e);
      return;
    }
    onSelect(entity(type, id));
    // the right button opens the part's menu (onContextMenu): it never drags
    if (type === "source" && e.button === 2) return;
    if (isStatic && (type === "room" || type === "boundary")) return;
    const at = point(e, false);
    const src = type === "source" ? plan.sources.find((s) => s.id === id) : null;
    drag.current = {
      type,
      id,
      origin: at,
      ...(src ? { anchor: { x: Number(src.x), z: Number(src.z) } } : {}),
      ...(src?.kind === "wifi" ? { preview: e.currentTarget } : {}),
      applied: { x: 0, z: 0 },
      pointer: { x: e.clientX, y: e.clientY },
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    if (drag.current.preview) onWifiDrag?.(true);
  };
  // grab a vertex, or an edge (vertex index -> index + 1), of a room, a
  // boundary or a wall; Shift on an edge drags the whole shape instead
  const startPartDrag = (e, type, id, index, mode, anchor) => {
    if (tool !== "select") return;
    if (mode === "edge" && e.shiftKey) {
      down(e, type, id, true);
      return;
    }
    e.stopPropagation();
    onSelect(entity(type, id));
    drag.current = {
      type: "shape-part",
      partType: type,
      id,
      index,
      mode,
      anchor,
      origin: point(e, false),
      applied: { x: 0, z: 0 },
      pointer: { x: e.clientX, y: e.clientY },
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const startCurveDrag = (e, id, control, curve) => {
    if (tool !== "select" || !onCurveEdit) return;
    e.stopPropagation();
    onSelect(entity("wall", id));
    drag.current = {
      type: "curve-control",
      id,
      control,
      curve,
      origin: point(e, false),
      pointer: { x: e.clientX, y: e.clientY },
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  // the point on the wall being split nearest to the pointer
  const splitPoint = (e) => {
    const p = point(e),
      x1 = +splitTarget.x1,
      z1 = +splitTarget.z1,
      dx = +splitTarget.x2 - x1,
      dz = +splitTarget.z2 - z1,
      len2 = dx * dx + dz * dz || 1,
      t = Math.max(0, Math.min(1, ((p.x - x1) * dx + (p.z - z1) * dz) / len2));
    return { x: x1 + dx * t, z: z1 + dz * t };
  };
  const move = (e) => {
    const panning = viewport.isPanning();
    if (drawingCable && !panning && !drag.current) {
      const c = cablePointAt(e);
      setCableCursor((old) => (old && old.x === c.x && old.z === c.z && old.spot?.key === c.spot?.key ? old : c));
    }
    if (tool === "wall" && !panning) {
      const c = cadPoint(e, wallStart);
      setWallCursor((old) =>
        old && old.x === c.x && old.z === c.z && old.kind === c.kind ? old : c,
      );
    }
    if (splitTarget && !panning) {
      setSplitCursor(splitPoint(e));
      svg.current.style.cursor = "crosshair";
      return;
    }
    if (viewport.movePan(e)) return;
    if (measureStart) {
      const { x, z } = cadPoint(e, measureStart);
      setMeasureCursor((old) => (old?.x === x && old?.z === z ? old : { x, z }));
    }
    if (arcPick?.length) {
      const { x, z } = cadPoint(e, lastCadPoint);
      setArcCursor((old) => (old?.x === x && old?.z === z ? old : { x, z }));
    }
    const candidate = pendingRoom.current;
    if (candidate && candidate.pointerId === e.pointerId) {
      if (Math.hypot(e.clientX - candidate.startClient.x, e.clientY - candidate.startClient.y) < 5) return;
      pendingRoom.current = null;
      rfBoxDraft.current = { start: candidate.start, end: candidate.start, general: candidate.shiftKey, wallsOnly: candidate.shiftKey && candidate.altKey, startClient: candidate.startClient, target: candidate.target, pointerId: candidate.pointerId };
      updateRfMarquee(candidate.start, candidate.start);
    }
    if (rfBoxDraft.current) {
      const end = point(e, false);
      rfBoxDraft.current.end = end;
      updateRfMarquee(rfBoxDraft.current.start, end);
      return;
    }
    if (rectDraft) {
      const p = point(e, rectDraft.box ? false : snap);
      setRectDraft((d) => (d ? { ...d, end: p } : d));
      return;
    }
    if ((POLY_TOOLS.includes(tool)) && poly.length) {
      const p = point(e);
      setPolyCursor((current) =>
        current?.x === p.x && current?.z === p.z ? current : p,
      );
    }
    if (!drag.current) {
      svg.current.style.cursor = e.ctrlKey
        ? "grab"
        : tool === "measure" || POLY_TOOLS.includes(tool)
          ? "crosshair"
          : "auto";
      return;
    }
    const d = drag.current;
    if (Math.hypot(e.clientX - d.pointer.x, e.clientY - d.pointer.y) < 4)
      return;
    if (d.type === "dimension-point") {
      // snapped like drawing (wall ends, crossings, on-wall, grid); Alt: free
      const c = cadPoint(e, null);
      onDimensionPoint?.(d.id, d.index, { x: c.x, z: c.z }, d.moved);
      d.moved = true;
      return;
    }
    if (d.type === "cable-segment") {
      const at = equipmentPoint(point(e, false), e, true);
      d.previewPoints = moveRouteSegment(d.route, d.index, at);
      setRoutePreview({ id: d.cableId, route: [d.route[0], ...d.previewPoints, d.route[d.route.length - 1]] });
      d.moved = true;
      return;
    }
    if (d.type === "cable-bend") {
      const at = equipmentPoint(point(e, false), e, true);
      const points = [...(d.route || []).slice(1, -1)];
      if (d.insert) points.splice(d.index, 0, { floorId, x: at.x, z: at.z });
      else if (points[d.index]) points[d.index] = { ...points[d.index], x: at.x, z: at.z };
      d.previewPoints = points;
      setRoutePreview({ id: d.cableId, route: [d.route[0], ...points, d.route[d.route.length - 1]] });
      return;
    }
    if (d.type === "curve-control") {
      const p = point(e);
      if (d.control === "radius") {
        const radius = radiusFromSagitta(d.curve.start, d.curve.end, d.curve.through, p);
        if (radius != null) onCurveEdit(d.id, { radius }, { dragging: true });
      } else onCurveEdit(d.id, { [d.control]: p }, { dragging: true });
      d.moved = true;
      return;
    }
    const p = point(e, false),
      rawX = p.x - d.origin.x,
      rawZ = p.z - d.origin.z,
      // a dragged vertex / edge lands on the grid itself, not by grid steps;
      // equipment lands on walls, wall ends, other equipment or the grid
      ax = d.anchor?.x ?? 0,
      az = d.anchor?.z ?? 0,
      dropped = d.type === "source" && d.anchor ? equipmentPoint({ x: ax + rawX, z: az + rawZ }, e) : null,
      targetX = dropped ? dropped.x - ax : snap && !e.altKey ? onGrid(ax + rawX) - ax : rawX,
      targetZ = dropped ? dropped.z - az : snap && !e.altKey ? onGrid(az + rawZ) - az : rawZ,
      dx = targetX - d.applied.x,
      dz = targetZ - d.applied.z;
    if (dx || dz) {
      if (d.preview) {
        d.preview.setAttribute("transform", "translate(" + targetX + " " + targetZ + ")");
      } else if (d.type === "shape-part")
        onMoveShapePart(d.partType, d.id, d.index, dx, dz, d.mode);
      else onMove(d.type, d.id, dx, dz);
      d.applied = { x: targetX, z: targetZ };
      d.moved = true;
    }
  };
  const startPan = (e) => {
    if (!viewport.beginPan(e)) return;
    if (measureStart) setMeasureCursor(null);
    if (arcPick) setArcCursor(null);
    svg.current.style.cursor = "grabbing";
    svg.current.setPointerCapture(e.pointerId);
  };
  const up = (e) => {
    if (e?.type === "pointercancel") wallClickPoint.current = null;
    if (measureStart && e?.type === "pointercancel") setMeasureCursor(null);
    const candidate = pendingRoom.current;
    if (candidate && (!e || candidate.pointerId === e.pointerId)) {
      pendingRoom.current = null;
      const cancelled = e?.type === "pointercancel";
      if (!cancelled && !rfBoxDraft.current) {
        if (candidate.shiftKey) onToggleMulti?.(entity("room", candidate.id));
        else onSelect(entity("room", candidate.id));
      }
      if (e && candidate.target.hasPointerCapture?.(e.pointerId)) candidate.target.releasePointerCapture(e.pointerId);
      if (cancelled) return;
      // A marquee activated from this room is completed by the shared path below.
      if (!rfBoxDraft.current) return;
    }
    const ended = drag.current;
    drag.current = null;
    if (ended?.previewPoints && e?.type !== "pointercancel") {
      if (ended.type === "cable-segment") onCableRoute?.(ended.cableId, ended.previewPoints);
      else onCableBend?.(ended.cableId, ended.insert ? "insert" : "move", ended.index, ended.previewPoints[ended.insert ? ended.index : ended.index]);
    }
    if (ended?.type === "cable-segment" || ended?.type === "cable-bend") setRoutePreview(null);
    if (ended?.preview) {
      onWifiDrag?.(false);
      ended.preview.removeAttribute("transform");
      const { x, z } = ended.applied;
      if (e?.type !== "pointercancel" && (x || z)) onMove(ended.type, ended.id, x, z);
    }
    if (ended?.moved) onDragEnd?.(ended.type === "shape-part" ? ended.partType : ended.type === "curve-control" ? "wall" : ended.type, ended.id);
    if (rfBoxDraft.current) {
      const draft = rfBoxDraft.current;
      rfBoxDraft.current = null;
      const cancelled = e?.type === "pointercancel";
      const end = e && !cancelled ? point(e, false) : draft.end;
      const x = Math.min(draft.start.x, end.x),
        z = Math.min(draft.start.z, end.z),
        w = Math.abs(end.x - draft.start.x),
        d = Math.abs(end.z - draft.start.z);
      if (rfMarquee.current) rfMarquee.current.style.display = "none";
      const captureTarget = draft.target || svg.current;
      if (e && captureTarget?.hasPointerCapture?.(e.pointerId)) captureTarget.releasePointerCapture(e.pointerId);
      if (!cancelled && Math.hypot(e.clientX - (draft.startClient?.x ?? e.clientX), e.clientY - (draft.startClient?.y ?? e.clientY)) >= 5) {
        const box = { minX: x, minZ: z, maxX: x + w, maxZ: z + d };
        if (draft.wallsOnly) onWallBoxSelect?.(box);
        else if (draft.general) onBoxSelect?.(box);
        else onRfBoxSelect?.(box);
      } else if (!cancelled && !draft.general) onRfBoxSelect?.(null);
      if (draft.modeOverride) onSelectionModeChange?.("default");
      return;
    }
    if (rectDraft) {
      const end = e && e.type !== "pointercancel" ? point(e, rectDraft.box ? false : snap) : rectDraft.end;
      const x = Math.min(rectDraft.start.x, end.x),
        z = Math.min(rectDraft.start.z, end.z),
        w = Math.abs(end.x - rectDraft.start.x),
        d = Math.abs(end.z - rectDraft.start.z);
      setRectDraft(null);
      if (e && svg.current.hasPointerCapture(e.pointerId))
        svg.current.releasePointerCapture(e.pointerId);
      if (rectDraft.box) {
        if (w > 0 || d > 0) {
          onBoxSelect?.({ minX: x, minZ: z, maxX: x + w, maxZ: z + d });
        }
        return;
      }
      // a click without a real drag draws nothing
      if (w >= 0.3 && d >= 0.3)
        onPlace("rectangle", { x, z, width: w, depth: d });
      return;
    }
    if (viewport.endPan(e)) {
      svg.current.style.cursor = e?.ctrlKey ? "grab" : "auto";
    }
  };
  const background = (e) => {
    if (tool === "dascable") {
      // right-click cancels (onContextMenu); a click on or near a compatible port
      // connects it; anywhere else it is a bend of the route
      if (e.button !== 0) return;
      const c = cablePointAt(e);
      if (c.spot) onPlace("dasport", portArgs(c.spot));
      else onPlace("dascable", { x: c.x, z: c.z });
      return;
    }
    const p = point(e);
    if (POLY_TOOLS.includes(tool)) {
      setPoly([...poly, p]);
      setPolyCursor(p);
      return;
    }
    if (tool === "rectangle") {
      setRectDraft({ start: p, end: p });
      svg.current.setPointerCapture(e.pointerId);
      return;
    }
    // Selection starts from empty space, floor images and non-interactive overlays.
    if (tool === "select" && selectionMode !== "default") {
      beginSelectionMarquee(e, { general: true, wallsOnly: selectionMode === "walls", modeOverride: true });
      return;
    }
    if (tool === "select" && e.shiftKey && onBoxSelect) {
      const raw = point(e, false);
      rfBoxDraft.current = { start: raw, end: raw, general: true, startClient: { x: e.clientX, y: e.clientY }, target: svg.current, pointerId: e.pointerId };
      updateRfMarquee(raw, raw);
      svg.current.setPointerCapture(e.pointerId);
      return;
    }
    // Plain drag on empty plan space is an RF-only marquee. A simple click
    // follows the same path and clears the selection when released.
    if (tool === "select" && onRfBoxSelect) {
      const raw = point(e, false);
      rfBoxDraft.current = { start: raw, end: raw, startClient: { x: e.clientX, y: e.clientY }, target: svg.current, pointerId: e.pointerId };
      updateRfMarquee(raw, raw);
      svg.current.setPointerCapture(e.pointerId);
      return;
    }
    // CAD tools take fully snapped points (ends, crossings, on-wall ...)
    if (CAD_PICK_TOOLS.includes(tool)) {
      if (tool === "measure") {
        if (e.button !== 0) return;
        setMeasureCursor(null);
      }
      if (tool === "arcwall") setArcCursor(null);
      const c = cadPoint(e, lastCadPoint);
      onPlace(tool, { x: c.x, z: c.z });
      return;
    }
    if (tool === "select") onSelect(null);
    // equipment is placed with the same snapping as it is moved
    else if (DAS_PLACING_TOOLS.includes(tool) && tool !== "circle")
      onPlace(tool, equipmentPoint(point(e, false), e));
    else onPlace(tool, p);
  };
  const finishPolygon = (endPoint = null) => {
    const last = poly[poly.length - 1];
    const candidate = endPoint && (!last || Math.hypot(endPoint.x - last.x, endPoint.z - last.z) > 0.01)
      ? [...poly, endPoint]
      : poly;
    const points = candidate.filter((q, i) =>
      i === 0 || Math.hypot(q.x - candidate[i - 1].x, q.z - candidate[i - 1].z) > 0.01,
    );
    if (
      points.length > 2 &&
      Math.hypot(points[0].x - points[points.length - 1].x, points[0].z - points[points.length - 1].z) <= 0.01
    ) points.pop();
    if ((tool === "predarea" || tool === "predexclude") && points.length >= 3) {
      onPlace(tool, { points });
    } else if (tool === "boundary" && points.length >= 3) {
      onPlace("boundary", { points });
    } else if (tool === "polygon" && points.length === 2) {
      onPlace("wall", {
        x1: points[0].x,
        z1: points[0].z,
        x2: points[1].x,
        z2: points[1].z,
      });
    } else if (tool === "polygon" && points.length >= 3) {
      onPlace("polygon", { points });
    }
    setPoly([]);
    setPolyCursor(null);
  };
  // memoised: a new array here would rebuild the whole heatmap image on every
  // pan/zoom frame
  const heatAreas = useMemo(
    () => [
      ...plan.rooms.filter((r) => r.floorId === floorId),
      ...boundaryAreas(plan, floorId),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plan.rooms, plan.boundaries, floorId],
  );
  // drawing width follows the wall thickness (0.2 m looks like before)
  const wallT = Number(plan.wallThickness) || 0.2;
  const wallCore = Math.min(0.4, Math.max(0.05, wallT * 0.6));
  // walls are drawn at their real width, but never thinner than a few pixels on screen: on a 190 m site a
  // 0.2 m wall would otherwise be a hairline (display only; the plan keeps the real thickness)
  const onScreen = (metres, minPx) => Math.max(metres, minPx * mPerPx);
  // the same merged walls as the 3D view and the ray-tracing export, coloured
  // by material like the legend
  const wallModel = useMemo(
    () => buildWalls(plan, floorId),
    [plan.rooms, plan.boundaries, plan.doors, plan.windows, plan.wallTypes, floorId],
  );
  // every wall's footprint at its real thickness with joined corners (the same
  // solids as the 3D view): merged walls are `m:<index>`, loose walls their id
  const wallShapes = useMemo(
    () => wallFootprints(floorWallSegments(plan, floorId, wallModel)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [wallModel, plan.interiorWalls, plan.wallThickness, plan.materialOverrides, floorId],
  );
  const wallIndex = useMemo(() => new Map(wallModel.map((w, i) => [w, i])), [wallModel]);
  const wallArcs = useMemo(
    () => curvedWallRuns(plan, floorId),
    [plan.interiorWalls, plan.wallThickness, plan.materialOverrides, floorId], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const drawnArcWalls = new Set(wallArcs.flatMap((run) => run.ids));
  const arcDraft = arcPick?.length === 2 && arcCursor ? arcPoints(arcPick[0], arcPick[1], arcCursor) : null;
  const shapePoints = (key) =>
    wallShapes.get(key)?.polygon.map((p) => `${p.x},${p.z}`).join(" ");
  // a wall thinner than a few pixels on screen is drawn as a line instead
  const thinOnScreen = (key, px) => (wallShapes.get(key)?.thickness ?? 0) < px * mPerPx;
  // ---- vertex / edge editing ----------------------------------------------
  // handle sizes follow the zoom so they stay grabbable
  const handleR = Math.min(0.35, Math.max(0.08, viewWidth * 0.007));
  const edgeHitW = handleR * 2.6;
  const editable = tool === "select";
  const editShapes = [
    ...(shown("boundary") ? plan.boundaries || [] : [])
      .filter((b) => b.floorId === floorId && b.points?.length >= 3)
      .map((b) => ({ type: "boundary", id: b.id, points: b.points, closed: true })),
    ...(shown("rooms") ? rooms : [])
      .filter((r) => r.shape === "polygon" || r.shape === "rectangle" || !r.shape)
      .map((r) => ({ type: "room", id: r.id, points: pointsOf(r), closed: true })),
    ...(shown("walls") ? walls : []).filter((w) => !w.curve).map((w) => ({
      type: "wall",
      id: w.id,
      points: [
        { x: +w.x1, z: +w.z1 },
        { x: +w.x2, z: +w.z2 },
      ],
      closed: false,
    })),
  ];
  const isSel = (s) => selected?.type === s.type && selected.id === s.id;
  const edgesOf = (s) =>
    s.points
      .slice(0, s.closed ? s.points.length : s.points.length - 1)
      .map((a, i) => ({ a, b: s.points[(i + 1) % s.points.length], i }));
  const edgeHits = (s) =>
    edgesOf(s).map(({ a, b, i }) => (
      <line
        key={`${s.type}-${s.id}-e${i}`}
        className={isSel(s) ? "shape-edge-hit selected" : "shape-edge-hit"}
        x1={a.x}
        y1={a.z}
        x2={b.x}
        y2={b.z}
        stroke="transparent"
        strokeWidth={edgeHitW}
        strokeLinecap="round"
        pointerEvents="stroke"
        onPointerDown={(e) => startPartDrag(e, s.type, s.id, i, "edge", a)}
      >
        <title>Drag to move this edge · Shift+drag moves the whole shape</title>
      </line>
    ));
  const selectedShape = editShapes.find(isSel);
  const selectedWallVertices = useMemo(
    () => selectedShape?.type === "wall" ? wallChainVertices(plan, selectedShape.id) : [],
    [plan.interiorWalls, selectedShape?.id, selectedShape?.type],
  );
  const selectedCurveWall = selected?.type === "wall" ? walls.find((w) => w.id === selected.id && w.curve) : null;
  const selectedCurve = selectedCurveWall?.curve;
  const selectedCurveArc = selectedCurve
    ? arcPoints(selectedCurve.start, selectedCurve.end, selectedCurve.through)
    : null;
  const curveRadiusHandle = selectedCurveArc
    ? (() => {
        const a0 = Math.atan2(selectedCurve.start.z - selectedCurve.cz, selectedCurve.start.x - selectedCurve.cx);
        const a = a0 + selectedCurveArc.sweep / 2;
        return { x: selectedCurve.cx + selectedCurve.radius * Math.cos(a), z: selectedCurve.cz + selectedCurve.radius * Math.sin(a) };
      })()
    : null;
  // ---- edge lengths ---------------------------------------------------------
  const measureFont = Math.min(0.5, Math.max(0.16, viewWidth * 0.011));
  const measureLabels = !showMeasurements
    ? []
    : [
        ...(shown("rooms") ? rooms : []).flatMap((r) =>
          r.shape === "circle"
            ? [
                {
                  key: `m-${r.id}-d`,
                  x: +r.x + +r.width / 2,
                  z: +r.z + +r.depth / 2 + measureFont * 1.4,
                  angle: 0,
                  text: `Ø ${formatLength(2 * Number(r.radius || r.width / 2), unit)}`,
                },
              ]
            : edgeMeasures(pointsOf(r)).map((m) => ({
                key: `m-${r.id}-${m.index}`,
                x: m.mid.x + m.inward.x * (wallCore / 2 + measureFont * 0.8),
                z: m.mid.z + m.inward.z * (wallCore / 2 + measureFont * 0.8),
                angle: m.angleDeg,
                text: formatLength(m.length, unit),
              })),
        ),
        ...(shown("boundary") ? plan.boundaries || [] : [])
          .filter((b) => b.floorId === floorId && b.points?.length >= 3)
          .flatMap((b) =>
            // outside the building, so they never sit on the room labels
            edgeMeasures(b.points).map((m) => ({
              key: `m-${b.id}-${m.index}`,
              x: m.mid.x - m.inward.x * (wallCore + measureFont * 0.9),
              z: m.mid.z - m.inward.z * (wallCore + measureFont * 0.9),
              angle: m.angleDeg,
              text: formatLength(m.length, unit),
              boundary: true,
            })),
          ),
        ...(shown("walls") ? walls : []).flatMap((w) =>
          edgeMeasures(
            [
              { x: w.x1, z: w.z1 },
              { x: w.x2, z: w.z2 },
            ],
            false,
          ).map((m) => ({
            key: `m-${w.id}`,
            x: m.mid.x + m.inward.x * (0.12 + measureFont * 0.7),
            z: m.mid.z + m.inward.z * (0.12 + measureFont * 0.7),
            angle: m.angleDeg,
            text: formatLength(m.length, unit),
          })),
        ),
      ];
  // names never sit on each other or on a column / AP marker
  const labelSpots = useMemo(() => {
    const AP_R = apR + apStroke / 2;
    const items = [],
      obstacles = [];
    const visibleFurniture = shown("furniture") ? furniture : [];
    const visibleSources = shown("sources") ? sources : [];
    for (const f of visibleFurniture) {
      const rect = {
        x0: +f.x,
        y0: +f.z,
        x1: +f.x + +f.width,
        y1: +f.z + +f.depth,
      };
      obstacles.push({ ...rect, owner: `f:${f.id}` });
      if (showFurnitureNames)
        items.push({
          id: `f:${f.id}`,
          text: f.name,
          fontSize: 0.4,
          priority: 1,
          preferred: { x: (rect.x0 + rect.x1) / 2, y: (rect.y0 + rect.y1) / 2 },
          anchor: rect,
        });
    }
    for (const source of visibleSources) {
      const s = antennaMarkers.get(source.id) || source;
      const rect = {
        x0: +s.x - AP_R,
        y0: +s.z - AP_R,
        x1: +s.x + AP_R,
        y1: +s.z + AP_R,
      };
      obstacles.push({ ...rect, owner: `s:${s.id}` });
      if (s.kind === "das" ? showDasNames : showWifiNames)
        items.push({
          id: `s:${s.id}`,
          text: sourceLabels.get(s.id),
          fontSize: apFont,
          priority: 2,
          preferred: null,
          anchor: rect,
        });
    }
    if (shown("sources") && showDasCableLengths) {
      for (const cable of displayCables) {
        if (!cable.anchor || !Number.isFinite(cable.lengthM)) continue;
        const { x, z: y } = cable.anchor;
        items.push({
          id: `c:${cable.id}`,
          text: cableLabelText(cable),
          fontSize: apFont * 0.85,
          priority: 3,
          preferred: { x, y: y - apFont * 0.7 },
          anchor: { x0: x, y0: y, x1: x, y1: y },
        });
      }
    }
    return layoutLabels(items, obstacles);
  }, [furniture, sources, antennaMarkers, hiddenLayers, showFurnitureNames, showWifiNames, showDasNames, showDasCableLengths, displayCables, unit, apR, apFont, apStroke]);
  const ranges = getMetricRanges(plan, metric);
  const color = (value) => getMetricColor(value, ranges);
  const cells = logGrid
    ? getLogGridCells({
        logs: rawLogs,
        rooms,
        gridSize,
        aggregation,
        metric,
        ranges,
      })
    : [];
  const opening = (item, i, type) => {
    const lone = item.wallId ? walls.find((w) => w.id === item.wallId) : null;
    const r = lone ? null : rooms.find((r) => r.id === item.roomId);
    if (!r && !lone) return null;
    const b = r ? bbox(r) : null,
      off = +item.offset,
      w = +item.width;
    let x1, x2, z1, z2;
    // on a loose wall: `offset` runs from the wall's first end
    if (lone) {
      const len = Math.hypot(lone.x2 - lone.x1, lone.z2 - lone.z1) || 1;
      const ux = (lone.x2 - lone.x1) / len,
        uz = (lone.z2 - lone.z1) / len;
      x1 = +lone.x1 + ux * off;
      z1 = +lone.z1 + uz * off;
      x2 = x1 + ux * w;
      z2 = z1 + uz * w;
    } else
    // polygon rooms have no sides: the opening sits on edge i (vertex i -> i + 1)
    if (r.shape !== "rectangle" && Number.isInteger(+item.edgeIndex)) {
      const pts = pointsOf(r),
        a = pts[+item.edgeIndex % pts.length],
        c = pts[(+item.edgeIndex + 1) % pts.length],
        len = Math.hypot(c.x - a.x, c.z - a.z) || 1;
      const ux = (c.x - a.x) / len,
        uz = (c.z - a.z) / len;
      x1 = a.x + ux * off;
      z1 = a.z + uz * off;
      x2 = x1 + ux * w;
      z2 = z1 + uz * w;
    } else
    switch (item.wallSide) {
      case "north":
        x1 = b.minX + off;
        x2 = x1 + w;
        z1 = z2 = b.minZ;
        break;
      case "south":
        x1 = b.minX + off;
        x2 = x1 + w;
        z1 = z2 = b.maxZ;
        break;
      case "west":
        z1 = b.minZ + off;
        z2 = z1 + w;
        x1 = x2 = b.minX;
        break;
      default:
        z1 = b.minZ + off;
        z2 = z1 + w;
        x1 = x2 = b.maxX;
    }
    return (
      <line
        key={item.id}
        x1={x1}
        y1={z1}
        x2={x2}
        y2={z2}
        stroke={item.needsReview ? "#a21caf" : type === "door" ? "#b45309" : "#0ea5e9"}
        strokeWidth=".28"
        strokeDasharray={item.needsReview ? ".3 .15" : undefined}
        onPointerDown={(e) => down(e, type, item.id)}
      />
    );
  };
  return (
    <div className="plan2d" ref={root}>
      <CableContextToolbar
        state={cableToolbarState}
        snap={snap}
        onSnap={() => onSnapChange?.(!snap)}
        onUndo={onCableUndoPoint}
        undoDisabled={!cablePoints.length}
        onCancel={onCableCancel}
        length={draftInfo?.lengthM}
        hasPreview={Boolean(cableCursor && Number.isFinite(draftInfo?.lengthM))}
        options={cableOptions}
        onOptionsChange={(fields) => onCableOptionsChange?.(fields)}
        cable={selectedCable}
        editMode={cableEditMode}
        onEditMode={setCableEditMode}
        onOrthogonal={() => transformSelectedCable("orthogonal")}
        onFlip={() => transformSelectedCable("orthogonal", cableOptions?.routeFirst === "vertical" ? "horizontal" : "vertical")}
        onStraighten={() => transformSelectedCable("direct")}
        onTidy={() => { const points = tidyCablePoints(plan, selectedCable?.id); if (points) setTidyPreview({ id: selectedCable.id, points }); }}
        onDelete={() => onCableDelete?.()}
        onApplyTidy={() => { onCableRoute?.(tidyPreview.id, tidyPreview.points); setTidyPreview(null); }}
        onCancelTidy={() => setTidyPreview(null)}
        hasBends={(selectedCable?.route?.length || 0) > 2}
        unit={unit}
      />
      {cableToolbarState === "drawing" && cableFrom && <NearestConnections list={nearConnections} onConnect={onConnectNear} unit={unit} onPlan />}
      {wifiCablingMessage && <div className={`map-status${plan.cabling?.racks?.length ? " error" : ""}`} role="status">{wifiCablingMessage}</div>}
      {shown("compass") && <PlanCompass alignment={plan.alignment} />}
      {(poly.length > 0 || wallStart || tool === "rectangle" || splitTarget) && (
        <div className="plan-canvas-actions">
          {splitTarget && (
            <>
              <span>Click on the wall where it should split · Esc cancels</span>
              <button onClick={() => onSplitWallCancel?.()}>Cancel</button>
            </>
          )}
          {tool === "rectangle" && (
            <span>
              {rectDraft
                ? "Release to place the room"
                : "Press and drag from one corner to the opposite corner"}
            </span>
          )}
          {poly.length > 0 && (
            <button
              onClick={() => finishPolygon()}
              disabled={tool === "boundary" || tool === "predarea" || tool === "predexclude" ? poly.length < 3 : poly.length < 2}
            >
              Finish {tool === "boundary" ? "boundary" : tool === "predarea" ? "prediction region" : tool === "predexclude" ? "exclusion" : poly.length === 2 ? "wall" : "room"} ({poly.length})
            </button>
          )}
          {poly.length > 0 && (
            <span>Click to add points · double-click to finish</span>
          )}
          {wallStart && (
            <span>
              Click the next corner · double-click, Esc or right-click to finish · type a length (4.5), length&lt;angle (4.5&lt;30) or @dx,dz then Enter · Shift straight · Alt no snap
            </span>
          )}
          {wallStart && <button onClick={endChain}>End walls</button>}
        </div>
      )}
      <svg
        ref={svg}
        className="plan-svg"
        viewBox={currentViewBox}
        onPointerDownCapture={(e) => {
          wallClickPoint.current = null;
          if (splitTarget && !e.ctrlKey && e.button === 0) {
            // the click says where the wall splits; nothing else is picked
            e.preventDefault();
            e.stopPropagation();
            onSplitWallAt?.(splitPoint(e));
            setSplitCursor(null);
            return;
          }
          startPan(e);
          if (tool === "wall") {
            e.stopPropagation();
            if (e.button !== 0 || e.ctrlKey) return;
            const { x, z } = cadPoint(e, wallStart);
            wallClickPoint.current = { x, z };
            // Keep both clicks on the SVG when the first one adds a wall under the pointer.
            e.currentTarget.setPointerCapture(e.pointerId);
          }
        }}
        onClick={wallClick}
        onWheel={viewport.handleWheel}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onLostPointerCapture={(event) => { if (pendingRoom.current || drag.current?.preview || rfBoxDraft.current || viewport.isPanning()) up({ type: "pointercancel", pointerId: event.pointerId }); }}
        onPointerLeave={() => {
          if (tool === "wall") setWallCursor(null);
          if (measureStart) setMeasureCursor(null);
          if (arcPick) setArcCursor(null);
          if (drawingCable) setCableCursor(null);
        }}
        onContextMenu={(e) => {
          if (tool === "wall" && wallStart) {
            e.preventDefault();
            endChain();
          }
          // right-click: the unfinished cable route is dropped (completed cables stay)
          if (drawingCable && (cableFrom || cablePick || cablePoints.length)) {
            e.preventDefault();
            onCableCancel?.();
          }
        }}
        onDoubleClick={(e) => {
          if (
            (POLY_TOOLS.includes(tool)) &&
            (e.target === svg.current || e.target.dataset.background)
          ) {
            e.preventDefault();
            finishPolygon(point(e));
          }
        }}
        onPointerDown={(e) => {
          if (e.target === svg || e.target.dataset.background || tool === "select") background(e);
        }}
      >
        <defs>
          <pattern id="grid" width="1" height="1" patternUnits="userSpaceOnUse">
            <path
              d="M 1 0 L 0 0 0 1"
              fill="none"
              stroke="#dce5e4"
              strokeWidth=".035"
            />
          </pattern>
        </defs>
        <rect
          data-background="true"
          x={minX}
          y={minZ}
          width={width}
          height={height}
          fill="#f8fbfa"
        />
        {shown("grid") && (
          <rect
            data-background="true"
            x={minX}
            y={minZ}
            width={width}
            height={height}
            fill="url(#grid)"
          />
        )}
        {floorImage && shown("image") && <FloorDrawing image={floorImage} />}
        {heatmap && (
          <Heatmap2D
            cells={predictions}
            rooms={heatAreas}
            opacity={heatmapOpacity}
            ranges={predictions[0]?.ranges}
            asyncWifi={wifiHeatmap}
            holdKey={floorId}
          />
        )}
        {/* With the Rooms layer hidden a room is still picked by a click: its
            area is drawn clear (outlined amber while selected) instead of green */}
        {rooms.map((r) => {
          const visible = shown("rooms");
          const isSelected = selected?.type === "room" && selected.id === r.id;
          if (!visible && tool !== "select") return null;
          return (
          <g
            key={r.id}
            onPointerDown={(e) => down(e, "room", r.id)}
            className={isStatic ? "draggable static-object" : "draggable"}
            data-room-hidden={visible ? undefined : "true"}
          >
            <path
              d={roomPath(r)}
              fillRule="evenodd"
              fill={!visible ? "transparent" : isSelected ? "#7dd3c7" : "#bde9df"}
              fillOpacity={visible ? (heatmap ? 0.35 : 0.78) : undefined}
              stroke={!visible ? (isSelected ? "#f59e0b" : "none") : r.needsReview ? "#f59e0b" : "none"}
              strokeWidth={!visible ? (isSelected ? onScreen(0.05, 2.5) : undefined) : r.needsReview ? 0.12 : undefined}
              strokeDasharray={visible && r.needsReview ? ".5 .3" : undefined}
            ><title>Click to select · drag to select RF equipment · Alt+drag a selected room to move it</title></path>
            {visible && showRoomNames && (
              <text
                x={+r.x + +r.width / 2}
                y={+r.z + +r.depth / 2}
                textAnchor="middle"
                dominantBaseline="middle"
                fontSize=".65"
                fill="#193c39"
                pointerEvents="none"
              >
                {r.name}
              </text>
            )}
          </g>
          );
        })}
        {(shown("walls")
          ? wallModel
          : []
        )
          .filter(
            (w) =>
              shown("boundary") || !w.owners.every((o) => o.type === "boundary"),
          )
          .map((w, i) => {
            const boundaryWall = w.owners.some((o) => o.type === "boundary");
            const key = `m:${wallIndex.get(w)}`;
            // a room's outline wall picks that room (the walls drawn by hand are picked below)
            const ownerRoom = tool === "select" ? w.owners.find((o) => o.type === "room") : null;
            const pick = ownerRoom
              ? { pointerEvents: "visiblePainted", className: "draggable", onPointerDown: (e) => down(e, "room", ownerRoom.id) }
              : { pointerEvents: "none" };
            if (wallShapes.has(key) && !thinOnScreen(key, boundaryWall ? 5 : 4))
              return (
                <polygon
                  key={`wall-${i}`}
                  {...pick}
                  points={shapePoints(key)}
                  fill={materialColors[w.material] || materialColors.drywall}
                  stroke={boundaryWall ? "#1f3f3a" : "#435b60"}
                  strokeWidth={onScreen(0.02, boundaryWall ? 1.4 : 1)}
                  strokeLinejoin="miter"
                />
              );
            return (
          <g key={`wall-${i}`} {...pick}>
            <line
              x1={w.a.x}
              y1={w.a.z}
              x2={w.b.x}
              y2={w.b.z}
              stroke={w.owners.some((o) => o.type === "boundary") ? "#1f3f3a" : "#435b60"}
              strokeWidth={onScreen(wallCore * (w.owners.some((o) => o.type === "boundary") ? 1.9 : 1.35), w.owners.some((o) => o.type === "boundary") ? 5 : 4)}
              strokeLinecap="square"
            />
            <line
              x1={w.a.x}
              y1={w.a.z}
              x2={w.b.x}
              y2={w.b.z}
              stroke={materialColors[w.material] || materialColors.drywall}
              strokeWidth={onScreen(wallCore, w.owners.some((o) => o.type === "boundary") ? 3 : 2.4)}
              strokeLinecap="square"
            />
          </g>
            );
          })}
        {editable && (
          <g className="shape-edit-edges">
            {editShapes
              .filter((s) => s.type !== "wall" && !isSel(s))
              .flatMap(edgeHits)}
            {selectedShape && selectedShape.type !== "wall" && edgeHits(selectedShape)}
          </g>
        )}
        {(shown("walls") ? walls : []).filter((w) => !drawnArcWalls.has(w.id)).map((w) => {
          const isSelected = selected?.type === "wall" && selected.id === w.id;
          if (wallShapes.has(w.id) && !thinOnScreen(w.id, 4))
            return (
              <g key={w.id} className="draggable" onPointerDown={(e) => down(e, "wall", w.id)}>
                <polygon
                  points={shapePoints(w.id)}
                  fill={materialColors[w.material] || materialColors.drywall}
                  stroke={isSelected ? "#f59e0b" : "#435b60"}
                  strokeWidth={isSelected ? onScreen(0.05, 2.5) : onScreen(0.02, 1)}
                  strokeLinejoin="miter"
                />
              </g>
            );
          return (
          <g key={w.id} className="draggable" onPointerDown={(e) => down(e, "wall", w.id)}>
            <line
              x1={w.x1}
              y1={w.z1}
              x2={w.x2}
              y2={w.z2}
              stroke={
                selected?.type === "wall" && selected.id === w.id
                  ? "#f59e0b"
                  : "#435b60"
              }
              strokeWidth={onScreen(0.21, 4)}
            />
            <line
              x1={w.x1}
              y1={w.z1}
              x2={w.x2}
              y2={w.z2}
              stroke={materialColors[w.material] || materialColors.drywall}
              strokeWidth={onScreen(0.15, 2.4)}
            />
          </g>
          );
        })}
        {shown("walls") && wallArcs.map((run) => {
          const isSelected = selectedCurve?.id === run.curveId || multi.some((item) => item.type === "wall" && run.ids.includes(item.id));
          const width = onScreen(run.thickness, 2.4);
          return (
            <g key={run.ids[0]} className="draggable curved-wall" onPointerDown={(e) => down(e, "wall", run.ids[0])}>
              <path d={run.path} fill="none" stroke={isSelected ? "#f59e0b" : "#435b60"} strokeWidth={width + onScreen(0.025, isSelected ? 3 : 1.6)} />
              <path d={run.path} fill="none" stroke={materialColors[run.material] || materialColors.drywall} strokeWidth={width} />
            </g>
          );
        })}
        {multi.length > 0 && (
          <g pointerEvents="none" className="multi-selection">
            {multi.map((m) => {
              if (m.type === "wall") {
                if (drawnArcWalls.has(m.id)) return null;
                const pts = shapePoints(m.id);
                const w = walls.find((x) => x.id === m.id);
                if (pts)
                  return <polygon key={`ms-${m.id}`} points={pts} fill="none" stroke="#f59e0b" strokeWidth={onScreen(0.06, 2.5)} />;
                return w ? (
                  <line key={`ms-${m.id}`} x1={w.x1} y1={w.z1} x2={w.x2} y2={w.z2} stroke="#f59e0b" strokeWidth={onScreen(0.25, 5)} strokeOpacity=".7" />
                ) : null;
              }
              if (m.type === "room") {
                const r = rooms.find((x) => x.id === m.id);
                return r ? (
                  <path key={`ms-${m.id}`} d={roomPath(r)} fill="rgba(245,158,11,.12)" stroke="#f59e0b" strokeWidth={onScreen(0.05, 2)} strokeDasharray={`${5 * mPerPx} ${3 * mPerPx}`} />
                ) : null;
              }
              const f = m.type === "furniture" ? furniture.find((x) => x.id === m.id) : null;
              if (f)
                return <rect key={`ms-${m.id}`} x={f.x} y={f.z} width={f.width} height={f.depth} fill="none" stroke="#f59e0b" strokeWidth={onScreen(0.05, 2)} />;
              const s = m.type === "source" ? plan.sources.find((x) => x.id === m.id) : null;
              return s ? <circle key={`ms-${m.id}`} cx={s.x} cy={s.z} r={onScreen(0.4, 10)} fill="none" stroke="#f59e0b" strokeWidth={onScreen(0.05, 2)} /> : null;
            })}
          </g>
        )}
        {(plan.dimensions || [])
          .filter((d) => d.floorId === floorId && d.kind)
          .map((d) => {
            // an angle or an area kept on the plan
            const on = selected?.type === "dimension" && selected.id === d.id;
            const colour = on ? "#f59e0b" : "#1d4ed8";
            const pts = dimensionPoints(d);
            const v = dimensionValue(d);
            const font = Math.max(0.2, 11 * mPerPx);
            const sw = onScreen(0.02, 1.2);
            let label = null;
            let shape = null;
            if (v.kind === "angle" && pts.length === 3 && v.value != null) {
              const [a, c, b] = pts;
              const r = Math.min(Math.hypot(a.x - c.x, a.z - c.z), Math.hypot(b.x - c.x, b.z - c.z), onScreen(0.8, 30));
              const a0 = Math.atan2(a.z - c.z, a.x - c.x),
                a1 = Math.atan2(b.z - c.z, b.x - c.x);
              let sweep = a1 - a0;
              while (sweep > Math.PI) sweep -= 2 * Math.PI;
              while (sweep < -Math.PI) sweep += 2 * Math.PI;
              const end = { x: c.x + r * Math.cos(a1), z: c.z + r * Math.sin(a1) };
              const start = { x: c.x + r * Math.cos(a0), z: c.z + r * Math.sin(a0) };
              const mid = a0 + sweep / 2;
              shape = (
                <>
                  <polyline points={`${a.x},${a.z} ${c.x},${c.z} ${b.x},${b.z}`} fill="none" stroke={colour} strokeWidth={sw} />
                  <path d={`M${start.x},${start.z} A${r},${r} 0 0 ${sweep > 0 ? 1 : 0} ${end.x},${end.z}`} fill="none" stroke={colour} strokeWidth={sw} />
                </>
              );
              label = { x: c.x + (r + font) * Math.cos(mid), z: c.z + (r + font) * Math.sin(mid), text: `${v.value.toFixed(1)}°` };
            } else if (v.kind === "area" && pts.length >= 3) {
              shape = (
                <polygon points={pts.map((p) => `${p.x},${p.z}`).join(" ")} fill="rgba(29,78,216,.08)" stroke={colour}
                  strokeWidth={sw} strokeDasharray={`${4 * mPerPx} ${3 * mPerPx}`} />
              );
              const cx = pts.reduce((t, p) => t + p.x, 0) / pts.length,
                cz = pts.reduce((t, p) => t + p.z, 0) / pts.length;
              label = { x: cx, z: cz, text: `${formatArea(v.value, unit, 2)} · ${formatLength(v.perimeter, unit)}` };
            }
            if (!shape) return null;
            return (
              <g key={`dimk-${d.id}`} className="dimension" onPointerDown={(e) => down(e, "dimension", d.id)}>
                {shape}
                {label && (
                  <text x={label.x} y={label.z} fontSize={font} fill={colour} textAnchor="middle" dominantBaseline="middle" pointerEvents="none">
                    {d.name ? `${d.name}: ` : ""}
                    {label.text}
                  </text>
                )}
              </g>
            );
          })}
        {(plan.dimensions || [])
          .filter((d) => d.floorId === floorId && !d.kind)
          .map((d) => {
            const len = Math.hypot(d.x2 - d.x1, d.z2 - d.z1);
            if (!(len > 0)) return null;
            const ux = (d.x2 - d.x1) / len,
              uz = (d.z2 - d.z1) / len;
            const tick = onScreen(0.15, 6);
            const font = Math.max(0.2, 11 * mPerPx);
            const on = selected?.type === "dimension" && selected.id === d.id;
            const colour = on ? "#f59e0b" : "#1d4ed8";
            let angle = (Math.atan2(uz, ux) * 180) / Math.PI;
            if (angle > 90 || angle < -90) angle += 180;
            const mx = (+d.x1 + +d.x2) / 2 - uz * font * 0.9,
              mz = (+d.z1 + +d.z2) / 2 + ux * font * 0.9;
            return (
              <g key={`dim-${d.id}`} className="dimension" onPointerDown={(e) => down(e, "dimension", d.id)}>
                <line x1={d.x1} y1={d.z1} x2={d.x2} y2={d.z2} stroke="transparent" strokeWidth={onScreen(0.3, 10)} />
                <line x1={d.x1} y1={d.z1} x2={d.x2} y2={d.z2} stroke={colour} strokeWidth={onScreen(0.02, 1.2)} />
                {[
                  [+d.x1, +d.z1],
                  [+d.x2, +d.z2],
                ].map(([x, z], i) => (
                  <line key={i} x1={x - uz * tick} y1={z + ux * tick} x2={x + uz * tick} y2={z - ux * tick} stroke={colour} strokeWidth={onScreen(0.02, 1.2)} />
                ))}
                <text
                  x={mx}
                  y={mz}
                  fontSize={font}
                  fill={colour}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  transform={`rotate(${angle} ${mx} ${mz})`}
                  pointerEvents="none"
                >
                  {d.name ? `${d.name}: ` : ""}
                  {formatLength(len, unit)}
                </text>
              </g>
            );
          })}
        {/* the selected dimension's points: drag one to edit the measurement */}
        {selected?.type === "dimension" && tool === "select" && onDimensionPoint && (() => {
          const d = (plan.dimensions || []).find((x) => x.id === selected.id && x.floorId === floorId);
          if (!d) return null;
          return (
            <g className="dimension-handles">
              {dimensionPoints(d).map((p, i) => (
                <circle key={i} cx={p.x} cy={p.z} r={onScreen(0.1, 5)} fill="#fff" stroke="#f59e0b" strokeWidth={onScreen(0.03, 1.5)}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    drag.current = { type: "dimension-point", id: d.id, index: i, pointer: { x: e.clientX, y: e.clientY }, moved: false };
                    e.currentTarget.setPointerCapture(e.pointerId);
                  }}>
                  <title>Drag to move this point (snaps to walls; Alt: free)</title>
                </circle>
              ))}
            </g>
          );
        })()}
        {/* prediction regions and exclusions drawn for this floor (Prediction workspace) */}
        {[...(plan.rf?.predictionArea?.polygons || []).map((p) => [p, false]), ...(plan.rf?.predictionArea?.excludePolygons || []).map((p) => [p, true])]
          .filter(([p]) => p.floorId === floorId && p.points?.length >= 3)
          .map(([p, excluded]) => (
            <polygon key={`pa-${p.id}`} className="prediction-region" pointerEvents="none"
              points={p.points.map((q) => `${q.x},${q.z}`).join(" ")}
              fill={excluded ? "rgba(192,57,43,.08)" : "rgba(31,138,76,.06)"} stroke={excluded ? "#c0392b" : "#1f8a4c"}
              strokeWidth={onScreen(0.03, 1.5)} strokeDasharray={`${6 * mPerPx} ${4 * mPerPx}`} />
          ))}
        {tool !== "measure" && cadPick?.points?.length > 0 && (
          <g pointerEvents="none" className="cad-pick">
            {arcDraft ? (
              <path d={wallArcPath(arcPick[0], arcPick[1], arcDraft.radius, arcDraft.sweep)} fill="none" stroke="#2563eb" strokeWidth={onScreen(0.04, 2)} />
            ) : (cadPick.points.length > 1 || arcPick?.length === 1 && arcCursor) && (
              <polyline
                points={(arcPick?.length === 1 && arcCursor ? [...arcPick, arcCursor] : cadPick.points).map((q) => `${q.x},${q.z}`).join(" ")}
                fill="none"
                stroke="#2563eb"
                strokeWidth={onScreen(0.03, 1.5)}
                strokeDasharray={`${4 * mPerPx} ${3 * mPerPx}`}
              />
            )}
            {cadPick.points.map((q, i) => (
              <circle key={`cp-${i}`} cx={q.x} cy={q.z} r={onScreen(0.08, 4)} fill="#2563eb" />
            ))}
          </g>
        )}
        {(shown("openings") ? doors : []).map((d, i) => opening(d, i, "door"))}
        {(shown("openings") ? windows : []).map((w, i) => opening(w, i, "window"))}
        {logGrid &&
          logsVisible &&
          cells.map((c) => (
            <rect
              key={c.id}
              x={c.x - c.width / 2}
              y={c.z - c.depth / 2}
              width={c.width}
              height={c.depth}
              fill={c.color}
              opacity=".67"
            >
              <title>{`${metric}: ${c.value?.toFixed(1)} · ${c.samples} samples`}</title>
            </rect>
          ))}
        {!logGrid &&
          logsVisible &&
          rawLogs.map((l) => (
            <circle
              key={l.id}
              cx={l.x}
              cy={l.z}
              r=".18"
              fill={color(l[metric])}
              stroke="white"
              strokeWidth=".05"
            >
              <title>{`${metric}: ${l[metric] ?? "N/A"}`}</title>
            </circle>
          ))}
        {(shown("furniture") ? furniture : []).map((f) => (
          <g
            key={f.id}
            onPointerDown={(e) => down(e, "furniture", f.id)}
            className="draggable"
          >
            <rect
              x={f.x}
              y={f.z}
              width={f.width}
              height={f.depth}
              rx=".1"
              fill="#b79d79"
              stroke="#735c3c"
              strokeWidth=".06"
            />
            {showFurnitureNames && (
              <text
                x={labelSpots[`f:${f.id}`]?.x ?? +f.x + f.width / 2}
                y={labelSpots[`f:${f.id}`]?.y ?? +f.z + f.depth / 2}
                fontSize=".4"
                textAnchor="middle"
                dominantBaseline="middle"
                className="plan-label"
                pointerEvents="none"
              >
                {f.name}
              </text>
            )}
          </g>
        ))}
        {draft && (
          <g className="trace-preview" pointerEvents="none">
            {draft.rooms.map((r) => (
              <rect
                key={r.id}
                x={r.x}
                y={r.z}
                width={r.width}
                height={r.depth}
                fill="#a78bfa"
                fillOpacity=".24"
                stroke="#6d28d9"
                strokeWidth=".15"
                strokeDasharray=".35 .18"
              />
            ))}
            {draft.walls.map((w) => (
              <line
                key={w.id}
                x1={w.x1}
                y1={w.z1}
                x2={w.x2}
                y2={w.z2}
                stroke="#6d28d9"
                strokeWidth=".2"
                strokeDasharray=".4 .18"
              />
            ))}
            {draft.furniture.map((f) => (
              <rect
                key={f.id}
                x={f.x}
                y={f.z}
                width={f.width}
                height={f.depth}
                fill="#f59e0b"
                fillOpacity=".3"
                stroke="#b45309"
                strokeWidth=".12"
                strokeDasharray=".3 .15"
              />
            ))}
          </g>
        )}
        {shown("sources") &&
          displayCables.map((c) => {
            const on = selected?.type === "dascable" && selected.id === c.id;
            const colour = on ? "#e8790a" : c.otherFloor ? "#1d4ed8" : "#7c3aed";
            const lengthSpot = showDasCableLengths && labelSpots[`c:${c.id}`];
            const standaloneLabel = (on && c.floorLink) || (c.isTap ? "tap" : "");
            const labelSpot = lengthSpot || (standaloneLabel && c.anchor && { x: c.anchor.x, y: c.anchor.z - apFont * 0.7 });
            const eirpKey = eirpMarks?.cables?.get(c.id);
            const eirpOn = Boolean(eirpKey) && eirpMarks.active === eirpKey;
            return (
              <g key={c.id} data-das-cable-id={c.id} data-eirp-change={eirpKey || undefined} display={designPreview && !designPreview.keptCables.has(c.id) ? "none" : undefined} onPointerDown={(e) => {
                e.stopPropagation();
                if (e.button === 0 && tool === "select" && selected?.id === c.id && cableEditMode === "add" && onCableBend && c.route?.length > 1) {
                  const p = equipmentPoint(point(e, false), e, true);
                  let best = { index: 0, distance: Infinity };
                  c.route.slice(0, -1).forEach((a, index) => {
                    const b = c.route[index + 1];
                    if (a.floorId !== floorId || b.floorId !== floorId) return;
                    const dx = b.x - a.x, dz = b.z - a.z, denom = dx * dx + dz * dz;
                    const t = denom ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / denom)) : 0;
                    const distance = Math.hypot(p.x - a.x - t * dx, p.z - a.z - t * dz);
                    if (distance < best.distance) best = { index, distance };
                  });
                  if (Number.isFinite(best.distance)) {
                    onCableBend(c.id, "insert", best.index, { floorId, x: p.x, z: p.z });
                    setCableEditMode("move");
                  }
                } else if (tool === "select") onSelect(entity("dascable", c.id));
              }}>
                <title>{[
                  `${c.fromName} \u2192 ${c.toName}`,
                  c.floorLink,
                  `${c.otherFloor ? "Full inter-floor run" : "Cable length"}: ${Number.isFinite(c.lengthM) ? `${formatLength(c.lengthM, unit)}${c.estimated ? " (estimated)" : ""}` : "Unavailable"}`,
                ].filter(Boolean).join(". ")}</title>
                {c.runs.map((run, i) => (
                  <g key={i}>
                    {/* Fix EIRP: this cable's type changes (dark casing, seen on any heatmap colour;
                        the picked change orange) */}
                    {eirpKey && (
                      <polyline points={run.map((p) => `${p.x},${p.z}`).join(" ")} fill="none" pointerEvents="none"
                        stroke={eirpOn ? "#ea580c" : "#111827"} strokeOpacity={0.9}
                        strokeWidth={apStroke * (eirpOn ? 5 : 4)} strokeLinejoin="round" strokeLinecap="round" />
                    )}
                    {/* wide invisible line: easy to click */}
                    <polyline points={run.map((p) => `${p.x},${p.z}`).join(" ")} fill="none" stroke="transparent" strokeWidth={apStroke * 3.6} />
                    <polyline
                      points={run.map((p) => `${p.x},${p.z}`).join(" ")}
                      fill="none"
                      stroke={colour}
                      strokeWidth={apStroke * (on ? 2.2 : 1.5)}
                      strokeLinejoin="round"
                      strokeDasharray={c.otherFloor ? `${apR} ${apR / 2}` : undefined}
                    />
                  </g>
                ))}
                {routePreview?.id === c.id && <polyline points={routePreview.route.filter((p) => p.floorId === floorId).map((p) => `${p.x},${p.z}`).join(" ")} fill="none" stroke="#e8790a" strokeWidth={apStroke * 2} strokeDasharray={`${apR * 0.35} ${apR * 0.25}`} strokeLinejoin="round" pointerEvents="none" />}
                {tidyPreview?.id === c.id && c.route?.length > 1 && <polyline points={[c.route[0], ...tidyPreview.points, c.route[c.route.length - 1]].filter((p) => p.floorId === floorId).map((p) => `${p.x},${p.z}`).join(" ")} fill="none" stroke="#16a34a" strokeWidth={apStroke * 2} strokeDasharray={`${apR * 0.35} ${apR * 0.25}`} strokeLinejoin="round" pointerEvents="none" />}
                {labelSpot && (
                  <text x={labelSpot.x} y={labelSpot.y} fontSize={apFont * 0.85} fontWeight={600}
                    fill={on ? "#9a3412" : c.otherFloor ? "#1d4ed8" : "#5b21b6"} textAnchor="middle" dominantBaseline="middle"
                    className="plan-label das-cable-label" pointerEvents="none">
                    {lengthSpot ? cableLabelText(c) : standaloneLabel}
                  </text>
                )}
                {on && tool === "select" && onCableBend && c.route && cableEditMode !== "add" && (
                  // pull a round handle (the middle of a piece) to bend the cable there;
                  // drag a square (a bend) to move it, double-click it to take it out
                  <g className="cable-bends">
                    {(cableEditMode === "move" ? c.route.slice(0, -1) : []).map((a, i) => {
                      const b = c.route[i + 1];
                      if (a.floorId !== floorId || b.floorId !== floorId) return null;
                      if (Math.hypot(b.x - a.x, b.z - a.z) < apR * 1.5) return null;
                      const mx = (a.x + b.x) / 2,
                        mz = (a.z + b.z) / 2;
                      // an orthogonal cable's straight run moves sideways as a whole
                      const level = Math.abs(a.z - b.z) < 1e-6;
                      const plumb = Math.abs(a.x - b.x) < 1e-6;
                      if (c.routeMode === "orthogonal" && onCableRoute && (level || plumb))
                        return (
                          <g key={`m${i}`} className="cable-segment" style={{ cursor: level ? "ns-resize" : "ew-resize" }} onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            e.stopPropagation();
                            drag.current = { type: "cable-segment", cableId: c.id, index: i, route: c.route, pointer: { x: e.clientX, y: e.clientY } };
                            svg.current.setPointerCapture(e.pointerId);
                          }}>
                            <title>Drag to move this run {level ? "up or down" : "left or right"}</title>
                            <rect x={mx - apR} y={mz - apR} width={apR * 2} height={apR * 2} fill="transparent" />
                            <rect
                              x={mx - (level ? apR * 0.6 : apR * 0.22)}
                              y={mz - (level ? apR * 0.22 : apR * 0.6)}
                              width={level ? apR * 1.2 : apR * 0.44}
                              height={level ? apR * 0.44 : apR * 1.2}
                              rx={apR * 0.15}
                              fill="#fff"
                              stroke="#e8790a"
                              strokeWidth={apStroke}
                            />
                          </g>
                        );
                      return (
                        <g key={`m${i}`} className="cable-mid" onPointerDown={(e) => {
                          e.stopPropagation();
                          drag.current = { type: "cable-bend", cableId: c.id, index: i, insert: true, route: c.route, pointer: { x: e.clientX, y: e.clientY } };
                          svg.current.setPointerCapture(e.pointerId);
                        }}>
                          <title>Pull to bend the cable here</title>
                          <circle cx={mx} cy={mz} r={apR * 0.9} fill="transparent" />
                          <circle cx={mx} cy={mz} r={apR * 0.42} fill="#fff" stroke="#e8790a" strokeWidth={apStroke} />
                          <path d={`M${mx - apR * 0.2} ${mz}h${apR * 0.4}M${mx} ${mz - apR * 0.2}v${apR * 0.4}`} stroke="#e8790a" strokeWidth={apStroke * 0.8} />
                        </g>
                      );
                    })}
                    {((cableEditMode === "move" || cableEditMode === "remove") ? c.route.slice(1, -1) : []).map((p, j) =>
                      p.floorId !== floorId ? null : (
                        <g key={`b${j}`} className="cable-bend" onPointerDown={(e) => {
                          e.stopPropagation();
                          if (cableEditMode === "remove") { onCableBend(c.id, "remove", j); return; }
                          drag.current = { type: "cable-bend", cableId: c.id, index: j, insert: false, route: c.route, pointer: { x: e.clientX, y: e.clientY } };
                          svg.current.setPointerCapture(e.pointerId);
                        }} onDoubleClick={(e) => {
                          e.stopPropagation();
                          onCableBend(c.id, "remove", j);
                        }} onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onCableBend(c.id, "remove", j);
                        }}>
                          <title>Drag to move this bend; double-click or right-click to take it out</title>
                          <rect x={p.x - apR * 0.8} y={p.z - apR * 0.8} width={apR * 1.6} height={apR * 1.6} fill="transparent" />
                          <rect x={p.x - apR * 0.36} y={p.z - apR * 0.36} width={apR * 0.72} height={apR * 0.72} rx={apR * 0.1} fill="#e8790a" stroke="#fff" strokeWidth={apStroke * 0.7} />
                        </g>
                      ),
                    )}
                  </g>
                )}
              </g>
            );
          })}
        {/* Cable tool: where this cable can go, the best one with its length (a click on it connects) */}
        {drawingCable && cableFrom && cableStart?.floorId === floorId && nearConnections?.map((n, i) => (
          <g key={n.key} pointerEvents="none" data-near-connection={i}>
            {i === 0 && <line x1={cableStart.x} y1={cableStart.z} x2={n.x} y2={n.z} stroke="#15803d" strokeWidth={apStroke} strokeDasharray={`${apR / 3} ${apR / 3}`} />}
            <circle cx={n.x} cy={n.z} r={apR * (i === 0 ? 2 : 1.5)} fill="none" stroke="#15803d" strokeWidth={apStroke * (i === 0 ? 1.8 : 0.9)} />
            <text x={n.x} y={n.z + apR * 2.3 + apFont * 0.8} fontSize={apFont} textAnchor="middle" fill="#14532d" stroke="#fff" strokeWidth={apFont * 0.2} paintOrder="stroke">{formatLength(n.lengthM, unit)}</text>
          </g>
        ))}
        {/* an automatic DAS design before it is added: green, without what it replaces */}
        {designPreview && (
          <g pointerEvents="none" data-design-preview>
            {designPreview.cables.map((c) => (
              <polyline key={c.id} points={c.points.map((p) => `${p.x},${p.z}`).join(" ")} fill="none" stroke="#15803d" strokeWidth={apStroke * 1.2} strokeLinejoin="round" />
            ))}
            {designPreview.parts.map((p) => (
              <g key={p.id}>
                <EquipmentSymbol item={p} part={({ splitter: equipment.splitters, coupler: equipment.couplers, combiner: equipment.inline })[p.dasType]?.[p.partId]}
                  x={+p.x} z={+p.z} r={apR} stroke={apStroke} tint={PREVIEW_INK} />
                {showDasNames && <text x={p.x} y={p.z - apR * 0.9} fontSize={apFont * 0.8} textAnchor="middle" fill="#14532d" stroke="#fff" strokeWidth={apFont * 0.16} paintOrder="stroke">{p.name}</text>}
              </g>
            ))}
            {designPreview.antennas.map((a) => (
              <g key={a.id}>
                {/* the plan's antenna symbol (a panel shows where it points), in the colour of the new design */}
                <EquipmentSymbol item={a} x={+a.x} z={+a.z} r={apR} stroke={apStroke} tint={PREVIEW_INK} />
                {showWifiNames && <text x={a.x} y={a.z - apR * 1.4} fontSize={apFont} textAnchor="middle" fill="#14532d" stroke="#fff" strokeWidth={apFont * 0.2} paintOrder="stroke">{a.name}</text>}
                {showAntennaEirp && Number.isFinite(designPreview.eirp?.[a.id]) && (
                  <text x={a.x} y={a.z + apR + apFont * 0.75} fontSize={apFont * 0.8} fontWeight={600} textAnchor="middle" dominantBaseline="middle" fill="#14532d" stroke="#fff" strokeWidth={apFont * 0.16} paintOrder="stroke">
                    {designPreview.eirp[a.id].toFixed(1)} dBm EIRP
                  </text>
                )}
              </g>
            ))}
          </g>
        )}
        {drawingCable && cableFrom && (
          // the cable being drawn: from its start connector through the confirmed
          // bends to the pointer (or the port it snaps to), shaped by the routing mode
          <g pointerEvents="none" data-cable-preview="true">
            <polyline
              points={draftPath.map((p) => `${p.x},${p.z}`).join(" ")}
              fill="none"
              stroke={draftTarget?.choice.status === "compatible" ? "#16a34a" : "#e8790a"}
              strokeWidth={apStroke * 1.4}
              strokeLinejoin="round"
              strokeDasharray={`${apR / 1.5} ${apR / 3}`}
            />
            {cableDraft?.points.map((p, i) => (
              <rect key={i} x={p.x - apR * 0.3} y={p.z - apR * 0.3} width={apR * 0.6} height={apR * 0.6} fill="#e8790a" stroke="#fff" strokeWidth={apStroke * 0.5} />
            ))}
            {cableStart?.floorId === floorId && <circle cx={cableStart.x} cy={cableStart.z} r={apR * 0.45} fill="none" stroke="#e8790a" strokeWidth={apStroke * 1.2} />}
          </g>
        )}
        {(shown("sources") ? sources : []).map((source) => {
          const s = antennaMarkers.get(source.id) || source;
          const part = ({ splitter: equipment.splitters, coupler: equipment.couplers, combiner: equipment.inline })[s.dasType]?.[s.partId];
          // Cable tool: the connectors as drawn (connectorLayout.js), with what a click does
          const geo = cableGeometry.get(s.id) || null;
          const ports = geo ? geo.choices : null;
          // the item under the pointer and the cable's start pop out while drawing a cable
          const picking = Boolean(geo) && cablePick === s.id;
          const big = Boolean(geo) && geo.big;
          // the item whose end is being chosen is the largest, so its ends are easy to click
          const k = geo?.k || 1;
          const endSize = geo?.endSize || 0;
          // a DAS part being joined opens out into a bar: the inputs at its left end, the
          // outputs hanging below it (a coupler's through output at the right end)
          const bar = geo?.layout.bar || null;
          const showName = s.kind === "das" ? showDasNames : showWifiNames;
          const above = bar?.above || [],
            below = bar?.below || [];
          const barL = bar?.barL || 0,
            barH = bar?.barH || 0,
            bx = bar?.bx || 0,
            by = bar?.by || 0;
          const sideX = bar?.sideX;
          const shortLabel = (label) => (s.dasType === "splitter" ? label.replace(/^Out /, "") : label);
          return (
          <g
            key={s.id}
            data-source-id={s.id}
            data-optimiser-action={overlay?.replacedSources?.get(s.id) || undefined}
            opacity={overlay?.replacedSources?.has(s.id) ? 0.35 : undefined}
            display={designPreview?.removed.has(s.id) ? "none" : undefined}
            onPointerDown={(e) => down(e, "source", s.id)}
            onContextMenu={(e) => {
              // right-click on an antenna or part: its menu (Properties...);
              // while a cable is being drawn right-click still cancels it
              if (!onItemContextMenu || (drawingCable && (cableFrom || cablePick || cablePoints.length))) return;
              e.preventDefault();
              e.stopPropagation();
              onItemContextMenu(entity("source", s.id), { x: e.clientX, y: e.clientY });
            }}
            onPointerEnter={ports ? () => setHoverId(s.id) : undefined}
            onPointerLeave={ports ? () => setHoverId((h) => (h === s.id ? null : h)) : undefined}
            className={ports ? "das-connectable" : "draggable"}
          >
            {s.locked && !ports && (
              // locked: Optimise leaves it as it is
              <g transform={`translate(${+s.x + apR * 1.25} ${s.z - apR * 1.25}) scale(${apR * 0.5})`} pointerEvents="none" data-locked>
                <path d="M -0.6 0 V -0.5 A 0.6 0.6 0 0 1 0.6 -0.5 V 0" fill="none" stroke="#92400e" strokeWidth="0.34" />
                <rect x="-1" y="0" width="2" height="1.5" rx="0.25" fill="#92400e" stroke="#fff" strokeWidth="0.2" />
              </g>
            )}
            {s !== source && (
              <line x1={source.x} y1={source.z} x2={s.x} y2={s.z}
                stroke="#526777" strokeWidth={apStroke * 0.75} pointerEvents="none" />
            )}
            {/* optimised view (B): this AP is not in the optimised layout (removed, or moved to an orange "Move AP here") */}
            {overlay?.replacedSources?.has(s.id) && (
              <g pointerEvents="none" stroke="#b91c1c" strokeWidth={apStroke * 1.6} strokeLinecap="round">
                <line x1={s.x - apR * 1.1} y1={s.z - apR * 1.1} x2={+s.x + apR * 1.1} y2={+s.z + apR * 1.1} />
                <line x1={s.x - apR * 1.1} y1={+s.z + apR * 1.1} x2={+s.x + apR * 1.1} y2={s.z - apR * 1.1} />
                <title>{overlay.replacedSources.get(s.id) === "move" ? "Moved in the optimised layout" : "Removed in the optimised layout"}</title>
              </g>
            )}
            {/* Fix EIRP: a part or antenna a change touches (dark ring; orange when picked), an antenna it improves (green) */}
            {eirpMarks?.sources?.has(s.id) ? (
              <circle cx={s.x} cy={s.z} r={apR * (eirpMarks.active === eirpMarks.sources.get(s.id) ? 2.1 : 1.8)} fill="#ffffff" fillOpacity={0.35}
                stroke={eirpMarks.active === eirpMarks.sources.get(s.id) ? "#ea580c" : "#111827"}
                strokeWidth={apStroke * (eirpMarks.active === eirpMarks.sources.get(s.id) ? 2.4 : 1.6)}
                data-eirp-change={eirpMarks.sources.get(s.id)} pointerEvents="none">
                <title>Changed by Fix EIRP</title>
              </circle>
            ) : eirpMarks?.affected?.has(s.id) ? (
              <circle cx={s.x} cy={s.z} r={apR * 1.6} fill="none" stroke="#15803d" strokeWidth={apStroke * 1.2}
                strokeDasharray={`${apR / 2} ${apR / 3}`} data-eirp-affected pointerEvents="none" />
            ) : null}
            {cableFrom === s.id && (
              <circle cx={s.x} cy={s.z} r={apR * 1.8} fill="none" stroke="#e8790a" strokeWidth={apStroke * 1.5} strokeDasharray={`${apR / 2} ${apR / 3}`} />
            )}
            <title>{portInfo[s.id] || s.name}</title>
            {bar ? (
              <g className="das-bar">
                <rect
                  x={bx - endSize * 1.6}
                  y={by - (above.length ? endSize * 2.5 + apFont : endSize * 1.1)}
                  width={barL + endSize * 3.2 + (bar.endOut ? endSize * 1.2 : 0)}
                  height={barH + endSize * 3.6 + apFont + (above.length ? endSize * 1.4 + apFont : 0)}
                  rx={endSize}
                  fill="#e8790a"
                  fillOpacity="0.1"
                  stroke="#e8790a"
                  strokeWidth={apStroke * 0.7}
                />
                <rect x={bx} y={by} width={barL} height={barH} rx={barH * 0.16} fill="#eef1f0" stroke="#2f3b39" strokeWidth={apStroke} />
                {showName && (
                  <text
                    x={bx + apR * 0.45}
                    y={+s.z}
                    fontSize={apFont * 0.95}
                    fontWeight={700}
                    fill="#2f3b39"
                    dominantBaseline="middle"
                    className="plan-label"
                    pointerEvents="none"
                  >
                    {sourceLabels.get(s.id)}
                  </text>
                )}
                {below.map((o, i) => (
                  <line key={o.id} x1={sideX(below, i)} x2={sideX(below, i)} y1={by + barH} y2={by + barH + endSize * 0.9} stroke="#2f3b39" strokeWidth={apStroke * 0.8} />
                ))}
                {above.map((o, i) => (
                  <line key={o.id} x1={sideX(above, i)} x2={sideX(above, i)} y1={by} y2={by - endSize * 0.9} stroke="#2f3b39" strokeWidth={apStroke * 0.8} />
                ))}
              </g>
            ) : (
              <>
                {big && <circle cx={s.x} cy={s.z} r={apR * 2.1} fill="#e8790a" fillOpacity="0.14" stroke="#e8790a" strokeWidth={apStroke} />}
                <g transform={big ? `translate(${s.x} ${s.z}) scale(${k}) translate(${-s.x} ${-s.z})` : undefined}>
                  <SourceSymbol s={s} part={part} r={apR} stroke={apStroke} selected={selected?.type === "source" && selected.id === s.id} />
                </g>
              </>
            )}
            {showName && !bar && (
              <text
                x={labelSpots[`s:${s.id}`]?.x ?? s.x}
                y={labelSpots[`s:${s.id}`]?.y ?? +s.z - apR - apFont * 0.7}
                fontSize={apFont}
                fontWeight={600}
                textAnchor="middle"
                dominantBaseline="middle"
                fill="#213547"
                className="plan-label"
                pointerEvents="none"
              >
                {sourceLabels.get(s.id)}
              </text>
            )}
            {showAntennaPortPower && s.kind === "cellular" && Number.isFinite(antennaPowers[s.id]) && (
              <text
                x={s.x}
                y={+s.z + apR + apFont * 0.75}
                fontSize={apFont * 0.8}
                fontWeight={600}
                textAnchor="middle"
                dominantBaseline="middle"
                fill="#7c3aed"
                className="plan-label"
                pointerEvents="none"
              >
                {antennaPowers[s.id].toFixed(1)} dBm
              </text>
            )}
            {showAntennaEirp && s.kind === "cellular" && Number.isFinite((designPreview?.eirp || antennaEirps)[s.id]) && (
              <text
                x={s.x}
                y={+s.z + apR + apFont * (showAntennaPortPower && Number.isFinite(antennaPowers[s.id]) ? 1.75 : 0.75)}
                fontSize={apFont * 0.8}
                fontWeight={600}
                textAnchor="middle"
                dominantBaseline="middle"
                fill="#0f766e"
                className="plan-label"
                pointerEvents="none"
              >
                {(designPreview?.eirp || antennaEirps)[s.id].toFixed(1)} dBm EIRP
              </text>
            )}
            {geo &&
              // green = free and compatible, grey = used / off, red = not for this cable,
              // orange = the cable's start; the port under the pointer is ringed
              geo.layout.spots.map((spot) => (
                <Connector
                  key={spot.choice.id}
                  x={spot.x}
                  z={spot.z}
                  size={endSize}
                  hit={portHit}
                  status={spot.choice.status}
                  selected={cableCursor?.spot?.key === spot.key}
                  label={big ? shortLabel(spot.choice.label) : null}
                  title={`${s.name} · ${spot.choice.label}: ${spot.choice.reason}${spot.choice.warnings?.length ? ` (check: ${spot.choice.warnings[0]})` : ""}`}
                  side={spot.side}
                  font={apFont * (picking ? 1 : 0.85)}
                  stroke={apStroke}
                  onPick={() => onPlace("dasport", portArgs(spot))}
                />
              ))}
          </g>
          );
        })}
        {(shown("boundary") ? plan.boundaries || [] : [])
          .filter((b) => b.floorId === floorId)
          .map((b) => (
            <polygon
              key={b.id}
              points={b.points.map((q) => `${q.x},${q.z}`).join(" ")}
              fill="none"
              stroke={
                selected?.type === "boundary" && selected.id === b.id
                  ? "#e8790a"
                  : "transparent"
              }
              strokeWidth={Math.min(0.8, Math.max(0.06, wallT * 2))}
              strokeLinejoin="round"
              pointerEvents="none"
            />
          ))}
        {overlay?.focus?.a && (
          <line
            x1={overlay.focus.a.x}
            y1={overlay.focus.a.z}
            x2={overlay.focus.b.x}
            y2={overlay.focus.b.z}
            stroke="#f97316"
            strokeWidth={Math.max(0.3, wallCore * 1.8)}
            strokeDasharray=".5 .3"
            opacity=".9"
            pointerEvents="none"
          />
        )}
        {overlay?.focus?.rooms &&
          rooms
            .filter((r) => overlay.focus.rooms.includes(r.id))
            .map((r) => (
              <polygon
                key={`focus-${r.id}`}
                points={pointsOf(r)
                  .map((q) => `${q.x},${q.z}`)
                  .join(" ")}
                fill="#f9731633"
                stroke="#f97316"
                strokeWidth=".15"
                strokeDasharray=".5 .3"
                pointerEvents="none"
              />
            ))}
        {overlay?.weakZones?.map((z, i) => (
          <rect
            key={`weak-${i}`}
            x={z.bbox.minX}
            y={z.bbox.minZ}
            width={z.bbox.maxX - z.bbox.minX}
            height={z.bbox.maxZ - z.bbox.minZ}
            fill="none"
            stroke="#dc2626"
            strokeWidth=".12"
            strokeDasharray=".4 .3"
            pointerEvents="none"
          >
            <title>{`Uncovered zone: ${formatArea(z.areaM2, unit)}`}</title>
          </rect>
        ))}
        {overlay?.candidates?.valid.map((c) => (
          <circle key={c.id} cx={c.x} cy={c.z} r=".14" fill="#16a34a" opacity=".75">
            <title>{`Valid ${c.kind} position · ${c.roomName} · ${formatLength(c.heightM, unit)}`}</title>
          </circle>
        ))}
        {overlay?.candidates?.rejected.map((c, i) => (
          <g key={`${c.id}-${i}`} stroke="#dc2626" strokeWidth={onScreen(0.07, 1.5)} opacity=".8">
            <line x1={c.x - onScreen(0.12, 3)} y1={c.z - onScreen(0.12, 3)} x2={c.x + onScreen(0.12, 3)} y2={c.z + onScreen(0.12, 3)} />
            <line x1={c.x - onScreen(0.12, 3)} y1={c.z + onScreen(0.12, 3)} x2={c.x + onScreen(0.12, 3)} y2={c.z - onScreen(0.12, 3)} />
            <title>{`Rejected: ${c.reasonText}`}</title>
          </g>
        ))}
        {/* suggested APs: the same readable size as placed APs at any zoom, orange, numbered and labelled */}
        {shown("sources") && overlay?.recommended?.map((r) => (
          <g key={r.candidateId} pointerEvents="none">
            <circle cx={r.planX} cy={r.planZ} r={apR * 1.25} fill="#fff7ed" stroke="#e8790a" strokeWidth={apStroke * 1.6} />
            <text x={r.planX} y={r.planZ} textAnchor="middle" dominantBaseline="central" fontSize={apFont * 0.95}
              fontWeight="700" fill="#b45309">
              {"AP"}
            </text>
            <text x={r.planX} y={+r.planZ - apR * 1.25 - apFont * 0.6} textAnchor="middle" fontSize={apFont}
              fontWeight="700" fill="#b45309" stroke="#fff" strokeWidth={apFont * 0.25} paintOrder="stroke">
              {showWifiNames ? r.label : ""}
            </text>
            <text x={r.planX} y={+r.planZ - apR * 1.25 - apFont * 0.6} textAnchor="middle" fontSize={apFont}
              fontWeight="700" fill="#b45309" stroke="#fff" strokeWidth={apFont * 0.25} paintOrder="stroke">
              {r.action === "move" ? `Move AP here (${r.rank})` : r.action === "keep" ? `Keep AP (${r.rank})` : `New AP ${r.rank}`}
            </text>
          </g>
        ))}
        {cables && (
          <g pointerEvents="none">
            {cables.runs.flatMap((run) =>
              run.paths
                .filter((p) => p.floorId === floorId)
                .map((p, i) => (
                  <polyline key={`cable-${run.apId}-${i}`} fill="none" strokeLinejoin="round"
                    points={p.points.map((q) => `${q.x},${q.z}`).join(" ")}
                    stroke={run.check === "ok" ? "#1f8a4c" : run.check === "near limit" ? "#d98200" : "#c0392b"}
                    strokeWidth=".09" strokeDasharray={run.pathwayStatus === "estimated" ? ".35 .18" : undefined} opacity=".9" />
                )),
            )}
            {(racks || []).filter((r) => r.floorId === floorId).map((r) => (
              <g key={`rack-${r.id}`}>
                <rect x={r.x - 0.35} y={r.z - 0.35} width=".7" height=".7" fill="#fff" stroke="#1d4ed8" strokeWidth=".1" />
                <text x={r.x} y={r.z + 0.14} textAnchor="middle" fontSize=".4" fontWeight="700" fill="#1d4ed8">R</text>
              </g>
            ))}
          </g>
        )}
        {wifiCablingVisible && (
          <g className="wifi-floor-risers">
            {(risers || []).filter((riser) => wifiRiserServedFloors(riser, plan.floors).some((floor) => floor.id === floorId)).map((riser) => {
              const count = wifiRiserCableCount(riser, cables);
              const active = selected?.type === "wifiRiser" && selected.id === riser.id;
              const name = riser.name || "Wi-Fi riser";
              return (
                <g key={`wifi-riser-${riser.id}`} role="button" tabIndex="0" aria-label={`${name}, ${count} cables`}
                  style={{ cursor: "pointer" }} onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    event.stopPropagation();
                    onSelect?.({ type: "wifiRiser", id: riser.id });
                  }} onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect?.({ type: "wifiRiser", id: riser.id }); }
                  }}>
                  <title>{`${name} · ${wifiRiserServedFloors(riser, plan.floors).map((floor) => floor.name || floor.id).join(", ")} · ${count} cables`}</title>
                  <polygon points={`${riser.x},${riser.z - .42} ${riser.x + .42},${riser.z} ${riser.x},${riser.z + .42} ${riser.x - .42},${riser.z}`} fill="#ecfeff" stroke={active ? "#ea580c" : "#0f766e"} strokeWidth={active ? ".14" : ".1"} />
                  <path d={`M${riser.x},${riser.z - .23}V${riser.z + .23}M${riser.x - .16},${riser.z}H${riser.x + .16}`} stroke="#0f766e" strokeWidth=".08" pointerEvents="none" />
                  <text x={riser.x + .52} y={riser.z - .12} fontSize=".34" fontWeight="700" fill="#115e59" stroke="white" strokeWidth=".08" paintOrder="stroke" pointerEvents="none">{name}</text>
                  {cables && cables.runs.filter((run) => run.riserId === riser.id).flatMap((run) => wifiFloorCableTransitions(run, plan.floors))
                    .filter((transition) => transition.floorId === floorId && transition.riserId === riser.id)
                    .filter((transition, index, list) => list.findIndex((item) => item.label === transition.label) === index)
                    .map((transition) => <text key={transition.label} x={riser.x + .52} y={riser.z + .3} fontSize=".29" fill="#334155" stroke="white" strokeWidth=".08" paintOrder="stroke" pointerEvents="none">{transition.label}</text>)}
                </g>
              );
            })}
          </g>
        )}
        {measureLabels.length > 0 && (
          <g className="plan-measurements" pointerEvents="none">
            {measureLabels.map((l) => (
              <text
                key={l.key}
                x={l.x}
                y={l.z}
                transform={`rotate(${l.angle} ${l.x} ${l.z})`}
                fontSize={measureFont}
                textAnchor="middle"
                dominantBaseline="middle"
                className={l.boundary ? "plan-label measure boundary" : "plan-label measure"}
              >
                {l.text}
              </text>
            ))}
          </g>
        )}
        {editable && selectedShape && selectedShape.type !== "wall" && (
          <g className="shape-edit-vertices">
            {selectedShape.points.map((v, i) => (
              <circle
                key={`v${i}`}
                className="polygon-vertex-handle"
                cx={v.x}
                cy={v.z}
                r={handleR}
                strokeWidth={handleR * 0.45}
                onPointerDown={(e) =>
                  startPartDrag(e, selectedShape.type, selectedShape.id, i, "vertex", v)
                }
              >
                <title>{`Drag vertex ${i + 1}`}</title>
              </circle>
            ))}
          </g>
        )}
        {editable && selectedShape?.type === "wall" && (
          <g className="shape-edit-vertices wall-chain-vertices">
            {selectedWallVertices.map((v) => (
              <circle
                key={`chain-${v.wallId}-${v.index}`}
                className="polygon-vertex-handle wall-chain-vertex-handle"
                cx={v.point.x}
                cy={v.point.z}
                r={handleR}
                strokeWidth={handleR * 0.45}
                onPointerDown={(e) => startPartDrag(e, "wall", v.wallId, v.index, "vertex", v.point)}
              >
                <title>Drag connected wall-chain vertex</title>
              </circle>
            ))}
          </g>
        )}
        {editable && selectedCurve && selectedCurveArc && curveRadiusHandle && (
          <g className="curve-edit-controls">
            <polyline
              points={[selectedCurve.start, selectedCurve.through, selectedCurve.end].map((p) => `${p.x},${p.z}`).join(" ")}
              fill="none" stroke="#7c3aed" strokeWidth={onScreen(0.035, 1.5)} strokeDasharray={onScreen(0.12, 4)} pointerEvents="none"
            />
            {[["start", selectedCurve.start], ["end", selectedCurve.end]].map(([control, p]) => (
              <circle key={control} cx={p.x} cy={p.z} r={handleR * 1.18} fill="#fff" stroke="#7c3aed" strokeWidth={handleR * 0.4}
                onPointerDown={(e) => startCurveDrag(e, selected.id, control, selectedCurve)}>
                <title>{`Drag curve ${control} point`}</title>
              </circle>
            ))}
            <rect x={selectedCurve.through.x - handleR * 0.72} y={selectedCurve.through.z - handleR * 0.72} width={handleR * 1.44} height={handleR * 1.44}
              transform={`rotate(45 ${selectedCurve.through.x} ${selectedCurve.through.z})`} fill="#7c3aed" stroke="white" strokeWidth={handleR * 0.25}
              onPointerDown={(e) => startCurveDrag(e, selected.id, "through", selectedCurve)}>
              <title>Drag through point to reshape curve</title>
            </rect>
            <circle cx={curveRadiusHandle.x} cy={curveRadiusHandle.z} r={handleR * 0.86} fill="#f59e0b" stroke="white" strokeWidth={handleR * 0.28}
              onPointerDown={(e) => startCurveDrag(e, selected.id, "radius", selectedCurve)}>
              <title>Drag to change curve radius</title>
            </circle>
          </g>
        )}
        {poly.length > 0 && (
          <polyline
            points={[...poly, ...(polyCursor ? [polyCursor] : [])]
              .map((p) => `${p.x},${p.z}`)
              .join(" ")}
            fill="none"
            stroke="#e8790a"
            strokeWidth=".1"
            strokeDasharray={polyCursor ? ".3 .15" : undefined}
            pointerEvents="none"
          />
        )}
        {poly.map((p, i) => (
          <circle
            key={`poly-point-${i}`}
            cx={p.x}
            cy={p.z}
            r={Math.max(0.12, 5 * mPerPx)}
            fill="#fff"
            stroke="#e8790a"
            strokeWidth={Math.max(0.06, 2 * mPerPx)}
            pointerEvents="none"
          />
        ))}
        {tool === "wall" && (
          <WallDrawPreview
            start={wallStart}
            cursor={wallCursor}
            typed={typed}
            preview={roomPreview}
            unit={unit}
            mPerPx={mPerPx}
          />
        )}
        {measureStart && <MeasureDrawPreview start={measureStart} cursor={measureCursor} unit={unit} mPerPx={mPerPx} />}
        {rectDraft && (() => {
          const x = Math.min(rectDraft.start.x, rectDraft.end.x),
            z = Math.min(rectDraft.start.z, rectDraft.end.z),
            w = Math.abs(rectDraft.end.x - rectDraft.start.x),
            d = Math.abs(rectDraft.end.z - rectDraft.start.z),
            font = Math.max(0.35, 12 * mPerPx);
          return (
            <g pointerEvents="none">
              <rect
                x={x}
                y={z}
                width={w}
                height={d}
                fill="rgba(232,121,10,.12)"
                stroke="#e8790a"
                strokeWidth={onScreen(0.08, 2)}
                strokeDasharray={`${4 * mPerPx} ${3 * mPerPx}`}
              />
              {w > 0 && d > 0 && (
                <text
                  x={x + w / 2}
                  y={z + d / 2}
                  fontSize={font}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fill="#9a4f05"
                >
                  {`${formatLength(w, unit)} × ${formatLength(d, unit)}`}
                </text>
              )}
            </g>
          );
        })()}
        {highlightWalls.length > 0 && (
          <g pointerEvents="none" className="wall-highlight">
            {walls
              .filter((w) => highlightWalls.includes(w.id))
              .map((w) => (
                <g key={`lit-${w.id}`}>
                  <line x1={w.x1} y1={w.z1} x2={w.x2} y2={w.z2} stroke="#f59e0b" strokeOpacity=".35" strokeLinecap="round" strokeWidth={Math.max(0.5, 16 * mPerPx)} />
                  <line x1={w.x1} y1={w.z1} x2={w.x2} y2={w.z2} stroke="#e8790a" strokeLinecap="round" strokeWidth={Math.max(0.16, 5 * mPerPx)} />
                </g>
              ))}
          </g>
        )}
        {splitTarget && splitCursor && (
          <g pointerEvents="none">
            <circle
              cx={splitCursor.x}
              cy={splitCursor.z}
              r={Math.max(0.15, 6 * mPerPx)}
              fill="#fff"
              stroke="#e8790a"
              strokeWidth={Math.max(0.05, 2 * mPerPx)}
            />
          </g>
        )}
        <rect
          ref={rfMarquee}
          x="0"
          y="0"
          width="0"
          height="0"
          style={{ display: "none" }}
          fill="rgba(232,121,10,.12)"
          stroke="#e8790a"
          strokeWidth={onScreen(0.08, 2)}
          strokeDasharray={`${4 * mPerPx} ${3 * mPerPx}`}
          pointerEvents="none"
        />
      </svg>
      {(zoom > 1.01 || extent) && (
        <>
          <div className="plan-scrollbar plan-scrollbar-x">
            <input
              type="range"
              min={panLow.x}
              max={panHigh.x}
              step="any"
              value={Math.max(panLow.x, Math.min(panHigh.x, pan.x))}
              aria-label="Scroll plan horizontally"
              onChange={(event) =>
                setPan((current) => ({ ...current, x: Number(event.target.value) }))
              }
            />
          </div>
          <div className="plan-scrollbar plan-scrollbar-y">
            <input
              type="range"
              min={panLow.z}
              max={panHigh.z}
              step="any"
              value={Math.max(panLow.z, Math.min(panHigh.z, pan.z))}
              aria-label="Scroll plan vertically"
              onChange={(event) =>
                setPan((current) => ({ ...current, z: Number(event.target.value) }))
              }
            />
          </div>
        </>
      )}
      {draftInfo && !cablePick && <CableDraftStatus info={draftInfo} at={toScreen(cableCursor)} />}
      {drawingCable && cablePick && cableGeometry.get(cablePick) && (
        <CablePortPicker
          item={plan.sources.find((x) => x.id === cablePick)}
          choices={cableGeometry.get(cablePick).choices}
          starting={!cableStartPort}
          at={toScreen(plan.sources.find((x) => x.id === cablePick))}
          onPick={(c) => onPlace("dasport", { id: cablePick, port: c.id, dir: c.dir, radioUnitId: c.radioUnitId })}
          onClose={() => onCableUnpick?.()}
        />
      )}
      {heatmap && probeMetric && predictions.length > 0 && tool === "select" && !splitTarget && (
        <PredictionTooltip key={floorId} svg={svg} cells={predictions} areas={heatAreas} metric={probeMetric} />
      )}
    </div>
  );
}
