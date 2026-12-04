// Design plan: the DAS of a cellular project as one schematic, floor by floor
// (top floor first). Each floor is a band; inside it the signal runs left to
// right from the source (BTS / repeater) through couplers, splitters, combiners
// and risers to the antennas. Nothing shows by itself: the plan holds the parts
// added here and the parts, antennas and cables imported from the floors.
// Parts can be dragged anywhere on it; those places are the design plan's own
// (plan.designPlan.pos) and never move anything on the floor plans.
//
// The design plan also stores user-selected feed colors by BTS id.
// The parts and cables themselves are the same ones as on the floor plans.

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  DAS_TYPES,
  cableEndsLabel,
  cablePortLabel,
  changeDasType,
  dasCatalogue,
  dasEquipmentOptions,
  dasPlacementModel,
  newDasPart,
  withoutLooseCables,
} from "../../infra/cellular/das.js";
import { buildConnection, componentPorts, withCable, withPartModel } from "../../infra/cellular/physicalPorts.js";
import { CableEndpoints, PortManager, PortPicker } from "./PortControls.jsx";
import { cellularOf } from "../../infra/cellular/model.js";
import { btsNodeLines, radioUnitsOf } from "../../infra/cellular/radioUnits.js";
import BtsConfigPanel from "./BtsConfigPanel.jsx";
import { RfCableSignals, RfComponentSignals, RfFilterBar } from "./RfSignalInspector.jsx";
import { rfSignalFlow } from "../../infra/cellular/rfSignals.js";
import { RF_FILTER_ALL, cableLabelText, cableSignalRows, rfFilterOptions, rfHighlight } from "../../infra/cellular/rfInspection.js";
import Field from "../ui/Field.jsx";
import EquipmentSymbol from "./EquipmentSymbol.jsx";
import { symbolPart } from "../../infra/cellular/editorSymbols.js";
import { exportDesignPlan } from "../../infra/cellular/designPlanExport.js";
import { BUILDING_EQUIPMENT_NAMES } from "../../infra/cellular/equipmentNames.js";
import {
  SHAFT_LANE_SPACING,
  SHAFT_LANE_START,
  schematicFeeds,
  schematicTrace,
  schematicWireLanes,
} from "../../infra/cellular/schematicWires.js";

const COL_W = 210;
const NODE_W = 140;
const NODE_H = 46;
const ROW_H = 76;
const BAND_PAD = 18;
const LABEL_W = 132;
const GRID = 4; // a dragged part lands on this grid (px)
// A BTS box grows to list its radio units (at most five lines, then "+N more").
const RU_LINE_H = 13;
const nodeLines = (s) => (s.kind === "das" && s.dasType === "source" ? btsNodeLines(s) : []);
const nodeHeight = (s) => {
  const lines = nodeLines(s).length;
  return lines ? NODE_H + 4 + lines * RU_LINE_H : NODE_H;
};
const validFeedColor = (color) => /^#[0-9a-f]{6}$/i.test(color);

const TYPE_COLOR = {
  source: "#c2410c",
  splitter: "#0b7660",
  coupler: "#1d4ed8",
  combiner: "#7c3aed",
  riser: "#57534e",
  antenna: "#0e7490",
  cable: "#6b8079",
};

// the filters of the Import window, in this order
const IMPORT_TYPES = [
  ["all", "All"],
  ["source", "BTS"],
  ["riser", "Shaft"],
  ["coupler", "Coupler"],
  ["splitter", "Splitter"],
  ["combiner", "Combiner"],
  ["antenna", "Antenna"],
  ["cable", "Cable"],
];

const fmt = (v) => (Number.isFinite(v) ? `${v.toFixed(1)} dBm` : "");
const cableMetres = (value) => Number.isFinite(value?.lengthM) ?
  `${value.estimated ? "≈" : ""}${value.lengthM.toFixed(1)} m` : "—";

// the middle of the floor: its rooms, else its parts, else the origin
function floorCentre(plan, floorId) {
  const xs = [];
  const zs = [];
  for (const r of plan.rooms || [])
    if (r.floorId === floorId) {
      xs.push(+r.x, +r.x + (+r.width || 0));
      zs.push(+r.z, +r.z + (+r.depth || 0));
    }
  if (!xs.length)
    for (const s of plan.sources || [])
      if (s.floorId === floorId) {
        xs.push(+s.x);
        zs.push(+s.z);
      }
  if (!xs.length) return { x: 0, z: 0 };
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, z: (Math.min(...zs) + Math.max(...zs)) / 2 };
}

// DAS parts and antennas (the items a design plan can show)
const isDasItem = (s) => s.kind === "das" || s.kind === "cellular";
const itemType = (s) => (s.kind === "cellular" ? "antenna" : s.dasType);

// the part and antenna ids on the design plan (ones whose item was deleted drop out)
export function designPlanIds(plan) {
  const ids = new Set(plan?.designPlan?.ids || []);
  return new Set((plan?.sources || []).filter((s) => isDasItem(s) && ids.has(s.id)).map((s) => s.id));
}

// the cable ids on the design plan: imported (or drawn here) and with both ends on it.
// A plan saved before cables were imported one by one shows every cable between its parts.
export function designPlanCableIds(plan, shown = designPlanIds(plan)) {
  const cables = cellularOf(plan).cables.filter((c) => shown.has(c.from) && shown.has(c.to));
  const kept = plan?.designPlan?.cableIds;
  if (!Array.isArray(kept)) return new Set(cables.map((c) => c.id));
  const ids = new Set(kept);
  return new Set(cables.filter((c) => ids.has(c.id)).map((c) => c.id));
}

// the plan with parts / cables put on (or taken off) the design plan
function withDesignPlan(p, { add = [], remove = [], addCables = [], removeCables = [] } = {}) {
  const dp = p.designPlan || {};
  const ids = new Set(dp.ids || []);
  // the first change to the cables keeps the ones shown so far
  const cableIds = new Set(Array.isArray(dp.cableIds) ? dp.cableIds : designPlanCableIds(p));
  const pos = { ...(dp.pos || {}) };
  for (const id of add) ids.add(id);
  for (const id of remove) {
    ids.delete(id);
    delete pos[id];
  }
  for (const id of addCables) cableIds.add(id);
  for (const id of removeCables) cableIds.delete(id);
  return { ...p, designPlan: { ...dp, ids: [...ids], cableIds: [...cableIds], pos } };
}

