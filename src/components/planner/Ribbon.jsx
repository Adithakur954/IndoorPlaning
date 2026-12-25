// The editor's ribbon: tabs across the top (Home, Draw, Network, Prediction,
// View, Export), each showing buttons in labelled groups. It can be collapsed
// to its tab row to give the plan more room (the ^ button, or double-click a
// tab); the choice is remembered.
import React, { useEffect, useRef, useState } from "react";
import { BookOpen, Box, ChevronDown, Settings2 } from "lucide-react";
import { LAYERS } from "../../config/layers.js";
import { LegendMenu } from "./EditorMenu.jsx";
import ApProfileEditor from "./ApProfileEditor.jsx";
import ProjectImportDialog from "./ProjectImportDialog.jsx";
import { AppIcon } from "../ui/AppIcon.jsx";
import { Dialog, Button } from "../ui/Controls.jsx";
import InfoPopover from "../ui/InfoPopover.jsx";
import { buildSceneGlb, buildSceneZip, downloadBlob } from "../../utils/sceneExport.js";
import { ZOOM_PREVIEW_EVENT } from "./viewport/viewportConstants.js";
import { CableRibbonControls } from "./CableDrawingControls.jsx";
import { physicalShafts } from "../../infra/cellular/physicalShafts.js";
import PropertiesRibbon from "./PropertiesRibbon.jsx";
import UserManual from "./UserManual.jsx";

