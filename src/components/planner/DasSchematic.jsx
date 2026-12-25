// Design plan: the DAS of a cellular project as one schematic, floor by floor
// (top floor first). Each floor is a band; inside it the signal runs left to
// right from the source (BTS / repeater) through couplers, splitters, combiners
// and risers to the antennas. It shows every DAS part, antenna and cable of
// every floor by itself (designPlanView.js); parts can be hidden, never copied.
// Dragging a part inside its floor band changes only its schematic place
// (floor-relative, plan.designPlan.pos); dropping it on another floor's band
// moves it to that floor (floorReassignment.js), as the floor field does.
//
// The design plan also stores user-selected feed colors by BTS id.
// The parts and cables themselves are the same ones as on the floor plans.

import { askConfirm } from "../ui/confirmDialog.jsx";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  DAS_TYPES,
  dasTypeLabel,
  cableEndsLabel,
  cablePortLabel,
  changeDasType,
  dasCatalogue,
  dasEquipmentOptions,
  dasPlacementModel,
  newDasPart,
  withoutLooseCables,
} from "../../infra/cellular/das.js";
import { buildConnection, componentPorts, patchDasCable, withCable, withPartModel, withoutCables } from "../../infra/cellular/physicalPorts.js";
import { CableEndpoints, PortManager, PortPicker } from "./PortControls.jsx";
import { cellularOf } from "../../infra/cellular/model.js";
import { radioUnitsOf } from "../../infra/cellular/radioUnits.js";
import {
  LABEL_W,
  COL_W,
  NODE_H,
  NODE_W,
  RU_LINE_H,
  bandAt,
  designPlanCableIds,
  designPlanIds,
  designPlanLayout,
  hiddenOnDesignPlan,
  isDasItem,
  itemType,
  networkBranch,
  nodeHeight,
  nodeLines,
  schematicDrop,
  withDesignPlanVisibility,
  withSchematicPosition,
  cleanDesignPlan,
  designPlanNotices,
} from "../../infra/cellular/designPlanView.js";
import { placementStatus, reassignFloor } from "../../infra/cellular/floorReassignment.js";
import { downstreamOf } from "../../infra/cellular/designPlanView.js";
import { canInsertBefore, insertBefore } from "../../infra/cellular/insertPart.js";
import { DesignPlanFilters, DropIndicator } from "./DesignPlanControls.jsx";
import { CursorButton } from "./WorkspaceFooter.jsx";
import { drawingShortcut } from "../../utils/drawingShortcuts.js";

export { designPlanIds, designPlanCableIds };
import BtsConfigPanel from "./BtsConfigPanel.jsx";
import { RfCableSignals, RfComponentSignals, RfFilterBar } from "./RfSignalInspector.jsx";
import { rfSignalFlow } from "../../infra/cellular/rfSignals.js";
import { RF_FILTER_ALL, cableLabelText, cableSignalRows, feederTrace, rfFilterOptions, rfHighlight } from "../../infra/cellular/rfInspection.js";
import Field from "../ui/Field.jsx";
import EquipmentSymbol from "./EquipmentSymbol.jsx";
import { symbolPart } from "../../infra/cellular/editorSymbols.js";
import { exportDesignPlan } from "../../infra/cellular/designPlanExport.js";
import { BUILDING_EQUIPMENT_NAMES } from "../../infra/cellular/equipmentNames.js";
import { ShaftIdentityField, ShaftRouteField } from "./DasInspector.jsx";
import { channelConnections, isRiser, riserChannels } from "../../infra/cellular/physicalShafts.js";
import {
  SHAFT_LANE_START,
  schematicFeeds,
  schematicTrace,
  schematicWireLanes,
} from "../../infra/cellular/schematicWires.js";

const GRID = 4; // a dragged part lands on this grid (px)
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

function PlanToolIcon({ type }) {
  const paths = {
    source: "M12 3v18M8 21h8M8 7a4 4 0 0 0 0 6M16 7a4 4 0 0 1 0 6",
    coupler: "M3 12h18M12 12v8",
    splitter: "M3 12h7m0 0 8-6m-8 6 8 6M18 6h3m-3 12h3",
    combiner: "M3 6l8 6-8 6m8-6h10",
    riser: "M12 21V3M7 8l5-5 5 5M7 16l5 5 5-5",
  };
  return <svg className="das-plan-tool-icon" viewBox="0 0 24 24" aria-hidden="true" style={{ color: TYPE_COLOR[type] }}><path d={paths[type]} /></svg>;
}

function EquipmentModelMenu({ type, value, options, onChange }) {
  const selected = options.find((item) => item.id === value) || options[0];
  return (
    <details className="das-model-menu">
      <summary title={`Choose ${type} model`} aria-label={`Choose ${type} model`}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 6 5 5 5-5" /></svg>
      </summary>
      <div role="menu" aria-label={`${type} models`}>
        {options.map((item) => (
          <button key={item.id} type="button" role="menuitemradio" aria-checked={item.id === selected?.id}
            onClick={(event) => { onChange(item.id); event.currentTarget.closest("details").open = false; }}>
            {item.model || item.name}
          </button>
        ))}
      </div>
    </details>
  );
}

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