const TYPE_ORDER = { source: 0, riser: 1, coupler: 2, combiner: 3, splitter: 4, antenna: 5 };
const typeName = (s) => (s.kind === "cellular" ? "Antenna" : DAS_TYPES[s.dasType]?.label || "Part");
const byTypeThenName = (a, b) =>
  (TYPE_ORDER[itemType(a)] ?? 9) - (TYPE_ORDER[itemType(b)] ?? 9) || String(a.name).localeCompare(String(b.name), undefined, { numeric: true });

// Where each part sits when it has not been dragged: floor bands, the signal left to right.
function layout(plan, shown, shownCables) {
  const cables = cellularOf(plan).cables.filter((c) => shownCables.has(c.id));
  const items = (plan.sources || []).filter((s) => isDasItem(s) && shown.has(s.id));
  const byId = new Map(items.map((s) => [s.id, s]));
  const children = new Map();
  const parent = new Map();
  for (const c of cables) {
    if (!byId.has(c.from) || !byId.has(c.to)) continue;
    if (!children.has(c.from)) children.set(c.from, []);
    children.get(c.from).push(c);
    parent.set(c.to, c.from);
  }
  // depth from the top of each tree (a source, or a part not fed yet)
  const depth = new Map();
  const roots = items.filter((s) => !parent.has(s.id));
  roots.sort((a, b) => (a.dasType === "source" ? -1 : 0) - (b.dasType === "source" ? -1 : 0));
  const order = [];
  const visit = (id, d) => {
    if (depth.has(id)) return;
    depth.set(id, d);
    order.push(id);
    for (const c of children.get(id) || []) visit(c.to, d + 1);
  };
  for (const r of roots) visit(r.id, r.kind === "cellular" ? 1 : 0);
  for (const s of items) visit(s.id, 0); // anything left (should not happen: no loops)

  const shaftLanesByDepth = new Map();
  let columnWidth = COL_W;
  for (const cable of cables) {
    if (byId.get(cable.from).floorId === byId.get(cable.to).floorId) continue;
    const column = depth.get(cable.from);
    const lanes = (shaftLanesByDepth.get(column) || 0) + 1;
    shaftLanesByDepth.set(column, lanes);
    columnWidth = Math.max(columnWidth, NODE_W + SHAFT_LANE_START + lanes * SHAFT_LANE_SPACING + 20);
  }

  // rows per floor: a node sits on the row of its first child on the same floor, else on a new row
  const floors = [...plan.floors].sort((a, b) => (+b.elevation || 0) - (+a.elevation || 0));
  const nextRow = new Map(floors.map((f) => [f.id, 0]));
  const row = new Map();
  const taken = new Set();
  const place = (id) => {
    if (row.has(id)) return;
    const s = byId.get(id);
    for (const c of children.get(id) || []) place(c.to);
    const same = (children.get(id) || []).find((c) => byId.get(c.to)?.floorId === s.floorId && !taken.has(c.to));
    if (same) {
      row.set(id, row.get(same.to));
      taken.add(same.to);
    } else {
      const r = nextRow.get(s.floorId) ?? 0;
      nextRow.set(s.floorId, r + 1);
      row.set(id, r);
    }
    // a tall BTS (radio unit lines) keeps the rows under it free
    const span = Math.ceil((nodeHeight(s) + (ROW_H - NODE_H)) / ROW_H);
    if (span > 1) nextRow.set(s.floorId, Math.max(nextRow.get(s.floorId) ?? 0, row.get(id) + span));
  };
  for (const id of order) place(id);

  let y = 0;
  const bands = floors.map((f) => {
    const rows = Math.max(1, nextRow.get(f.id) || 0);
    const band = { floor: f, y, h: rows * ROW_H + BAND_PAD * 2 };
    y += band.h;
    return band;
  });
  const bandOf = new Map(bands.map((b) => [b.floor.id, b]));
  const auto = new Map();
  for (const s of items) {
    const b = bandOf.get(s.floorId);
    if (!b) continue;
    auto.set(s.id, {
      x: LABEL_W + 24 + (depth.get(s.id) || 0) * columnWidth,
      y: b.y + BAND_PAD + row.get(s.id) * ROW_H + (ROW_H - NODE_H) / 2,
    });
  }
  // a part dragged on the design plan keeps its own place
  const saved = plan.designPlan?.pos || {};
  const pos = new Map();
  for (const [id, p] of auto) {
    const s = saved[id];
    pos.set(id, s && Number.isFinite(+s.x) && Number.isFinite(+s.y) ? { x: +s.x, y: +s.y } : p);
  }
  const edges = cables.filter((c) => pos.has(c.from) && pos.has(c.to));
  return { items: items.filter((s) => pos.has(s.id)), pos, bands, edges, height: Math.max(y, 120) };
}

// The route of a cable between two boxes: out of the right side of the first,
// into the left side of the second (round the back when the second is to the left).
function edgePath(a, b, { lane, outputIndex, outputCount }) {
  const x1 = a.x + NODE_W;
  const y1 = a.y + NODE_H * (outputIndex + 1) / (outputCount + 1);
  const x2 = b.x;
  const y2 = b.y + NODE_H / 2;
  if (x2 - x1 >= Math.max(24, (lane ?? 0) + 12)) {
    const mx = lane == null ? Math.max(x1 + 12, x2 - 22) : x1 + lane;
    return { d: `M${x1},${y1} H${mx} V${y2} H${x2}`, x1, y1, right: x2 };
  }
  const midY = Math.abs(y2 - y1) > NODE_H + 8 ? (y1 + y2) / 2 : Math.max(y1, y2) + NODE_H;
  const right = x1 + (lane ?? 14);
  const approach = x2 - 14 - Math.max(0, (lane ?? 0) - SHAFT_LANE_START);
  return { d: `M${x1},${y1} H${right} V${midY} H${Math.max(0, approach)} V${y2} H${x2}`, x1, y1, right };
}

// The model of an item, as its datasheet names it
function modelName(s, catalogue) {
  if (s.kind === "cellular") return catalogue.antennas?.[s.antennaModelId]?.name || "";
  if (s.dasType === "source") return "BTS / repeater";
  const group = { splitter: catalogue.splitters, coupler: catalogue.couplers, combiner: catalogue.inline, riser: catalogue.risers }[s.dasType];
  return group?.[s.partId]?.name || "";
}