const ICON_PATHS = {
  undo: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  redo: "m15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3",
  select: "M5 3l14 8-6 1.6L10 19z",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  brush: "M13 11l7-7M11 9l4 4-4 8-8-8zM7 11l6 6M7 17l3-3",
  props: "M4 5h16v14H4zM8 9h8M8 13h5",
  rect: "M4 6h16v12H4z",
  polygon: "M12 3l8 6-3 11H7L4 9z",
  circle: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z",
  boundary: "M3 3h18v18H3zM7 7h10v10H7z",
  wall: "M4 20 20 4M3 18l3 3M18 3l3 3",
  door: "M6 21V4h9v17M15 21h4M12 13h.01",
  window: "M4 4h16v16H4zM12 4v16M4 12h16",
  furniture: "M4 10h16v5H4zM6 15v4M18 15v4M6 10V7h12v3",
  wifi: "M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 20h.01",
  antenna: "M12 10v11M8 21h8M9 4a4 4 0 0 0 0 6M15 4a4 4 0 0 1 0 6M6 2a8 8 0 0 0 0 10M18 2a8 8 0 0 1 0 10",
  source: "M5 4h14v16H5zM9 8h6M9 12h6M9 16h2",
  splitter: "M3 12h7M10 12l8-6M10 12l8 6M18 6h3M18 18h3",
  coupler: "M3 12h18M12 12v7M9 19h6",
  combiner: "M3 6l8 6-8 6M11 12h10",
  riser: "M12 3v18M7 8l5-5 5 5M7 16l5 5 5-5",
  cable: "M4 18c4 0 4-12 8-12s4 12 8 12",
  prediction: "M3 12h3l3-8 4 16 3-8h5",
  optimise: "M12 2v4M12 18v4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M2 12h4M18 12h4M4.9 19.1l2.8-2.8M16.3 7.7l2.8-2.8",
  view2d: "M4 4h16v16H4zM4 12h16M12 4v16",
  view3d: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12 4 7.5",
  split: "M4 4h16v16H4zM12 4v16",
  zoomIn: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5M11 8v6M8 11h6",
  zoomOut: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5M8 11h6",
  fit: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  image: "M3 3h18v18H3zM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3M21 15l-5-5L5 21",
  report: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6",
  compare: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 18v-4M12 18v-7M15 18v-5",
  arcwall: "M4 20A16 16 0 0 1 20 4M3 18l3 3M18 3l3 3",
  trim: "M6 4l12 16M4 14h16M8 8l3-3",
  extend: "M3 12h12M15 8l4 4-4 4M21 4v16",
  offset: "M4 18 18 4M8 20 20 8",
  mirror: "M12 3v18M9 6 4 12l5 6zM15 6l5 6-5 6",
  align: "M4 4v16M8 8h12M8 16h8",
  measure: "M3 17 17 3l4 4L7 21zM7 13l2 2M10 10l2 2M13 7l2 2",
  angle: "M4 20h16M4 20 16 6M10 20a6 6 0 0 0-1.8-4.2",
  area: "M4 7l6-3 10 5-3 11H6zM9 12h6",
  copy: "M8 8h11v12H8zM5 16V4h11",
  paste: "M9 4h6v3H9zM6 6h3M15 6h3v14H6V6",
  duplicate: "M4 4h10v10H4zM10 10h10v10H10z",
  group: "M3 3h7v7H3zM14 14h7v7h-7zM10 7h4v7",
  ungroup: "M3 3h7v7H3zM14 14h7v7h-7z",
  chevronUp: "m6 15 6-6 6 6",
  chevronDown: "m6 9 6 6 6-6",
};
export function Icon({ name, size = 20 }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

// A big button: icon above its label (the main actions of a group).
function Big({ icon, label, active, disabled, title, onClick }) {
  return (
    <button
      type="button"
      className={`ribbon-big${active ? " active" : ""}`}
      aria-pressed={active === undefined ? undefined : Boolean(active)}
      disabled={disabled}
      title={title || label}
      onClick={onClick}
    >
      <Icon name={icon} size={22} />
      <span>{label}</span>
    </button>
  );
}
// A small button: icon beside its label, stacked three to a column.
function Small({ icon, label, active, disabled, title, onClick }) {
  return (
    <button
      type="button"
      className={`ribbon-small${active ? " active" : ""}`}
      aria-pressed={active === undefined ? undefined : Boolean(active)}
      disabled={disabled}
      title={title || label}
      onClick={onClick}
    >
      {icon && <Icon name={icon} size={16} />}
      <span>{label}</span>
    </button>
  );
}
// the snapping grid: from millimetre-level detail to metres
const GRID_CHOICES = [0.01, 0.05, 0.1, 0.25, 0.5, 1];
function SnapGrid({ value, onChange, disabled }) {
  return (
    <label className="ribbon-check" title="Snapping grid">
      <span>Grid</span>
      <select value={String(value)} disabled={disabled || !onChange} onChange={(e) => onChange?.(Number(e.target.value))}>
        {GRID_CHOICES.map((g) => (
          <option key={g} value={String(g)}>
            {g < 1 ? `${Math.round(g * 1000) / 10} cm` : `${g} m`}
          </option>
        ))}
      </select>
    </label>
  );
}
function Check({ label, checked, onChange }) {
  return (
    <label className="ribbon-check" title={label}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

function DrawingOptions({ snap, setSnap, snapGrid, setSnapGrid, showMeasurements, onShowMeasurementsChange }) {
  return (
    <div className="ribbon-drawing-options [&_.info-popover-trigger]:size-5!">
      <div className="ribbon-drawing-option">
        <Check label="Snap" checked={snap} onChange={setSnap} />
        <InfoPopover title="Snap" description="Aligns points to nearby wall ends, midpoints, intersections, or the grid as you draw or place items. Hold Alt to bypass snapping temporarily, or Shift to draw a horizontal or vertical wall." />
      </div>
      <div className="ribbon-drawing-option">
        <SnapGrid value={snapGrid} onChange={setSnapGrid} disabled={!snap} />
        <InfoPopover title="Grid" description="Sets the spacing between snap points when Snap is on. At 50 cm, grid points are half a metre apart. Choose a smaller spacing for finer placement." />
      </div>
      <div className="ribbon-drawing-option">
        <Check label="Show measurements" checked={showMeasurements} onChange={onShowMeasurementsChange} />
        <InfoPopover title="Show measurements" description="Shows or hides automatic dimensions on the 2D plan, including wall lengths, room edges, circle diameters, and building boundary lengths." />
      </div>
    </div>
  );
}
// Opacity of the prediction image: a percentage typed in, or changed 5% at a time with − / +.
const OPACITY_MIN = 10;
const OPACITY_MAX = 100;
const OPACITY_STEP = 5;
function OpacityStepper({ value, onChange }) {
  const pct = Math.round(value * 100);
  const set = (next) => {
    const n = Math.round(Number(next));
    if (!Number.isFinite(n)) return;
    onChange(Math.min(OPACITY_MAX, Math.max(OPACITY_MIN, n)) / 100);
  };
  return (
    <div className="ribbon-stepper" title="Opacity of the prediction image">
      <span>Opacity</span>
      <div className="ribbon-stepper-box">
        <button type="button" aria-label="Less opaque" disabled={pct <= OPACITY_MIN} onClick={() => set(pct - OPACITY_STEP)}>
          −
        </button>
        <input
          type="number"
          aria-label="Opacity, percent"
          min={OPACITY_MIN}
          max={OPACITY_MAX}
          step={OPACITY_STEP}
          value={pct}
          onChange={(e) => e.target.value !== "" && set(e.target.value)}
        />
        <em>%</em>
        <button type="button" aria-label="More opaque" disabled={pct >= OPACITY_MAX} onClick={() => set(pct + OPACITY_STEP)}>
          +
        </button>
      </div>
    </div>
  );
}

function Group({ label, children, stack = false, actionRows = false }) {
  return (
    <div className="ribbon-group" role="group" aria-label={label}>
      {/* the group name is for screen readers only: no caption under the buttons */}
      <div className={`ribbon-group-body${stack ? " stack" : ""}${actionRows ? " ribbon-action-rows" : ""}`}>{children}</div>
    </div>
  );
}

const TABS = [
  ["home", "Home"],
  ["draw", "Draw"],
  ["network", "Network"],
  ["prediction", "Prediction"],
  ["view", "View"],
  ["export", "Export"],
  ["settings", "Settings"],
  ["designplan", "Design plan"],
];

export default function Ribbon(props) {
  const {
    activePage = "design",
    onProjects,
    onPageChange,
    onOpenDesignPlan,
    designPlanOpen = false,
    availablePages = [],
    importActions,
    showTools = true,
    workspace = "wifi",
    tool,
    setTool,
    selectionMode = "default",
    setSelectionMode,
    snap,
    setSnap,
    snapGrid = 0.5,
    setSnapGrid,
    onUndo,
    onRedo,
    canUndo,
    canRedo,
    hasSelection,
    // copy / paste / duplicate / group (PlannerPage)
    editActions = null,
    onDelete,
    onJoinWalls,
    canJoinWalls,
    canConnectWallEnds,
    panelMode,
    openPanel,
    isStatic,
    onStaticChange,
    showMeasurements,
    onShowMeasurementsChange,
    view,
    setView,
    zoom,
    setZoom,
    hiddenLayers,
    setHiddenLayers,
    overlays,
    heatmapOpacity,
    setHeatmapOpacity,
    legendSections,
    setLegendSections,
    onDownloadImage,
    onCellularReports,
    imageBusy,
    onWifiReports,
    settingsPanel,
    plan,
    mutate,
    optimization,
    labelMode = "type",
    setLabelMode,
    labelScale = 1,
    setLabelScale,
    stackMode = "floor",
    setStackMode,
    dasOptions = {},
    setDasOptions,
    onOpenCableCatalogue,
    properties,
    propertyRequest = 0,
    onPropertiesVisible,
  } = props;
  const [ribbonZoom, setRibbonZoom] = useState(zoom);
  useEffect(() => setRibbonZoom(zoom), [zoom]);
  useEffect(() => {
    const onPreview = (event) => setRibbonZoom(event.detail?.zoom ?? zoom);
    window.addEventListener(ZOOM_PREVIEW_EVENT, onPreview);
    return () => window.removeEventListener(ZOOM_PREVIEW_EVENT, onPreview);
  }, [zoom]);
  const [tab, setTab] = useState(() => {
    try {
      return localStorage.getItem("ribbon.tab") || "home";
    } catch {
      return "home";
    }
  });
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem("ribbon.collapsed") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("ribbon.tab", tab);
      localStorage.setItem("ribbon.collapsed", collapsed ? "1" : "0");
    } catch {
      /* storage unavailable: nothing to remember */
    }
  }, [tab, collapsed]);
  // a collapsed ribbon opens over the plan while a tab is picked, then folds away again
  const [peek, setPeek] = useState(false);
  const requestedSelection = useRef(propertyRequest);
  useEffect(() => {
    if (requestedSelection.current === propertyRequest) return;
    if (!properties) return;
    requestedSelection.current = propertyRequest;
    setTab("properties");
    if (collapsed) setPeek(true);
  }, [propertyRequest, properties, collapsed]);
  const [threeDMenuOpen, setThreeDMenuOpen] = useState(false);
  const [threeDMenuPosition, setThreeDMenuPosition] = useState({ top: 0, left: 0 });
  const threeDMenuRef = useRef(null);
  const threeDEnabled = view === "3d" || view === "split";
  useEffect(() => {
    if (!threeDEnabled) setThreeDMenuOpen(false);
  }, [threeDEnabled]);
  const [importOpen, setImportOpen] = useState(false);
  const [apProfileOpen, setApProfileOpen] = useState(false);
  const [sceneExportOpen, setSceneExportOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [sceneExportState, setSceneExportState] = useState(null);
  const [sceneAllFloors, setSceneAllFloors] = useState(true);
  const [sceneFurniture, setSceneFurniture] = useState(false);
  const open = !collapsed || peek;
  // a click on a tab always opens the ribbon and it stays open; only the
  // ^ button folds it (a double click used to fold it by accident)
  const pick = (id) => {
    setTab(id);
    if (collapsed) {
      setCollapsed(false);
      setPeek(false);
    }
  };
  const ToolButton = tab === "draw" ? Small : Big;
  const toolBtn = (id, icon, label, title) => (
    <ToolButton
      icon={icon}
      label={label}
      title={title}
      active={tool === id}
      onClick={() => {
        setTool(id);
        setPeek(false);
      }}
    />
  );
  const overlay = (id) => overlays.find((o) => o.id === id);
  const toggleLayer = (id, on) =>
    setHiddenLayers(on ? hiddenLayers.filter((x) => x !== id) : [...hiddenLayers, id]);
  const cellular = workspace === "cellular";
  // The Design Plan is a full workspace. A Properties panel here would cover
  // its component ribbon and schematic, so keep the global panel closed.
  const propertiesVisible = open && tab === "properties" && Boolean(properties) && !designPlanOpen;
  const compactActions = tab === "draw" || propertiesVisible;
  const propertiesOverPlan = propertiesVisible && !showTools;
  const panelVisible = propertiesVisible || (open && tab !== "properties" && (showTools || (tab === "settings" && activePage === "design")));
  useEffect(() => { onPropertiesVisible?.(propertiesVisible); }, [onPropertiesVisible, propertiesVisible]);
  const exportScene = async (format) => {
    setSceneExportState({ busy: true });
    try {
      const options = {
        floorIds: sceneAllFloors ? undefined : [plan.selectedFloorId],
        includeFurniture: sceneFurniture,
        sources: cellular ? "cellular" : "wifi",
      };
      const result = format === "glb"
        ? await buildSceneGlb(plan, options)
        : await buildSceneZip(plan, options);
      downloadBlob(result.blob, format === "glb" ? "indoor-planner-scene.glb" : "ray-tracing-scene.zip");
      setSceneExportState({
        done: format === "glb"
          ? `Exported GLB with ${result.config.floors.length} floor${result.config.floors.length === 1 ? "" : "s"}, ${result.config.meshes.length} meshes and ${result.config.accessPoints.length} ${cellular ? "antennas" : "access points"}.`
          : `Exported ${result.config.meshes.length} meshes and ${result.config.accessPoints.length} ${cellular ? "antennas" : "access points"}.`,
        warnings: result.warnings,
      });
    } catch (error) {
      setSceneExportState({ error: error.message, warnings: error.warnings });
    }
  };

  const drawingOptions = <DrawingOptions snap={snap} setSnap={setSnap} snapGrid={snapGrid} setSnapGrid={setSnapGrid}
    showMeasurements={showMeasurements} onShowMeasurementsChange={onShowMeasurementsChange} />;

  return (
    <div className={`ribbon${open ? "" : " collapsed"}${peek || propertiesOverPlan ? " peek" : ""}${propertiesOverPlan ? " properties-over-plan" : ""}`}
      onMouseLeave={({ currentTarget }) => {
        if (!currentTarget.contains(document.activeElement)) setPeek(false);
      }}>
      <div className="ribbon-tabs" role="tablist" aria-label="Editor and project pages">
        <button type="button" role="tab" aria-selected="false" className="ribbon-page-tab" onClick={onProjects} title="Return to the project library">Projects</button>
        {[...TABS, ...(properties ? [["properties", "Properties"]] : [])].map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={id === "designplan" ? designPlanOpen : tab === id && (id !== "properties" || propertiesVisible)}
            className={(id === "designplan" ? designPlanOpen : tab === id && panelVisible) ? "active" : ""}
            onClick={() => {
              if (id === "designplan") {
                if (activePage !== "design") onPageChange?.("design");
                onOpenDesignPlan?.();
                return;
              }
              if (designPlanOpen || activePage !== "design") onPageChange?.("design");
              pick(id);
            }}
          >
            {label}
          </button>
        ))}
        {availablePages.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activePage === id && !(id === "design" && designPlanOpen)}
            className={`ribbon-page-tab${activePage === id && !(id === "design" && designPlanOpen) ? " active" : ""}`}
            onClick={() => onPageChange?.(id)}
          >
            {label}
          </button>
        ))}
        <span className="ribbon-tabs-fill" />
        {(showTools || propertiesVisible) && <button
          type="button"
          className="ribbon-collapse"
          title={collapsed ? "Keep the ribbon open" : "Collapse the ribbon (more room for the plan)"}
          aria-label={collapsed ? "Keep the ribbon open" : "Collapse the ribbon"}
          onClick={() => {
            setCollapsed((c) => !c);
            setPeek(false);
          }}
        >
          <Icon name={collapsed ? "chevronDown" : "chevronUp"} size={16} />
        </button>}
      </div>
      {panelVisible && (
        <div className={`ribbon-panel${tab === "settings" ? " settings-ribbon-panel" : ""}${propertiesVisible ? " ribbon-properties-panel" : ""}${compactActions ? " ribbon-compact-actions" : ""}`}
          role="tabpanel" aria-label={propertiesVisible ? "Properties" : undefined}>
          {propertiesVisible && <PropertiesRibbon {...properties} key={`${properties.context.kind}:${properties.context.item?.id || ""}`}
            Group={Group} Action={Small} />}
          {tab === "home" && (
            <>
              {importActions && (
                <Group label="Import">
                  <button type="button" className="ribbon-big" aria-haspopup="dialog" onClick={() => setImportOpen(true)}>
                    <AppIcon name="import" size={22} />
                    <span>Import</span>
                  </button>
                  {importOpen && <ProjectImportDialog {...importActions} onClose={() => setImportOpen(false)} />}
                </Group>
              )}
              <Group label="History">
                <Big icon="undo" label="Undo" disabled={!canUndo} title="Undo (Ctrl+Z)" onClick={onUndo} />
                <Big icon="redo" label="Redo" disabled={!canRedo} title="Redo (Ctrl+Y)" onClick={onRedo} />
              </Group>
              <Group label="Selection">
                {toolBtn("select", "select", "Select", "Select / Cursor — exit drawing mode (V). Click or drag to select RF equipment; Shift+drag selects plan items; Shift+Alt+drag selects walls only.")}
                <Big icon="wall" label="Select walls" active={selectionMode === "walls"} title="Then drag a box to select complete walls (Shift+Alt+drag also works)" onClick={() => { setTool?.("select"); setSelectionMode?.("walls"); }} />
                <Big icon="area" label="Select area" active={selectionMode === "area"} title="Then drag a box to select plan items inside it (Shift+drag also works)" onClick={() => { setTool?.("select"); setSelectionMode?.("area"); }} />
                <Big icon="trash" label="Delete" disabled={!hasSelection} title="Delete the selected item (Delete key)" onClick={onDelete} />
                <Big
                  icon="props"
                  label="Properties"
                  active={false}
                  title="Show the Properties tab"
                  onClick={() => { if (!properties) openPanel("selection"); pick("properties"); }}
                />
              </Group>
              {editActions && (
                <Group label="Edit">
                  <Big icon="copy" label="Copy" disabled={!hasSelection} title="Copy the selection (Ctrl+C; Ctrl+X cuts)" onClick={editActions.copy} />
                  <Big icon="paste" label="Paste" disabled={!editActions.canPaste} title="Paste on this floor (Ctrl+V)" onClick={editActions.paste} />
                  <Big icon="duplicate" label="Duplicate" disabled={!hasSelection} title="Copy and paste the selection in one step (Ctrl+D)" onClick={editActions.duplicate} />
                  <Big icon="group" label="Group" disabled={!editActions.canGroup} title="Group the selected items: they select, move, turn, copy and delete together (Ctrl+G)" onClick={editActions.group} />
                  <Big icon="ungroup" label="Ungroup" disabled={!editActions.canUngroup} title="Dissolve the selected group (Ctrl+Shift+G)" onClick={editActions.ungroup} />
                </Group>
              )}
              <Group label="Plan">
                <Check label="Static (rooms do not move)" checked={isStatic} onChange={onStaticChange} />
                {drawingOptions}
              </Group>
              <Group label="3D view">
                <div className="ribbon-3d-menu-wrap" ref={threeDMenuRef} onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) setThreeDMenuOpen(false);
                }}>
                  <button
                    type="button"
                    className="ribbon-3d-menu-trigger"
                    disabled={!threeDEnabled}
                    aria-haspopup="true"
                    aria-expanded={threeDMenuOpen}
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      setThreeDMenuPosition({
                        top: rect.bottom + 4,
                        left: Math.max(8, Math.min(rect.left, window.innerWidth - 288)),
                      });
                      setThreeDMenuOpen((open) => !open);
                    }}
                  >
                    <Settings2 size={16} aria-hidden="true" />
                    <span>3D options</span>
                    <ChevronDown size={14} aria-hidden="true" />
                  </button>
                  {threeDMenuOpen && threeDEnabled && (
                    <div className="ribbon-3d-menu" role="group" aria-label="3D view options" style={{ top: threeDMenuPosition.top, left: threeDMenuPosition.left }}>
                      <label>
                        <span>Equipment labels</span>
                        <select aria-label="Equipment label mode" value={labelMode} onChange={(e) => setLabelMode?.(e.target.value)}>
                          <option value="off">Off</option>
                          <option value="id">Equipment ID</option>
                          <option value="type">ID + type / rating</option>
                          <option value="model">ID + model</option>
                        </select>
                      </label>
                      <label>
                        <span>Label size</span>
                        <input aria-label="Equipment label size" type="range" min="0.7" max="1.5" step="0.1" value={labelScale} onChange={(e) => setLabelScale?.(Number(e.target.value))} />
                      </label>
                      {(plan?.floors?.length || 0) > 1 && (
                        <label>
                          <span>Floors shown</span>
                          <select aria-label="Floors shown" value={stackMode} onChange={(e) => setStackMode?.(e.target.value)}>
                            <option value="floor">This floor</option>
                            <option value="building">Building</option>
                            <option value="exploded">Exploded</option>
                          </select>
                        </label>
                      )}
                    </div>
                  )}
                </div>
              </Group>
            </>
          )}
          {tab === "draw" && (
            <>
              <Group label="Rooms" actionRows>
                {toolBtn("rectangle", "rect", "Rectangle", "Draw a rectangle room: press and drag")}
                {toolBtn("polygon", "polygon", "Polygon", "Draw a room corner by corner")}
                {toolBtn("circle", "circle", "Circle room")}
              </Group>
              <Group label="Building" actionRows>
                {toolBtn("boundary", "boundary", "Boundary", "Draw the building outline")}
                {toolBtn("wall", "wall", "Wall", "Click corners to draw connected walls. Double-click the last point or press Esc to finish. Closed walls become rooms automatically.")}
                {toolBtn("arcwall", "arcwall", "Curved wall", "Curved wall: click its start, its end, then a point it passes through")}
              </Group>
              <Group label="Modify" actionRows>
                {toolBtn("trim", "trim", "Trim", "Click the part of a wall to cut back to the walls it crosses")}
                {toolBtn("extend", "extend", "Extend", "Click near a wall end to run it to the next wall")}
                {toolBtn("offset", "offset", "Offset", "Click a wall, then where its parallel copy goes")}
                {toolBtn("mirror", "mirror", "Mirror", "Select walls (Shift+click or Shift+drag a box), then click two points of the mirror line: mirrored copies are added")}
                {toolBtn("align", "align", "Align", "Click the reference wall, then each wall to line up with it")}
                {toolBtn("measure", "measure", "Measure", "Click two points: a dimension line stays on the plan (select it and press Delete to remove it)")}
                {toolBtn("measureangle", "angle", "Angle", "Click a point, the corner, then a point on the other side: the angle stays on the plan")}
                {toolBtn("measurearea", "area", "Area", "Click corner after corner, then the first corner again: the area and perimeter stay on the plan")}
              </Group>
              {onJoinWalls && (
                <Group label="Join walls" actionRows>
                  <Small icon="wall" label="Join straight" disabled={!canJoinWalls}
                    title="Shift-click the wall pieces, then join them into one straight wall"
                    onClick={() => onJoinWalls("straight")} />
                  <Small icon="arcwall" label="Join as curve" disabled={!canJoinWalls}
                    title="Shift-click the wall pieces that follow a curve, then join them into one curved wall"
                    onClick={() => onJoinWalls("curve")} />
                  <Small icon="extend" label="Connect ends" disabled={!canConnectWallEnds}
                    title="Shift-click a straight wall and a curved wall, then connect their closest ends"
                    onClick={() => onJoinWalls("connect")} />
                </Group>
              )}
              <Group label="Openings" actionRows>
                {toolBtn("door", "door", "Door", "Click on a wall to add a door")}
                {toolBtn("window", "window", "Window", "Click on a wall to add a window")}
              </Group>
              <Group label="Contents" actionRows>{toolBtn("furniture", "furniture", "Furniture")}</Group>
              <Group label="Options">{drawingOptions}</Group>
            </>
          )}
          {tab === "network" && (
            <>
              {cellular ? (
                <>
                  <Group label="Antennas">{toolBtn("cellular", "antenna", "Antenna", "Click on the plan to place an antenna")}</Group>
                  <Group label="DAS parts">
                    {toolBtn("dassource", "source", "Source", "Source (BTS / repeater)")}
                    {toolBtn("splitter", "splitter", "Splitter")}
                    {toolBtn("coupler", "coupler", "Coupler")}
                    {toolBtn("combiner", "combiner", "Combiner")}
                    <div className="flex items-center">
                      {toolBtn("riser", "riser", "Riser", "Place the selected riser variant")}
                      <select className="max-w-28 rounded-control border border-border-soft bg-surface text-ui-sm"
                        aria-label="Riser variant and shaft settings" value="" onChange={(event) => {
                          if (event.target.value) props.onRiserAction?.(event.target.value);
                        }}>
                        <option value="">Riser options</option>
                        <option value="standard">Standard Riser</option>
                        <option value="multi">Multi-Port Riser</option>
                        <option value="create">Create Building Shaft</option>
                        {physicalShafts(plan).map((shaft) => <option key={shaft.id} value={`shaft:${shaft.id}`}>{shaft.name} settings</option>)}
                      </select>
                    </div>
                  </Group>
                  <Group label="Cables">
                    <CableRibbonControls
                      plan={plan}
                      active={tool === "dascable"}
                      options={dasOptions}
                      onOpenCatalogue={() => {
                        setPeek(false);
                        onOpenCableCatalogue();
                      }}
                      onActivate={() => {
                        if (tool !== "dascable") setTool("dascable");
                        setPeek(false);
                      }}
                      onChange={(fields) => setDasOptions((options) => ({ ...options, ...fields }))}
                    />
                  </Group>
                </>
              ) : (
                <>
                  <Group label="Access points">{toolBtn("wifi", "wifi", "Wi-Fi AP", "Click on the plan to place an access point")}</Group>
                  {optimization && (
                    <Group label="AP profile">
                      <button type="button" className="ribbon-small" onClick={() => setApProfileOpen(true)}>
                        <Settings2 size={16} aria-hidden="true" />
                        <span>AP profile</span>
                      </button>
                    </Group>
                  )}
                </>
              )}
            </>
          )}
          {tab === "network" && apProfileOpen && (
            <Dialog
              open
              onClose={() => setApProfileOpen(false)}
              title="Wi-Fi AP profile"
              description="Set the default access point radio properties and apply them to existing APs."
              className="ap-profile-dialog"
              footer={<Button variant="primary" onClick={() => setApProfileOpen(false)}>Done</Button>}
            >
              <ApProfileEditor plan={plan} mutate={mutate} optimization={optimization} />
            </Dialog>
          )}
          {tab === "settings" && settingsPanel}
          {tab === "prediction" && (
            <>
              <Group label="Run">
                {cellular ? (
                  <Big icon="prediction" label="Prediction" active={panelMode === "cellular"} onClick={() => openPanel("cellular")} />
                ) : (
                  <>
                    <Big icon="prediction" label="Prediction" active={panelMode === "prediction"} onClick={() => openPanel("prediction")} />
                    <Big icon="optimise" label="Optimise APs" active={panelMode === "optimize"} onClick={() => openPanel("optimize")} />
                  </>
                )}
              </Group>
              <Group label="Map" stack>
                {overlay("heatmap") && (
                  <Check label={overlay("heatmap").label} checked={overlay("heatmap").checked} onChange={overlay("heatmap").onChange} />
                )}
                <OpacityStepper value={heatmapOpacity} onChange={setHeatmapOpacity} />
              </Group>
              <Group label="Legend">
                <LegendMenu sections={legendSections} onChange={setLegendSections} />
              </Group>
            </>
          )}
          {tab === "view" && (
            <>
              <Group label="View">
                <Big icon="view2d" label="2D" active={view === "2d"} onClick={() => setView("2d")} />
                <Big icon="view3d" label="3D" active={view === "3d"} onClick={() => setView("3d")} />
                <Big icon="split" label="Side by side" active={view === "split"} onClick={() => setView("split")} />
              </Group>
              <Group label="Zoom">
                <Big icon="zoomOut" label="Out" onClick={() => setZoom(Math.max(0.25, ribbonZoom / 1.2))} />
                <Big icon="zoomIn" label="In" onClick={() => setZoom(Math.min(4, ribbonZoom * 1.2))} />
                <Big icon="fit" label={`${Math.round(ribbonZoom * 100)}%`} title="Back to 100%" onClick={() => setZoom(1)} />
              </Group>
              <Group label="Plan layers" stack>
                <div className="ribbon-checks">
                  {LAYERS.map((layer) => (
                    <Check
                      key={layer.id}
                      label={layer.id === "sources" ? (cellular ? "Antennas and DAS" : "Wi-Fi APs") : layer.label.replace(" (not detected)", "")}
                      checked={!hiddenLayers.includes(layer.id)}
                      onChange={(on) => toggleLayer(layer.id, on)}
                    />
                  ))}
                </div>
              </Group>
              <Group label="Names and data" stack>
                <div className="ribbon-checks">
                  {overlays
                    .filter((o) => o.id !== "heatmap")
                    .map((o) => (
                      <Check key={o.id} label={o.label} checked={o.checked} onChange={o.onChange} />
                    ))}
                </div>
              </Group>
            </>
          )}
          {tab === "export" && (
            <>
              <Group label="Picture">
                <Big icon="image" label={imageBusy ? "Saving…" : "Plan image"} disabled={imageBusy} title="Download the plot as it looks now (PNG)" onClick={onDownloadImage} />
              </Group>
              <Group label="Ray-tracing scene">
                <button type="button" className="ribbon-small" onClick={() => { setSceneExportState(null); setSceneExportOpen(true); }}>
                  <Box size={16} aria-hidden="true" />
                  <span>3D scene</span>
                </button>
              </Group>
              {cellular && (
                <Group label="Reports">
                  <Big icon="report" label="Export reports" onClick={onCellularReports} />
                </Group>
              )}
              {!cellular && (
                <Group label="Reports">
                  <Big icon="report" label="Export reports" onClick={onWifiReports} />
                </Group>
              )}
              <Group label="Help">
                <button type="button" className="ribbon-big" title="How to use Indoor Planner (view, search or download)" onClick={() => setManualOpen(true)} data-user-manual-open>
                  <BookOpen size={22} aria-hidden="true" />
                  <span>User manual</span>
                </button>
              </Group>
            </>
          )}
          {manualOpen && <UserManual workspace={workspace} onClose={() => setManualOpen(false)} />}
          {tab === "export" && sceneExportOpen && (
            <Dialog
              open
              onClose={() => setSceneExportOpen(false)}
              title="Ray-tracing scene export"
              description="Export the current building geometry and radio sources for ray-tracing or general 3D viewers."
              className="scene-export-dialog"
              footer={<Button variant="secondary" onClick={() => setSceneExportOpen(false)}>Close</Button>}
            >
              <div className="scene-export-options">
                <label className="check">
                  <input type="checkbox" checked={sceneAllFloors} onChange={(event) => setSceneAllFloors(event.target.checked)} />
                  All floors (otherwise the selected floor only)
                </label>
                <label className="check">
                  <input type="checkbox" checked={sceneFurniture} onChange={(event) => setSceneFurniture(event.target.checked)} />
                  Include furniture as wooden boxes
                </label>
                <div className="button-row">
                  <Button variant="primary" disabled={sceneExportState?.busy} onClick={() => exportScene("zip")}>Export scene (.zip)</Button>
                  <Button variant="secondary" disabled={sceneExportState?.busy} onClick={() => exportScene("glb")}>Export GLB</Button>
                </div>
                {sceneExportState?.done && <p role="status">{sceneExportState.done}</p>}
                {sceneExportState?.error && <p className="error" role="alert">{sceneExportState.error}</p>}
                {sceneExportState?.warnings?.map((warning) => <small key={warning} className="scene-export-warning">{warning}</small>)}
              </div>
            </Dialog>
          )}
        </div>
      )}
    </div>
  );
}