const TYPE_ORDER = { source: 0, riser: 1, coupler: 2, combiner: 3, splitter: 4, antenna: 5 };
const typeName = (s) => (s.kind === "cellular" ? "Antenna" : dasTypeLabel(s) || "Part");
const byTypeThenName = (a, b) =>
  (TYPE_ORDER[itemType(a)] ?? 9) - (TYPE_ORDER[itemType(b)] ?? 9) || String(a.name).localeCompare(String(b.name), undefined, { numeric: true });

// Where a riser run leaves and enters a box: under its symbol, clear of the
// power figure printed under the middle of the box.
const RISER_X = 24;

// The route of a cable between two boxes. A riser run to a floor below leaves
// the bottom of the first box and drops into the top of the second (a short
// step across first when the second is in another column). Any other cable
// leaves the right side of the first and enters the left side of the second
// (round the back when the second is to the left).
function edgePath(a, b, { lane, outputIndex, outputCount, down, downIndex = 0 }, fromHeight = NODE_H) {
  if (down) {
    // Keep floor-to-floor riser links on the same vertical axis. Offsetting
    // each output made otherwise aligned riser boxes draw a small dogleg.
    const x1 = a.x + RISER_X;
    const y1 = a.y + fromHeight;
    const x2 = b.x + RISER_X;
    const straight = Math.abs(x2 - x1) < 1;
    const d = straight ? `M${x1},${y1} V${b.y}` : `M${x1},${y1} V${y1 + 10 + downIndex * 4} H${x2} V${b.y}`;
    // the port and length beside the drop, below the power figure under the box
    return { d, x1, y1, right: Math.max(x1, x2) + 60, label: { x: (straight ? x1 : x2) + 5, y: y1 + 28 + downIndex * 4 } };
  }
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

// Show hidden: floors on the left (all, or one), the floor's BTS, risers, couplers,
// splitters, combiners, antennas and cables on the right (all, or one type).
// Everything is on the Design Plan unless hidden there; the ticked hidden ones
// are shown again; a cable brings its two ends with it.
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
      <div className="das-import-dialog" role="dialog" aria-modal="true" aria-label="Show hidden equipment">
        <header>
          <strong>Show hidden equipment on the Design Plan</strong>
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
                  <small title={`${left} hidden, ${list.length} in all`}>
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
          <span className="das-import-hint">Hidden items are still on their floors and in every calculation. A cable brings its two ends with it.</span>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="primary" disabled={!ticked.size} onClick={importTicked}>
            Show{ticked.size ? ` ${ticked.size}` : ""}
          </button>
        </footer>
      </div>
    </div>
  );
}

const DEFAULT_INSPECTOR_WIDTH = 340;
const INSPECTOR_WIDTH_KEY = "planner.designInspectorWidth";

function DesignInspectorDivider({ setWidth }) {
  const drag = useRef(null);
  const widthOf = (handle) => handle.nextElementSibling.getBoundingClientRect().width;
  const resize = (handle, value) => {
    const max = Math.min(760, Math.floor(handle.parentElement.clientWidth * 0.65));
    setWidth(Math.round(Math.max(Math.min(220, max), Math.min(max, value))));
  };
  return (
    <div className="panel-resizer das-inspector-resizer" role="separator" aria-orientation="vertical"
      tabIndex={0} aria-label="Resize Design Plan properties"
      title="Drag to resize or double-click to reset"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const handle = e.currentTarget;
        handle.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, width: widthOf(handle) };
      }}
      onPointerMove={(e) => {
        if (drag.current) resize(e.currentTarget, drag.current.width + drag.current.x - e.clientX);
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onDoubleClick={() => setWidth(DEFAULT_INSPECTOR_WIDTH)}
      onKeyDown={(e) => {
        if (e.key === "Home") setWidth(DEFAULT_INSPECTOR_WIDTH);
        else if (e.key === "ArrowLeft" || e.key === "ArrowRight")
          resize(e.currentTarget, widthOf(e.currentTarget) + (e.key === "ArrowLeft" ? 24 : -24));
        else return;
        e.preventDefault();
      }}
    />
  );
}