// Import: floors on the left (all, or one), the floor's BTS, risers, couplers,
// splitters, combiners, antennas and cables on the right (all, or one type).
// The ticked ones go onto the design plan; a cable brings its two ends with it.
export function ImportDialog({ plan, shown, shownCables, catalogue, budget, startFloorId, onImport, onClose }) {
  const floors = useMemo(() => [...plan.floors].sort((a, b) => (+b.elevation || 0) - (+a.elevation || 0)), [plan.floors]);
  const [view, setView] = useState(floors.some((f) => f.id === startFloorId) ? startFloorId : "all");
  const [type, setType] = useState("all");
  const [ticked, setTicked] = useState(() => new Set()); // "part:<id>" / "cable:<id>"
  const items = useMemo(() => new Map((plan.sources || []).filter(isDasItem).map((s) => [s.id, s])), [plan.sources]);
  // every row the window can list: parts first (by type), then the cables, which belong to the floor they start on
  const rows = useMemo(() => {
    const parts = [...items.values()].sort(byTypeThenName).map((s) => ({
      key: `part:${s.id}`,
      kind: "part",
      type: itemType(s),
      floorId: s.floorId,
      item: s,
      on: shown.has(s.id),
    }));
    const cables = cellularOf(plan)
      .cables.filter((c) => items.has(c.from) && items.has(c.to))
      .map((c) => ({ key: `cable:${c.id}`, kind: "cable", type: "cable", floorId: items.get(c.from).floorId, cable: c, on: shownCables.has(c.id) }));
    return [...parts, ...cables];
  }, [plan, items, shown, shownCables]);
  const inType = (r) => type === "all" || r.type === type;
  const onFloor = (floorId) => rows.filter((r) => inType(r) && (floorId === "all" || r.floorId === floorId));
  const groups = (view === "all" ? floors : floors.filter((f) => f.id === view)).map((f) => ({ floor: f, list: onFloor(f.id) }));
  const visible = groups.flatMap((g) => g.list).filter((r) => !r.on);
  const allTicked = visible.length > 0 && visible.every((r) => ticked.has(r.key));
  const toggle = (keys, on) =>
    setTicked((t) => {
      const n = new Set(t);
      for (const k of keys) on ? n.add(k) : n.delete(k);
      return n;
    });
  const name = (id) => items.get(id)?.name || "?";
  const cablesOf = (id) => (plan.cellular?.cables || []).filter((c) => c.from === id || c.to === id).length;
  const typeCount = (t) => rows.filter((r) => !r.on && (t === "all" || r.type === t) && (view === "all" || r.floorId === view)).length;
  const importTicked = () => {
    const parts = [];
    const cables = [];
    for (const k of ticked) {
      const [kind, id] = k.split(":");
      (kind === "part" ? parts : cables).push(id);
    }
    onImport(parts, cables);
  };
  useEffect(() => {
    const key = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  return (
    <div className="das-import-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="das-import-dialog" role="dialog" aria-modal="true" aria-label="Import to the design plan">
        <header>
          <strong>Import to the design plan</strong>
          <button type="button" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </header>
        <div className="das-import-main">
          <nav aria-label="Floors">
            {[{ id: "all", name: "All floors" }, ...floors].map((f) => {
              const list = onFloor(f.id);
              const left = list.filter((r) => !r.on).length;
              return (
                <button key={f.id} type="button" className={view === f.id ? "active" : ""} onClick={() => setView(f.id)}>
                  <span>{f.name}</span>
                  <small title={`${left} not on the design plan, ${list.length} in all`}>
                    {left}/{list.length}
                  </small>
                </button>
              );
            })}
          </nav>
          <section>
            <div className="das-import-types" role="tablist" aria-label="Type">
              {IMPORT_TYPES.map(([id, label]) => (
                <button key={id} type="button" role="tab" aria-selected={type === id} className={type === id ? "active" : ""} onClick={() => setType(id)}>
                  {id !== "all" && <i style={{ background: TYPE_COLOR[id] }} />}
                  {label}
                  <small>{typeCount(id)}</small>
                </button>
              ))}
            </div>
            <div className="das-import-tools">
              <label>
                <input type="checkbox" checked={allTicked} disabled={!visible.length} onChange={() => toggle(visible.map((r) => r.key), !allTicked)} />
                Select all
              </label>
              <span>{ticked.size} selected</span>
            </div>
            <div className="das-import-rows">
              {groups.map(({ floor, list }) => (
                <div key={floor.id}>
                  {view === "all" && <h5>{floor.name}</h5>}
                  {!list.length && (
                    <p className="das-import-none">
                      No {type === "all" ? "DAS parts, antennas or cables" : IMPORT_TYPES.find(([id]) => id === type)[1].toLowerCase() + "s"} on {floor.name}.
                    </p>
                  )}
                  {list.map((r) => {
                    const box = (
                      <input type="checkbox" checked={r.on || ticked.has(r.key)} disabled={r.on} onChange={(e) => toggle([r.key], e.target.checked)} />
                    );
                    if (r.kind === "cable") {
                      const c = r.cable;
                      const port = cablePortLabel(plan, c);
                      return (
                        <label key={r.key} className={r.on ? "on-plan" : ""}>
                          {box}
                          <i className="das-import-wire" />
                          <span className="das-import-name">
                            {name(c.from)}
                            {port && port !== "Out" ? ` (${port})` : ""} → {name(c.to)}
                          </span>
                          <span className="das-import-type">Cable</span>
                          <span className="das-import-model">{catalogue.cables[c.cableId]?.name || c.cableId}</span>
                          <span className="das-import-cables">{cableMetres(budget?.cables[c.id])}</span>
                          {r.on && <em>On plan</em>}
                        </label>
                      );
                    }
                    const s = r.item;
                    const n = cablesOf(s.id);
                    return (
                      <label key={r.key} className={r.on ? "on-plan" : ""}>
                        {box}
                        <i style={{ background: TYPE_COLOR[r.type] || "#57534e" }} />
                        <span className="das-import-name">{s.name}</span>
                        <span className="das-import-type">{typeName(s)}</span>
                        <span className="das-import-model">{modelName(s, catalogue)}</span>
                        <span className="das-import-cables">{n ? `${n} cable${n === 1 ? "" : "s"}` : "no cables"}</span>
                        {r.on && <em>On plan</em>}
                      </label>
                    );
                  })}
                </div>
              ))}
            </div>
          </section>
        </div>
        <footer>
          <span className="das-import-hint">A cable brings its two ends with it.</span>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="primary" disabled={!ticked.size} onClick={importTicked}>
            Import{ticked.size ? ` ${ticked.size}` : ""}
          </button>
        </footer>
      </div>
    </div>
  );
}

export default function DasSchematic({ plan, mutate, uid, carrier, budget, onOpenFloor, setMessage, onExportReports, projectName = "Indoor Planner" }) {
  const [addFloorId, setAddFloorId] = useState(plan.selectedFloorId || plan.floors[0]?.id);
  const [chosenOptions, setOptions] = useState({});
  const [connect, setConnect] = useState(false);
  // connecting: the first end ({ componentId, port }) and the component whose port is being chosen
  const [first, setFirst] = useState(null);
  const [pick, setPick] = useState(null); // { componentId, direction }
  const [selected, setSelected] = useState(null); // { type: "part" | "cable", id }
  const [focusedFeedId, setFocusedFeedId] = useState(null);
  // RF inspection: highlight the signals of one operator / carrier / BTS / radio unit
  const [rfMode, setRfMode] = useState(false);
  const [rfChoice, setRfFilter] = useState(RF_FILTER_ALL);
  const [rfLabels, setRfLabels] = useState(false);
  const flow = useMemo(() => (rfMode ? rfSignalFlow(plan) : null), [rfMode, plan]);
  const rfOptions = useMemo(() => (flow ? rfFilterOptions(plan, flow) : []), [flow, plan]);
  const rfFilter = rfOptions.some((o) => o.value === rfChoice) ? rfChoice : RF_FILTER_ALL;
  const rf = useMemo(() => (flow ? rfHighlight(flow, rfFilter) : null), [flow, rfFilter]);
  const rfIssues = flow ? flow.signals.filter((x) => rf.signalIds.has(x.signalId) && x.status !== "evaluated").length : 0;
  const catalogue = useMemo(() => dasCatalogue(plan), [plan]);
  const options = Object.fromEntries(["splitter", "coupler", "combiner"].map((type) =>
    [type, dasPlacementModel(plan, type, chosenOptions[type])],
  ));
  const shown = useMemo(() => designPlanIds(plan), [plan]);
  const shownCables = useMemo(() => designPlanCableIds(plan, shown), [plan, shown]);
  const { items, pos, bands, edges, height } = useMemo(() => layout(plan, shown, shownCables), [plan, shown, shownCables]);
  const { feeds, nodeFeeds, cableFeeds } = useMemo(() => schematicFeeds(plan.sources, cellularOf(plan).cables), [plan.sources, plan.cellular]);
  const [importOpen, setImportOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const schematicSvgRef = useRef(null);
  const exportPlan = async (format, button) => {
    if (exportBusy) return;
    setExportBusy(true);
    if (button?.currentTarget?.closest("details")) button.currentTarget.closest("details").open = false;
    setMessage?.(`Exporting design plan as ${format.toUpperCase()}…`);
    try {
      await exportDesignPlan(schematicSvgRef.current, projectName, format);
      setMessage?.(`Design plan exported as ${format.toUpperCase()}.`);
    } catch (error) {
      setMessage?.(error.message || "Design plan export failed.");
    } finally {
      setExportBusy(false);
    }
  };
  const notShown =
    (plan.sources || []).filter((s) => isDasItem(s) && !shown.has(s.id)).length +
    cellularOf(plan).cables.filter((c) => !shownCables.has(c.id)).length;
  const importItems = (parts, cables) => {
    const all = cellularOf(plan).cables;
    // a cable comes with its two ends
    const ends = cables.flatMap((id) => {
      const c = all.find((x) => x.id === id);
      return c ? [c.from, c.to] : [];
    });
    if (parts.length || cables.length) mutate((p) => withDesignPlan(p, { add: [...parts, ...ends], addCables: cables }));
    setImportOpen(false);
  };
  const powers = budget;
  const floorName = (id) => plan.floors.find((f) => f.id === id)?.name || "?";
  const addTo = plan.floors.some((f) => f.id === addFloorId) ? addFloorId : plan.floors[0]?.id;

  // ---- dragging a part: only its place on the design plan changes
  const [drag, setDrag] = useState(null); // { id, sx, sy, ox, oy, x, y, moved }
  const dragRef = useRef(null); // the same, for the window listeners
  const justDragged = useRef(false);
  const posOf = (id) => (drag?.id === id && drag.moved ? { x: drag.x, y: drag.y } : pos.get(id));
  useEffect(() => {
    if (!drag) return undefined;
    const move = (e) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = e.clientX - d.sx;
      const dy = e.clientY - d.sy;
      const snap = (v) => Math.max(0, Math.round(v / GRID) * GRID);
      dragRef.current = { ...d, moved: d.moved || Math.hypot(dx, dy) > 3, x: snap(d.ox + dx), y: snap(d.oy + dy) };
      setDrag(dragRef.current);
    };
    // one change (one undo step) per drag
    const up = () => {
      const d = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!d?.moved) return;
      justDragged.current = true;
      mutate((p) => {
        const dp = p.designPlan || {};
        return { ...p, designPlan: { ...dp, pos: { ...(dp.pos || {}), [d.id]: { x: d.x, y: d.y } } } };
      });
      setSelected({ type: "part", id: d.id });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    // the listeners live as long as one drag; its values are read from dragRef
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag?.id]);
  const startDrag = (e, id) => {
    justDragged.current = false;
    if (e.button !== 0 || connect) return;
    e.stopPropagation();
    e.preventDefault(); // no text selection while dragging
    const p = pos.get(id);
    dragRef.current = { id, sx: e.clientX, sy: e.clientY, ox: p.x, oy: p.y, x: p.x, y: p.y, moved: false };
    setDrag(dragRef.current);
  };
  const autoArrange = () => {
    if (!Object.keys(plan.designPlan?.pos || {}).length) return;
    mutate((p) => ({ ...p, designPlan: { ...(p.designPlan || {}), pos: {} } }));
    setMessage?.("Design plan arranged by floor again. Undo puts the parts back where you dragged them.");
  };

  const addPart = (dasType) => {
    if (!addTo) return;
    const at = floorCentre(plan, addTo);
    // offset each new part a little so they do not land on top of each other on the floor plan
    const n = (plan.sources || []).filter((s) => s.floorId === addTo && s.kind === "das").length;
    const part = newDasPart(plan, dasType, addTo, { x: at.x + (n % 5) * 1.5, z: at.z + Math.floor(n / 5) * 1.5 }, uid(), {
      partId: options[dasType],
    });
    mutate((p) => withDesignPlan({ ...p, sources: [...p.sources, part] }, { add: [part.id] }));
    setSelected({ type: "part", id: part.id });
    setMessage?.(`${part.name} added to ${floorName(addTo)}. Move it to its place on the floor plan when ready.`);
  };

  const usablePorts = (id, direction) =>
    componentPorts(plan, id).filter((p) => p.enabled && !p.cableIds.length && (!direction || p.direction === direction || p.direction === "bidirectional"));
  const opposite = (port) => (port.direction === "in" ? "out" : "in");
  // both ends chosen: the cable runs from the output to the input
  const connectPorts = (a, b) => {
    const [from, to] = a.port.direction === "in" ? [b, a] : [a, b];
    const built = buildConnection(
      plan,
      { componentId: from.componentId, radioUnitId: from.port.radioUnitId, portId: from.port.id },
      { componentId: to.componentId, portId: to.port.id },
      uid(),
    );
    setFirst(null);
    setPick(null);
    if (built.problem) {
      setMessage?.(built.problem);
      return;
    }
    const c = built.cable;
    mutate((p) => withDesignPlan(withCable(p, c), { addCables: [c.id] }));
    setSelected({ type: "cable", id: c.id });
    if (built.check.warnings.length) setMessage?.(`Cable added. Check: ${built.check.warnings.slice(0, 2).join(" ")}`);
  };
  // a port chosen in the picker (or the only possible one)
  const choosePort = (componentId, port) => {
    if (!first) {
      setFirst({ componentId, port });
      setPick(null);
      return;
    }
    connectPorts(first, { componentId, port });
  };
  const clickNode = (id) => {
    if (!connect) {
      setFocusedFeedId(null);
      setSelected({ type: "part", id });
      return;
    }
    if (first?.componentId === id) {
      setFirst(null);
      setPick(null);
      return;
    }
    const direction = first ? opposite(first.port) : null;
    const choices = usablePorts(id, direction);
    if (!choices.length) {
      setMessage?.(`${nameOf(id)} has no free ${direction === "in" ? "input" : direction === "out" ? "output" : "port"}.`);
      return;
    }
    // one possible port: no question; several: the port picker beside the plan
    if (choices.length === 1) choosePort(id, choices[0]);
    else setPick({ componentId: id, direction });
  };

  // a part turned into another kind (e.g. a BTS that should be a shaft); its cables stay
  const changeKind = (id, dasType) => {
    const r = changeDasType(plan, id, dasType);
    if (r.problem) {
      setMessage?.(r.problem);
      return;
    }
    mutate((p) => {
      const next = changeDasType(p, id, dasType);
      return next.plan ? { ...next.plan, cellular: { ...(p.cellular || {}), ...next.plan.cellular } } : p;
    });
  };
  const updatePart = (id, patch) => mutate((p) => ({ ...p, sources: p.sources.map((s) => (s.id === id ? { ...s, ...patch } : s)) }));
  // another model keeps every connected port, or is refused
  const setModel = (id, modelId) => {
    const r = withPartModel(plan, id, modelId);
    if (r.problem) {
      setMessage?.(r.problem);
      return;
    }
    mutate((p) => withPartModel(p, id, modelId).plan || p);
  };
  const updateCable = (id, patch) =>
    mutate((p) => {
      const cur = cellularOf(p);
      return { ...p, cellular: { ...(p.cellular || {}), ...cur, cables: cur.cables.map((c) => (c.id === id ? { ...c, ...patch } : c)) } };
    });
  const removeSelected = () => {
    if (!selected) return;
    if (selected.type === "cable")
      mutate((p) => {
        const cur = cellularOf(p);
        return withDesignPlan(
          { ...p, cellular: { ...(p.cellular || {}), ...cur, cables: cur.cables.filter((c) => c.id !== selected.id) } },
          { removeCables: [selected.id] },
        );
      });
    else mutate((p) => withDesignPlan(withoutLooseCables({ ...p, sources: p.sources.filter((s) => s.id !== selected.id) }), { remove: [selected.id] }));
    setSelected(null);
  };
  // takes the part or cable off the design plan only: it stays on the floor plan
  const hideSelected = () => {
    if (!selected) return;
    mutate((p) => withDesignPlan(p, selected.type === "cable" ? { removeCables: [selected.id] } : { remove: [selected.id] }));
    setSelected(null);
  };

  const part = selected?.type === "part" ? plan.sources.find((s) => s.id === selected.id) : null;
  const cable = selected?.type === "cable" ? cellularOf(plan).cables.find((c) => c.id === selected.id) : null;
  const nameOf = (id) => plan.sources.find((s) => s.id === id)?.name || "?";
  const powerAt = (s) => (s.kind === "cellular" ? powers?.antennas[s.id]?.powerDbm : powers?.nodeInputDbm[s.id]);
  const partChoices = (dasType) =>
    ({ splitter: catalogue.splitters, coupler: catalogue.couplers, combiner: catalogue.inline, riser: catalogue.risers })[dasType] || null;

  const visibleFeedIds = new Set(items.flatMap((item) => [...(nodeFeeds.get(item.id) || [])]));
  const savedColors = plan.designPlan?.feedColors || {};
  const feedChoices = feeds.filter((feed) => visibleFeedIds.has(feed.id)).map((feed) => ({
    ...feed,
    label: feed.name.replace(/^BTS\s+(?=Sector\b)/i, ""),
    color: validFeedColor(savedColors[feed.id]) ? savedColors[feed.id] : feed.color,
    custom: validFeedColor(savedColors[feed.id]),
  }));
  const feedsById = new Map(feedChoices.map((feed) => [feed.id, feed]));
  const singleFeed = (ids) => ids?.size === 1 ? feedsById.get(ids.values().next().value) : null;
  const feedName = (ids) => singleFeed(ids)?.label || (ids?.size > 1 ? "Multiple feeds" : "Unfed");
  const activeFeed = !connect && !rf && feedsById.has(focusedFeedId) ? focusedFeedId : null;
  const trace = !connect && !rf && !activeFeed && (part || cable) ? schematicTrace(edges, selected) : null;
  const focusFeed = (id) => {
    setSelected(null);
    setFocusedFeedId(id);
  };
  const setFeedColor = (id, color) => mutate((p) => {
    const designPlan = p.designPlan || {};
    const feedColors = { ...(designPlan.feedColors || {}) };
    if (color) feedColors[id] = color;
    else delete feedColors[id];
    return { ...p, designPlan: { ...designPlan, feedColors } };
  });

  // the drawing grows with the parts dragged right or down
  let width = LABEL_W + 24 + COL_W + 40;
  let fullHeight = height;
  const positions = new Map(items.map((item) => [item.id, posOf(item.id)]));
  const itemsById = new Map(items.map((item) => [item.id, item]));
  const lanes = schematicWireLanes(edges, positions, itemsById);
  const drawings = edges.map((c) => {
    const lane = lanes.get(c.id);
    const path = edgePath(positions.get(c.from), positions.get(c.to), lane);
    const fedBy = cableFeeds.get(c.id);
    const on = selected?.type === "cable" && selected.id === c.id;
    const emphasized = on || Boolean(rf ? rf.cableIds.has(c.id) : activeFeed ? fedBy?.has(activeFeed) : trace?.wireIds.has(c.id));
    const rfLabel = rf && rfLabels ? cableLabelText(cableSignalRows(plan, flow, c.id, rfFilter)) : "";
    return { c, lane, path, fedBy, on, emphasized, rfLabel };
  }).sort((a, b) => Number(a.emphasized) - Number(b.emphasized) || Number(a.on) - Number(b.on));
  for (const s of items) {
    const p = positions.get(s.id);
    width = Math.max(width, p.x + NODE_W + 80);
    fullHeight = Math.max(fullHeight, p.y + nodeHeight(s) + 40);
  }
  for (const { path } of drawings) width = Math.max(width, path.right + 26);
  const hasDragged = Object.keys(plan.designPlan?.pos || {}).some((id) => shown.has(id));

  return (
    <div className="das-schematic">
      <div className="das-schematic-toolbar">
        <label>
          Add to
          <select value={addTo || ""} onChange={(e) => setAddFloorId(e.target.value)}>
            {plan.floors.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        <span className="das-schematic-sep" />
        <button type="button" onClick={() => addPart("source")} title="Source: BTS or repeater">
          <i style={{ background: TYPE_COLOR.source }} /> BTS
        </button>
        <span className="das-schematic-split">
          <button type="button" onClick={() => addPart("coupler")}>
            <i style={{ background: TYPE_COLOR.coupler }} /> Coupler
          </button>
          <select value={options.coupler} onChange={(e) => setOptions((o) => ({ ...o, coupler: e.target.value }))} aria-label="Coupler type">
            {dasEquipmentOptions(plan, "coupler").map((c) => (
              <option key={c.id} value={c.id}>
                {c.model || c.name}
              </option>
            ))}
          </select>
        </span>
        <span className="das-schematic-split">
          <button type="button" onClick={() => addPart("splitter")}>
            <i style={{ background: TYPE_COLOR.splitter }} /> Splitter
          </button>
          <select value={options.splitter} onChange={(e) => setOptions((o) => ({ ...o, splitter: e.target.value }))} aria-label="Splitter type">
            {dasEquipmentOptions(plan, "splitter").map((c) => (
              <option key={c.id} value={c.id}>
                {c.model || c.name}
              </option>
            ))}
          </select>
        </span>
        <span className="das-schematic-split">
          <button type="button" onClick={() => addPart("combiner")}>
            <i style={{ background: TYPE_COLOR.combiner }} /> Combiner
          </button>
          <select value={options.combiner} onChange={(e) => setOptions((o) => ({ ...o, combiner: e.target.value }))} aria-label="Combiner type">
            {dasEquipmentOptions(plan, "combiner").map((c) => (
              <option key={c.id} value={c.id}>
                {c.model || c.name}
              </option>
            ))}
          </select>
        </span>
        <button type="button" onClick={() => addPart("riser")} title="Shaft (riser): takes the feeder from the BTS or a part and carries it to another floor">
          <i style={{ background: TYPE_COLOR.riser }} /> Shaft
        </button>
        <span className="das-schematic-sep" />
        <button type="button" onClick={() => setImportOpen(true)} title="Choose parts, antennas and cables from the floors to show on the design plan">
          ⇩ Import{notShown ? ` (${notShown})` : ""}
        </button>
        <button
          type="button"
          className={connect ? "active" : ""}
          onClick={() => {
            setConnect((v) => !v);
            setFirst(null);
            setPick(null);
          }}
          title="Join two ports with a cable: click a part, choose its port, then the other part and its port"
        >
          ⌇ {connect
            ? first
              ? `From ${nameOf(first.componentId)} ${first.port.unitName ? `${first.port.unitName} ` : ""}${first.port.name}: click the other end`
              : "Click the first end"
            : "Connect"}
        </button>
        <button type="button" onClick={autoArrange} disabled={!hasDragged} title="Put every part back in its floor band (the floor plans are not changed)">
          ▦ Auto arrange
        </button>
        {onExportReports && <button type="button" onClick={onExportReports}>Export reports</button>}
        <details className="das-export-menu">
          <summary aria-label="Export design plan" title="Export the full design plan as an image or PDF">Export plan</summary>
          <div role="menu" aria-label="Export design plan">
            <button type="button" role="menuitem" disabled={exportBusy} onClick={(event) => exportPlan("png", event)}>Export image (PNG)</button>
            <button type="button" role="menuitem" disabled={exportBusy} onClick={(event) => exportPlan("pdf", event)}>Export PDF</button>
          </div>
        </details>
        <button
          type="button"
          className={rfMode ? "active" : ""}
          aria-pressed={rfMode}
          onClick={() => setRfMode((v) => !v)}
          title="Inspect RF signals: highlight one operator, carrier, BTS or radio unit and see its power on every cable, port and antenna"
        >
          ≋ RF signals
        </button>
        <span className="das-schematic-fill" />
        <span className="das-schematic-band">{carrier ? `Power at ${carrier.name || carrier.band || "band"}` : "Choose a band in Prediction to see powers"}</span>
      </div>

      {rfMode && (
        <RfFilterBar options={rfOptions} filter={rfFilter} onFilter={setRfFilter} labels={rfLabels} onLabels={setRfLabels} issues={rfIssues} />
      )}
      {!rfMode && (feedChoices.length > 0 || edges.length > 0) && (
        <div className="das-feed-legend" role="group" aria-label="Feed colors and tracing">
          {feedChoices.length > 0 && (
            <button type="button" disabled={connect} aria-pressed={!activeFeed && !trace} onClick={() => focusFeed(null)}>All feeds</button>
          )}
          {feedChoices.map((feed) => (
            <div key={feed.id} className="das-feed-choice" style={{ "--das-feed-color": feed.color }}>
              <button
                type="button"
                disabled={connect}
                aria-pressed={activeFeed === feed.id}
                title={`Trace ${feed.name}`}
                onClick={() => focusFeed(activeFeed === feed.id ? null : feed.id)}
              >
                <span aria-hidden="true" className="das-feed-swatch" /> {feed.label}
              </button>
              <input
                type="color"
                aria-label={`Cable color for ${feed.name}`}
                title={`Change cable color for ${feed.name}`}
                value={feed.color}
                onChange={(event) => setFeedColor(feed.id, event.target.value)}
              />
              {feed.custom && (
                <button
                  type="button"
                  className="das-feed-reset"
                  title={`Reset cable color for ${feed.name}`}
                  aria-label={`Reset cable color for ${feed.name}`}
                  onClick={() => setFeedColor(feed.id, null)}
                >↺</button>
              )}
            </div>
          ))}
          {edges.length > 0 && (
            <div className="das-wire-key">
              <span><i aria-hidden="true" /> Same floor</span>
              {drawings.some(({ lane }) => lane.cross) && <span><i aria-hidden="true" className="cross-floor" /> Between floors</span>}
              {drawings.some(({ fedBy }) => !fedBy?.size) && <span><i aria-hidden="true" /> Unfed</span>}
            </div>
          )}
        </div>
      )}

      <div className="das-schematic-body">
        <div
          className="das-schematic-canvas"
          role="region"
          aria-label="Scrollable design plan schematic"
          tabIndex={0}
          onClick={() => {
            if (!connect) focusFeed(null);
          }}
        >
          <svg ref={schematicSvgRef} width={width} height={fullHeight} role="img" aria-label="DAS schematic" className={drag?.moved ? "dragging" : ""}>
            {bands.map((b, i) => (
              <g key={b.floor.id}>
                <rect x={0} y={b.y} width={width} height={b.h} fill={i % 2 ? "#f7faf9" : "#fff"} />
                <line x1={0} x2={width} y1={b.y + b.h} y2={b.y + b.h} stroke="#dce7e2" />
                <text x={14} y={b.y + 26} className="das-band-name">
                  {b.floor.name}
                </text>
                <text x={14} y={b.y + 44} className="das-band-sub">
                  {(+b.floor.elevation || 0).toFixed(1)} m
                </text>
                <line x1={LABEL_W} x2={LABEL_W} y1={b.y} y2={b.y + b.h} stroke="#e6eeeb" />
              </g>
            ))}
            {drawings.map(({ c, lane, path: { d, x1, y1 }, fedBy, on, emphasized, rfLabel }) => {
              const label = cablePortLabel(plan, c);
              const dim = (rf || activeFeed || trace) && !emphasized;
              const color = singleFeed(fedBy)?.color ?? TYPE_COLOR.cable;
              const strokeWidth = on ? 4 : emphasized ? 3.2 : lane.cross ? 2.5 : 2;
              const length = cableMetres(budget?.cables[c.id]);
              return (
                <g
                  key={c.id}
                  className="das-edge"
                  opacity={dim ? 0.16 : 1}
                  onClick={(e) => {
                    e.stopPropagation();
                    setFocusedFeedId(null);
                    setSelected({ type: "cable", id: c.id });
                  }}
                >
                  <title>{`${feedName(fedBy)} · ${cableEndsLabel(plan, c)} · ${length}`}</title>
                  <path d={d} fill="none" stroke="transparent" strokeWidth={10} />
                  <path d={d} fill="none" stroke="#fff" strokeWidth={strokeWidth + 3} pointerEvents="none" />
                  <path d={d} fill="none" stroke={color} strokeWidth={strokeWidth} strokeDasharray={lane.cross ? "7 4" : undefined} pointerEvents="none" />
                  {/* Keep labels for single runs and expose crowded outputs on hover or selection. */}
                  {(lane.outputCount === 1 || on) && label && label !== "Out" && (
                    <text x={x1 + 5} y={y1 - 5} className="das-edge-port">
                      {label}
                    </text>
                  )}
                  {rfLabel ? (
                    <text x={x1 + 5} y={y1 + 13} className="das-edge-len">{rfLabel}</text>
                  ) : (lane.outputCount === 1 || on) && (
                    <text x={x1 + 5} y={y1 + 13} className="das-edge-len">{length}</text>
                  )}
                </g>
              );
            })}
            {items.map((s) => {
              const p = positions.get(s.id);
              const color = TYPE_COLOR[itemType(s)] || "#57534e";
              const fedBy = nodeFeeds.get(s.id);
              const feed = singleFeed(fedBy);
              const dim = rf ? !rf.componentIds.has(s.id) : activeFeed ? !fedBy?.has(activeFeed) : trace && !trace.nodeIds.has(s.id);
              const rus = s.dasType === "source" ? radioUnitsOf(s).length : 0;
              const sub = s.kind === "cellular"
                ? "Antenna"
                : rus
                  ? `${rus} radio unit${rus === 1 ? "" : "s"}`
                  : partChoices(s.dasType)?.[s.partId]?.name || DAS_TYPES[s.dasType]?.label;
              const on = (selected?.type === "part" && selected.id === s.id) || first?.componentId === s.id || pick?.componentId === s.id;
              const pw = powerAt(s);
              const lines = nodeLines(s);
              const h = nodeHeight(s);
              return (
                <g
                  key={s.id}
                  className={`das-node ${drag?.id === s.id && drag.moved ? "is-dragging" : ""}`}
                  transform={`translate(${p.x},${p.y})`}
                  opacity={dim ? 0.4 : 1}
                  onPointerDown={(e) => startDrag(e, s.id)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (justDragged.current) {
                      justDragged.current = false;
                      return;
                    }
                    clickNode(s.id);
                  }}
                  onDoubleClick={() => onOpenFloor?.(s.floorId, s.id)}
                >
                  <title>{s.dasType === "source" ? s.name : `${s.name} · ${feedName(fedBy)}`}</title>
                  {s.dasType === "riser" && feed && (
                    <text x={0} y={-5} className="das-shaft-feed" fill={feed.color}>{feed.label}</text>
                  )}
                  <rect className="das-node-box" width={NODE_W} height={h} rx={7} fill="#fff" stroke={on ? "#ea580c" : color} strokeWidth={on ? 2.5 : 1.4} />
                  <rect width={6} height={h} rx={3} fill={color} />
                  {/* the same symbol as on the floor plan editor and in the reports */}
                  <EquipmentSymbol item={s} part={symbolPart(s, catalogue)} x={24} z={NODE_H / 2} r={10} stroke={1.6} />
                  <text x={40} y={18} className="das-node-name">
                    {String(s.name || "").slice(0, 15)}
                  </text>
                  <text x={40} y={33} className="das-node-sub">
                    {String(sub || "").slice(0, 16)}
                  </text>
                  {lines.length > 0 && <line x1={10} x2={NODE_W - 6} y1={NODE_H} y2={NODE_H} className="das-node-ru-rule" />}
                  {lines.map((line, i) => (
                    <text key={line.id} x={12} y={NODE_H + 2 + (i + 1) * RU_LINE_H - 3}
                      className={`das-node-ru${line.enabled ? "" : " is-off"}`}>
                      <title>{line.title}</title>
                      {line.text.length > 24 ? `${line.text.slice(0, 23)}…` : line.text}
                    </text>
                  ))}
                  {pw != null && (
                    <text x={NODE_W / 2} y={h + 13} textAnchor="middle" className="das-node-power">
                      {fmt(pw)}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
          {!items.length && (
            <div className="das-schematic-empty">
              The design plan is empty. Add a <strong>BTS</strong>, couplers, splitters or risers with the buttons above, or use{" "}
              <strong>Import</strong> to bring in only the parts, antennas and cables you want from each floor. Join them with{" "}
              <strong>Connect</strong> and drag them where you like.
            </div>
          )}
        </div>

        {connect && pick && (
          <aside className="das-schematic-inspector" aria-label="Choose a port">
            <h4>{nameOf(pick.componentId)}</h4>
            <p className="das-inspector-note">
              {first
                ? `Connect ${nameOf(first.componentId)} ${first.port.unitName ? `${first.port.unitName} ` : ""}${first.port.name} to which ${pick.direction === "in" ? "input" : "output"}?`
                : "Start the cable at which port?"}
            </p>
            <PortPicker plan={plan} componentId={pick.componentId} direction={pick.direction} onPick={(port) => choosePort(pick.componentId, port)} />
            <div className="das-inspector-actions">
              <button type="button" onClick={() => { setPick(null); if (!first) setFirst(null); }}>
                Cancel
              </button>
            </div>
          </aside>
        )}
        {!(connect && pick) && (part || cable) && (
          <aside className="das-schematic-inspector">
            {part && (
              <>
                <h4>{typeName(part)}</h4>
                <label>
                  Name
                  <input value={part.name || ""} readOnly={plan.equipmentNaming === BUILDING_EQUIPMENT_NAMES}
                    onChange={(e) => updatePart(part.id, { name: e.target.value })} />
                </label>
                {part.kind === "das" && (
                  <label>
                    Part
                    <select value={part.dasType} onChange={(e) => changeKind(part.id, e.target.value)}>
                      {["source", "riser", "coupler", "splitter", "combiner"].map((t) => (
                        <option key={t} value={t}>
                          {t === "source" ? "BTS / repeater (source)" : DAS_TYPES[t].label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {part.kind === "das" && partChoices(part.dasType) && (
                  <label>
                    Type
                    <select value={part.partId || ""} onChange={(e) => setModel(part.id, e.target.value)}>
                      {dasEquipmentOptions(plan, part.dasType, part.partId).map((c) => (
                        <option key={c.id} value={c.id} disabled={c.id !== part.partId && Boolean(withPartModel(plan, part.id, c.id).problem)}>
                          {c.model || c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {part.dasType === "source" && (
                  <BtsConfigPanel
                    plan={plan}
                    part={part}
                    mutate={mutate}
                    onChange={(next) => mutate((p) => ({ ...p, sources: p.sources.map((s) => (s.id === part.id ? next : s)) }))}
                    settingsContent={carrier ? <Field label={`Output power (${carrier.name || carrier.band}), dBm`}
                      type="number" value={part.powerDbm?.[carrier.id] ?? part.defaultPowerDbm ?? 43}
                      onChange={(v) => updatePart(part.id, { powerDbm: { ...(part.powerDbm || {}), [carrier.id]: Number(v) } })} />
                      : <p className="m-0 text-ui-sm text-muted">Add a band in Network &amp; RF to set this source's output power.</p>}
                  />
                )}
                <label>
                  {part.dasType === "source" ? "Installation floor" : "Floor"}
                  <select value={part.floorId} onChange={(e) => updatePart(part.id, { floorId: e.target.value })}>
                    {plan.floors.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </label>
                {powerAt(part) != null && <p className="das-inspector-note">{part.kind === "cellular" ? "Port power" : "Input"}: {fmt(powerAt(part))}</p>}
                {flow && <RfComponentSignals plan={plan} flow={flow} componentId={part.id} filter={rfFilter} />}
                <PortManager
                  plan={plan}
                  componentId={part.id}
                  mutate={mutate}
                  onConnect={(port) => {
                    setConnect(true);
                    setPick(null);
                    setFirst({ componentId: part.id, port });
                    setMessage?.(`From ${part.name} ${port.unitName ? `${port.unitName} ` : ""}${port.name}: click the other end.`);
                  }}
                  onLocate={(id) => setSelected({ type: "part", id })}
                />
                <div className="das-inspector-actions">
                  <button type="button" onClick={() => onOpenFloor?.(part.floorId, part.id)}>
                    Show on floor
                  </button>
                  <button type="button" onClick={hideSelected} title="Take it off the design plan; it stays on its floor plan">
                    Remove from plan
                  </button>
                  <button type="button" className="danger" onClick={removeSelected}>
                    Delete
                  </button>
                </div>
              </>
            )}
            {cable && (
              <>
                <h4>Cable</h4>
                <CableEndpoints plan={plan} cable={cable} mutate={mutate} onLocate={(id) => setSelected({ type: "part", id })} />
                <p className="das-inspector-note">Feed · {feedName(cableFeeds.get(cable.id))}</p>
                <label>
                  Cable
                  <select value={cable.cableId} onChange={(e) => updateCable(cable.id, { cableId: e.target.value })}>
                    {Object.values(catalogue.cables).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Extra length, m
                  <input type="number" min={0} value={cable.extraM ?? 0} onChange={(e) => updateCable(cable.id, { extraM: Number(e.target.value) || 0 })} />
                </label>
                <label>
                  Connectors
                  <input type="number" min={0} value={cable.connectors ?? 2} onChange={(e) => updateCable(cable.id, { connectors: Number(e.target.value) || 0 })} />
                </label>
                <p className="das-inspector-note">Length {cableMetres(budget?.cables[cable.id])}{budget?.cables[cable.id]?.estimated ? " · estimated route height" : ""}</p>
                {carrier &&
                  (() => {
                    const l = budget?.cables[cable.id];
                    return Number.isFinite(l?.totalDb) ? <p className="das-inspector-note">Loss {l.totalDb.toFixed(2)} dB at {carrier.freqMHz} MHz</p> : null;
                  })()}
                {flow && <RfCableSignals plan={plan} flow={flow} cableId={cable.id} filter={rfFilter} />}
                <div className="das-inspector-actions">
                  <button type="button" onClick={hideSelected} title="Take it off the design plan; it stays on the floor plan">
                    Remove from plan
                  </button>
                  <button type="button" className="danger" onClick={removeSelected}>
                    Delete cable
                  </button>
                </div>
              </>
            )}
          </aside>
        )}
      </div>
      {importOpen && (
        <ImportDialog
          budget={budget}
          plan={plan}
          shown={shown}
          shownCables={shownCables}
          catalogue={catalogue}
          startFloorId={plan.selectedFloorId}
          onImport={importItems}
          onClose={() => setImportOpen(false)}
        />
      )}
      {powers && (powers.errors.length > 0 || powers.warnings.length > 0) && (
        <div className="das-schematic-warnings">
          {[...powers.errors, ...powers.warnings].slice(0, 4).map((w, i) => (
            <span key={i}>{w}</span>
          ))}
        </div>
      )}
    </div>
  );
}