export default function DasSchematic({ plan, mutate, uid, carrier, budget, onOpenFloor, setMessage, onExportReports, projectName = "Indoor Planner", active = true, selection, onSelectionChange, propertiesActive = false }) {
  const [inspectorWidth, setInspectorWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(INSPECTOR_WIDTH_KEY));
      return saved > 0 && saved <= 760 ? saved : DEFAULT_INSPECTOR_WIDTH;
    } catch {
      return DEFAULT_INSPECTOR_WIDTH;
    }
  });
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    try { localStorage.setItem(INSPECTOR_WIDTH_KEY, String(inspectorWidth)); }
    catch { /* storage unavailable */ }
  }, [inspectorWidth]);
  const [addFloorId, setAddFloorId] = useState(plan.selectedFloorId || plan.floors[0]?.id);
  // where the next added part goes: the spot last clicked on a floor's band ({ floorId, x, y } in drawing units)
  const [addPlace, setAddPlace] = useState(null);
  const [chosenOptions, setOptions] = useState({});
  const [connect, setConnect] = useState(false);
  // connecting: the first end ({ componentId, port }) and the component whose port is being chosen
  const [first, setFirst] = useState(null);
  const [pick, setPick] = useState(null); // { componentId, direction }
  const [localSelection, setLocalSelection] = useState(null);
  const selected = onSelectionChange ? selection : localSelection;
  const setSelected = (item) => onSelectionChange ? onSelectionChange(item, !connect) : setLocalSelection(item);
  const [focusedFeedId, setFocusedFeedId] = useState(null);
  const [selectedFeeder, setSelectedFeeder] = useState(null);
  // RF inspection: highlight the signals of one operator / carrier / BTS / radio unit
  const [rfMode, setRfMode] = useState(false);
  const [rfChoice, setRfFilter] = useState(RF_FILTER_ALL);
  const [rfLabels, setRfLabels] = useState(false);
  // presentation filters: they change what is drawn, never the network or its calculations
  const [filter, setFilter] = useState({ floorId: "all", type: "all", btsId: "all", signal: "all", branch: false });
  // the evaluated network (memoised per RF input): filters and the RF inspection mode
  const signalFlow = useMemo(() => rfSignalFlow(plan), [plan]);
  const flow = rfMode ? signalFlow : null;
  const rfOptions = useMemo(() => (flow ? rfFilterOptions(plan, flow) : []), [flow, plan]);
  const rfFilter = rfOptions.some((o) => o.value === rfChoice) ? rfChoice : RF_FILTER_ALL;
  const rf = useMemo(() => (flow ? rfHighlight(flow, rfFilter) : null), [flow, rfFilter]);
  const rfIssues = flow ? flow.signals.filter((x) => rf.signalIds.has(x.signalId) && x.status !== "evaluated").length : 0;
  const catalogue = useMemo(() => dasCatalogue(plan), [plan]);
  const options = Object.fromEntries(["splitter", "coupler", "combiner"].map((type) =>
    [type, dasPlacementModel(plan, type, chosenOptions[type])],
  ));
  // every DAS item and cable of the project, minus the ones hidden here
  const shown = useMemo(() => designPlanIds(plan), [plan]);
  const shownCables = useMemo(() => designPlanCableIds(plan, shown), [plan, shown]);
  const branchOf = filter.branch && selected?.type === "part" ? selected.id : null;
  const visible = useMemo(() => {
    let ids = [...shown];
    const byId = new Map(plan.sources.map((s) => [s.id, s]));
    if (filter.floorId !== "all") ids = ids.filter((id) => byId.get(id)?.floorId === filter.floorId);
    if (filter.type !== "all") ids = ids.filter((id) => itemType(byId.get(id)) === filter.type);
    if (filter.btsId !== "all") {
      const fed = downstreamOf(plan, [filter.btsId]);
      ids = ids.filter((id) => fed.has(id));
    }
    if (filter.signal !== "all") {
      const on = rfHighlight(signalFlow, filter.signal).componentIds;
      ids = ids.filter((id) => on.has(id));
    }
    if (branchOf) {
      const branch = networkBranch(plan, branchOf);
      ids = ids.filter((id) => branch.has(id));
    }
    const set = new Set(ids);
    const cables = cellularOf(plan).cables.filter((c) => shownCables.has(c.id) && set.has(c.from) && set.has(c.to));
    return { ids: set, cables: new Set(cables.map((c) => c.id)) };
  }, [plan, shown, shownCables, filter, signalFlow, branchOf]);
  const filtered = visible.ids.size < shown.size;
  const { items, pos, bands, edges, height } = useMemo(() => designPlanLayout(plan, visible.ids, visible.cables), [plan, visible]);
  const { feeds, nodeFeeds, cableFeeds } = useMemo(() => schematicFeeds(plan.sources, cellularOf(plan).cables, plan), [plan]);
  const signalOptions = useMemo(() => rfFilterOptions(plan, signalFlow), [signalFlow, plan]);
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
  const hidden = hiddenOnDesignPlan(plan);
  const notShown = hidden.items.length + hidden.cables.length;
  // hidden items and cables shown again (a cable brings its two ends)
  const importItems = (parts, cables) => {
    const all = cellularOf(plan).cables;
    const ends = cables.flatMap((id) => {
      const c = all.find((x) => x.id === id);
      return c ? [c.from, c.to] : [];
    });
    if (parts.length || cables.length) mutate((p) => withDesignPlanVisibility(p, { show: [...parts, ...ends], showCables: cables }));
    setImportOpen(false);
  };
  const showAll = () => mutate((p) => withDesignPlanVisibility(p, { showAll: true }));
  const powers = budget;
  const notices = designPlanNotices(budget);
  // the bottom messages can be dismissed; they show again when they change
  const noticeKey = JSON.stringify([notices.problems.slice(0, 4), notices.info || null]);
  const [dismissedNotices, setDismissedNotices] = useState(null);
  const floorName = (id) => plan.floors.find((f) => f.id === id)?.name || "?";
  const addTo = plan.floors.some((f) => f.id === addFloorId) ? addFloorId : plan.floors[0]?.id;

  // ---- dragging a part: inside its floor band only its schematic place changes;
  // dropped on another floor's band it moves to that floor (one undo step)
  const [drag, setDrag] = useState(null); // { id, sx, sy, ox, oy, x, y, moved }
  const dragRef = useRef(null); // the same, for the window listeners
  const justDragged = useRef(false);
  // items whose plan position is not on their floor's geometry (e.g. after a floor move)
  const misplaced = useMemo(() => {
    const out = new Map();
    for (const s of plan.sources || []) {
      if (!isDasItem(s)) continue;
      const p = placementStatus(plan, s);
      if (p.status === "outside") out.set(s.id, p.text);
    }
    return out;
  }, [plan]);
  const dragItem = drag?.moved ? plan.sources.find((s) => s.id === drag.id) : null;
  const dragBand = dragItem ? bandAt(bands, drag.y, nodeHeight(dragItem)) : null;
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
      const item = plan.sources.find((s) => s.id === d.id);
      const drop = item && schematicDrop(bandsRef.current, item, d.x, d.y);
      if (!drop) return;
      if (drop.floorId === item.floorId) mutate((p) => withSchematicPosition(p, d.id, drop));
      else moveToFloor(d.id, drop.floorId, { x: drop.x, dy: drop.dy });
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
  const bandsRef = useRef(bands);
  bandsRef.current = bands;
  // the one way an item changes floor here (drag and the floor field)
  const moveToFloor = (id, floorId, schematic) => {
    const r = reassignFloor(plan, id, floorId, { schematic });
    if (r.problem) {
      setMessage?.(r.problem);
      return;
    }
    mutate((p) => reassignFloor(p, id, floorId, { schematic }).plan);
    if (r.changed) {
      const name = nameOf(id);
      setMessage?.(`${name} moved to ${floorName(floorId)}${r.cableIds.length ? `; ${r.cableIds.length} cable${r.cableIds.length === 1 ? "" : "s"} kept, lengths and RF recalculated` : ""}.${r.warnings.length ? ` Check: ${r.warnings.slice(0, 2).join(" ")}` : ""} Undo moves it back.`);
    }
  };
  const startDrag = (e, id) => {
    justDragged.current = false;
    if (e.button !== 0 || connect) return;
    e.stopPropagation();
    e.preventDefault(); // no text selection while dragging
    const p = pos.get(id);
    dragRef.current = { id, sx: e.clientX, sy: e.clientY, ox: p.x, oy: p.y, x: p.x, y: p.y, moved: false };
    setDrag(dragRef.current);
  };
  // schematic places only: installation floors and floor plan positions never change
  const autoArrange = () => {
    if (!Object.keys(plan.designPlan?.pos || {}).length) return;
    mutate((p) => ({ ...p, designPlan: { ...(p.designPlan || {}), pos: {} } }));
    setMessage?.("Design plan arranged as a riser: each run to a lower floor straight down, each floor's branch to the right (floors and floor plan positions unchanged). Undo puts the parts back where you dragged them.");
  };

  // a click on an empty spot of a floor's band: the next part is added there, on that floor
  const chooseAddPlace = (e, band) => {
    if (connect) return;
    const box = schematicSvgRef.current?.getBoundingClientRect();
    if (!box) return;
    const x = e.clientX - box.left;
    const y = e.clientY - box.top;
    setAddFloorId(band.floor.id);
    setAddPlace({ floorId: band.floor.id, x: Math.max(LABEL_W + 10, x - NODE_W / 2), y: y - NODE_H / 2 });
    setSelected(null);
  };
  // a splitter / coupler / combiner put in front of the selected part: the feed
  // moves to the new part and the chain after it moves one step on
  const [insertChoice, setInsertChoice] = useState("");
  const insertPartBefore = (targetId) => {
    const [dasType, partId] = (insertChoice || `splitter:${options.splitter}`).split(":");
    const r = insertBefore(plan, targetId, { dasType, partId }, { part: uid(), cable: uid() });
    if (r.problem) {
      setMessage?.(r.problem);
      return;
    }
    mutate(() => r.plan);
    setSelected({ type: "part", id: r.part.id });
    setMessage?.(`${r.part.name} inserted before ${nameOf(targetId)}${r.feedId ? ": the cable that fed it now feeds " + r.part.name : ""}. ${nameOf(targetId)} and the parts after it moved on.`);
  };
  const addPart = (dasType) => {
    if (!addTo) return;
    const at = floorCentre(plan, addTo);
    // offset each new part a little so they do not land on top of each other on the floor plan
    const n = (plan.sources || []).filter((s) => s.floorId === addTo && s.kind === "das").length;
    const part = newDasPart(plan, dasType, addTo, { x: at.x + (n % 5) * 1.5, z: at.z + Math.floor(n / 5) * 1.5 }, uid(), {
      partId: options[dasType],
    });
    const place = addPlace?.floorId === addTo ? schematicDrop(bands, part, addPlace.x, addPlace.y) : null;
    mutate((p) => {
      const next = { ...p, sources: [...p.sources, part] };
      return place?.floorId === addTo ? withSchematicPosition(next, part.id, place) : next;
    });
    // the next one goes beside it
    if (place) setAddPlace((a) => (a ? { ...a, x: a.x + NODE_W + 40 } : a));
    setSelected({ type: "part", id: part.id });
    setMessage?.(`${part.name} added to ${floorName(addTo)}. Move it to its place on the floor plan when ready.`);
  };

  // Cursor (the button, V or Escape): leave Connect mode; an unfinished
  // connection is dropped, completed cables stay
  const leaveConnect = () => {
    setConnect(false);
    setFirst(null);
    setPick(null);
  };
  const connectKeys = useRef();
  connectKeys.current = { connect, leaveConnect, addPlace };
  useEffect(() => {
    const onKey = (e) => {
      const action = drawingShortcut(e, {});
      // Escape also removes the "Next part goes here" marker
      if (!connectKeys.current.connect && action === "cancel" && connectKeys.current.addPlace) {
        setAddPlace(null);
        return;
      }
      if (!connectKeys.current.connect || (action !== "select" && action !== "cancel")) return;
      e.preventDefault();
      connectKeys.current.leaveConnect();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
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
    // the part fed by the new cable takes its place in the riser layout (straight
    // under a part on a floor above, to the right on the same floor); drag it
    // afterwards to put it anywhere else
    mutate((p) => withSchematicPosition(withCable(p, c), c.to, null));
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
  const updateCable = (id, patch) => mutate((p) => patchDasCable(p, id, patch));
  // deletes from the project (both views, the network and the calculations), after confirmation
  const removeSelected = async () => {
    if (!selected) return;
    if (selected.type === "cable") {
      const c = cellularOf(plan).cables.find((x) => x.id === selected.id);
      if (!c || !await askConfirm(c.continuousFeederId ? "Disconnect the entire continuous feeder?" :
        `Delete the cable ${nameOf(c.from)} → ${nameOf(c.to)} from the project? It is removed from the floor plan too.`)) return;
      const next = withoutCables(plan, [selected.id]);
      if (next === plan) return;
      mutate(cleanDesignPlan(next));
    } else {
      const n = cellularOf(plan).cables.filter((c) => c.from === selected.id || c.to === selected.id).length;
      if (!await askConfirm(`Delete ${nameOf(selected.id)} from the project? It is removed from ${floorName(plan.sources.find((s) => s.id === selected.id)?.floorId)}${n ? ` with its ${n} cable${n === 1 ? "" : "s"}` : ""}. Use "Hide from Design Plan" to keep it.`, { title: "Delete from project", confirmLabel: "Delete", danger: true })) return;
      mutate((p) => cleanDesignPlan(withoutLooseCables({ ...p, sources: p.sources.filter((s) => s.id !== selected.id) })));
    }
    setSelected(null);
  };
  // takes the part or cable off the Design Plan only: it stays in the project, on its floor and in every calculation
  const hideSelected = () => {
    if (!selected) return;
    mutate((p) => withDesignPlanVisibility(p, selected.type === "cable" ? { hideCables: [selected.id] } : { hide: [selected.id] }));
    setMessage?.("Hidden from the Design Plan only; it is still on its floor plan and in the calculations. \"Show all\" brings it back.");
    setSelected(null);
  };

  const part = selected?.type === "part" ? plan.sources.find((s) => s.id === selected.id) : null;
  // a selected part's floor is where the next part goes (beside it, not on the floor last opened)
  useEffect(() => {
    if (!part?.floorId) return;
    setAddFloorId(part.floorId);
    setAddPlace(null);
  }, [part?.id, part?.floorId]);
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
  const channels = isRiser(part) ? riserChannels(plan, part) : [];
  const selectedChannel = selectedFeeder && selectedFeeder.entryId === part?.id
    ? channels.find((channel) => channel.id === selectedFeeder.channelId) : null;
  const selectedChannelCables = selectedChannel ? channelConnections(plan, [part], selectedChannel) : [];
  const physicalTrace = !connect && !rf && !activeFeed
    ? selectedChannel ? feederTrace(signalFlow, selectedChannelCables.map((c) => c.id))
      : cable?.continuousFeederId ? feederTrace(signalFlow, [cable.id]) : null
    : null;
  const trace = physicalTrace || (!selectedChannel && !connect && !rf && !activeFeed && (part || cable) ? schematicTrace(edges, selected) : null);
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
    const path = edgePath(positions.get(c.from), positions.get(c.to), lane, nodeHeight(itemsById.get(c.from)));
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
          <select value={addTo || ""} onChange={(e) => { setAddFloorId(e.target.value); setAddPlace(null); }} aria-label="Add to floor" data-add-floor={addTo || ""}>
            {plan.floors.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        <span className="das-schematic-sep" />
        <button type="button" onClick={() => addPart("source")} title="Source: BTS or repeater">
          <PlanToolIcon type="source" /> BTS
        </button>
        <span className="das-schematic-split">
          <button type="button" onClick={() => addPart("coupler")}>
            <PlanToolIcon type="coupler" /> Coupler
          </button>
          <EquipmentModelMenu type="coupler" value={options.coupler} options={dasEquipmentOptions(plan, "coupler")}
            onChange={(id) => setOptions((o) => ({ ...o, coupler: id }))} />
        </span>
        <span className="das-schematic-split">
          <button type="button" onClick={() => addPart("splitter")}>
            <PlanToolIcon type="splitter" /> Splitter
          </button>
          <EquipmentModelMenu type="splitter" value={options.splitter} options={dasEquipmentOptions(plan, "splitter")}
            onChange={(id) => setOptions((o) => ({ ...o, splitter: id }))} />
        </span>
        <span className="das-schematic-split">
          <button type="button" onClick={() => addPart("combiner")}>
            <PlanToolIcon type="combiner" /> Combiner
          </button>
          <EquipmentModelMenu type="combiner" value={options.combiner} options={dasEquipmentOptions(plan, "combiner")}
            onChange={(id) => setOptions((o) => ({ ...o, combiner: id }))} />
        </span>
        <button type="button" onClick={() => addPart("riser")} title="Shaft (riser): takes the feeder from the BTS or a part and carries it to another floor">
          <PlanToolIcon type="riser" /> Shaft
        </button>
        <span className="das-schematic-sep" />
        <CursorButton active={!connect} onClick={leaveConnect} />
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
        <button type="button" onClick={autoArrange} disabled={!hasDragged} title="Lay the Design plan out as a riser: runs to lower floors straight down, each floor's branch to the right (the floor plans are not changed)">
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
        <span className="das-schematic-zoom" role="group" aria-label="Design plan zoom" title="Hold Ctrl and scroll over the schematic to zoom">
          <button type="button" aria-label="Zoom out" title="Zoom out" disabled={zoom <= 0.5} onClick={() => setZoom((value) => Math.max(0.5, Math.round((value - 0.1) * 10) / 10))}>−</button>
          <button type="button" className="das-schematic-zoom-value" aria-label={`Zoom ${Math.round(zoom * 100)} percent`} title="Reset zoom" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
          <button type="button" aria-label="Zoom in" title="Zoom in" disabled={zoom >= 2} onClick={() => setZoom((value) => Math.min(2, Math.round((value + 0.1) * 10) / 10))}>+</button>
        </span>
        <span className="das-schematic-fill" />
        <span className="das-schematic-band">{carrier ? `Power at ${carrier.name || carrier.band || "band"}` : "Choose a band in Prediction to see powers"}</span>
      </div>

      <DesignPlanFilters
        plan={plan}
        filter={filter}
        onFilter={setFilter}
        signalOptions={signalOptions}
        hiddenCount={notShown}
        onShowHidden={() => setImportOpen(true)}
        onShowAll={showAll}
        filtered={filtered}
        canBranch={selected?.type === "part"}
      />
      {dragItem && <DropIndicator name={dragItem.name || "Part"} from={plan.floors.find((f) => f.id === dragItem.floorId)} to={dragBand?.floor} />}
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

      <div className="das-schematic-body" style={{ "--das-inspector-width": `${inspectorWidth}px` }}>
        <div
          className="das-schematic-canvas"
          role="region"
          aria-label="Scrollable design plan schematic"
          tabIndex={0}
          onClick={() => {
            if (!connect) focusFeed(null);
          }}
          onWheel={(event) => {
            if ((!event.ctrlKey && !event.metaKey) || !event.deltaY) return;
            event.preventDefault();
            const direction = event.deltaY < 0 ? 1 : -1;
            setZoom((value) => Math.max(0.5, Math.min(2, Math.round((value + direction * 0.1) * 10) / 10)));
          }}
        >
          <svg ref={schematicSvgRef} width={width * zoom} height={fullHeight * zoom} viewBox={`0 0 ${width} ${fullHeight}`} preserveAspectRatio="xMinYMin meet" style={{ display: "block" }} role="img" aria-label="DAS schematic" className={drag?.moved ? "dragging" : ""}>
            {bands.map((b, i) => (
              <g key={b.floor.id}>
                <rect x={0} y={b.y} width="100%" height={b.h} fill={i % 2 ? "#f7faf9" : "#fff"} data-band={b.floor.id}
                  onClick={(e) => chooseAddPlace(e, b)}>
                  <title>{`Click to add the next part on ${b.floor.name}`}</title>
                </rect>
                {addTo === b.floor.id && (
                  <rect x={1} y={b.y + 1} width={LABEL_W - 2} height={b.h - 2} pointerEvents="none" className="fill-success-soft" opacity={0.6} />
                )}
                {dragBand?.floor.id === b.floor.id && (
                  <rect x={1} y={b.y + 1} width={width - 2} height={b.h - 2} rx={4} pointerEvents="none"
                    className={dragBand.floor.id === dragItem.floorId ? "fill-success-soft stroke-success" : "fill-warning-soft stroke-warning"}
                    strokeWidth={2} strokeDasharray={dragBand.floor.id === dragItem.floorId ? undefined : "8 4"} />
                )}
                <line x1={0} x2="100%" y1={b.y + b.h} y2={b.y + b.h} stroke="#dce7e2" />
                <text x={14} y={b.y + 26} className="das-band-name">
                  {b.floor.name}
                </text>
                <text x={14} y={b.y + 44} className="das-band-sub">
                  {(+b.floor.elevation || 0).toFixed(1)} m
                </text>
                <line x1={LABEL_W} x2={LABEL_W} y1={b.y} y2={b.y + b.h} stroke="#e6eeeb" />
              </g>
            ))}
            {addPlace && addPlace.floorId === addTo && !connect && (
              // right-click, the × or Escape removes the marker (parts are then added the usual way)
              <g data-add-place={addPlace.floorId}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setAddPlace(null);
                }}
                onClick={(e) => e.stopPropagation()}>
                <title>Next part goes here. Right-click, × or Esc removes this marker.</title>
                <rect x={addPlace.x} y={addPlace.y} width={NODE_W} height={NODE_H} rx={7} fill="#fff" fillOpacity={0.01} className="stroke-success" strokeWidth={1.5} strokeDasharray="6 4" />
                <text x={addPlace.x + NODE_W / 2} y={addPlace.y + NODE_H / 2 + 4} textAnchor="middle" className="das-band-sub" pointerEvents="none">
                  Next part goes here
                </text>
                <g role="button" aria-label="Remove the next part marker" data-add-place-remove className="cursor-pointer"
                  onClick={(e) => {
                    e.stopPropagation();
                    setAddPlace(null);
                  }}>
                  <circle cx={addPlace.x + NODE_W - 9} cy={addPlace.y + 9} r={7} fill="#fff" className="stroke-success" strokeWidth={1.2} />
                  <text x={addPlace.x + NODE_W - 9} y={addPlace.y + 12.5} textAnchor="middle" className="fill-success text-[11px] font-bold" pointerEvents="none">×</text>
                </g>
              </g>
            )}
            {drawings.map(({ c, lane, path: { d, x1, y1, label: at }, fedBy, on, emphasized, rfLabel }) => {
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
                    <text x={at ? at.x : x1 + 5} y={at ? at.y : y1 - 5} className="das-edge-port">
                      {label}
                    </text>
                  )}
                  {rfLabel ? (
                    <text x={at ? at.x : x1 + 5} y={at ? at.y + 13 : y1 + 13} className="das-edge-len">{rfLabel}</text>
                  ) : (lane.outputCount === 1 || on) && (
                    <text x={at ? at.x : x1 + 5} y={at ? at.y + 13 : y1 + 13} className="das-edge-len">{length}</text>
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
              const feederCount = isRiser(s) ? riserChannels(plan, s).length : 0;
              const sub = s.kind === "cellular"
                ? "Antenna"
                : rus
                  ? `${rus} radio unit${rus === 1 ? "" : "s"}`
                  : s.dasType === "riser"
                    ? (feederCount > 1 ? `${s.shaftName || "Riser"} · ${feederCount} ch` :
                      s.shaftName ? `${s.shaftName} · ${floorName(s.floorId)}` : partChoices(s.dasType)?.[s.partId]?.name || "Unassigned shaft")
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
                  <title>{s.dasType === "source" ? s.name : s.dasType === "riser"
                    ? `${s.name} · ${s.shaftName || "Unassigned physical shaft"} · ${feedName(fedBy)}`
                    : `${s.name} · ${feedName(fedBy)}`}</title>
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
                  {misplaced.has(s.id) && (
                    <g className="text-warning-strong">
                      <title>{misplaced.get(s.id)}</title>
                      <circle cx={NODE_W - 10} cy={10} r={7} className="fill-warning-soft stroke-warning" strokeWidth={1.4} />
                      <text x={NODE_W - 10} y={14} textAnchor="middle" className="fill-warning-strong text-[11px] font-bold">!</text>
                    </g>
                  )}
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

        {((connect && pick) || part || cable) && <DesignInspectorDivider setWidth={setInspectorWidth} />}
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
                {(!propertiesActive || part.dasType === "riser") && part.kind === "das" && partChoices(part.dasType) && (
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
                {!propertiesActive && part.dasType === "source" && (
                  <BtsConfigPanel
                    key={part.id}
                    active={active}
                    plan={plan}
                    part={part}
                    mutate={mutate}
                    onChange={(next) => mutate((p) => ({ ...p, sources: p.sources.map((s) => (s.id === part.id ? next : s)) }))}
                    settingsContent={carrier ? <Field label={`Output power (${carrier.name || carrier.band}), dBm`}
                      type="number" value={part.powerDbm?.[carrier.id] ?? part.defaultPowerDbm ?? 43}
                      onChange={(v) => updatePart(part.id, { powerDbm: { ...(part.powerDbm || {}), [carrier.id]: Number(v) } })} />
                      : <p className="m-0 text-ui-sm text-muted">Add a band in the BTS radio-unit settings to set this source's output power.</p>}
                  />
                )}
                <label>
                  {part.dasType === "source" ? "Installation floor" : "Floor"}
                  <select value={part.floorId} onChange={(e) => moveToFloor(part.id, e.target.value)}>
                    {plan.floors.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </label>
                {misplaced.has(part.id) && (
                  <p className="m-0 rounded-control border border-warning bg-warning-soft p-1.5 text-ui-sm text-warning-strong" role="status">
                    Needs placement: {misplaced.get(part.id)}. Use <strong>Show on floor</strong> and drag it to its place.
                  </p>
                )}
                {powerAt(part) != null && <p className="das-inspector-note">{part.kind === "cellular" ? "Port power" : "Input"}: {fmt(powerAt(part))}</p>}
                {flow && <RfComponentSignals plan={plan} flow={flow} componentId={part.id} filter={rfFilter} />}
                {isRiser(part) && <ShaftIdentityField plan={plan} part={part} mutate={mutate}
                  onLocate={(id) => onOpenFloor?.(plan.sources.find((item) => item.id === id)?.floorId, id)} />}
                {channels.length > 1 && <details className="grid gap-1">
                  <summary>{channels.length} feeder channels</summary>
                  {channels.map((channel) => {
                    const connected = channelConnections(plan, [part], channel);
                    const active = connected.some((c) => Object.keys(signalFlow.cables[c.id]?.signals || {}).length);
                    return <div className="flex items-center justify-between gap-2 py-1" key={channel.id}>
                      <span>{channel.name} · In ↔ Out</span>
                      <button type="button" disabled={!active} aria-pressed={selectedChannel?.id === channel.id}
                        onClick={() => setSelectedFeeder(selectedChannel?.id === channel.id ? null : { entryId: part.id, channelId: channel.id })}>
                        {active ? "Trace" : connected.length ? "No RF signal" : channel.enabled === false ? "Disabled" : "Unused"}
                      </button>
                    </div>;
                  })}
                </details>}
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
                {canInsertBefore(part) && (
                  <div className="das-insert-before">
                    <label>
                      Insert before {part.name}
                      <select value={insertChoice || `splitter:${options.splitter}`} onChange={(e) => setInsertChoice(e.target.value)} aria-label={`Part to insert before ${part.name}`}>
                        {["splitter", "coupler", "combiner"].map((t) => (
                          <optgroup key={t} label={DAS_TYPES[t].label}>
                            {dasEquipmentOptions(plan, t).map((c) => (
                              <option key={c.id} value={`${t}:${c.id}`}>
                                {c.model || c.name}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                    </label>
                    <button type="button" data-insert-before onClick={() => insertPartBefore(part.id)}
                      title={`Put the chosen part in front of ${part.name}: the cable that feeds ${part.name} goes to the new part, the new part feeds ${part.name}, and the chain moves on`}>
                      Insert
                    </button>
                  </div>
                )}
                <div className="das-inspector-actions">
                  <button type="button" onClick={() => onOpenFloor?.(part.floorId, part.id)}>
                    Show on floor
                  </button>
                  <button type="button" onClick={hideSelected} title="Take it off the Design Plan only; it stays in the project, on its floor plan and in the calculations">
                    Hide from Design Plan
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
                <ShaftRouteField key={cable.id} plan={plan} cable={cable} mutate={mutate} />
                <label>
                  {cable.continuousFeederId ? "Physical feeder cable type" : "Cable"}
                  <select value={cable.cableId} onChange={(e) => updateCable(cable.id, { cableId: e.target.value })}>
                    {Object.values(catalogue.cables).filter((c) => !cable.continuousFeederId || !c.fixedLengthM).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                {(() => {
                  const specified = Number.isFinite(cable.specifiedLengthM) && cable.specifiedLengthM >= 0;
                  const auto = budget?.cables[cable.id]?.lengthM;
                  return (
                    <>
                      <label>
                        Specified length, m
                        <input type="number" min={0} step="0.1" data-specified-length
                          placeholder={!specified && Number.isFinite(auto) ? `Auto · ${auto.toFixed(1)}` : ""}
                          value={specified ? cable.specifiedLengthM : ""}
                          onChange={(e) => updateCable(cable.id, { specifiedLengthM: e.target.value.trim() === "" ? null : Math.max(0, Number(e.target.value) || 0) })} />
                      </label>
                      {!specified && (
                        <label>
                          Extra length, m
                          <input type="number" min={0} value={cable.extraM ?? 0} onChange={(e) => updateCable(cable.id, { extraM: Number(e.target.value) || 0 })} />
                        </label>
                      )}
                    </>
                  );
                })()}
                <label>
                  Connectors
                  <input type="number" min={0} disabled={Boolean(cable.continuousFeederId && cable.feederSegment > 1 && cable.feederSegment < cable.feederSegmentCount)}
                    value={cable.connectors ?? 2} onChange={(e) => updateCable(cable.id, { connectors: Math.max(0, Math.round(Number(e.target.value) || 0)) })} />
                </label>
                <p className="das-inspector-note" data-cable-length>
                  Length {cableMetres(budget?.cables[cable.id])}
                  {Number.isFinite(cable.specifiedLengthM) && cable.specifiedLengthM >= 0
                    ? " · specified length"
                    : budget?.cables[cable.id]?.estimated
                    ? " · estimated from where the parts stand on the floor plan; type the installed length above, or place both parts on the floor plan"
                    : " · along the route on the floor plan"}
                </p>
                {carrier &&
                  (() => {
                    const l = budget?.cables[cable.id];
                    return Number.isFinite(l?.totalDb) ? <p className="das-inspector-note">Loss {l.totalDb.toFixed(2)} dB at {carrier.freqMHz} MHz</p> : null;
                  })()}
                {flow && <RfCableSignals plan={plan} flow={flow} cableId={cable.id} filter={rfFilter} />}
                <div className="das-inspector-actions">
                  <button type="button" onClick={hideSelected} title="Take it off the Design Plan only; it stays in the project and on the floor plan">
                    Hide from Design Plan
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
      {notices.problems.length > 0 && dismissedNotices !== noticeKey && (
        <div className="das-schematic-warnings" role="status">
          <div className="das-schematic-notice-text">
            {notices.problems.slice(0, 4).map((w, i) => (
              <span key={i}>{w}</span>
            ))}
          </div>
          {/* hidden until the messages change: a new problem shows again */}
          <button type="button" className="das-notice-close" aria-label="Dismiss these messages" title="Dismiss (shows again when something changes)"
            onClick={() => setDismissedNotices(noticeKey)} data-das-notice-dismiss>×</button>
        </div>
      )}
      {notices.info && dismissedNotices !== noticeKey && (
        <div className="das-schematic-info">
          {notices.info}
          <button type="button" className="das-notice-close" aria-label="Dismiss this message" title="Dismiss (shows again when something changes)"
            onClick={() => setDismissedNotices(noticeKey)}>×</button>
        </div>
      )}
    </div>
  );
}
