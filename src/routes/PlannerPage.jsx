import { askConfirm } from "../components/ui/confirmDialog.jsx";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { useNavigate, useParams } from "react-router-dom";
import { getProject, saveProject } from "../services/projects.js";
import { initialPlan, uid } from "../models/plan.js";
import {
  areaOf,
  bbox,
  inside,
  overlapWarnings,
  nestedRoomNotes,
  pointsOf,
  resizePolygonPoints,
  roomContents,
  shiftRoomContents,
} from "../utils/geometry.js";
import {
  boundaryArea,
  rotateBoundary,
  rotateBuilding,
  rotateFurniture,
  rotateInteriorWall,
  rotateParts,
  rotateRoom,
  rotationLosesData,
} from "../utils/rotate.js";
import {
  readBuilding,
  readLogs,
  downloadReviewedRooms,
  downloadBuildingTemplate,
} from "../services/imports.js";
import { listSessions, loadSessions } from "../services/sessions.js";
import {
  getFloorLogs,
  getMeasuredArea,
  getMetricRanges,
} from "../utils/logOverlay.js";
import { num } from "../utils/number.js";
import { wallsFullyInsideBox } from "../utils/boxSelection.js";
import DesignPanel from "../components/panels/DesignPanel.jsx";
import { areaConfig, buildAreas } from "../infra/prediction/areas.js";
import WifiDesignPlan from "../components/planner/WifiDesignPlan.jsx";
import DasSchematic from "../components/planner/DasSchematic.jsx";
import CellularReports from "../components/planner/CellularReports.jsx";
import WifiReports from "../components/planner/WifiReports.jsx";
import { createReportSnapshot } from "../infra/export/reportSnapshot.js";
import AddFloorDialog from "../components/planner/AddFloorDialog.jsx";
import MoveFloorDialog from "../components/planner/MoveFloorDialog.jsx";
import RenameFloorDialog from "../components/planner/RenameFloorDialog.jsx";
import { clearDasDesign } from "../infra/cellular/scenarios.js";
import { coveredFloorIds } from "../infra/cellular/runFloors.js";
import { carrierLabel } from "../infra/cellular/bands.js";
import { moveFloorContents, floorsInOrder } from "../utils/moveFloorContents.js";
import { scaleFloors, undoFloorScale } from "../utils/floorScale.js";
import FloorSizeDialog from "../components/planner/FloorSizeDialog.jsx";
import MultiFloorImport from "../components/planner/multiFloor/MultiFloorImport.jsx";
import { applyBatchImport } from "../utils/batchImport.js";
import { duplicateFloor } from "../utils/duplicateFloor.js";
import SettingsPanel from "../components/panels/SettingsPanel.jsx";
import AlignmentPanel from "../components/panels/AlignmentPanel.jsx";
import CablingPanel from "../components/panels/CablingPanel.jsx";
import useCableOverlay from "../hooks/useCableOverlay.js";
import { resolveWifiCablingVisible, wifiRiserCableCount, wifiRiserServedFloors } from "../infra/wifi/floorPlanOverlay.js";
import CapacityPanel from "../components/panels/CapacityPanel.jsx";
import { useRayTracedPrediction } from "../hooks/useRayTracedPrediction.js";
import { useApOptimization } from "../hooks/useApOptimization.js";
import { plotFileName, plotImageBlob } from "../utils/plotImage.js";
import { wifiApLabels, wifiApNameAllocator } from "../utils/wifiApNames.js";
import { downloadBlob } from "../utils/sceneExport.js";
import {
  getMap as getRtMap,
  submitSimulation,
  uploadScene,
  waitForSimulation,
} from "../services/simulation.js";
import { COMPARED_BANDS, bandPlan, switchWifiBand, wifiBandKey } from "../utils/bandVariants.js";
import { planStamp as wifiPlanStamp } from "../utils/savedResults.js";
import { mergeSharedWall, snapCollidingWalls } from "../utils/wallMerge.js";
import {
  addWalls,
  applyTopology,
  deleteWalls,
  moveWallEnds,
  moveWalls,
  syncWallBoundRooms,
  topologyIssues,
} from "../utils/geometryTopology.js";
import { migratePlan } from "../utils/planSchema.js";
import ShaftConfigDialog from "../components/planner/ShaftConfigDialog.jsx";
import {
  activatesProperties, DAS_PLAN_SELECTION, fromPlanSelection, propertySelection, selectionObject,
  toPlanSelection, WIFI_PLAN_SELECTION,
} from "../components/planner/propertySelection.js";
import { Button, Dialog } from "../components/ui/Controls.jsx";
import { isRiser, MAX_RISER_CHANNELS, physicalShafts, primaryChannel, resizeChannels, shaftEntryLocked } from "../infra/cellular/physicalShafts.js";
import { linkRadioUnitCarriers } from "../infra/cellular/radioUnitCarrierLink.js";
import { cleanDesignPlan } from "../infra/cellular/designPlanView.js";
import { cleanWifiDesignPlan } from "../infra/wifi/wifiDesignPlanView.js";
import { misplacedItems, placementResolvedMessage } from "../infra/cellular/floorReassignment.js";
import { parseThickness, withManualThickness } from "../utils/wallSolids.js";
import { applyWallConstraints, createWallConstraint } from "../utils/cadConstraints.js";
import { copySelection, pasteClipboard } from "../utils/clipboard.js";
import { dimensionValue, moveDimension, setDimensionPoint } from "../utils/measure.js";
import {
  deleteItems,
  expandSelection,
  followGroupEdits,
  groupItems,
  groupOf,
  liveMembers,
  moveItems,
  rotateItems,
  ungroup,
} from "../utils/groups.js";
import {
  addArcWall,
  alignWalls,
  curveWallIds,
  editArcWall,
  extendWall,
  mirrorWalls,
  offsetWalls,
  trimWall,
  wallAt,
} from "../utils/cadTools.js";
import { connectWallEnds, joinWallFragments } from "../utils/wallJoin.js";
import {
  createHistory,
  recordEdit,
  resetHistory as clearHistory,
  stepHistory as stepEdit,
} from "../utils/editHistory.js";
import {
  distanceAlongWall,
  mergeTwoWalls,
  openingsAfterBreak,
  openingsOntoRoom,
  openingsOntoWalls,
  roomOutlineFromWalls,
  splitWall,
  wallsFromRoom,
} from "../utils/wallRoom.js";
import {
  defaultKpiFor,
  kpisForKind,
} from "../utils/indoorLogKpis.js";
import { DEFAULT_LEGEND_SECTIONS } from "../components/planner/MapLegend.jsx";
import { useCellularPrediction } from "../hooks/useCellularPrediction.js";
import { cellularOf, newAntennaFields } from "../infra/cellular/model.js";
import { nearestConnections, suggestedMode } from "../infra/cellular/nearestConnection.js";
import { BUILDING_EQUIPMENT_NAMES, nextEquipmentName, syncEquipmentNames } from "../infra/cellular/equipmentNames.js";
import {
  DAS_TYPES,
  DEFAULT_CABLE_ID,
  RISER_CABLE_ID,
  cableLengthEstimated,
  cableLengthM,
    cableRoute, displayCableRoute,
  dasCatalogue,
  dasPlacementModel,
  newDasPart,
  connectorOf,
  outputPorts,
  partOutputs,
  portsOf,
  withoutLooseCables,
} from "../infra/cellular/das.js";
import { buildConnection, componentPorts, findPort, withCable, withoutCables } from "../infra/cellular/physicalPorts.js";
import {
  EMPTY_DRAFT,
  ROUTING_MODE_IDS,
  cableDraftReducer,
  clickBends,
  draftActive,
  nextOutputSuggestion,
  orientedEnds,
  resolvePortClick,
  routeBends,
  routingMode,
} from "../infra/cellular/cableDrawing.js";
import { drawingShortcut } from "../utils/drawingShortcuts.js";
import { WORKSPACES, useWorkspace, workspaceOf } from "../workspace.js";
import Ribbon from "../components/planner/Ribbon.jsx";
import RfPropertiesDialog, { RfContextMenu } from "../components/planner/RfPropertiesDialog.jsx";
import WorkspaceFooter from "../components/planner/WorkspaceFooter.jsx";
import { MeasurementUnitProvider } from "../utils/measurementUnits.jsx";
import { setTauriWindowTitle } from "../utils/tauriWindow.js";
import { useWindowTitlebar } from "../components/WindowTitlebarContext.jsx";
import AntennaPickerDialog from "../components/planner/AntennaPickerDialog.jsx";
import { antennaEirps } from "../infra/cellular/autoDesign.js";
import { onAntennaSetupRequest } from "../components/planner/antennaSetup.js";

// heights for a newly placed source come from the project's radio settings (plan.rf)
const defaultSource = (kind, p, floorId, rf = {}) => ({
  id: uid(),
  floorId,
  kind,
  name: kind === "wifi" ? "Wi-Fi AP" : "Cellular site",
  technology: kind === "wifi" ? "Wi-Fi" : "5G",
  antennaPattern: "omni",
  x: p.x,
  z: p.z,
  heightM: kind === "wifi" ? num(rf.newApHeightM, 2.7) : num(rf.newCellHeightM, 3),
  txPowerDbm: kind === "wifi" ? 20 : 30,
  freqMHz: kind === "wifi" ? 2400 : 3500,
  antennaGainDbi: 0,
  azimuthDeg: 0,
  beamwidthDeg: 120,
  sectors: [],
});

const findRoomWallPlacement = (rooms, point, openingWidth, tolerance) => {
  let closest = null;
  for (const room of rooms) {
    if (room.shape && room.shape !== "rectangle") continue;
    const bounds = bbox(room);
    const candidates = [
      {
        side: "north",
        distance: Math.abs(point.z - bounds.minZ),
        along: point.x - bounds.minX,
        length: bounds.maxX - bounds.minX,
      },
      {
        side: "south",
        distance: Math.abs(point.z - bounds.maxZ),
        along: point.x - bounds.minX,
        length: bounds.maxX - bounds.minX,
      },
      {
        side: "west",
        distance: Math.abs(point.x - bounds.minX),
        along: point.z - bounds.minZ,
        length: bounds.maxZ - bounds.minZ,
      },
      {
        side: "east",
        distance: Math.abs(point.x - bounds.maxX),
        along: point.z - bounds.minZ,
        length: bounds.maxZ - bounds.minZ,
      },
    ];
    for (const wall of candidates) {
      const along = Math.max(0, Math.min(wall.length, wall.along));
      const distance = Math.hypot(wall.distance, wall.along - along);
      if (
        wall.length >= openingWidth &&
        distance <= tolerance &&
        (!closest || distance < closest.distance)
      ) {
        closest = {
          room,
          side: wall.side,
          distance,
          offset: Math.max(
            0,
            Math.min(wall.length - openingWidth, along - openingWidth / 2),
          ),
        };
      }
    }
  }
  return closest;
};

export default function PlannerPage() {
  const { projectId, section } = useParams();
  const navigate = useNavigate();
  const { projectName, setProjectName, saveState, setSaveState } = useWindowTitlebar();
  const [project, setProject] = useState(null),
    [plan, setPlan] = useState(initialPlan);
  // Wi-Fi and cellular projects are separate workspaces; cabling and
  // capacity are Wi-Fi tools.
  const workspace = workspaceOf(plan);
  const license = useWorkspace();
  const tabs = workspace === "cellular"
    ? ["design", "alignment", "settings"]
    : ["design", "alignment", "cabling", "capacity", "settings"];
  const tab = tabs.includes(section) ? section : "design";
  const setTab = (value) => navigate(`/projects/${projectId}/${value}`);
  // DAS Cable tool: the cable being drawn (never saved until it is completed):
  // its start port, the bends clicked since, the item whose port is being chosen
  // (cableDrawing.js). One reducer, so every way out of drawing clears the same state.
  const [cableDraftState, draftCable] = useReducer(cableDraftReducer, EMPTY_DRAFT);
  const cableStartPort = cableDraftState.start; // { id, port, dir: "in" | "out", radioUnitId }
  const cableFrom = cableStartPort?.id || null;
  const cablePoints = cableDraftState.points;
  const cablePick = cableDraftState.pick;
  // types chosen in the DAS tool bar for the next part or cable placed; the
  // routing mode stays for the next cables until it is changed
  const [chosenDasOptions, setDasOptions] = useState(() => {
    const options = { cable: "auto", cableConnectors: 2, cableExtraM: 0, routeMode: "direct", routeFirst: "horizontal", autoAdvance: true };
    try {
      options.cable = localStorage.getItem("cellular.cableType") || "auto";
      const routeMode = localStorage.getItem("cellular.cableRouteMode");
      if (ROUTING_MODE_IDS.includes(routeMode)) options.routeMode = routeMode;
      if (localStorage.getItem("cellular.cableRouteFirst") === "vertical") options.routeFirst = "vertical";
      const count = Number(localStorage.getItem("cellular.riserChannels"));
      if (Number.isInteger(count) && count >= 2 && count <= MAX_RISER_CHANNELS) options.riserChannels = count;
    } catch { /* browser storage can be disabled */ }
    return options;
  });
  useEffect(() => {
    try {
      localStorage.setItem("cellular.cableType", chosenDasOptions.cable);
      localStorage.setItem("cellular.cableRouteMode", chosenDasOptions.routeMode);
      localStorage.setItem("cellular.cableRouteFirst", chosenDasOptions.routeFirst);
      localStorage.setItem("cellular.riserChannels", String(chosenDasOptions.riserChannels || 1));
    } catch { /* optional preferences */ }
  }, [chosenDasOptions.cable, chosenDasOptions.routeMode, chosenDasOptions.routeFirst, chosenDasOptions.riserChannels]);
  const [shaftDialog, setShaftDialog] = useState(null);
  const [renameFloorId, setRenameFloorId] = useState(null);
  const [propertyRequest, setPropertyRequest] = useState(0);
  const [propertiesVisible, setPropertiesVisible] = useState(false);
  const [tidyRequest, setTidyRequest] = useState(null);
  const [placementCount, setPlacementCount] = useState(4);
  const dasOptions = useMemo(() => ({
    ...chosenDasOptions,
    cable: Object.hasOwn(dasCatalogue(plan).cables, chosenDasOptions.cable) ? chosenDasOptions.cable : "auto",
    ...Object.fromEntries(["splitter", "coupler", "combiner", "riser"].map((type) =>
      [type, dasPlacementModel(plan, type, chosenDasOptions[type])],
    )),
  }), [plan, chosenDasOptions]);
  const [view, setViewState] = useState("2d"),
    [tool, setTool] = useState("select"),
    [selectionMode, setSelectionMode] = useState("default"),
    [selected, setSelected] = useState(null),
    [panelMode, setPanelMode] = useState("selection"),
    [planView, setPlanView] = useState(false),
    [snap, setSnap] = useState(true),
    // snapping grid (metres); endpoint / midpoint / crossing / wall / angle
    // snapping is on whenever Snap is
    [snapGrid, setSnapGrid] = useState(0.5),
    // several items selected at once (Shift+click, Shift+drag a box)
    [multi, setMulti] = useState([]),
    // the clicks a CAD tool has collected so far (arc, mirror, offset, align)
    [cadPick, setCadPick] = useState(null),
    [showRoomNames, setShowRoomNames] = useState(true),
    [showFurnitureNames, setShowFurnitureNames] = useState(true),
    [showWifiNames, setShowWifiNames] = useState(true),
    [showDasNames, setShowDasNames] = useState(true),
    [showAntennaPortPower, setShowAntennaPortPower] = useState(true),
    [showAntennaEirp, setShowAntennaEirp] = useState(true),
    [showDasCableLengths, setShowDasCableLengths] = useState(false),
    [showMeasurements, setShowMeasurements] = useState(false),
    [showCablesChoice, setShowCablesChoice] = useState(null),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const showCables = resolveWifiCablingVisible(showCablesChoice, workspace, plan.cabling?.racks || []);
  useEffect(() => {
    setTauriWindowTitle(projectName.trim() || "Indoor Planner");
  }, [projectName]);
  // a message closes by itself: 5 s, longer for long text (at most 12 s); not while the pointer is on it
  const [messageHeld, setMessageHeld] = useState(false);
  useEffect(() => setMessageHeld(false), [message]); // a new message starts its own time
  useEffect(() => {
    if (!message || messageHeld) return undefined;
    const ms = Math.min(12000, Math.max(5000, 2000 + String(message).length * 60));
    const timer = setTimeout(() => setMessage(""), ms);
    return () => clearTimeout(timer);
  }, [message, messageHeld]);
  const [heatmap, setHeatmap] = useState(false),
    [heatmapOpacity, setHeatmapOpacity] = useState(0.8),
    [logsVisible, setLogsVisible] = useState(true),
    [logGrid, setLogGrid] = useState(false),
    [metric, setMetric] = useState("rssi"),
    [legendSections, setLegendSections] = useState(DEFAULT_LEGEND_SECTIONS),
    [mapMode, setMapMode] = useState("prediction"),
    [hiddenLayers, setHiddenLayers] = useState([]),
    [collisionFocus, setCollisionFocus] = useState(null),
    [gridSize, setGridSize] = useState(1),
    [aggregation, setAggregation] = useState("mean");
  const [zoom, setZoomState] = useState(1);
  const [labelMode, setLabelMode] = useState("id"); // 3D equipment labels: the name only ("A8") unless the user picks more
  const [labelScale, setLabelScale] = useState(1);
  const [stackMode, setStackMode] = useState("floor");
  const zoomRef = useRef(1);
  const setZoom = useCallback((nextOrUpdate) => {
    const next = typeof nextOrUpdate === "function" ? nextOrUpdate(zoomRef.current) : nextOrUpdate;
    zoomRef.current = next;
    setZoomState(next);
  }, []);
  const commitViewportZoom = useCallback((next) => {
    zoomRef.current = next;
    // Commit once after the 2D wheel gesture so the screen-sized handles update;
    // this also keeps 3D/split and the reset controls in sync with the camera.
    setZoomState(next);
  }, []);
  const setView = useCallback((next) => {
    // Sync the settled 2D camera when switching to a view that reads React zoom state.
    setZoomState(zoomRef.current);
    setViewState(next);
  }, []);
  const [draftRooms, setDraftRooms] = useState(null),
    [draftWalls, setDraftWalls] = useState([]),
    [draftFurniture, setDraftFurniture] = useState([]),
    [draftFloorId, setDraftFloorId] = useState(null),
    [draftMethod, setDraftMethod] = useState(null),
    [availableSessions, setAvailableSessions] = useState([]),
    [sessionInput, setSessionInput] = useState("");
  const saveTimer = useRef(null),
    version = useRef(0),
    loaded = useRef(false);
  // ---- undo / redo -----------------------------------------------------------
  // Every edit goes through mutate. Edits less than HISTORY_GAP_MS apart (the
  // pointer moves of one drag, a typed number) are one undo step.
  const HISTORY_LIMIT = 100,
    HISTORY_GAP_MS = 500;
  const planRef = useRef(plan);
  planRef.current = plan;
  // a part placed onto its floor: the "outside" warning about it becomes "resolved"
  const misplacedRef = useRef(null);
  useEffect(() => {
    const after = misplacedItems(plan);
    const before = misplacedRef.current;
    misplacedRef.current = after;
    if (before) setMessage((m) => placementResolvedMessage(plan, before, after, m));
  }, [plan]);
  const history = useRef(createHistory({ limit: HISTORY_LIMIT, gapMs: HISTORY_GAP_MS }));
  const [historySize, setHistorySize] = useState({ past: 0, future: 0 });
  const syncHistory = () =>
    setHistorySize({
      past: history.current.past.length,
      future: history.current.future.length,
    });
  const resetHistory = () => {
    clearHistory(history.current);
    syncHistory();
  };
  // merge: part of the previous step (a drag's later moves and its commit)
  const mutate = useCallback((fn, { merge = false } = {}) => {
    if (recordEdit(history.current, planRef.current, { merge })) syncHistory();
    setPlan((old) => {
      const next = typeof fn === "function" ? fn(old) : fn;
      // rooms found from walls always follow their walls, whatever moved them;
      // groups keep the pieces of a split wall and drop deleted members
      return syncEquipmentNames(old, followGroupEdits(old, syncWallBoundRooms(next, old)));
    });
    setSaveState("Unsaved");
  }, []);
  // step through the history; view preferences are not part of an edit
  const stepHistory = (from) => {
    const current = planRef.current;
    const target = stepEdit(history.current, from, current);
    if (!target) return;
    syncHistory();
    setPlan({
      ...target, preferences: current.preferences,
      ...(target.equipmentNaming === BUILDING_EQUIPMENT_NAMES && current.equipmentSequence && {
        equipmentSequence: current.equipmentSequence,
      }),
    });
    setSaveState("Unsaved");
    // drop a selection the restored plan no longer has
    setSelected((sel) => {
      const key = sel && listKey[sel.type];
      return !key || (target[key] || []).some((x) => x.id === sel.id)
        ? sel
        : null;
    });
  };
  // Static locks dragging whole rooms and boundaries (property menu and footer)
  const setStatic = (value) =>
    mutate((p) => ({
      ...p,
      property: { ...p.property, static: value },
    }));
  const undo = () => stepHistory("past");
  const redo = () => stepHistory("future");
  const undoKeys = useRef();
  // Delete / Backspace removes the selected item; Escape cancels a cable being drawn
  const editKeys = useRef();
  useEffect(() => {
    const onKey = (e) => {
      const k = editKeys.current;
      if (!k?.active) return;
      const t = e.target;
      if (t?.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t?.tagName)) return;
      // V / C / Escape / Backspace (drawingShortcuts.js); text fields and dialogs keep their keys
      const action = drawingShortcut(e, k);
      if (action === "select" || action === "dascable") {
        // the Design Plan has its own Cursor (it leaves its Connect mode)
        if (k.designPlanOpen) return;
        e.preventDefault();
        k.switchTool(action);
      } else if (action === "undoBend") {
        // the last bend of the cable being drawn, never the selected equipment
        e.preventDefault();
        k.undoBend();
      } else if (action === "cancel") k.cancel();
      else if ((e.key === "Delete" || e.key === "Backspace") && k.selected && !k.drafting) {
        e.preventDefault();
        k.remove();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // the shortcuts belong to the editor, like the footer buttons
  undoKeys.current = { undo, redo, active: tab === "design" && !renameFloorId };
  useEffect(() => {
    const onKey = (e) => {
      if (!undoKeys.current.active || !(e.ctrlKey || e.metaKey) || e.altKey)
        return;
      // text fields keep their own undo
      const t = e.target;
      if (
        t?.isContentEditable ||
        ["INPUT", "TEXTAREA", "SELECT"].includes(t?.tagName)
      )
        return;
      const k = e.key.toLowerCase();
      const c = undoKeys.current.clipboard;
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        undoKeys.current.undo();
      } else if (k === "y" || (k === "z" && e.shiftKey)) {
        e.preventDefault();
        undoKeys.current.redo();
      } else if (c && k === "c" && !e.shiftKey) {
        if (c.copySel()) e.preventDefault();
      } else if (c && k === "x" && !e.shiftKey) {
        if (c.copySel({ cut: true })) e.preventDefault();
      } else if (c && k === "v" && !e.shiftKey) {
        e.preventDefault();
        c.pasteSel();
      } else if (c && k === "d" && !e.shiftKey) {
        e.preventDefault();
        c.duplicateSel();
      } else if (c && k === "g") {
        e.preventDefault();
        if (e.shiftKey) c.ungroupSel();
        else c.groupSel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (!project || !loaded.current) return;
    const preferences = {
      view,
      heatmap,
      logsVisible,
      logGrid,
      metric,
      legendSections,
      hiddenLayers,
      gridSize,
      aggregation,
      snap,
      snapGrid,
      showRoomNames,
      showFurnitureNames,
      showWifiNames,
      showDasNames,
      showAntennaPortPower,
      showAntennaEirp,
      showDasCableLengths,
      showMeasurements,
      labelMode,
    };
    if (JSON.stringify(plan.preferences) === JSON.stringify(preferences))
      return;
    setSaveState("Unsaved");
    setPlan((p) => ({ ...p, preferences }));
  }, [
    view,
    heatmap,
    logsVisible,
    logGrid,
    metric,
    legendSections,
    hiddenLayers,
    gridSize,
    aggregation,
    snap,
    snapGrid,
    showRoomNames,
    showFurnitureNames,
    showWifiNames,
    showDasNames,
    showAntennaPortPower,
    showAntennaEirp,
    showDasCableLengths,
    showMeasurements,
    labelMode,
    project?.id,
    plan.preferences,
  ]);
  // Saves send the version this window last loaded or saved; they run one after
  // another, so a window never conflicts with its own saves. When the stored
  // project is newer (another window, an import), the save is refused (409) and
  // the newer version is loaded instead of being overwritten.
  const baseVersion = useRef(null);
  const saveChain = useRef(Promise.resolve());
  const saveNow = (id, name, p) => {
    const run = saveChain.current.then(() =>
      saveProject(id, name, p, baseVersion.current).then((item) => {
        baseVersion.current = item.updatedAt;
        return item;
      }),
    );
    saveChain.current = run.catch(() => {});
    return run;
  };
  const loadNewer = (id) => {
    setMessage("This project was changed elsewhere (another window or an import). The newer version is now open; your last change here was not saved.");
    open(id, { keepMessage: true });
  };
  useEffect(() => {
    if (!project || !loaded.current) return;
    const v = ++version.current;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      try {
        setSaveState("Saving…");
        const item = await saveNow(project.id, projectName, plan);
        if (v === version.current) {
          setProject(item);
          setSaveState("Saved");
        }
      } catch (e) {
        if (e.status === 409) return loadNewer(project.id);
        setSaveState("Save failed");
        setMessage(e.message);
      }
    }, 650);
    return () => clearTimeout(saveTimer.current);
  }, [plan, projectName, project?.id]);
  const open = async (id, { keepMessage = false } = {}) => {
    try {
      clearTimeout(saveTimer.current);
      loaded.current = false;
      const item = await getProject(id);
      baseVersion.current = item.updatedAt;
      const migrated = migratePlan({ ...initialPlan(), ...item.plan });
      // radio units that state operator, technology and band are linked to their carrier
      const restored = linkRadioUnitCarriers(migrated.plan);
      const issues = topologyIssues(restored);
      if (issues.length)
        console.warn("Rooms that no longer match their walls:", issues);
      const pref = restored.preferences || {};
      setProject(item);
      setPlan(restored);
      resetHistory();
      setProjectName(item.name);
      setView(pref.view || "2d");
      setHeatmap(Boolean(pref.heatmap));
      setLogsVisible(pref.logsVisible !== false);
      setLogGrid(Boolean(pref.logGrid));
      setMetric(pref.metric || "rssi");
      setHiddenLayers(
        Array.isArray(pref.hiddenLayers) ? pref.hiddenLayers : [],
      );
      setLegendSections(
        Array.isArray(pref.legendSections)
          ? pref.legendSections
          : DEFAULT_LEGEND_SECTIONS,
      );
      setGridSize(num(pref.gridSize, 1));
      setAggregation(pref.aggregation || "mean");
      setSnap(pref.snap !== false);
      setSnapGrid(Number(pref.snapGrid) > 0 ? Number(pref.snapGrid) : 0.5);
      setShowRoomNames(pref.showRoomNames !== false);
      setShowFurnitureNames(pref.showFurnitureNames !== false);
      setShowWifiNames(pref.showWifiNames !== false);
      setShowDasNames(pref.showDasNames !== false);
      setShowAntennaPortPower(pref.showAntennaPortPower !== false);
      setShowAntennaEirp(pref.showAntennaEirp !== false);
      setShowDasCableLengths(pref.showDasCableLengths === true);
      setShowMeasurements(pref.showMeasurements === true);
      setLabelMode(["off", "id", "type", "model"].includes(pref.labelMode) ? pref.labelMode : "id");
      setSelected(null);
      setPanelMode("selection");
      setSaveState("Saved");
      if (!keepMessage) setMessage("");
      setTimeout(() => {
        loaded.current = true;
      }, 0);
    } catch (e) {
      setMessage(e.message);
    }
  };
  useEffect(() => {
    open(projectId);
  }, [projectId]);
  const back = async () => {
    if (saveState !== "Saved" && project) {
      try {
        await saveNow(project.id, projectName, plan);
      } catch (e) {
        if (e.status === 409) return loadNewer(project.id);
        setMessage(e.message);
        return;
      }
    }
    clearTimeout(saveTimer.current);
    loaded.current = false;
    setSelected(null);
    navigate("/");
  };
  const floorId = plan.selectedFloorId || plan.floors[0]?.id,
    rooms = plan.rooms.filter((r) => r.floorId === floorId),
    sources = plan.sources.filter((s) => s.floorId === floorId),
    floor = plan.floors.find((f) => f.id === floorId);
  // Wi-Fi shows RSSI / DL / UL throughput; cellular shows the other KPIs.
  // the project's network decides the KPIs (RSRP / SINR ... or RSSI / throughput)
  const networkKind = workspace;
  const kpiOptions = useMemo(() => kpisForKind(networkKind), [networkKind]);
  useEffect(() => {
    if (!kpiOptions.some((k) => k.key === metric))
      setMetric(
        kpiOptions.some((k) => k.key === defaultKpiFor(networkKind))
          ? defaultKpiFor(networkKind)
          : kpiOptions[0].key,
      );
  }, [kpiOptions, metric, networkKind]);
  const [rt, setRt] = useState({ maps: {}, active: false });
  const [draggingWifiAp, setDraggingWifiAp] = useState(false);
  // moving a room also moves what is inside it (furniture, APs, inner walls, inner rooms)
  const [moveWithContents, setMoveWithContents] = useState(true);
  // The prediction uses the same threshold bands as the measurement logs. It
  // is a dBm value (RSSI, otherwise RSRP) or the SNR in dB.
  const predictionMetric =
    workspace === "cellular"
      ? metric === "sinr" ? "sinr" : "rsrp"
      : metric === "snr" ? "snr" : "rssi";
  const wifiRanges = useMemo(
    () => getMetricRanges({ thresholds: plan.thresholds, wifiDisplay: plan.wifiDisplay }, predictionMetric),
    [plan.thresholds, plan.wifiDisplay, predictionMetric],
  );
  const cellularRanges = useMemo(
    () => workspace === "cellular" ? getMetricRanges(plan, predictionMetric) : null,
    [plan, predictionMetric, workspace],
  );
  const predictionRanges = workspace === "wifi" ? wifiRanges : cellularRanges;
  // "weak" always means weak signal strength in dBm, whichever KPI is shown
  const weakRanges = useMemo(
    () => getMetricRanges(plan, workspace === "cellular" ? "rsrp" : "rssi"),
    [plan, predictionMetric],
  );
  const weakBelowDbm = Number(weakRanges[0]?.max ?? -100);
  const prediction = useRayTracedPrediction({
    plan,
    mutate,
    rt,
    setRt,
    setHeatmap,
    heatmap,
    editing: draggingWifiAp,
    showOnMap: () => setMapMode("prediction"),
    weakBelowDbm,
  });
  // the Antenna window (datasheet and pattern tabs) opened on a model from a
  // selected antenna or the antenna lists (antennaSetup.js)
  const [antennaSetup, setAntennaSetup] = useState(null);
  useEffect(() => onAntennaSetupRequest((detail) => setAntennaSetup({ modelId: detail.modelId, tab: detail.tab || "datasheet" })), []);
  const cellular = useCellularPrediction({
    plan,
    projectId,
    mutate,
    floorId,
    // The map and both legends use the page's selection. Separate state with
    // effects copying in both directions can endlessly swap RSRP and SINR.
    metric: metric === "sinr" ? "sinr" : "rsrp",
    setMetric,
    showOnMap: ({ volume } = {}) => {
      setPanelMode("cellular");
      if (volume && view === "2d") setView("split");
    },
  });
  const optimization = useApOptimization({
    plan, mutate, setHeatmap,
    noiseSettings: prediction.rtSettings,
    setNoiseSettings: prediction.setRtSettings,
  });
  const optThreshold = optimization.opt?.threshold;
  // The map shows either the prediction (A) or the optimiser result (B). It
  // changes only when you open Run prediction / Optimise APs or press the A/B
  // tabs, never because something was selected or moved.
  const optOnMap = mapMode === "optimise";
  const heatRanges = useMemo(
    () =>
      optOnMap &&
      optimization.opt &&
      optimization.show !== "off" &&
      optimization.view === "coverage"
        ? [
            { min: -Infinity, max: optThreshold, color: "#dc2626" },
            { min: optThreshold, max: Infinity, color: "#16a34a" },
          ]
        : predictionRanges,
    [
      optOnMap,
      optimization.opt,
      optimization.show,
      optimization.view,
      optThreshold,
      predictionRanges,
    ],
  );
  // The Wi-Fi band switch in the legend: moves every AP to a band; a band whose kept prediction still fits the
  // plan (✓) is shown at once, another one is predicted by the automatic re-run.
  const wifiBand = useMemo(() => {
    if (workspace !== "wifi" || !plan.sources.some((s) => s.kind === "wifi") || !rt.jobId) return null;
    const current = wifiBandKey(plan);
    const kept = Object.values(prediction.bandResults || {});
    const bands = [...new Set([...COMPARED_BANDS, ...current.split("+")])].sort((a, b) => Number(a) - Number(b));
    return {
      current,
      options: bands.map((band) => ({ band, ready: band !== current && kept.includes(wifiPlanStamp(switchWifiBand(plan, band))) })),
      onSwitch: (band) => mutate((p) => switchWifiBand(p, band)),
    };
  }, [workspace, plan, rt.jobId, prediction.bandResults]); // eslint-disable-line react-hooks/exhaustive-deps
  const predictions = useMemo(() => {
      if (workspace === "cellular") return cellular.show ? cellular.cellsFor(floorId) : [];
      const optCells = optOnMap ? optimization.heatCells(floorId, {
        metric: predictionMetric,
        snrThreshold: Number(predictionRanges[0]?.max ?? 10),
      }) : null;
      if (optCells)
        return optCells.map((cell) => ({
          ...cell,
          thresholdDbm: cell.thresholdDbm ?? optThreshold,
          ranges: heatRanges,
        }));
      // the one model: the ray-traced result (an older one while a new run is
      // under way); empty until a prediction has been run
      const showSnr = predictionMetric === "snr";
      const snrWeak = Number(predictionRanges[0]?.max ?? 10);
      // an old prediction is left out once the plan has no AP left (it no longer applies)
      const cells =
        rt.active && rt.maps[floorId] && !prediction.noApsLeft
          ? rt.maps[floorId].map((cell) =>
              showSnr
                ? {
                    ...cell,
                    // the heatmap colours the `dbm` value: here the SNR in dB;
                    // a cell no signal reaches has the lowest SNR
                    dbm: Number.isFinite(cell.snr) ? cell.snr : -20,
                    thresholdDbm: snrWeak,
                    covered: Number.isFinite(cell.snr) && cell.snr >= snrWeak,
                  }
                : {
                    ...cell,
                    thresholdDbm: weakBelowDbm,
                    covered: cell.dbm >= weakBelowDbm,
                  },
            )
          : [];
      return cells.map((cell) => ({
        ...cell,
        ranges: predictionRanges,
      }));
    }, [
      floorId,
      rt,
      weakBelowDbm,
      predictionMetric,
      predictionRanges,
      optOnMap,
      optimization.opt,
      optimization.show,
      optimization.view,
      heatRanges,
      optThreshold,
      prediction.noApsLeft,
      workspace,
      // the cellular map changes with its run, carrier, metric and targets
      cellular.show,
      cellular.comparisonView,
      cellular.proposalView, // before / after of a design not applied yet
      cellular.proposal,
      cellular.result,
      cellular.carrierId,
      cellular.metric,
      cellular.ranges,
      cellular.threshold,
    ]),
    warnings = useMemo(() => overlapWarnings(rooms), [rooms]),
    nestedNotes = useMemo(() => nestedRoomNotes(rooms), [rooms]),
    totalArea = rooms.reduce((s, r) => s + areaOf(r), 0),
    coveredArea = Math.min(
      totalArea,
      predictions
        .filter((p) => p.covered)
        .reduce(
          (sum, p) => sum + (p.step || num(plan.rf.gridStepM, 1)) ** 2,
          0,
        ),
    ),
    coverage = predictions.length
      ? Math.round(
          (100 * predictions.filter((p) => p.covered).length) /
            predictions.length,
        )
      : 0;
  const boundaryTotal = (plan.boundaries || []).reduce(
    (sum, b) => sum + areaOf({ polygonPoints: b.points, shape: "polygon" }),
    0,
  );
  const roomTotal = plan.rooms.reduce((sum, room) => sum + areaOf(room), 0);
  const carpetFit = Boolean(plan.property?.carpetFit) && boundaryTotal > 0;
  const carpetArea = carpetFit
    ? boundaryTotal
    : plan.property?.carpetAreaM2 == null
      ? roomTotal
      : num(plan.property.carpetAreaM2, roomTotal);
  const obj = selectionObject(plan, selected);
  const listKey = {
    dimension: "dimensions",
    room: "rooms",
    door: "doors",
    window: "windows",
    wall: "interiorWalls",
    furniture: "furniture",
    source: "sources",
    boundary: "boundaries",
  };
  // a room size just typed: it may mean that the whole floor has the wrong size
  const [roomResize, setRoomResize] = useState(null); // { room: as it was before }
  // right-click on an antenna or part: its menu, then its Properties popup
  const [rfMenu, setRfMenu] = useState(null); // { item: { type, id }, at: { x, y } }
  const [rfDialogId, setRfDialogId] = useState(null);
  const closeRfMenu = useCallback(() => setRfMenu(null), []);
  const patchObj = (key, value, growthDirection = 1) => {
    if (selected?.type === "source" && ["x", "z", "heightM"].includes(key) && shaftEntryLocked(plan, obj)) return;
    if (!selected) return;
    if (selected.type === "wall" && ["name", "height", "material", "thickness"].includes(key)) {
      const wall = planRef.current.interiorWalls.find((item) => item.id === selected.id);
      if (wall?.curve) {
        const thickness = key === "thickness" ? parseThickness(value) : null;
        if (thickness?.error) { setMessage(thickness.error); return; }
        mutate((p) => {
          const ids = new Set(curveWallIds(p, selected.id));
          return { ...p, interiorWalls: p.interiorWalls.map((item) => !ids.has(item.id) ? item
            : thickness ? withManualThickness(item, thickness.value) : { ...item, [key]: value }) };
        });
        return;
      }
    }
    if (selected.type === "room" && (key === "width" || key === "depth")) {
      const room = planRef.current.rooms.find((r) => r.id === selected.id);
      setRoomResize((old) => (old?.room.id === selected.id ? old : room ? { room } : null));
    }
    const list = listKey[selected.type];
    // a typed wall end moves the junction there (joined walls follow), then
    // one topology commit
    if (selected.type === "wall" && ["x1", "z1", "x2", "z2", "length", "angleDeg"].includes(key)) {
      const p = planRef.current;
      const w = p.interiorWalls.find((x) => x.id === selected.id);
      const v = Number(value);
      if (!w || !Number.isFinite(v)) return;
      let move;
      if (key === "length" || key === "angleDeg") {
        // exact length / direction: the second end moves, the first stays
        const dx0 = +w.x2 - +w.x1,
          dz0 = +w.z2 - +w.z1;
        const length = key === "length" ? v : Math.hypot(dx0, dz0);
        const angle = key === "angleDeg" ? (-v * Math.PI) / 180 : Math.atan2(dz0, dx0);
        if (!(length >= 0.015)) return;
        const x2 = +w.x1 + Math.cos(angle) * length,
          z2 = +w.z1 + Math.sin(angle) * length;
        move = { x: +w.x2, z: +w.z2, dx: x2 - +w.x2, dz: z2 - +w.z2 };
      } else {
        const end = key.endsWith("1") ? { x: +w.x1, z: +w.z1 } : { x: +w.x2, z: +w.z2 };
        const d = v - (key.startsWith("x") ? end.x : end.z);
        move = { ...end, dx: key.startsWith("x") ? d : 0, dz: key.startsWith("z") ? d : 0 };
      }
      if (!move.dx && !move.dz) return;
      const movedRaw = moveWallEnds(p, w.floorId, [move]);
      const dimensionUpdated = key === "length"
        ? {
            ...movedRaw,
            constraints: (movedRaw.constraints || []).map((c) =>
              c.type === "dimension" && c.wallId === w.id ? { ...c, lengthM: v } : c,
            ),
          }
        : movedRaw;
      const moved = applyWallConstraints(dimensionUpdated, w.id);
      const old = new Map(p.interiorWalls.map((x) => [x.id, x]));
      const result = applyTopology(moved, w.floorId, {
        makeId: uid,
        changedIds: moved.interiorWalls.filter((x) => old.get(x.id) !== x).map((x) => x.id),
      });
      mutate(() => result.plan);
      return;
    }
    if (selected.type === "wall" && key === "thickness") {
      const parsed = parseThickness(value);
      if (parsed.error) {
        setMessage(parsed.error);
        return;
      }
      // thickness changes no topology (walls join on their centre lines)
      mutate((p) => ({
        ...p,
        interiorWalls: p.interiorWalls.map((w) => (w.id === selected.id ? withManualThickness(w, parsed.value) : w)),
      }));
      return;
    }
    if (selected.type === "room" && key === "wallThickness") {
      const parsed = parseThickness(value);
      if (parsed.error) {
        setMessage(parsed.error);
        return;
      }
      const room = planRef.current.rooms.find((r) => r.id === selected.id);
      if (!room) return;
      if (room.wallBound) {
        // its walls are the interior walls around it (a wall shared with the
        // next room changes there too)
        const ids = new Set(room.wallIds || []);
        mutate((p) => ({ ...p, interiorWalls: p.interiorWalls.map((w) => (ids.has(w.id) ? withManualThickness(w, parsed.value) : w)) }));
        return;
      }
      // one thickness for all its walls: replaces the per-edge thickness measured on an import
      mutate((p) => ({
        ...p,
        rooms: p.rooms.map((r) => {
          if (r.id !== selected.id) return r;
          const { wallThickness: _w, ...kept } = r;
          if (parsed.value == null) return kept;
          const { edgeThickness: _e, ...rest } = kept;
          return { ...rest, wallThickness: parsed.value };
        }),
      }));
      return;
    }
    const bound = selected.type === "room" && wallBoundRoom(planRef.current, selected.id);
    if (bound) {
      // its outline comes from its walls: x / z move the walls, the shape
      // itself is edited by its walls
      if (key !== "x" && key !== "z") {
        if (["shape", "width", "depth", "radius", "polygonPoints"].includes(key)) return;
        mutate((p) => ({ ...p, rooms: p.rooms.map((r) => (r.id === selected.id ? { ...r, [key]: value } : r)) }));
        return;
      }
      const d = Number(value) - num(bound[key]);
      if (!Number.isFinite(d) || !d) return;
      const moved = moveWallBoundRoom(planRef.current, bound, key === "x" ? d : 0, key === "z" ? d : 0);
      const old = new Map(planRef.current.interiorWalls.map((x) => [x.id, x]));
      const result = applyTopology(moved, bound.floorId, {
        makeId: uid,
        changedIds: moved.interiorWalls.filter((x) => old.get(x.id) !== x).map((x) => x.id),
      });
      mutate(() => result.plan);
      return;
    }
    if (
      selected.type === "room" &&
      moveWithContents &&
      (key === "x" || key === "z")
    ) {
      mutate((p) => {
        const room = p.rooms.find((r) => r.id === selected.id);
        const delta = Number(value) - num(room?.[key]);
        return room && Number.isFinite(delta) && delta !== 0
          ? shiftRoomContents(
              p,
              room,
              key === "x" ? delta : 0,
              key === "z" ? delta : 0,
            )
          : p;
      });
    }
    mutate((p) => ({
      ...p,
      [list]: p[list].map((x) => {
        if (x.id !== selected.id) return x;
        if (selected.type === "room" && key === "shape") {
          const bounds = bbox(x);
          if (value === "polygon") {
            const points = resizePolygonPoints(
              pointsOf(x),
              x.shape === "circle" ? 6 : pointsOf(x).length,
            );
            return {
              ...x,
              shape: value,
              polygonPoints: points,
              x: bounds.minX,
              z: bounds.minZ,
              width: bounds.maxX - bounds.minX,
              depth: bounds.maxZ - bounds.minZ,
            };
          }
          if (value === "circle") {
            const radius = Math.max(
              0.1,
              Math.min(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ) /
                2,
            );
            const centerX = (bounds.minX + bounds.maxX) / 2;
            const centerZ = (bounds.minZ + bounds.maxZ) / 2;
            return {
              ...x,
              shape: value,
              x: centerX - radius,
              z: centerZ - radius,
              width: radius * 2,
              depth: radius * 2,
              radius,
              polygonPoints: undefined,
            };
          }
          return {
            ...x,
            shape: "rectangle",
            x: bounds.minX,
            z: bounds.minZ,
            width: bounds.maxX - bounds.minX,
            depth: bounds.maxZ - bounds.minZ,
            polygonPoints: undefined,
          };
        }
        if (
          selected.type === "room" &&
          x.shape === "polygon" &&
          key === "polygonPoints"
        ) {
          const updated = { ...x, polygonPoints: value };
          const bounds = bbox(updated);
          return {
            ...updated,
            x: bounds.minX,
            z: bounds.minZ,
            width: bounds.maxX - bounds.minX,
            depth: bounds.maxZ - bounds.minZ,
          };
        }
        if (
          selected.type === "room" &&
          x.shape === "polygon" &&
          (key === "x" || key === "z")
        ) {
          const delta = value - num(x[key]);
          const polygonPoints = pointsOf(x).map((point) => ({
            ...point,
            [key]: point[key] + delta,
          }));
          const bounds = bbox({ ...x, polygonPoints });
          return {
            ...x,
            [key]: value,
            polygonPoints,
            x: key === "x" ? value : bounds.minX,
            z: key === "z" ? value : bounds.minZ,
            width: bounds.maxX - bounds.minX,
            depth: bounds.maxZ - bounds.minZ,
          };
        }
        if (
          selected.type === "room" &&
          x.shape === "circle" &&
          key === "radius"
        ) {
          const radius = Math.max(0.1, Number(value) || 0.1);
          const centerX = Number(x.x) + Number(x.radius || x.width / 2);
          const centerZ = Number(x.z) + Number(x.radius || x.depth / 2);
          return {
            ...x,
            x: centerX - radius,
            z: centerZ - radius,
            radius,
            width: radius * 2,
            depth: radius * 2,
          };
        }
        if (
          selected.type === "room" &&
          x.shape === "rectangle" &&
          growthDirection < 0 &&
          (key === "width" || key === "depth")
        ) {
          const size = Math.max(0.1, Number(value) || 0.1);
          if (key === "width")
            return {
              ...x,
              x: num(x.x) + num(x.width) - size,
              width: size,
            };
          return {
            ...x,
            z: num(x.z) + num(x.depth) - size,
            depth: size,
          };
        }
        return { ...x, [key]: value };
      }),
    }));
  };
  // every wall the current selection stands for: selected walls, and the
  // walls of selected rooms found from walls
  const selectionWallIds = (p = planRef.current) => {
    const items = multi.length ? multi : selected ? [selected] : [];
    const ids = new Set();
    for (const it of items) {
      if (it.type === "wall") for (const id of curveWallIds(p, it.id)) ids.add(id);
      if (it.type === "room") {
        const r = p.rooms.find((x) => x.id === it.id && x.wallBound);
        for (const id of r?.wallIds || []) if (p.interiorWalls.some((w) => w.id === id)) ids.add(id);
      }
    }
    return [...ids];
  };
  const toggleMulti = (entity) => {
    requestProperties();
    const items = entity.type === "wall" ? curveWallIds(planRef.current, entity.id).map((id) => ({ type: "wall", id })) : [entity];
    const matches = (item) => items.some((part) => part.type === item.type && part.id === item.id);
    const base = multi.length ? multi : selected ? [selected] : [];
    const removing = base.some(matches);
    const next = removing ? base.filter((item) => !matches(item)) : [...base, ...items];
    setMulti(next);
    setSelected(removing ? next.at(-1) || null : entity);
  };
  // a box on the plan selects the walls, rooms, furniture and sources fully inside it
  const boxSelect = (box) => {
    const p = planRef.current;
    const inBox = (x, z) => x >= box.minX && x <= box.maxX && z >= box.minZ && z <= box.maxZ;
    const found = [
      ...p.interiorWalls
        .filter((w) => w.floorId === floorId && inBox(+w.x1, +w.z1) && inBox(+w.x2, +w.z2))
        .map((w) => ({ type: "wall", id: w.id })),
      ...p.rooms
        .filter((r) => r.floorId === floorId && pointsOf(r).every((q) => inBox(q.x, q.z)))
        .map((r) => ({ type: "room", id: r.id })),
      ...p.furniture
        .filter((f) => f.floorId === floorId && inBox(+f.x, +f.z) && inBox(+f.x + +f.width, +f.z + +f.depth))
        .map((f) => ({ type: "furniture", id: f.id })),
      ...p.sources
        .filter((s) => s.floorId === floorId && inBox(+s.x, +s.z))
        .map((s) => ({ type: "source", id: s.id })),
    ];
    // a group touched by the box is selected whole
    const all = expandSelection(p, found);
    setMulti(all);
    setSelected(all[0] || null);
    if (all.length) requestProperties();
    setMessage(all.length ? `${all.length} item(s) selected. Delete removes them; Ctrl+G groups them; Mirror, Offset and Align use the walls.` : "Nothing lies fully inside the box.");
  };
  const wallBoxSelect = (box) => {
    const p = planRef.current;
    const ids = new Set();
    for (const wall of wallsFullyInsideBox(p.interiorWalls, floorId, box))
      for (const id of curveWallIds(p, wall.id)) ids.add(id);
    const found = [...ids].map((id) => ({ type: "wall", id }));
    setMulti(found);
    setSelected(found[0] || null);
    if (found.length) requestProperties();
    setMessage(found.length ? `${found.length} wall${found.length === 1 ? "" : "s"} selected.` : "No walls lie fully inside the selection box.");
  };
  // A plain click-drag selects only RF sources (Wi-Fi APs, cellular antennas
  // and DAS equipment); Shift-drag remains the general plan selection.
  const rfBoxSelect = (box) => {
    if (!box) {
      setMulti([]);
      setSelected(null);
      return;
    }
    const found = planRef.current.sources
      .filter((s) => s.floorId === floorId && +s.x >= box.minX && +s.x <= box.maxX && +s.z >= box.minZ && +s.z <= box.maxZ)
      .map((s) => ({ type: "source", id: s.id }));
    setMulti(found);
    setSelected(found[0] || null);
    if (found.length) requestProperties();
    setMessage(found.length ? `${found.length} RF component${found.length === 1 ? "" : "s"} selected.` : "No RF components lie inside the selection box.");
  };
  const alignSelectedSources = (axis) => {
    const ids = multi.filter((item) => item.type === "source").map((item) => item.id);
    if (ids.length < 2 || ids.length !== multi.length) return;
    const reference = planRef.current.sources.find((source) => source.id === ids[0]);
    if (!reference) return;
    const coordinate = axis === "x" ? +reference.x : +reference.z;
    mutate((p) => ({
      ...p,
      sources: p.sources.map((source) => ids.includes(source.id)
        ? { ...source, [axis]: coordinate }
        : source),
    }));
    setMessage(axis === "x" ? "RF elements aligned vertically." : "RF elements aligned horizontally.");
  };
  // Delete with several items selected (or a group): one topology transaction
  const deleteMulti = () => {
    const next = deleteItems(planRef.current, multi, uid);
    mutate(() => next);
    setMessage(`${multi.length} item(s) deleted.`);
    setMulti([]);
    setSelected(null);
  };
  // ---- copy / paste / duplicate / group ----------------------------------------
  // what the current selection stands for: several items, a group, or one item
  const currentItems = () => {
    const base = multi.length ? multi : selected ? [selected] : [];
    return expandSelection(planRef.current, base.filter((x) => ["wall", "room", "furniture", "source"].includes(x.type)));
  };
  const clipboard = useRef({ data: null, pastes: 0 });
  const copySel = ({ cut = false } = {}) => {
    const items = currentItems();
    const data = copySelection(planRef.current, items);
    if (!data) {
      setMessage("Select walls, rooms, furniture or equipment to copy.");
      return false;
    }
    clipboard.current = { data, pastes: 0 };
    if (cut) {
      mutate(() => deleteItems(planRef.current, items, uid));
      setMulti([]);
      setSelected(null);
    }
    setMessage(`${items.length} item(s) ${cut ? "cut" : "copied"}. Ctrl+V pastes them.`);
    return true;
  };
  const pasteSel = (data = clipboard.current.data) => {
    if (!data) {
      setMessage("Nothing copied yet: select items and press Ctrl+C.");
      return;
    }
    // each paste lands one grid step further (2 steps of the snapping grid, at least 1 m)
    const step = Math.max(1, (snap && snapGrid > 0 ? snapGrid : 0.5) * 2);
    const k = ++clipboard.current.pastes;
    const sameFloor = data.floorId === floorId;
    const out = pasteClipboard(planRef.current, data, {
      floorId,
      dx: sameFloor ? step * k : 0,
      dz: sameFloor ? step * k : 0,
      makeId: uid,
    });
    if (out.error) {
      clipboard.current.pastes--;
      setMessage(out.error);
      return;
    }
    mutate(() => out.plan);
    setMulti(out.items);
    setSelected(out.items[0] || null);
    setMessage(`${out.items.length} item(s) pasted${out.warnings.length ? `. ${out.warnings[0]}` : "."}`);
  };
  const duplicateSel = () => {
    const data = copySelection(planRef.current, currentItems());
    if (!data) return setMessage("Select items to duplicate.");
    const saved = clipboard.current;
    clipboard.current = { data, pastes: 0 };
    pasteSel(data);
    clipboard.current = saved;
  };
  const groupSel = () => {
    const result = groupItems(planRef.current, currentItems(), uid);
    if (result.error) return setMessage(result.error);
    mutate(() => result.plan);
    setMulti(result.group.members);
    setMessage(`${result.group.name}: ${result.group.members.length} items grouped. Click any of them to select the group.`);
  };
  const ungroupSel = () => {
    const g = groupOf(planRef.current, selected) || (multi.length ? groupOf(planRef.current, multi[0]) : null);
    if (!g) return setMessage("The selection is not a group.");
    mutate((p) => ungroup(p, g.id));
    setMulti([]);
    setMessage(`${g.name} ungrouped.`);
  };
  const selectedGroup = selected ? groupOf(plan, selected) : null;
  undoKeys.current.clipboard = { copySel, pasteSel, duplicateSel, groupSel, ungroupSel };
  // CAD tools: each click arrives here; a tool that needs several clicks keeps them in cadPick
  const CAD_TOOLS = ["arcwall", "trim", "extend", "offset", "mirror", "align", "measure", "measureangle", "measurearea"];
  const runCadTool = (kind, p) => {
    const p0 = planRef.current;
    const hit = wallAt(p0, floorId, p, 0.35);
    const finish = (result, done) => {
      if (result.error) {
        setMessage(result.error);
        return false;
      }
      mutate(() => result.plan);
      setMessage([done, ...(result.warnings || []).slice(0, 1)].filter(Boolean).join(" "));
      return true;
    };
    if (kind === "trim") {
      if (!hit) return setMessage("Click on the part of a wall to trim.");
      finish(trimWall(p0, hit.wall.id, p, uid), "Wall trimmed back to its crossings.");
      return;
    }
    if (kind === "extend") {
      if (!hit) return setMessage("Click near the end of a wall to extend it.");
      finish(extendWall(p0, hit.wall.id, p, uid), "Wall extended to the next wall.");
      return;
    }
    if (kind === "offset") {
      // first click: the wall; second click: where its copy goes (distance on the grid)
      if (!cadPick?.wallId) {
        if (!hit) return setMessage("Click the wall to offset.");
        setCadPick({ tool: kind, wallId: hit.wall.id, points: [] });
        setMessage("Now click where the parallel copy goes.");
        return;
      }
      const w = p0.interiorWalls.find((x) => x.id === cadPick.wallId);
      setCadPick(null);
      if (!w) return;
      const len = Math.hypot(w.x2 - w.x1, w.z2 - w.z1) || 1;
      const dist = Math.abs(((w.x2 - w.x1) * (p.z - w.z1) - (w.z2 - w.z1) * (p.x - w.x1)) / len);
      const step = snap && snapGrid > 0 ? snapGrid : 0;
      const d = step ? Math.max(step, Math.round(dist / step) * step) : dist;
      finish(offsetWalls(p0, [w.id], d, uid, { toward: p }), `Parallel wall added ${d.toFixed(2)} m away.`);
      return;
    }
    if (kind === "align") {
      if (!cadPick?.wallId) {
        if (!hit) return setMessage("Click the reference wall to align to.");
        setCadPick({ tool: kind, wallId: hit.wall.id, points: [] });
        setMessage("Now click each wall to line up with it (Esc ends).");
        return;
      }
      if (!hit) return setMessage("Click a wall to align.");
      finish(alignWalls(p0, [hit.wall.id], cadPick.wallId, uid), "Wall aligned.");
      return;
    }
    if (kind === "mirror") {
      const ids = selectionWallIds(p0);
      if (!ids.length) return setMessage("Select the walls to mirror first (Shift+click or Shift+drag a box), then pick the mirror line.");
      const points = [...(cadPick?.points || []), p];
      if (points.length < 2) {
        setCadPick({ tool: kind, points });
        setMessage("Click the second point of the mirror line.");
        return;
      }
      setCadPick(null);
      finish(mirrorWalls(p0, ids, { a: points[0], b: points[1] }, uid, { copy: true }), `${ids.length} wall(s) mirrored.`);
      return;
    }
    if (kind === "measure") {
      // two clicks: a dimension line kept on the plan (select it, Delete removes it)
      if (!cadPick?.points?.length) {
        setCadPick({ tool: kind, points: [p] });
        setMessage("Click the second point to measure to.");
        return;
      }
      const a = cadPick.points[0];
      setCadPick(null);
      const length = Math.hypot(p.x - a.x, p.z - a.z);
      if (length < 1e-3) return;
      const dim = { id: uid(), floorId, x1: a.x, z1: a.z, x2: p.x, z2: p.z };
      mutate((q) => ({ ...q, dimensions: [...(q.dimensions || []), dim] }));
      setSelected({ type: "dimension", id: dim.id });
      setMessage(`Distance ${length.toFixed(3)} m (dx ${(p.x - a.x).toFixed(3)}, dz ${(p.z - a.z).toFixed(3)}).`);
      return;
    }
    if (kind === "measureangle") {
      // three clicks: a point on the first ray, the vertex, a point on the second ray
      const points = [...(cadPick?.points || []), p];
      if (points.length < 3) {
        setCadPick({ tool: kind, points });
        setMessage(points.length === 1 ? "Click the corner (vertex) of the angle." : "Click a point on the second side.");
        return;
      }
      setCadPick(null);
      const dim = { id: uid(), floorId, kind: "angle", points };
      const deg = dimensionValue(dim).value;
      if (deg == null) return setMessage("The three points must be different.");
      mutate((q) => ({ ...q, dimensions: [...(q.dimensions || []), dim] }));
      setSelected({ type: "dimension", id: dim.id });
      setMessage(`Angle ${deg.toFixed(2)}°.`);
      return;
    }
    if (kind === "measurearea") {
      // corner by corner; clicking the first corner again closes the area
      const points = cadPick?.points || [];
      const closes = points.length >= 3 && Math.hypot(p.x - points[0].x, p.z - points[0].z) < 0.05;
      if (!closes) {
        setCadPick({ tool: kind, points: [...points, p] });
        setMessage(points.length >= 2 ? "Click the next corner, or the first corner to close the area." : "Click the next corner.");
        return;
      }
      setCadPick(null);
      const dim = { id: uid(), floorId, kind: "area", points };
      const m = dimensionValue(dim);
      mutate((q) => ({ ...q, dimensions: [...(q.dimensions || []), dim] }));
      setSelected({ type: "dimension", id: dim.id });
      setMessage(`Area ${m.value.toFixed(2)} m², perimeter ${m.perimeter.toFixed(2)} m.`);
      return;
    }
    if (kind === "arcwall") {
      const points = [...(cadPick?.points || []), p];
      if (points.length < 3) {
        setCadPick({ tool: kind, points });
        setMessage(points.length === 1 ? "Click where the curved wall ends." : "Click a point the curve passes through.");
        return;
      }
      setCadPick(null);
      finish(
        addArcWall(p0, { floorId, material: "drywall", height: 3 }, points[0], points[1], points[2], uid),
        "Curved wall added.",
      );
    }
  };
  useEffect(() => {
    setCadPick(null);
  }, [tool, floorId]);
  // The one way to change tool: the ribbon, the footer Cursor, the V / C keys
  // and the DAS tool bar all call it. What is unfinished (a cable draft, a port
  // picker, a wall chain, a room outline, a CAD pick) is dropped; completed
  // drawing, the selection, zoom, floor and camera stay.
  const [drawingReset, setDrawingReset] = useState(0);
  const switchTool = useCallback((next) => {
    if (next !== "select") setSelectionMode("default");
    setTool(next);
    draftCable({ type: "cancel" });
    setCadPick(null);
    setDrawingReset((n) => n + 1);
  }, []);
  const deleteObj = async () => {
    if (multi.length > 1) {
      deleteMulti();
      return;
    }
    if (!selected) return;
    const id = selected.id;
    if (selected.type === "dascable") {
      const cable = plan.cellular?.cables?.find((item) => item.id === id);
      if (cable?.continuousFeederId && !await askConfirm("Disconnect the entire continuous feeder?")) return;
      const next = withoutCables(plan, [id]);
      if (next === plan) return;
      mutate(next);
      setSelected(null);
      return;
    }
    const list = listKey[selected.type];
    if (selected.type === "wall") {
      // a removed wall takes its doors and windows with it; rooms it divided
      // merge, a room it closed goes, split walls it ended on join up again.
      // A curved wall goes as a whole.
      const result = deleteWalls(planRef.current, curveWallIds(planRef.current, id), uid);
      mutate(() => result.plan);
      setSelected(null);
      if (Object.keys(result.mergedInto || {}).length)
        setMessage("Wall deleted: the rooms on both sides merged into one.");
      else if (result.removed?.length)
        setMessage("Wall deleted: the room it closed is no longer enclosed and was removed.");
      return;
    }
    mutate((p) => {
      const next = { ...p, [list]: p[list].filter((x) => x.id !== id) };
      // a removed wall takes its doors and windows with it
      if (selected.type === "wall") {
        next.doors = p.doors.filter((d) => d.wallId !== id);
        next.windows = p.windows.filter((w) => w.wallId !== id);
      }
      // a removed DAS part or antenna takes its cables with it
      if (selected.type === "source" && p.cellular?.cables?.some((c) => c.from === id || c.to === id))
        next.cellular = { ...p.cellular, cables: p.cellular.cables.filter((c) => c.from !== id && c.to !== id) };
      return next;
    });
    setSelected(null);
  };
  editKeys.current = {
    active: tab === "design" && !renameFloorId,
    selected: Boolean((selected && obj) || multi.length > 1),
    remove: () => deleteObj(),
    cancel: () => {
      setCadPick(null);
      setMulti([]);
      draftCable({ type: "cancel" });
    },
    cellular: workspace === "cellular",
    designPlanOpen: workspace === "cellular" && planView,
    cableBends: cableStartPort ? cablePoints.length : 0,
    drafting: draftActive(cableDraftState),
    switchTool: (next) => switchTool(next),
    undoBend: () => draftCable({ type: "undoBend" }),
  };
  // the cellular Prediction panel stays open on a click on an empty spot or a
  // floor change; selecting an item opens its properties
  const keepsPanel = (mode) => mode === "cellular";
  const requestProperties = (force = false) => {
    if (force || activatesProperties({ tool, drafting: draftActive(cableDraftState), panel: panelMode }))
      setPropertyRequest((number) => number + 1);
  };
  const selectEntity = (entity) => {
    if (entity) requestProperties();
    setSelected(entity);
    setPanelMode((mode) => ["cellular", "prediction", "optimize"].includes(mode) ? mode : "selection");
    // a member of a group selects the whole group
    const g = entity ? groupOf(planRef.current, entity) : null;
    setMulti(g ? liveMembers(planRef.current, g) : []);
  };
  const openRightPanel = (mode) => {
    if (mode === "prediction") setMapMode("prediction");
    if (mode === "optimize") setMapMode("optimise");
    if (tab !== "design") setTab("design");
    setPanelMode(mode);
  };
  // Floor tabs open the editor for a floor or the building design view.
  const floorTabsRef = useRef(null);
  const showPlan = planView && tab === "design";
  const floorToRename = plan.floors.find((floor) => floor.id === renameFloorId);
  const openFloor = (id) => {
    setPlanView(false);
    mutate((p) => ({ ...p, selectedFloorId: id }));
    setSelected(null);
    setMulti([]);
    requestProperties(true);
    setPanelMode((mode) => (keepsPanel(mode) ? mode : "selection"));
    if (tab !== "design") setTab("design");
  };
  // ＋ opens the Add floor window: an empty floor or a copy of one (rooms, walls, components)
  const [addFloorOpen, setAddFloorOpen] = useState(false);
  const addFloor = () => setAddFloorOpen(true);
  // move a floor's contents to another floor (or swap two floors' contents); one undo step
  const [moveFloorFrom, setMoveFloorFrom] = useState(null);
  const moveFloor = (id = floorId) => setMoveFloorFrom(id);
  const applyFloorMove = ({ from, to, parts }) => {
    try {
      mutate((p) => cleanDesignPlan(moveFloorContents(p, from, to, parts)));
      setMoveFloorFrom(null);
    } catch (e) {
      setMessage(e.message);
    }
  };
  // correct a floor's size after import (wrong A-B / C-D): everything on it follows
  const [floorSize, setFloorSize] = useState(null); // the dialog: { floorId, box, ab, cd }
  const [floorSized, setFloorSized] = useState(null); // the last correction, to keep or undo
  const correctFloorSize = (room = null) => {
    if (!room) return setFloorSize({ floorId });
    const was = roomResize?.room.id === room.id ? roomResize.room : null;
    const typed = was && Math.abs(num(room.width) - num(was.width)) + Math.abs(num(room.depth) - num(was.depth)) > 1e-6;
    // sizes typed on the room are its real sizes: the whole floor takes them, from the room as it was
    const b = bbox(typed ? was : room);
    setFloorSize({
      floorId: room.floorId,
      room: typed ? was : null,
      box: { x: b.minX, z: b.minZ, width: b.maxX - b.minX, depth: b.maxZ - b.minZ },
      ...(typed && num(room.width) !== num(was.width) ? { ab: num(room.width) } : {}),
      ...(typed && num(room.depth) !== num(was.depth) ? { cd: num(room.depth) } : {}),
    });
  };
  const beforeRoomEdit = (p, was) =>
    was ? { ...p, rooms: p.rooms.map((r) => (r.id === was.id ? { ...r, x: was.x, z: was.z, width: was.width, depth: was.depth } : r)) } : p;
  const applyFloorSize = ({ floorIds, factors }) => {
    const before = beforeRoomEdit(planRef.current, floorSize.room);
    const result = scaleFloors(before, floorIds, factors);
    if (result.error) return result.error;
    mutate(() => result.plan);
    setFloorSize(null);
    setRoomResize(null);
    setFloorSized({ before, after: result.plan, floorIds, warnings: result.warnings });
    return "";
  };
  // a later edit of the same things ends the question (Ctrl+Z still goes back)
  const floorSizedAs = useRef(null);
  useEffect(() => {
    if (!floorSized) floorSizedAs.current = null;
    else if (!floorSizedAs.current) floorSizedAs.current = plan;
    else if (["rooms", "interiorWalls", "doors", "windows", "furniture", "sources", "images", "cellular", "cabling"].some((k) => plan?.[k] !== floorSizedAs.current[k])) setFloorSized(null);
  }, [plan, floorSized]);
  useEffect(() => setRoomResize(null), [selected?.id]);
  const undoFloorSize = () => {
    mutate((p) => undoFloorScale(p, floorSized.before, floorSized.after));
    setFloorSized(null);
  };
  const createFloor = ({ name, elevation, copyFrom, building, components, image }) => {
    const id = uid();
    mutate((p) => {
      const next = copyFrom
        ? duplicateFloor(p, copyFrom, { id, name, elevation, building, components, image }, uid)
        : { ...p, floors: [...p.floors, { id, name, elevation }] };
      // the new floor sits among the others by height
      const added = next.floors[next.floors.length - 1];
      const rest = next.floors.slice(0, -1);
      const at = rest.findIndex((f) => (Number(f.elevation) || 0) > elevation);
      const floors = at < 0 ? [...rest, added] : [...rest.slice(0, at), added, ...rest.slice(at)];
      return { ...next, floors, selectedFloorId: id };
    });
    setAddFloorOpen(false);
    if (copyFrom) setMessage(`${name} added: a copy of ${plan.floors.find((f) => f.id === copyFrom)?.name}.`);
    setPlanView(false);
    setSelected(null);
    setPanelMode("selection");
  };
  // several drawings -> several floors (multi-floor import): null when the dialog is closed
  const [floorBatch, setFloorBatch] = useState(null);
  const openFloorBatch = (files = []) => setFloorBatch({ files: [...files], at: Date.now() });
  // the approved drawings in one edit (one Undo); an error changes nothing
  const applyFloorBatch = (rows, settings, batchId) => {
    try {
      const result = applyBatchImport(planRef.current, rows, { settings, newId: uid, batchId, workspace });
      if (!result.floors.length) {
        setMessage("Nothing was imported: approve at least one drawing.");
        return null;
      }
      mutate(result.plan);
      const created = result.floors.filter((f) => f.created).length;
      const review = result.records.reduce((n, r) => n + (r.equipmentToReview?.length || 0), 0);
      setMessage(
        `Imported ${result.floors.length} floor drawing(s): ${created} new floor(s), ${result.floors.length - created} existing floor(s) updated.` +
          (review ? ` ${review} equipment item(s) stand on replaced geometry: check their positions.` : "") +
          (result.records.some((r) => r.importMode !== "image" && !r.engineeringReady) ? " Some geometry has an unverified scale (not engineering-ready)." : ""),
      );
      setHiddenLayers((l) => l.filter((x) => x !== "image"));
      setSelected(null);
      // the new floors are shown in the editor (as after the single import), where Undo is at hand
      setPlanView(false);
      setTab("design");
      return result;
    } catch (e) {
      setMessage(e.message);
      return null;
    }
  };
  const deleteFloor = async () => {
    if (
      plan.floors.length < 2 ||
      !await askConfirm(`Delete ${floor?.name} and its objects?`, { title: "Delete floor", confirmLabel: "Delete floor", danger: true })
    )
      return;
    mutate((p) => {
      const floors = p.floors.filter((f) => f.id !== floorId);
      const next = {
        ...p,
        floors,
        selectedFloorId: floors[0].id,
        images: { ...p.images },
      };
      delete next.images[floorId];
      for (const key of [
        "rooms",
        "doors",
        "windows",
        "interiorWalls",
        "furniture",
        "sources",
        "logs",
      ])
        next[key] = p[key].filter((x) => x.floorId !== floorId);
      // the Design Plan drops its places / hidden marks of what was deleted
      return cleanWifiDesignPlan(cleanDesignPlan(withoutLooseCables(next)));
    });
    setSelected(null);
    setPanelMode("selection");
  };
  // Empties the selected floor (also the only one): rooms, walls, openings, furniture, access points, the building
  // boundary and the imported picture. The floor itself and its measured logs stay.
  const clearFloor = async () => {
    if (
      !await askConfirm(
        `Remove everything on ${floor?.name}: rooms, walls, doors, windows, furniture, access points, boundary and the imported picture? Measured logs are kept.`,
      )
    )
      return;
    mutate((p) => {
      const gone = new Set(
        p.rooms.filter((r) => r.floorId === floorId).map((r) => r.id),
      );
      const next = { ...p, images: { ...p.images } };
      delete next.images[floorId];
      for (const key of [
        "rooms",
        "doors",
        "windows",
        "interiorWalls",
        "furniture",
        "sources",
        "boundaries",
      ])
        if (Array.isArray(p[key]))
          next[key] = p[key].filter((x) => x.floorId !== floorId);
      next.wallTypes = Object.fromEntries(
        Object.entries(p.wallTypes || {}).filter(
          ([k]) => !gone.has(k.split(":")[0]),
        ),
      );
      return withoutLooseCables(next);
    });
    setSelected(null);
    setPanelMode("selection");
  };
  // one end of a cable chosen (Cable tool): the first is its start, the second
  // finishes it. An output joins an input; the signal runs output -> input.
  // Both are physical ports (physicalPorts.js): a radio unit port carries its unit.
  const chooseCableEnd = ({ id, port, radioUnitId, suggested = false }) => {
    const item = plan.sources.find((s) => s.id === id);
    const end = item && findPort(plan, id, port);
    if (!end) return;
    const label = `${item.name} ${end.unitName ? `${end.unitName} ` : ""}${end.name}`;
    if (!end.enabled) {
      setMessage(`${label} is ${end.unitEnabled === false ? "on a switched-off radio unit" : "disabled"}: enable it to connect a cable.`);
      return;
    }
    if (end.cableIds.length >= end.maxCables) {
      setMessage(`${label} is already used (${end.direction === "in" ? "from" : "to"} ${end.connected?.componentName || "another part"}). Choose a free end.`);
      return;
    }
    draftCable({ type: "unpick" });
    const picked = { id, port, dir: end.direction === "in" ? "in" : "out", radioUnitId: end.radioUnitId || radioUnitId || null, floorId: item.floorId };
    if (!cableStartPort) {
      draftCable({ type: "start", end: picked });
      setMessage(`From ${label}: ${routingMode(dasOptions.routeMode) === "direct" ? "click" : "click corners along the route, then"} the other antenna or part (or its port).`);
      return;
    }
    // either end may be clicked first: the cable still runs output → input
    const ends = orientedEnds(cableStartPort, { componentId: id, port, dir: picked.dir, radioUnitId: picked.radioUnitId });
    if (ends.problem) {
      setMessage(ends.problem);
      return;
    }
    const startItem = plan.sources.find((s) => s.id === cableStartPort.id);
    const at = (s) => ({ floorId: s.floorId, x: +s.x, z: +s.z });
    // the routing mode turns the clicked bends into the saved route
    const bends = routeBends(suggested && !cablePoints.length ? suggestedMode(dasOptions.routeMode) : dasOptions.routeMode, at(startItem), cablePoints, at(item), { first: dasOptions.routeFirst });
    addCable(ends.from, ends.to, ends.reversed ? [...bends].reverse() : bends);
  };
  // a cable started at a port from the port list (Connect) or a suggestion
  const startCableAt = (port) => {
    if (tool !== "dascable") setTool("dascable");
    const item = plan.sources.find((s) => s.id === port.componentId);
    draftCable({ type: "start", end: { id: port.componentId, port: port.id, dir: port.direction === "in" ? "in" : "out", radioUnitId: port.radioUnitId || null, floorId: item?.floorId } });
    setMessage(`From ${item?.name || "part"} ${port.unitName ? `${port.unitName} ` : ""}${port.name}: click the other antenna or part (or its port).`);
  };
  // after a cable from a splitter / coupler / combiner output: its next free
  // output, offered (never connected) as the start of the next cable
  const cableSuggestion = useMemo(
    () => (tool === "dascable" && dasOptions.autoAdvance && !cableStartPort ? nextOutputSuggestion(plan, cableDraftState.last) : null),
    [tool, dasOptions.autoAdvance, cableStartPort, plan, cableDraftState.last],
  );
  // while a cable is drawn: the nearest parts it can go to (offered, never connected by itself)
  const nearConnections = useMemo(() => {
    if (tool !== "dascable" || !cableStartPort || cablePick) return null;
    try {
      return nearestConnections(plan, cableStartPort, dasOptions);
    } catch {
      return null; // the RF engine is still loading
    }
  }, [tool, cableStartPort, cablePick, plan, dasOptions]);
  // the equipment at the other end of a port or cable, on its own floor
  const locateEquipment = (componentId) => {
    const item = plan.sources.find((s) => s.id === componentId);
    if (!item) return;
    if (item.floorId !== floorId) mutate((p) => ({ ...p, selectedFloorId: item.floorId }));
    setPlanView(false);
    selectEntity({ type: "source", id: componentId });
  };
  const locateCable = (id, tidy = false) => {
    const cable = plan.cellular?.cables?.find((item) => item.id === id);
    if (!cable) return;
    const from = plan.sources.find((item) => item.id === cable.from);
    const to = plan.sources.find((item) => item.id === cable.to);
    const targetFloor = tidy ? from?.floorId : [from?.floorId, to?.floorId].includes(floorId) ? floorId : from?.floorId;
    if (targetFloor && targetFloor !== floorId) openFloor(targetFloor);
    else setPlanView(false);
    if (tool !== "select") switchTool("select");
    selectEntity({ type: "dascable", id });
    setPanelMode("selection");
    if (tidy) {
      if (view === "3d") setView("2d");
      setTidyRequest({ id });
    }
  };
  // reshape a drawn cable: add a bend in the middle of a piece, move a bend, or take one out
  const bendCable = (cableId, action, index, at) =>
    mutate((p) => {
      const cur = cellularOf(p);
      return {
        ...p,
        cellular: {
          ...(p.cellular || {}),
          ...cur,
          cables: cur.cables.map((c) => {
            if (c.id !== cableId) return c;
            const points = [...(c.points || [])];
            if (action === "insert") points.splice(index, 0, { floorId, x: at.x, z: at.z });
            else if (action === "move" && points[index]) points[index] = { ...points[index], x: at.x, z: at.z };
            else if (action === "remove") points.splice(index, 1);
            return { ...c, points };
          }),
        },
      };
    });
  // the whole route of a drawn cable replaced (an orthogonal run moved): same
  // cable, ports and type; its length and RF follow from the new bends
  const routeCable = (cableId, points) =>
    mutate((p) => {
      const cur = cellularOf(p);
      return { ...p, cellular: { ...(p.cellular || {}), ...cur, cables: cur.cables.map((c) => (c.id === cableId ? { ...c, points } : c)) } };
    });
  // adds the cable being drawn between two chosen ports
  const addCable = (from, to, points) => {
    const built = buildConnection(plan, from, to, uid(), {
      cableId: dasOptions.cable,
      points,
      routeMode: routingMode(dasOptions.routeMode),
      // advanced cable settings
      connectors: dasOptions.cableConnectors ?? 2,
      extraM: dasOptions.cableExtraM ?? 0,
      defaultCableId: DEFAULT_CABLE_ID,
      riserCableId: RISER_CABLE_ID,
    });
    if (built.problem) {
      setMessage(built.problem);
      return;
    }
    const c = built.cable;
    mutate((old) => withCable(old, c));
    const ends = { from: findPort(plan, from.componentId, c.port), to: findPort(plan, to.componentId, c.toPort) };
    const name = (id) => plan.sources.find((s) => s.id === id)?.name || "part";
    const label = (id, port) => `${name(id)} ${port?.unitName ? `${port.unitName} ` : ""}${port?.name || ""}`.trim();
    const notes = [...built.check.warnings].slice(0, 2);
    setMessage(`Cable ${label(c.from, ends.from)} → ${label(c.to, ends.to)} added.${notes.length ? ` Check: ${notes.join(" ")}` : ""} Click the next end, or Cursor (V) to stop.`);
    // the tool stays on: the draft is cleared, ready for the next cable
    draftCable({ type: "complete", last: { id: c.from, port: c.port } });
  };
  const place = (kind, p) => {
    if (kind === "select") return;
    if (CAD_TOOLS.includes(kind)) {
      runCadTool(kind, p);
      return;
    }
    if (kind === "predarea" || kind === "predexclude") {
      // a prediction region (or exclusion) on this floor, kept in the project
      const key = kind === "predarea" ? "polygons" : "excludePolygons";
      const region = { id: uid(), floorId, points: p.points.map((q) => ({ x: q.x, z: q.z })) };
      mutate((q) => {
        const area = { scope: "all", floorIds: [], rooms: [], excludeRoomIds: [], polygons: [], excludePolygons: [], ...(q.rf?.predictionArea || {}) };
        return { ...q, rf: { ...(q.rf || {}), predictionArea: { ...area, [key]: [...area[key], region] } } };
      });
      setTool("select");
      setMessage(kind === "predarea" ? "Prediction region added (applied when results are read)." : "Exclusion added: its cells are left out of the statistics and the map.");
      return;
    }
    if (kind === "rectangle" || kind === "circle" || kind === "polygon") {
      let room = {
        id: uid(),
        floorId,
        name: `Room ${plan.rooms.length + 1}`,
        shape: kind,
        x: p.x,
        z: p.z,
        // a dragged rectangle brings its own size
        width: Number(p.width) > 0 ? +p.width : 5,
        depth: Number(p.depth) > 0 ? +p.depth : 4,
        height: 3,
        material: "drywall",
      };
      if (kind === "circle")
        room = {
          ...room,
          width: 4,
          depth: 4,
          radius: 2,
          x: p.x - 2,
          z: p.z - 2,
        };
      if (kind === "polygon") {
        const xs = p.points.map((q) => q.x),
          zs = p.points.map((q) => q.z);
        room = {
          ...room,
          x: Math.min(...xs),
          z: Math.min(...zs),
          width: Math.max(...xs) - Math.min(...xs),
          depth: Math.max(...zs) - Math.min(...zs),
          polygonPoints: p.points,
        };
      }
      mutate((old) => ({ ...old, rooms: [...old.rooms, room] }));
      selectEntity({ type: "room", id: room.id });
      if (kind === "rectangle" || kind === "polygon") setTool("select");
    }
    if (kind === "boundary") {
      const boundary = {
        id: uid(),
        floorId,
        name: "Building boundary",
        points: p.points,
        height: 3,
        material: "concrete",
      };
      mutate((old) => ({
        ...old,
        boundaries: [...(old.boundaries || []), boundary],
      }));
      selectEntity({ type: "boundary", id: boundary.id });
      setTool("select");
    }
    const dasType = { dassource: "source", splitter: "splitter", coupler: "coupler", combiner: "combiner", riser: "riser" }[kind];
    if (dasType && DAS_TYPES[dasType]) {
      const s = newDasPart(plan, dasType, floorId, p, uid(), { partId: dasOptions[dasType] });
      if (dasType === "riser" && dasOptions.riserChannels > 1) {
        s.riserChannels = resizeChannels([primaryChannel(s.id)], dasOptions.riserChannels);
        s.logicalRiser = true;
        s.positionStatus = "proposed";
      }
      mutate((old) => ({ ...old, sources: [...old.sources, s] }));
      // the tool stays on (place more until Cursor is chosen); the new part is selected to change its type
      selectEntity({ type: "source", id: s.id });
      return;
    }
    if (kind === "dascable") {
      const name = (id) => plan.sources.find((s) => s.id === id)?.name || "part";
      if (!p.id) {
        // a click on the plan while a cable is being drawn is a bend of its route
        // (the routing mode decides: a corner too when orthogonal, none when direct)
        if (cableFrom) {
          const startItem = plan.sources.find((s) => s.id === cableFrom);
          const last = cablePoints[cablePoints.length - 1] || (startItem && { floorId: startItem.floorId, x: +startItem.x, z: +startItem.z });
          const added = clickBends(dasOptions.routeMode, last, { floorId, x: p.x, z: p.z }, { first: dasOptions.routeFirst, startFloorId: startItem?.floorId });
          if (added.length) draftCable({ type: "bend", point: added });
          else setMessage("Direct cable: click the other antenna or part (choose Manual or Orthogonal to place bends).");
        } else setMessage("Click the part, antenna or port the cable starts at.");
        return;
      }
      // a click on equipment: its only compatible port is used at once; with
      // several the port picker opens beside it; none: why not
      const hit = resolvePortClick(plan, p.id, cableStartPort);
      if (hit.kind === "port") chooseCableEnd({ id: p.id, port: hit.choice.id, radioUnitId: hit.choice.radioUnitId });
      else if (hit.kind === "pick") {
        draftCable({ type: "pick", id: p.id });
        setMessage(`${name(p.id)}: choose the port (green = free and compatible).`);
      } else setMessage(hit.reason);
      return;
    }
    if (kind === "dasport") chooseCableEnd(p);
    if (kind === "cellular" || kind === "wifi") {
      const s = {
        ...defaultSource(kind, p, floorId, plan.rf),
        ...(kind === "cellular" ? { ...newAntennaFields(plan), name: nextEquipmentName(plan, { kind }) } : { name: wifiApNameAllocator(plan.sources)() }),
      };
      mutate((old) => ({ ...old, sources: [...old.sources, s] }));
      selectEntity({ type: "source", id: s.id });
    }
    if (kind === "furniture") {
      const f = {
        id: uid(),
        floorId,
        name: "Furniture",
        x: p.x,
        z: p.z,
        width: 1.5,
        depth: 0.8,
        height: 0.8,
      };
      mutate((old) => ({ ...old, furniture: [...old.furniture, f] }));
      selectEntity({ type: "furniture", id: f.id });
    }
    if (kind === "wall") {
      const w = {
        id: uid(),
        floorId,
        name: "Interior wall",
        ...p,
        material: "drywall",
      };
      // one transaction: split crossings and T-junctions, drop duplicated
      // stretches, then find, split or reshape the rooms the walls enclose
      const result = addWalls(planRef.current, [w], uid);
      if (!result.added) {
        setMessage(result.error);
        return;
      }
      mutate(() => result.plan);
      const splitCount = Object.keys(result.splitFrom || {}).length;
      if (result.rooms.length) {
        selectEntity({ type: "room", id: result.rooms[0].id });
        setMessage(
          splitCount
            ? `Room split by the new wall: ${result.rooms.map((r) => r.name).join(", ")} created.`
            : result.rooms.length === 1
              ? `${result.rooms[0].name} created from connected walls.`
              : `${result.rooms.length} rooms created from connected walls.`,
        );
      } else {
        if (result.wallIds.length)
          setSelected({ type: "wall", id: result.wallIds[result.wallIds.length - 1] });
        if (result.warnings?.length) setMessage(result.warnings[0]);
      }
      // a wall drawn over another with other properties: say so, even when rooms changed
      if (result.rooms.length && result.conflicts?.length)
        setMessage((m) => `${m} ${result.warnings.find((x) => /merged into it/.test(x)) || ""}`.trim());
    }
    if (kind === "door" || kind === "window") {
      const openingWidth = kind === "door" ? 0.9 : 1.2;
      const wallPlacement =
        kind === "door"
          ? findRoomWallPlacement(
              rooms.filter((r) => !r.wallBound), // rooms found from walls: their walls take openings
              p,
              openingWidth,
              Math.max(0.5, Number(plan.wallThickness) + 0.3),
            )
          : null;
      // not on a room side: the nearest loose wall within reach takes it
      if (!wallPlacement) {
        const reach = Math.max(0.5, Number(plan.wallThickness) + 0.3);
        const near = plan.interiorWalls
          .filter((w) => w.floorId === floorId)
          .map((w) => {
            const along = distanceAlongWall(w, p),
              length = Math.hypot(w.x2 - w.x1, w.z2 - w.z1),
              t = length ? along / length : 0;
            const gap = Math.hypot(
              p.x - (+w.x1 + (w.x2 - w.x1) * t),
              p.z - (+w.z1 + (w.z2 - w.z1) * t),
            );
            return { w, along, length, gap };
          })
          .filter((c) => c.gap <= reach && c.length >= openingWidth)
          .sort((a, b) => a.gap - b.gap)[0];
        if (near) {
          const o = {
            id: uid(),
            floorId,
            wallId: near.w.id,
            offset: Math.max(0, Math.min(near.length - openingWidth, near.along - openingWidth / 2)),
            width: openingWidth,
            height: kind === "door" ? 2.1 : 1.2,
            ...(kind === "window" ? { sillHeight: 1 } : {}),
          };
          const listName = kind === "door" ? "doors" : "windows";
          mutate((old) => ({ ...old, [listName]: [...old[listName], o] }));
          setSelected({ type: kind, id: o.id });
          return;
        }
      }
      if (kind === "door" && !wallPlacement) {
        setMessage(
          rooms.length ? "Place the door on a room wall." : "Add a room first.",
        );
        return;
      }
      const r =
        wallPlacement?.room ||
        rooms.filter((r) => !r.wallBound).find((r) => inside(p.x, p.z, r)) ||
        rooms.filter((r) => !r.wallBound).reduce((best, r) => {
          const b = bbox(r),
            d = Math.hypot(
              p.x - (b.minX + b.maxX) / 2,
              p.z - (b.minZ + b.maxZ) / 2,
            );
          return !best || d < best.d ? { r, d } : best;
        }, null)?.r;
      if (!r) {
        setMessage("Add a room first.");
        return;
      }
      const b = bbox(r),
        dist = {
          north: Math.abs(p.z - b.minZ),
          south: Math.abs(p.z - b.maxZ),
          west: Math.abs(p.x - b.minX),
          east: Math.abs(p.x - b.maxX),
        },
        side =
          wallPlacement?.side ||
          Object.keys(dist).sort((a, b) => dist[a] - dist[b])[0],
        offset = Math.max(
          0,
          wallPlacement?.offset ??
            (side === "north" || side === "south"
              ? p.x - b.minX
              : p.z - b.minZ),
        );
      const o = {
        id: uid(),
        floorId,
        roomId: r.id,
        wallSide: side,
        offset,
        width: openingWidth,
        height: kind === "door" ? 2.1 : 1.2,
        ...(kind === "window" ? { sillHeight: 1 } : {}),
      };
      mutate((old) => ({
        ...old,
        [kind === "door" ? "doors" : "windows"]: [
          ...old[kind === "door" ? "doors" : "windows"],
          o,
        ],
      }));
      setSelected({ type: kind, id: o.id });
    }
  };
  const confirmRotation = async (roomIds, deg) =>
    !rotationLosesData(plan, roomIds, deg) ||
    await askConfirm(
      "Turning a rectangular room by an angle that is not a multiple of 90° makes it a polygon. Its doors, windows and per-side wall materials will be removed. Continue?",
    );
  const rotateSelected = async (deg) => {
    if (!selected) return;
    // several items or a group: turned together about their centre, one step
    if (multi.length > 1) {
      mutate((p) => rotateItems(p, multi, deg, uid));
      return;
    }
    if (selected.type === "room") {
      const room = plan.rooms.find((r) => r.id === selected.id);
      if (!room) return;
      const ids = [
        room.id,
        ...(moveWithContents ? roomContents(plan, room).rooms : []),
      ];
      if (!(await confirmRotation(ids, deg))) return;
      if (room.wallBound) {
        // turns its walls (and contents); rooms are then found again
        const p = planRef.current;
        const inner = moveWithContents ? roomContents(p, room) : null;
        const b = bbox(room);
        const turned = rotateParts(
          p,
          {
            rooms: [room.id, ...(inner?.rooms || [])],
            furniture: inner?.furniture,
            sources: inner?.sources,
            walls: [...new Set([...(room.wallIds || []), ...(inner?.walls || [])])],
          },
          { x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2 },
          deg,
        );
        const old = new Map(p.interiorWalls.map((x) => [x.id, x]));
        mutate(
          () =>
            applyTopology(turned, room.floorId, {
              makeId: uid,
              changedIds: turned.interiorWalls.filter((x) => old.get(x.id) !== x).map((x) => x.id),
            }).plan,
        );
        return;
      }
      mutate((p) => rotateRoom(p, selected.id, deg, moveWithContents));
    } else if (selected.type === "furniture")
      mutate((p) => rotateFurniture(p, selected.id, deg));
    else if (selected.type === "wall") {
      const p = planRef.current;
      const w = p.interiorWalls.find((x) => x.id === selected.id);
      if (!w) return;
      mutate(
        () =>
          applyTopology(rotateInteriorWall(p, selected.id, deg), w.floorId, {
            makeId: uid,
            changedIds: curveWallIds(p, selected.id),
          }).plan,
      );
    }
    else if (selected.type === "boundary") {
      const b = (plan.boundaries || []).find((x) => x.id === selected.id);
      if (!b) return;
      const ids = moveWithContents
        ? roomContents(plan, boundaryArea(b)).rooms
        : [];
      if (!(await confirmRotation(ids, deg))) return;
      mutate((p) => rotateBoundary(p, selected.id, deg, moveWithContents));
    }
  };
  const rotateWholeBuilding = async (deg) => {
    if (
      !(await confirmRotation(
        plan.rooms.map((r) => r.id),
        deg,
      ))
    )
      return;
    mutate((p) => rotateBuilding(p, deg));
  };
  // ---- topology edits by dragging ------------------------------------------
  // While dragging, walls joined at a vertex stay joined and rooms found from
  // walls follow (mutate keeps them in step). When the drag ends, one commit
  // splits new crossings and creates, splits or merges rooms, as part of the
  // same undo step.
  const dragStart = useRef(null);
  const noteDragStart = () => {
    if (!dragStart.current) dragStart.current = planRef.current;
  };
  const endDrag = () => {
    const before = dragStart.current;
    dragStart.current = null;
    if (!before) return;
    const now = planRef.current;
    const old = new Map(before.interiorWalls.map((w) => [w.id, w]));
    const changed = now.interiorWalls.filter((w) => old.get(w.id) !== w);
    if (!changed.length) return;
    const floors = [...new Set(changed.map((w) => w.floorId))];
    let next = now;
    const notes = [];
    for (const fid of floors) {
      const result = applyTopology(next, fid, {
        makeId: uid,
        changedIds: changed.filter((w) => w.floorId === fid).map((w) => w.id),
      });
      next = result.plan;
      if (result.created.length) notes.push(`${result.created.length} room(s) created`);
      if (result.removed.length) notes.push(`${result.removed.length} room(s) merged or opened`);
    }
    if (next !== now) mutate(() => next, { merge: true });
    if (notes.length) setMessage(`${notes.join(", ")}.`);
  };
  const editCurve = (id, change, { dragging = false } = {}) => {
    const continuing = dragging && Boolean(dragStart.current);
    if (dragging) noteDragStart();
    const checked = editArcWall(planRef.current, id, change, uid);
    if (checked.error) {
      setMessage(checked.error);
      return checked;
    }
    mutate((p) => {
      const result = editArcWall(p, id, change, uid);
      return result.error ? p : result.plan;
    }, { merge: continuing });
    return checked;
  };
  const addConstraint = (type, wallId, referenceId = null) => {
    const result = createWallConstraint(planRef.current, type, wallId, referenceId, uid);
    if (result.error) {
      setMessage(result.error);
      return;
    }
    const changedIds = [wallId, ...(referenceId ? [referenceId] : [])];
    const projected = applyTopology(result.plan, planRef.current.interiorWalls.find((w) => w.id === wallId)?.floorId, {
      makeId: uid,
      changedIds,
    });
    mutate(() => projected.plan);
    setMessage(`${type === "dimension" ? "Length" : type} constraint added.`);
  };
  const wallBoundRoom = (p, id) => {
    const room = p.rooms.find((r) => r.id === id);
    return room?.wallBound ? room : null;
  };
  // a room found from walls moves by moving its walls (and, if chosen, what is inside)
  const moveWallBoundRoom = (p, room, dx, dz) => {
    let next = p;
    let wallIds = (room.wallIds || []).filter((wid) => p.interiorWalls.some((w) => w.id === wid));
    if (moveWithContents) {
      const inner = roomContents(p, room);
      wallIds = [...new Set([...wallIds, ...inner.walls])];
      const shifted = shiftRoomContents({ ...p, interiorWalls: [] }, room, dx, dz);
      next = { ...shifted, interiorWalls: p.interiorWalls };
    }
    return moveWalls(next, wallIds, dx, dz);
  };
  const move = (type, id, dx, dz) => {
    const key = listKey[type];
    if (type === "source" && shaftEntryLocked(plan, plan.sources.find((item) => item.id === id))) return;
    // dragging one of several selected items (or a group member) moves them all:
    // walls through moveWalls, committed at the end of the drag like a wall drag
    if (multi.length > 1 && multi.some((x) => x.type === type && x.id === id)) {
      const continuing = Boolean(dragStart.current);
      noteDragStart();
      mutate((p) => {
        const moved = multi.filter((entry) => entry.type !== "source" ||
          !shaftEntryLocked(p, p.sources.find((s) => s.id === entry.id)));
        return moveItems(p, moved, dx, dz);
      }, { merge: continuing });
      return;
    }
    if (type === "dimension") {
      mutate((p) => ({
        ...p,
        dimensions: (p.dimensions || []).map((d) => (d.id === id ? moveDimension(d, dx, dz) : d)),
      }));
      return;
    }
    if (type === "wall" || wallBoundRoom(planRef.current, id)) {
      // the moves of one drag are one undo step, however slow the drag
      const continuing = Boolean(dragStart.current);
      noteDragStart();
      // dragging one of several selected walls moves them all
      const group = multi.some((x) => x.type === type && x.id === id) ? selectionWallIds() : null;
      mutate(
        (p) => {
          if (group?.length) return moveWalls(p, group, dx, dz);
          if (type === "wall") return moveWalls(p, [id], dx, dz);
          const room = wallBoundRoom(p, id);
          return room ? moveWallBoundRoom(p, room, dx, dz) : p;
        },
        { merge: continuing },
      );
      return;
    }
    mutate((plan0) => {
      const carried =
        (type === "room" || type === "boundary") && moveWithContents
          ? (() => {
              const area =
                type === "room"
                  ? plan0.rooms.find((r) => r.id === id)
                  : (() => {
                      const b = (plan0.boundaries || []).find(
                        (x) => x.id === id,
                      );
                      return b && boundaryArea(b);
                    })();
              return area ? shiftRoomContents(plan0, area, dx, dz) : plan0;
            })()
          : plan0;
      const p = carried;
      return {
        ...p,
        [key]: p[key].map((x) =>
          x.id === id
            ? type === "boundary"
              ? {
                  ...x,
                  points: x.points.map((q) => ({ x: q.x + dx, z: q.z + dz })),
                }
              : type === "wall"
                ? {
                    ...x,
                    x1: +x.x1 + dx,
                    x2: +x.x2 + dx,
                    z1: +x.z1 + dz,
                    z2: +x.z2 + dz,
                  }
                : (type === "door" || type === "window") && x.wallId
                  ? {
                      ...x,
                      offset: (() => {
                        const w = p.interiorWalls.find((item) => item.id === x.wallId);
                        if (!w) return x.offset;
                        const length = Math.hypot(w.x2 - w.x1, w.z2 - w.z1) || 1;
                        const along = (dx * (w.x2 - w.x1) + dz * (w.z2 - w.z1)) / length;
                        return Math.max(
                          0,
                          Math.min(length - Number(x.width || 0), num(x.offset) + along),
                        );
                      })(),
                    }
                : type === "door" || type === "window"
                  ? {
                      ...x,
                      offset: (() => {
                        const room = p.rooms.find(
                          (item) => item.id === x.roomId,
                        );
                        const wallLength = room
                          ? ["north", "south"].includes(x.wallSide)
                            ? bbox(room).maxX - bbox(room).minX
                            : bbox(room).maxZ - bbox(room).minZ
                          : Infinity;
                        return Math.max(
                          0,
                          Math.min(
                            wallLength - Number(x.width || 0),
                            num(x.offset) +
                              (x.wallSide === "north" || x.wallSide === "south"
                                ? dx
                                : dz),
                          ),
                        );
                      })(),
                    }
                  : type === "room" && x.shape === "polygon"
                    ? {
                        ...x,
                        x: +x.x + dx,
                        z: +x.z + dz,
                        polygonPoints: pointsOf(x).map((point) => ({
                          x: point.x + dx,
                          z: point.z + dz,
                        })),
                      }
                    : { ...x, x: +x.x + dx, z: +x.z + dz, ...(isRiser(x) && x.positionStatus && { positionStatus: "proposed" }) }
            : x,
        ),
      };
    });
  };
  // Drag one vertex, or one edge (vertices index and index + 1), of a room,
  // a building boundary or an interior wall. A rectangle room becomes a
  // polygon on its first reshape; its doors and windows move from wall sides
  // to edge indices so they stay where they were.
  const moveShapePart = (type, id, vertexIndex, dx, dz, mode) => {
    const shift = (points) => {
      const out = points.map((point) => ({ x: point.x, z: point.z }));
      const indices =
        mode === "edge"
          ? [vertexIndex, (vertexIndex + 1) % out.length]
          : [vertexIndex % out.length];
      for (const index of indices)
        out[index] = { x: out[index].x + dx, z: out[index].z + dz };
      return out;
    };
    const topologyDrag = type === "wall" || Boolean(wallBoundRoom(planRef.current, id));
    const continuing = topologyDrag && Boolean(dragStart.current);
    if (topologyDrag) noteDragStart();
    mutate((p) => {
      if (type === "wall") {
        const w = p.interiorWalls.find((x) => x.id === id);
        if (!w) return p;
        // the whole wall: slides along the walls its ends sit on
        if (mode === "edge") return moveWalls(p, [id], dx, dz);
        // one end: every wall joined there moves with it
        const end = vertexIndex % 2 === 0 ? { x: +w.x1, z: +w.z1 } : { x: +w.x2, z: +w.z2 };
        return applyWallConstraints(moveWallEnds(p, w.floorId, [{ ...end, dx, dz }]), id);
      }
      const bound = type === "room" && wallBoundRoom(p, id);
      if (bound) {
        // a corner (or a side) of a room found from walls is a wall junction
        const pts = pointsOf(bound);
        const at = mode === "edge" ? [vertexIndex, (vertexIndex + 1) % pts.length] : [vertexIndex % pts.length];
        return moveWallEnds(
          p,
          bound.floorId,
          at.map((i) => ({ ...pts[i], dx, dz })),
        );
      }
      if (type === "boundary")
        return {
          ...p,
          boundaries: (p.boundaries || []).map((b) =>
            b.id === id ? { ...b, points: shift(b.points) } : b,
          ),
        };
      const room = p.rooms.find((r) => r.id === id);
      // circles keep their own radius editing
      if (!room || room.shape === "circle") return p;
      const wasRectangle = room.shape !== "polygon";
      const polygonPoints = shift(pointsOf(room));
      const updated = { ...room, shape: "polygon", polygonPoints };
      const bounds = bbox(updated);
      const rooms = p.rooms.map((r) =>
        r.id === id
          ? {
              ...updated,
              x: bounds.minX,
              z: bounds.minZ,
              width: bounds.maxX - bounds.minX,
              depth: bounds.maxZ - bounds.minZ,
            }
          : r,
      );
      if (!wasRectangle) return { ...p, rooms };
      // rectangle vertices run NW, NE, SE, SW: edge i is side SIDES[i], and
      // south / west offsets were measured against the edge direction
      const SIDES = ["north", "east", "south", "west"];
      const b0 = bbox(room);
      const toEdge = (o) => {
        if (o.roomId !== id || Number.isInteger(+o.edgeIndex)) return o;
        const edgeIndex = SIDES.indexOf(o.wallSide || "east");
        const length =
          edgeIndex % 2 === 0 ? b0.maxX - b0.minX : b0.maxZ - b0.minZ;
        const offset =
          edgeIndex >= 2
            ? Math.max(0, length - num(o.offset) - num(o.width))
            : num(o.offset);
        return { ...o, edgeIndex, offset };
      };
      const wallTypes = { ...(p.wallTypes || {}) };
      const sideMaterial = SIDES.map((s) => wallTypes[`${id}:${s}`]).filter(Boolean);
      const material =
        sideMaterial.length && sideMaterial.every((m) => m === sideMaterial[0])
          ? sideMaterial[0]
          : undefined;
      return {
        ...p,
        rooms: material
          ? rooms.map((r) => (r.id === id ? { ...r, material } : r))
          : rooms,
        doors: p.doors.map(toEdge),
        windows: p.windows.map(toEdge),
      };
    }, { merge: continuing });
  };
  const importBuilding = async (file) => {
    if (!file) return;
    setBusy(true);
    try {
      const parsed = await readBuilding(file);
      const { floors } = parsed;
      mutate((p) => ({
        ...p,
        floors,
        selectedFloorId: floors[0].id,
        rooms: parsed.rooms,
        doors: parsed.doors,
        windows: parsed.windows,
        interiorWalls: parsed.interiorWalls,
        furniture: parsed.furniture,
        wallThickness: parsed.wallThickness,
        boundaryPolygon: parsed.boundaryPolygon,
      }));
      setMessage(
        `Imported ${parsed.rooms.length} rooms across ${floors.length} floors.`,
      );
      setTab("design");
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  };
  const importLogs = async (file) => {
    if (!file) return;
    setBusy(true);
    try {
      const parsed = await readLogs(file, floorId, plan.alignment);
      mutate((p) => ({
        ...p,
        logs: [
          ...p.logs,
          ...parsed.logs.map((l) => ({ ...l, source: file.name })),
        ],
        thresholds: { ...p.thresholds, ...parsed.zipThresholds },
      }));
      setMessage(
        `Imported ${parsed.total} logs; ${parsed.pendingAlignment || 0} GPS samples await alignment.`,
      );
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  };
  const discardDraft = () => {
    setDraftRooms(null);
    setDraftWalls([]);
    setDraftFurniture([]);
    setDraftFloorId(null);
    setDraftMethod(null);
  };
  const applyDraft = () => {
    if (!draftRooms || !draftFloorId) return;
    mutate((p) => ({
      ...p,
      rooms: [...p.rooms, ...draftRooms],
      interiorWalls: [...p.interiorWalls, ...draftWalls],
      furniture: [...p.furniture, ...draftFurniture],
    }));
    discardDraft();
    setTab("design");
    setMessage(
      "Trace added to the playground. You can edit each object in the editor.",
    );
  };
  const reviewedWorkbook = async () => {
    try {
      await downloadReviewedRooms(
        draftRooms,
        projectName,
        plan.wallThickness,
        floor,
        draftWalls,
        draftFurniture,
      );
    } catch (e) {
      setMessage(e.message);
    }
  };
  const template = async () => {
    try {
      await downloadBuildingTemplate();
    } catch (e) {
      setMessage(e.message);
    }
  };
  const loadSession = async () => {
    const ids = sessionInput.split(/[\s,]+/).filter(Boolean);
    if (!ids.length) return;
    setBusy(true);
    try {
      const combined = await loadSessions(ids, floorId, plan.alignment);
      mutate((p) => ({
        ...p,
        logs: [...p.logs, ...combined],
        sessionIds: [...new Set([...p.sessionIds, ...ids])],
      }));
      setMessage(`Loaded ${combined.length} session samples.`);
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  };
  const browseSessions = async () => {
    try {
      const list = await listSessions();
      setAvailableSessions(list);
      setMessage(
        list.length
          ? `${list.length} local sessions available.`
          : "No local sessions found in data/sessions.",
      );
    } catch (e) {
      setMessage(e.message);
    }
  };
  const currentLogs = getFloorLogs(plan, floorId);
  const metricRanges = getMetricRanges(plan, metric);
  const { sampledCells, measuredArea: sampledArea } = getMeasuredArea({
    logs: currentLogs,
    rooms,
    gridSize,
    totalArea,
  });
  const applyAlignment = ({ lat, lng, x, z, rotationDeg }) => {
    mutate((p) => ({
      ...p,
      alignment: {
        lat: num(lat),
        lng: num(lng),
        x: num(x),
        z: num(z),
        rotationDeg: num(rotationDeg),
        unit: "m",
        referenceFloorId: floorId,
      },
    }));
    setMessage("Geographic logs projected onto the plan.");
  };
  // A room that is really the building outline becomes the boundary: exterior
  // wall and one floor slab; rooms inside it stay as they are.
  const convertRoomToBoundary = (roomId) => {
    const room = plan.rooms.find((r) => r.id === roomId);
    if (!room) return;
    if (room.wallBound) {
      setMessage(`${room.name} is enclosed by walls; draw the building outline with the Boundary tool instead.`);
      return;
    }
    const boundary = {
      id: uid(),
      floorId: room.floorId,
      name: "Building boundary",
      points: pointsOf(room).map((p) => ({ x: p.x, z: p.z })),
      height: Number(room.height) || 3,
      material: room.material || "concrete",
    };
    mutate((p) => ({
      ...p,
      rooms: p.rooms.filter((r) => r.id !== roomId),
      boundaries: [...(p.boundaries || []), boundary],
    }));
    selectEntity({ type: "boundary", id: boundary.id });
  };
  // Walls drawn one by one become a room: the walls joined end to end with the
  // chosen one give the outline (an open chain is closed with a straight side).
  // Those loose walls are removed, as the room draws its own walls.
  const makeRoomFromWalls = (wallId) => {
    const wall = plan.interiorWalls.find((w) => w.id === wallId);
    if (!wall) return;
    const walls = plan.interiorWalls.filter((w) => w.floorId === wall.floorId);
    const tolerance = Math.max(0.3, Number(plan.wallThickness) || 0.2);
    const found = roomOutlineFromWalls(walls, wallId, tolerance);
    if (found.error) {
      setMessage(found.error);
      return;
    }
    const owner = plan.rooms.find((r) => r.wallBound && (r.wallIds || []).some((id) => found.wallIds.includes(id)));
    if (owner) {
      setMessage(`These walls already enclose ${owner.name}: rooms are found from closed walls automatically.`);
      return;
    }
    const used = walls.filter((w) => found.wallIds.includes(w.id));
    const counts = {};
    for (const w of used) counts[w.material || "drywall"] = (counts[w.material || "drywall"] || 0) + 1;
    const material = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
    const xs = found.points.map((q) => q.x),
      zs = found.points.map((q) => q.z);
    const x = Math.min(...xs),
      z = Math.min(...zs),
      maxX = Math.max(...xs),
      maxZ = Math.max(...zs);
    const upright =
      found.points.length === 4 &&
      found.points.every(
        (q) =>
          (Math.abs(q.x - x) < 1e-6 || Math.abs(q.x - maxX) < 1e-6) &&
          (Math.abs(q.z - z) < 1e-6 || Math.abs(q.z - maxZ) < 1e-6),
      );
    const room = {
      id: uid(),
      floorId: wall.floorId,
      name: `Room ${plan.rooms.length + 1}`,
      shape: upright ? "rectangle" : "polygon",
      x,
      z,
      width: maxX - x,
      depth: maxZ - z,
      height: Math.max(...used.map((w) => Number(w.height) || 0), 0) || 3,
      material,
      ...(upright ? {} : { polygonPoints: found.points.map((q) => ({ x: q.x, z: q.z })) }),
    };
    const gone = new Set(found.wallIds);
    mutate((p) => ({
      ...p,
      interiorWalls: p.interiorWalls.filter((w) => !gone.has(w.id)),
      rooms: [...p.rooms, room],
      // doors and windows on those walls move onto the room's sides
      doors: openingsOntoRoom(room, used, p.doors),
      windows: openingsOntoRoom(room, used, p.windows),
    }));
    selectEntity({ type: "room", id: room.id });
    setMessage(
      found.closed
        ? `${room.name} made from ${used.length} walls.`
        : `${room.name} made from ${used.length} walls; the open side was closed with a straight wall.`,
    );
  };
  // Breaks one interior wall into two walls at `at` metres from its first end.
  // Both keep the wall's material, height and name; the first stays selected.
  const breakWall = (wallId, at) => {
    const wall = plan.interiorWalls.find((w) => w.id === wallId);
    if (!wall) return;
    const pieces = splitWall(wall, at, uid());
    if (pieces.error) {
      setMessage(pieces.error);
      return;
    }
    const doors = openingsAfterBreak(plan.doors, wallId, pieces[1].id, at),
      windows = openingsAfterBreak(plan.windows, wallId, pieces[1].id, at);
    if (doors.error || windows.error) {
      setMessage(doors.error || windows.error);
      return;
    }
    mutate((p) => ({
      ...p,
      interiorWalls: p.interiorWalls.flatMap((w) => (w.id === wallId ? pieces : [w])),
      doors: openingsAfterBreak(p.doors, wallId, pieces[1].id, at).items,
      windows: openingsAfterBreak(p.windows, wallId, pieces[1].id, at).items,
    }));
    selectEntity({ type: "wall", id: pieces[0].id });
    setMessage("Wall broken into two walls.");
    // rooms found from walls now list both pieces (mutate keeps them in step)
  };
  // Two loose walls in one line become one wall (the first keeps its id, name
  // and material); doors and windows of both stay where they are.
  const mergeWalls = (keepId, otherId) => {
    const a = plan.interiorWalls.find((w) => w.id === keepId),
      b = plan.interiorWalls.find((w) => w.id === otherId);
    if (!a || !b) return;
    mutate((p) => {
      const doors = mergeTwoWalls(a, b, p.doors),
        windows = mergeTwoWalls(a, b, p.windows);
      return {
        ...p,
        interiorWalls: p.interiorWalls
          .filter((w) => w.id !== otherId)
          .map((w) => (w.id === keepId ? doors.wall : w)),
        doors: doors.items,
        windows: windows.items,
      };
    });
    selectEntity({ type: "wall", id: keepId });
    setMessage(`${a.name || "Wall"} and ${b.name || "wall"} merged into one wall.`);
  };
  const joinWalls = useMemo(() => {
    if (!multi.length) return [];
    const floorWalls = new Map(plan.interiorWalls.filter((wall) => wall.floorId === floorId).map((wall) => [wall.id, wall]));
    return multi.filter((item) => item.type === "wall").map(({ id }) => floorWalls.get(id)).filter(Boolean);
  }, [multi, floorId, plan.interiorWalls]);
  const selectedFragments = joinWalls.filter((wall) => !wall.curve);
  const selectedCurves = new Map(joinWalls.filter((wall) => wall.curve?.id).map((wall) => [wall.curve.id, wall.curve]));
  const canConnectWallEnds = selectedFragments.length === 1 && selectedCurves.size === 1;
  const joinSelectedWalls = (kind) => {
    const current = planRef.current;
    if (kind === "connect") {
      const straight = current.interiorWalls.find((wall) => wall.id === selectedFragments[0]?.id);
      const result = connectWallEnds(current, straight, selectedCurves.values().next().value, uid);
      if (result.error) { setMessage(result.error); return; }
      mutate(() => result.plan);
      setMessage(["Wall ends connected.", ...result.warnings.slice(0, 1)].join(" "));
      return;
    }
    const result = joinWallFragments(current, selectedFragments.map(({ id }) => id), kind, uid);
    if (result.error) { setMessage(result.error); return; }
    mutate(() => result.plan);
    const joined = { type: "wall", id: result.ids[0] };
    selectEntity(joined);
    const members = liveMembers(result.plan, groupOf(result.plan, joined));
    setMulti(members.length > 1 ? members : []);
    setMessage([kind === "curve" ? "Joined into one curved wall." : "Joined into one straight wall.", ...result.warnings.slice(0, 1)].join(" "));
  };
  // Turns a room into loose walls, one per side (a rectangle gives four), so
  // each wall can be moved, broken or deleted on its own. Each wall keeps its
  // side's material and the room height.
  const splitRoomIntoWalls = (roomId) => {
    const room = plan.rooms.find((r) => r.id === roomId);
    if (!room) return;
    if (room.wallBound) {
      setMessage(`${room.name} is already made of separate walls.`);
      return;
    }
    const walls = wallsFromRoom(room, plan.wallTypes || {}, uid);
    if (walls.error) {
      setMessage(walls.error);
      return;
    }
    mutate((p) => ({
      ...p,
      rooms: p.rooms.filter((r) => r.id !== roomId),
      interiorWalls: [...p.interiorWalls, ...walls],
      // doors and windows stay where they are, now on the new walls
      doors: openingsOntoWalls(room, walls, p.doors),
      windows: openingsOntoWalls(room, walls, p.windows),
      wallTypes: Object.fromEntries(
        Object.entries(p.wallTypes || {}).filter(([key]) => !key.startsWith(`${roomId}:`)),
      ),
    }));
    selectEntity({ type: "wall", id: walls[0].id });
    setMessage(`${room.name || "Room"} split into ${walls.length} walls.`);
  };
  // Splits an upright rectangle room into four equal quarter rooms (NW, NE,
  // SW, SE). Outer walls keep their materials, doors and windows move to the
  // quarter whose side they sit on; the new inner walls use the room material.
  const splitRoomInFour = (roomId) => {
    const room = plan.rooms.find((r) => r.id === roomId);
    if (room?.wallBound) {
      setMessage(`Draw partition walls across ${room.name} to split it.`);
      return;
    }
    if (!room || (room.shape && room.shape !== "rectangle")) return;
    const x0 = +room.x,
      z0 = +room.z,
      hw = +room.width / 2,
      hd = +room.depth / 2;
    if (!(hw > 0 && hd > 0)) return;
    const quarters = [
      { key: "nw", x: x0, z: z0, sides: ["north", "west"] },
      { key: "ne", x: x0 + hw, z: z0, sides: ["north", "east"] },
      { key: "sw", x: x0, z: z0 + hd, sides: ["south", "west"] },
      { key: "se", x: x0 + hw, z: z0 + hd, sides: ["south", "east"] },
    ].map((q, i) => ({
      ...q,
      room: {
        ...room,
        id: uid(),
        name: `${room.name || "Room"} ${i + 1}`,
        shape: "rectangle",
        x: q.x,
        z: q.z,
        width: hw,
        depth: hd,
      },
    }));
    const byKey = Object.fromEntries(quarters.map((q) => [q.key, q.room]));
    const SIDES = ["north", "east", "south", "west"];
    const moveOpening = (o) => {
      if (o.roomId !== roomId) return o;
      const side =
        o.wallSide || (Number.isInteger(+o.edgeIndex) ? SIDES[+o.edgeIndex] : "north");
      const along = side === "north" || side === "south";
      const half = along ? hw : hd;
      const width = Number(o.width) || 0;
      const start = Number(o.offset) || 0;
      const second = start + width / 2 >= half;
      const key = along
        ? (side === "north" ? "n" : "s") + (second ? "e" : "w")
        : (second ? "s" : "n") + (side === "west" ? "w" : "e");
      const offset = Math.max(
        0,
        Math.min(start - (second ? half : 0), half - width),
      );
      const { edgeIndex, ...rest } = o;
      return { ...rest, roomId: byKey[key].id, wallSide: side, offset };
    };
    mutate((p) => {
      const wallTypes = Object.fromEntries(
        Object.entries(p.wallTypes || {}).filter(
          ([k]) => k.split(":")[0] !== roomId,
        ),
      );
      for (const q of quarters)
        for (const side of q.sides) {
          const m = (p.wallTypes || {})[`${roomId}:${side}`];
          if (m) wallTypes[`${q.room.id}:${side}`] = m;
        }
      return {
        ...p,
        rooms: [
          ...p.rooms.filter((r) => r.id !== roomId),
          ...quarters.map((q) => q.room),
        ],
        doors: p.doors.map(moveOpening),
        windows: p.windows.map(moveOpening),
        wallTypes,
      };
    });
    selectEntity({ type: "room", id: quarters[0].room.id });
    setMessage(`${room.name || "Room"} split into four rooms.`);
  };
  // Panel position fields: top-left of the boundary's bounding box.
  const boundaryCorner = (b) => ({
    x: Math.min(...b.points.map((q) => q.x)),
    z: Math.min(...b.points.map((q) => q.z)),
  });
  const moveBoundaryTo = (id, axis, value) => {
    const target = Number(value);
    if (!Number.isFinite(target)) return;
    // the shift is worked out from the plan being updated, not from a render
    mutate((p) => {
      const b = (p.boundaries || []).find((x) => x.id === id);
      if (!b) return p;
      const delta = target - boundaryCorner(b)[axis];
      if (!delta) return p;
      const dx = axis === "x" ? delta : 0,
        dz = axis === "z" ? delta : 0;
      const carried = moveWithContents
        ? shiftRoomContents(p, boundaryArea(b), dx, dz)
        : p;
      return {
        ...carried,
        boundaries: carried.boundaries.map((x) =>
          x.id === id
            ? {
                ...x,
                points: x.points.map((q) => ({ x: q.x + dx, z: q.z + dz })),
              }
            : x,
        ),
      };
    });
  };
  // Back to an ordinary room (the reverse of "Use as building boundary"). An
  // upright four-corner outline becomes a rectangle room, anything else a polygon.
  const convertBoundaryToRoom = (id) => {
    const b = (plan.boundaries || []).find((x) => x.id === id);
    if (!b) return;
    const xs = b.points.map((q) => q.x),
      zs = b.points.map((q) => q.z);
    const x = Math.min(...xs),
      z = Math.min(...zs);
    const near = (a, c) => Math.abs(a - c) < 1e-6;
    const upright =
      b.points.length === 4 &&
      b.points.every(
        (q) =>
          (near(q.x, x) || near(q.x, Math.max(...xs))) &&
          (near(q.z, z) || near(q.z, Math.max(...zs))),
      );
    const room = {
      id: uid(),
      floorId: b.floorId,
      name: `Room ${plan.rooms.length + 1}`,
      shape: upright ? "rectangle" : "polygon",
      x,
      z,
      width: Math.max(...xs) - x,
      depth: Math.max(...zs) - z,
      height: Number(b.height) || 3,
      material: b.material || "drywall",
      ...(upright ? {} : { polygonPoints: b.points.map((q) => ({ ...q })) }),
    };
    mutate((p) => ({
      ...p,
      boundaries: p.boundaries.filter((x2) => x2.id !== id),
      rooms: [...p.rooms, room],
    }));
    selectEntity({ type: "room", id: room.id });
  };
  const mergeWall = (collision, material) => {
    mutate((p) => mergeSharedWall(p, collision, material));
    setCollisionFocus(null);
    setMessage("Walls merged into one wall.");
  };
  const snapWalls = (collision) => {
    mutate((p) => snapCollidingWalls(p, collision));
    setCollisionFocus(null);
    setMessage("Walls snapped together and merged into one wall.");
  };
  const [imageBusy, setImageBusy] = useState(false);
  const [cellularReportsOpen, setCellularReportsOpen] = useState(false);
  const [wifiReportsOpen, setWifiReportsOpen] = useState(false);
  const [wifiReportsSelected, setWifiReportsSelected] = useState([]);
  const [catalogueDialogOpen, setCatalogueDialogOpen] = useState(false);
  const [cableCatalogueOpen, setCableCatalogueOpen] = useState(false);
  const captureReportProject = async () => {
    clearTimeout(saveTimer.current);
    const v = ++version.current;
    setSaveState("Saving…");
    try {
      const item = await saveNow(project.id, projectName, planRef.current);
      if (v === version.current) {
        setProject(item);
        setSaveState("Saved");
      }
      return createReportSnapshot({ project: item });
    } catch (error) {
      if (error.status !== 409) {
        setSaveState("Save failed");
        throw error;
      }
      // the stored project is newer (changed in another window or outside the app):
      // open the newer version and export that, instead of failing the export
      await open(project.id, { keepMessage: true });
      setMessage("This project was changed elsewhere since it was opened. The latest version is now open and was exported.");
      return createReportSnapshot({ project: await getProject(project.id) });
    }
  };
  const downloadPlot = async () => {
    setImageBusy(true);
    try {
      const blob = await plotImageBlob({
        title: [projectName, floor?.name].filter(Boolean).join(" · "),
      });
      downloadBlob(blob, plotFileName(projectName, floor?.name));
    } catch (error) {
      setMessage(error.message);
    } finally {
      setImageBusy(false);
    }
  };
  const predictWifiBandForReport = async (reportPlan, band, label, progress) => {
    progress(label + " ? preparing " + band + " GHz");
    const { buildSceneZip } = await import("../utils/sceneExport.js");
    // every AP on the band, with its own settings there (else its profile's radio): bandVariants.js bandPlan
    const { blob } = await buildSceneZip(bandPlan(reportPlan, band), {
      wifiReceiverAreas: buildAreas(reportPlan, areaConfig(reportPlan), null),
    });
    const { sceneId } = await uploadScene(blob);
    const job = await submitSimulation(sceneId, {
      ...prediction.rtSettings,
      receiverGainDbi: Number(reportPlan.rf?.rxGainDbi) || 0,
    });
    const status = await waitForSimulation(job.id, {
      onStatus: (phase) => progress(label + " ? " + band + " GHz ? " + phase),
    });
    return { jobId: job.id, result: status.result, finishedAt: new Date().toISOString() };
  };
  const wifiHasAps = plan.sources.some((s) => s.kind === "wifi");
  const wifiHasOptimisedDesign = optimization.opt?.result?.recommendations?.length > 0;
  const wifiHasOptimisedComparison = COMPARED_BANDS.every((band) =>
    optimization.altRuns?.[band]?.result?.recommendations?.length > 0);
  // The bands a Wi-Fi export can hold, and those the optimiser has a result for.
  const wifiExportBands = [...new Set([...COMPARED_BANDS, ...wifiBandKey(plan).split("+").filter(Boolean)])].sort((a, b) => Number(a) - Number(b));
  const wifiOptimisedBands = wifiExportBands.filter((b) =>
    optimization.altRuns?.[b]?.result?.recommendations || optimization.opt?.settingsUsed.band === b);
  // One Wi-Fi run per chosen band: the kept prediction of that band when it still fits the plan, else a new
  // prediction for the export; and, when asked, the optimised design of the band, predicted the same way.
  const wifiExportRuns = async (reportPlan, bands, optimisedBands, progress) => {
    const runs = [];
    const designs = [];
    for (const band of bands) {
      const stamp = wifiPlanStamp(switchWifiBand(reportPlan, band));
      const kept = Object.values(rt.library || {}).find((e) => e.planStamp === stamp)
        || (rt.jobId && rt.planStamp === stamp ? rt : null);
      const run = kept ? { jobId: kept.jobId, result: kept.result, finishedAt: kept.finishedAt }
        : await predictWifiBandForReport(reportPlan, band, "Export", progress);
      runs.push({ run, band, variant: "current" });
      if (optimisedBands.includes(band)) {
        const design = optimization.optimisedPlan(band);
        if (!design) throw Error("The " + band + " GHz optimised design is unavailable. Run the optimiser again.");
        const onBand = bandPlan(design, band);
        runs.push({ run: await predictWifiBandForReport(onBand, band, "Optimised design", progress), band, variant: "optimised" });
        designs.push({ band, sources: onBand.sources.filter((src) => src.kind === "wifi") });
      }
    }
    return { runs, designs };
  };
  const downloadSelectedWifiReports = async ({ selected, includeWifiRoutes, bundle, optimisedWord, optimisedComparison, progress, bands = null, optimisedBands = [] }) => {
    const snapshot = createReportSnapshot({
      project: { ...project, name: projectName, plan: planRef.current }, wifiRun: rt,
      reportConfig: { type: "wifi-reports", documents: selected, metadata: planRef.current.reportCentre?.metadata || null },
    });
    const reportPlan = snapshot.project.plan;
    const { exportWifiPackage, wifiCablingExportData } = await import("../infra/export/wifiPackage.js");
    const has = (id) => selected.includes(id);
    if ((has("word") || has("comparison")) && (has("cabling") || has("boq") || (has("3d") && includeWifiRoutes))) {
      progress("Checking Wi-Fi cable routes");
      await wifiCablingExportData(snapshot);
    }
    const ranges = getMetricRanges(reportPlan, "rssi");
    const snrRanges = getMetricRanges(reportPlan, "snr");
    const thresholdDbm = Number(ranges[0]?.max ?? -100);
    let docx;
    let comparisonDocx;
    let wordPrediction;
    if (has("word") || has("comparison")) {
      const { loadReportLogos } = await import("../utils/reportLogos.js");
      const logos = await loadReportLogos();
      if (has("word")) {
        const { buildReport } = await import("../utils/reportBuilder.js");
        let wordSnapshot = snapshot;
        let designLabel;
        if (optimisedWord) {
          const band = optimization.opt.settingsUsed.band;
          const design = optimization.optimisedPlan(band);
          if (!design) throw Error("The optimised design is unavailable. Run the optimiser again.");
          const wifiRun = await predictWifiBandForReport(design, band, "Optimised Word report", progress);
          designLabel = "Optimised " + band + " GHz design from the saved optimiser run";
          wordSnapshot = createReportSnapshot({ project: { ...snapshot.project, plan: design }, wifiRun, reportConfig: snapshot.reportConfig });
        }
        const wordRun = wordSnapshot.predictions.wifiRun;
        wordPrediction = { jobId: wordRun?.jobId, finishedAt: wordRun?.finishedAt, design: optimisedWord ? "optimised" : "current" };
        docx = await buildReport({
          snapshot: wordSnapshot, designLabel, opt: optimization.opt, logos, ranges, snrRanges,
          thresholdDbm, getMap: getRtMap, onProgress: progress,
        });
      }
      if (has("comparison")) {
        const { buildBandComparisonReport } = await import("../utils/reportCompare.js");
        const planByBand = {};
        const runs = {};
        for (const band of COMPARED_BANDS) {
          const design = optimisedComparison ? optimization.optimisedPlan(band) : reportPlan;
          if (!design) throw Error("The " + band + " GHz optimised design is unavailable.");
          planByBand[band] = design;
          runs[band] = await predictWifiBandForReport(design, band, "Band comparison", progress);
        }
        comparisonDocx = await buildBandComparisonReport({
          logos, snrRanges, plan: reportPlan, planByBand: optimisedComparison ? planByBand : null, projectName, runs, ranges,
          designThr: Number.isFinite(optimization.opt?.threshold) ? optimization.opt.threshold : thresholdDbm,
          designLabel: optimisedComparison ? "Optimised designs from the saved optimiser runs" : undefined,
          getMap: getRtMap, onProgress: progress,
        });
      }
    }
    const chosen = bands?.length ? await wifiExportRuns(reportPlan, bands, optimisedBands, progress) : null;
    const { blob, name } = await exportWifiPackage({
      wifiRuns: chosen?.runs || null, wifiDesigns: chosen?.designs || [],
      snapshot, docx, comparisonDocx, wordPrediction, getMap: getRtMap, ranges, snrRanges, thresholdDbm,
      includeBoq: has("boq"), includeCabling: has("cabling"), includePredictions: has("prediction"),
      include3d: has("3d"), includeStatistics: has("statistics"), includeWifiRoutes, bundle, progress,
    });
    downloadBlob(blob, name);
    setMessage("Wi-Fi export downloaded.");
  };
  const setSelectedFloor = (id) => {
    mutate((p) => ({ ...p, selectedFloorId: id }));
    setSelected(null);
  };
  const overlay = useMemo(() => {
    const o = optimization;
    // not the previous result while a new run is on
    const shown = workspace === "wifi" && o.opt && !o.busy && o.show !== "off" && optOnMap;
    const existing = wifiApLabels(plan.sources);
    const next = wifiApNameAllocator(plan.sources.concat([...existing.values()].map((name) => ({ kind: "wifi", name }))));
    return {
      recommended: shown
        ? o.opt.result.recommendations
            .map((r) => ({ ...r, label: existing.get(r.existingId) || next() }))
            .filter((r) => r.floorId === floorId)
        : [],
      weakZones: shown
        ? o.opt.result.weakZones.filter((z) => z.floorId === floorId)
        : [],
      // B (optimised): your APs this layout removes or moves are shown crossed out, so the map matches the result
      replacedSources: shown && o.show === "after"
        ? new Map((o.opt.result.existingActions || [])
            .filter((a) => a.action === "remove" || a.action === "move")
            .map((a) => [a.id, a.action]))
        : null,
      focus: collisionFocus,
      candidates:
        o.previewOn && o.candidates
          ? {
              valid: o.candidates.valid.filter((c) => c.floorId === floorId),
              rejected: o.candidates.rejected.filter(
                (c) => c.floorId === floorId,
              ),
            }
          : null,
    };
  }, [
    optOnMap,
    optimization.opt,
    optimization.busy,
    optimization.show,
    optimization.previewOn,
    optimization.candidates,
    floorId,
    collisionFocus,
    plan.sources,
    workspace,
  ]);
  const wifiCablingState = useCableOverlay(plan, workspace === "wifi" && tab === "design" && (showCables || showPlan));
  const cableDesign = wifiCablingState.design;
  const wifiCablingMessage = workspace === "wifi"
    ? !plan.cabling?.racks?.length
      ? "Add a Wi-Fi rack to show cable routes and risers."
      : wifiCablingState.error
        ? `Wi-Fi cable drawing unavailable: ${wifiCablingState.error}`
        : ""
    : "";
  useEffect(() => {
    if (tool !== "dascable") draftCable({ type: "cancel" });
  }, [tool]);
  // DAS cable sections on this floor (including inter-floor feeds).
  const dasCables = useMemo(() => {
    const sources = new Map(plan.sources.map((source) => [source.id, source]));
    const floors = new Map(plan.floors.map((floor) => [floor.id, floor]));
    return (plan.cellular?.cables || []).flatMap((c) => {
      const route = displayCableRoute(plan, c);
      if (route.length < 2 || !route.some((p) => p.floorId === floorId)) return [];
      const floorLinks = new Set();
      for (let i = 1; i < route.length; i++) {
        const from = route[i - 1].floorId, to = route[i].floorId;
        if (from === to || (from !== floorId && to !== floorId)) continue;
        const outgoing = from === floorId;
        const other = outgoing ? to : from;
        const rise = Number(floors.get(to)?.elevation) - Number(floors.get(from)?.elevation);
        floorLinks.add(`${outgoing ? "To" : "From"} ${floors.get(other)?.name || other}${rise < 0 ? " ↓" : rise > 0 ? " ↑" : ""}`);
      }
      // the runs of the route on this floor (bends included)
      const runs = [];
      let run = [];
      for (const p of route) {
        if (p.floorId === floorId) run.push(p);
        else if (run.length) {
          runs.push(run);
          run = [];
        }
      }
      if (run.length) runs.push(run);
      // a cable that only touches this floor at one end: a short stub toward the shaft
      const drawn = runs.map((r) => (r.length > 1 ? r : [r[0], { x: r[0].x + 1.2, z: r[0].z - 1.2 }]));
      return [{
        id: c.id,
        otherFloor: floorLinks.size > 0,
        floorLink: [...floorLinks].join(" / "),
        runs: drawn,
        // ends and bends in order (bend j is route[j + 1]), for reshaping the cable
        route,
        isTap: c.port === "tap",
        routeMode: c.routeMode || null,
        lengthM: cableLengthM(plan, c),
        estimated: cableLengthEstimated(plan, c),
        fromName: sources.get(c.from)?.name || c.from,
        toName: sources.get(c.to)?.name || c.to,
      }];
    });
  }, [plan, floorId]);
  // the cable being drawn: its start (when on this floor) and its bends on this floor
  const cableDraft = useMemo(() => {
    if (!cableFrom) return null;
    const start = plan.sources.find((s) => s.id === cableFrom);
    return {
      start: start && start.floorId === floorId ? { x: +start.x, z: +start.z } : null,
      points: cablePoints.filter((p) => p.floorId === floorId),
    };
  }, [cableFrom, cablePoints, plan.sources, floorId]);
  // port power of each antenna at the band chosen in Prediction, and the outputs of each DAS part
  const dasCarrier = workspace === "cellular" ? cellularOf(plan).carriers.find((x) => x.id === cellular.carrierId) : null;
  const antennaPowers = useMemo(() => {
    return Object.fromEntries(Object.entries(cellular.budget?.antennas || {}).map(([id, a]) => [id, a.powerDbm]));
  }, [cellular.budget]);
  // EIRP of each antenna on this floor at the same band
  const antennaEirpMap = useMemo(
    () => (workspace === "cellular" ? antennaEirps(plan, cellular.carrierId, floorId) : {}),
    [plan, floorId, workspace, cellular.carrierId],
  );
  // connectors of each DAS part and antenna on this floor: its input (used or free) and its outputs
  const dasPorts = useMemo(() => {
    return Object.fromEntries(
      plan.sources
        .filter((s) => (s.kind === "das" || s.kind === "cellular") && s.floorId === floorId)
        .map((s) => {
          const outs = s.kind === "das" ? partOutputs(plan, s) : { total: 0, used: 0, ports: [] };
          return [
            s.id,
            {
              ...outs,
              ...(s.dasType === "riser" && { inputs: componentPorts(plan, s)
                .filter((p) => p.direction === "in")
                .map((p) => ({ id: p.id, used: !p.enabled || Boolean(p.cableIds.length) })) }),
              // the input square on the plan: the first free input (a part with
              // several inputs lists them all in the port picker below the ribbon)
              input: (() => {
                const ins = componentPorts(plan, s).filter((p) => p.direction !== "out");
                const first = ins.find((p) => p.enabled && !p.cableIds.length) || ins[0];
                return first ? { id: first.id, label: first.name, used: !ins.some((p) => p.enabled && !p.cableIds.length) } : null;
              })(),
            },
          ];
        }),
    );
  }, [plan, floorId]);
  // hover text of each DAS part and antenna: its ports, what they join and the connector
  const portInfo = useMemo(() => {
    if (workspace !== "cellular") return {};
    return Object.fromEntries(
      plan.sources
        .filter((s) => (s.kind === "das" || s.kind === "cellular") && s.floorId === floorId)
        .map((s) => [
          s.id,
          [
            // the name, and the type in words (the plan label is the short name only)
            [
              s.name,
              s.dasType === "splitter"
                ? `${outputPorts(plan, s).length}-way splitter`
                : s.dasType === "coupler"
                  ? `${String(s.partId || "c10").replace(/^c/, "")} dB coupler`
                  : s.dasType === "combiner"
                    ? `combiner ${{ cm21: "2x1", cm22: "2x2", cm44: "4x4" }[s.partId] || ""}`
                    : s.kind === "das"
                      ? DAS_TYPES[s.dasType]?.label
                      : "antenna",
            ]
              .filter(Boolean)
              .join(" · "),
            ...portsOf(plan, s).map((port) =>
              `${port.label}: ${port.other ? `${port.dir === "in" ? "from" : "to"} ${port.other}${port.otherPort ? ` (${port.otherPort})` : ""}` : "free"}`,
            ),
            `Connector: ${connectorOf(s)}`,
            Number.isFinite(antennaPowers[s.id]) ? `Port power: ${antennaPowers[s.id].toFixed(1)} dBm` : null,
          ]
            .filter(Boolean)
            .join("\n"),
        ]),
    );
  }, [plan, floorId, workspace, antennaPowers]);
  const measurementUnit = plan.property?.unit || "m";
  const propertyContext = propertySelection(plan, {
    floorId, selection: selected, multiple: showPlan ? [] : multi, building: showPlan, wifiDesign: cableDesign,
  });
  const inspectPlanItem = (item, types, activate = true) => {
    const selection = fromPlanSelection(item, types);
    setSelected(selection);
    setMulti([]);
    if (selection && activate) requestProperties();
  };
  const propertyActions = {
    settings: () => setTab("settings"),
    imports: () => openFloorBatch([]),
    carriers: () => setTab("network"),
    cabling: () => setTab("cabling"),
    addFloor,
    duplicateFloor: () => setAddFloorOpen("copy"),
    clearFloor,
    deleteFloor,
    moveFloor,
    correctSize: correctFloorSize,
    setStatic,
    locate: locateEquipment,
    locateCable,
    tidy: (id) => locateCable(id, true),
    antennaPattern: (modelId) => setAntennaSetup({ modelId, tab: "pattern" }),
    trace: () => { setPlanView(true); setMulti([]); },
    selectShaft: (id) => selectEntity({ type: "shaft", id }),
    // Properties › floor › Clear DAS / Clear prediction (scope: "floor" | "building")
    workspace,
    predictionFloorIds: () => workspace === "cellular"
      ? [...new Set(Object.values(plan.savedResults?.cellular?.runs || {}).flatMap((run) => coveredFloorIds(plan, run)))]
      : rt.jobId ? Object.keys(rt.maps || {}) : [],
    // cellular: each band with a saved prediction and the floors it has maps for
    predictionBands: () => workspace === "cellular"
      ? Object.entries(plan.savedResults?.cellular?.runs || {}).map(([id, run]) => {
        const carrier = cellularOf(plan).carriers.find((c) => c.id === id);
        return { id, label: carrier ? carrierLabel(carrier) : id, floorIds: coveredFloorIds(plan, run) };
      }).filter((band) => band.floorIds.length)
      : [],
    clearDas: (scope) => {
      const ids = scope === "building" ? plan.floors.map((f) => f.id) : [floorId];
      let out = null;
      mutate((p) => {
        out = clearDasDesign(p, ids);
        return out.plan;
      });
      setMessage(out?.removed.length
        ? `DAS cleared: ${out.removed.length} item${out.removed.length === 1 ? "" : "s"} and their cables removed.${out.scenario ? ` The design before is saved as “${out.scenario.name}”.` : ""}`
        : "Nothing to clear: no antennas, splitters or couplers of the DAS here.");
    },
    // bands: the cellular bands (carrier ids) to clear; null clears every band
    clearPrediction: (scope, bands = null) => {
      const ids = scope === "building" ? plan.floors.map((f) => f.id) : [floorId];
      if (workspace === "cellular") cellular.deleteFloorResults(ids, bands);
      else prediction.deleteFloorPredictions(ids);
      const where = scope === "building" ? "the whole building" : floor?.name || "this floor";
      const which = bands?.length
        ? bands.map((id) => { const c = cellularOf(plan).carriers.find((x) => x.id === id); return c ? carrierLabel(c) : id; }).join(", ")
        : null;
      setMessage(which ? `Prediction of ${which} cleared for ${where}.` : `Prediction cleared for ${where}.`);
    },
    details: () => {
      if (showPlan && selected?.type === "source") locateEquipment(selected.id);
      if (showPlan && selected?.type === "dascable") locateCable(selected.id);
      // the Properties tab's "More details": the rest of the item's fields in the right panel
      setPanelMode("details");
    },
    duplicate: duplicateSel,
    remove: deleteObj,
    group: groupSel,
    ungroup: ungroupSel,
    groupName: selectedGroup?.name,
    rotate: rotateSelected,
    alignHorizontal: () => alignSelectedSources("z"),
    alignVertical: () => alignSelectedSources("x"),
    // the walls the selection stands for (selected walls, rooms found from
    // walls) and the walls of selected drawn rooms, edited together
    selectedWalls: () => {
      const p = planRef.current;
      const ids = new Set(selectionWallIds(p));
      const roomIds = new Set(multi.filter((it) => it.type === "room").map((it) => it.id)
        .filter((id) => p.rooms.some((r) => r.id === id && !r.wallBound)));
      return { walls: p.interiorWalls.filter((w) => ids.has(w.id)), rooms: p.rooms.filter((r) => roomIds.has(r.id)) };
    },
    editWalls: (key, value) => {
      const ids = new Set(selectionWallIds());
      const roomIds = new Set(multi.filter((it) => it.type === "room").map((it) => it.id));
      let thickness = null;
      if (key === "thickness") {
        thickness = parseThickness(value);
        if (thickness.error) { setMessage(thickness.error); return; }
      }
      if (key === "height" && !(Number(value) > 0)) return;
      mutate((p) => {
        const drawn = new Set(p.rooms.filter((r) => roomIds.has(r.id) && !r.wallBound).map((r) => r.id));
        const roomPatch = (r) => {
          if (!drawn.has(r.id)) return r;
          if (key === "thickness") {
            const { wallThickness: _w, ...kept } = r;
            if (thickness.value == null) return kept;
            const { edgeThickness: _e, ...rest } = kept;
            return { ...rest, wallThickness: thickness.value };
          }
          return { ...r, [key]: value };
        };
        // a material for a whole drawn room replaces its per-side wall types
        const wallTypes = key === "material" && drawn.size && p.wallTypes
          ? Object.fromEntries(Object.entries(p.wallTypes).filter(([k]) => !drawn.has(k.split(":")[0])))
          : p.wallTypes;
        return {
          ...p,
          ...(wallTypes !== p.wallTypes ? { wallTypes } : {}),
          rooms: p.rooms.map(roomPatch),
          interiorWalls: p.interiorWalls.map((w) => !ids.has(w.id) ? w
            : key === "thickness" ? withManualThickness(w, thickness.value) : { ...w, [key]: value }),
        };
      });
      const count = ids.size + roomIds.size;
      setMessage(`${key === "material" ? "Material" : key === "thickness" ? "Thickness" : "Height"} changed on ${count} selected item${count === 1 ? "" : "s"}.`);
    },
    lockMultiple: (locked) => {
      const ids = new Set(multi.map((item) => item.id));
      mutate((current) => ({ ...current, sources: current.sources.map((item) => ids.has(item.id) ? { ...item, locked } : item) }));
    },
  };
  const panelProps = {
    propertiesContext: propertiesVisible ? propertyContext : null,
    tidyRequest,
    labelMode,
    setLabelMode,
    labelScale,
    setLabelScale,
    stackMode,
    setStackMode,
    openFloorBatch,
    dasCables,
    cableFrom,
    cableDraft,
    cablePoints,
    antennaPowers,
    antennaEirps: antennaEirpMap,
    dasPorts,
    bendCable,
    portInfo,
    dasOptions,
    setDasOptions,
    cancelCable: () => draftCable({ type: "cancel" }),
    cablePick,
    cableStartPort,
    chooseCableEnd,
    startCableAt,
    locateEquipment,
    undoCableBend: () => draftCable({ type: "undoBend" }),
    unpickCable: () => draftCable({ type: "unpick" }),
    routeCable,
    cableSuggestion,
    nearConnections,
    drawingReset,
    tool,
    setTool: switchTool,
    selectionMode,
    setSelectionMode,
    view,
    setView,
    plan,
    floorId,
    snap,
    setSnap,
    snapGrid,
    endDrag,
    multi,
    toggleMulti,
    boxSelect,
    wallBoxSelect,
    rfBoxSelect,
    cadPick,
    // a dimension's point dragged to p (snapped in Plan2D); one undo step per drag
    moveDimensionPoint: (id, index, p, continuing) =>
      mutate(
        (q) => ({ ...q, dimensions: (q.dimensions || []).map((d) => (d.id === id ? setDimensionPoint(d, index, p) : d)) }),
        { merge: continuing },
      ),
    // the selection's copy / group actions, for the properties panel
    selectionActions: {
      copy: () => copySel(),
      cut: () => copySel({ cut: true }),
      duplicate: duplicateSel,
      group: groupSel,
      ungroup: ungroupSel,
      remove: deleteObj,
      alignHorizontal: () => alignSelectedSources("z"),
      alignVertical: () => alignSelectedSources("x"),
      groupName: selectedGroup?.name || null,
    },
    isStatic: plan.property?.static !== false,
    showRoomNames,
    showFurnitureNames,
    showWifiNames,
    showDasNames,
    showAntennaPortPower,
    showAntennaEirp,
    showDasCableLengths,
    showMeasurements,
    cableDesign,
    wifiCablingVisible: workspace === "wifi" && showCables,
    wifiCablingMessage,
    selected,
    setSelected: selectEntity,
    showProperties: () => requestProperties(true),
    onItemContextMenu: (item, at) => {
      setMulti([]);
      setSelected(item);
      setRfMenu({ item, at });
    },
    panelMode,
    setPanelMode,
    carpetArea,
    isCustomCarpetArea: plan.property?.carpetAreaM2 != null,
    carpetFit,
    boundaryAreaM2: boundaryTotal,
    carpetLengthM: plan.property?.carpetLengthM ?? null,
    carpetWidthM: plan.property?.carpetWidthM ?? null,
    // typing the area directly drops the length x width and the boundary fit
    onCarpetAreaChange: (value) =>
      mutate((p) => ({
        ...p,
        property: {
          ...p.property,
          carpetAreaM2: value,
          carpetLengthM: null,
          carpetWidthM: null,
          carpetFit: false,
        },
      })),
    onCarpetSize: (length, width) =>
      mutate((p) => {
        const l = length === "" || length == null ? null : Number(length);
        const w = width === "" || width == null ? null : Number(width);
        return {
          ...p,
          property: {
            ...p.property,
            carpetLengthM: l,
            carpetWidthM: w,
            carpetFit: false,
            carpetAreaM2:
              l > 0 && w > 0
                ? Math.round(l * w * 100) / 100
                : (p.property?.carpetAreaM2 ?? null),
          },
        };
      }),
    onCarpetFitBoundary: () =>
      mutate((p) => ({
        ...p,
        property: {
          ...p.property,
          carpetFit: true,
          carpetAreaM2: null,
          carpetLengthM: null,
          carpetWidthM: null,
        },
      })),
    onCarpetAreaReset: () =>
      mutate((p) => ({
        ...p,
        property: {
          ...p.property,
          carpetAreaM2: null,
          carpetLengthM: null,
          carpetWidthM: null,
          carpetFit: false,
        },
      })),
    moveWithContents,
    setMoveWithContents,
    mapMode,
    setMapMode,
    hiddenLayers,
    setHiddenLayers,
    mergeWall,
    snapWalls,
    setCollisionFocus,
    rotateSelected,
    rotateWholeBuilding,
    onStaticChange: setStatic,
    onShowRoomNamesChange: setShowRoomNames,
    onShowFurnitureNamesChange: setShowFurnitureNames,
    onShowWifiNamesChange: setShowWifiNames,
    place,
    move,
    onWifiDrag: setDraggingWifiAp,
    moveShapePart,
    editCurve,
    addConstraint,
    predictions,
    predictionMetric,
    predictionRanges,
    weakBelowDbm,
    rt,
    setRt,
    prediction,
    nestedNotes,
    convertRoomToBoundary,
    splitRoomInFour,
    makeRoomFromWalls,
    breakWall,
    mergeWalls,
    splitRoomIntoWalls,
    convertBoundaryToRoom,
    moveBoundaryTo,
    optimization,
    heatRanges,
    overlay,
    setSelectedFloor,
    // Each map has its own visibility: the optimiser's (B) follows its After / Before / Hide choice and its band,
    // and shows as soon as a result is there; the prediction's (A) follows its own Hide / Show heatmap switch.
    heatmap:
      workspace === "cellular"
        ? cellular.show && cellular.hasResult
        : optOnMap
          ? Boolean(optimization.opt) && !optimization.busy && optimization.show !== "off"
          : heatmap,
    wifiBand,
    // an out-of-date prediction is shown faded until the new one is in
    heatmapOpacity:
      (workspace === "cellular" ? cellular.stale : prediction.stale && mapMode !== "optimise")
        ? heatmapOpacity * 0.45
        : heatmapOpacity,
    workspace,
    cellular,
    logsVisible,
    logGrid,
    metric,
    gridSize,
    aggregation,
    obj,
    patchObj,
    mutate,
    rooms,
    deleteObj,
    floor,
    deleteFloor,
    clearFloor,
    moveFloor,
    correctFloorSize,
    roomResize,
    warnings,
    setHeatmap,
    coverage,
    coveredArea,
    totalArea,
    sources,
    setTab,
    importBuilding,
    template,
    setMessage,
    busy,
    draftRooms,
    setDraftRooms,
    draftWalls,
    draftFurniture,
    draftFloorId,
    draftMethod,
    applyDraft,
    discardDraft,
    reviewedWorkbook,
    importLogs,
    sessionInput,
    setSessionInput,
    loadSession,
    browseSessions,
    availableSessions,
    setMetric,
    kpiOptions,
    legendSections,
    setLogsVisible,
    setLogGrid,
    setGridSize,
    setAggregation,
    currentLogs,
    sampledCells,
    sampledArea,
    metricRanges,
    applyAlignment,
    zoom,
    setZoom,
    onZoomCommit: commitViewportZoom,
  };
  if (!project)
    return <div className="empty">{message || "Loading project..."}</div>;
  if (license.ready && !license.licensed.includes(workspace))
    return (
      <div className="empty">
        <p>
          “{projectName}” is a {WORKSPACES[workspace].label} project. Your license does not include
          the {WORKSPACES[workspace].label} module.
        </p>
        <button className="primary" onClick={() => navigate("/")}>
          Back to projects
        </button>
      </div>
    );
  return (
    <MeasurementUnitProvider unit={measurementUnit}>
    {shaftDialog?.action === "multi" ? (
      <Dialog open title="Place Multi-Port Riser" onClose={() => setShaftDialog(null)}>
        <form className="grid gap-3" onSubmit={(event) => {
          event.preventDefault();
          setDasOptions((options) => ({ ...options, riserChannels: Number(placementCount) }));
          setShaftDialog(null);
          switchTool("riser");
        }}>
          <label className="grid gap-1">Feeder channels
            <input type="number" min={2} max={MAX_RISER_CHANNELS} step={1} required value={placementCount}
              onChange={(event) => setPlacementCount(event.target.value)}
              className="rounded-control border border-border-soft bg-surface p-2" />
          </label>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setShaftDialog(null)}>Cancel</Button>
            <Button type="submit" variant="primary">Place on floor</Button>
          </div>
        </form>
      </Dialog>
    ) : shaftDialog && (
      <ShaftConfigDialog plan={plan} floorId={floorId}
        shaft={physicalShafts(plan).find((shaft) => `shaft:${shaft.id}` === shaftDialog.action)}
        onClose={() => setShaftDialog(null)} onLocate={locateEquipment}
        onSave={(next) => { mutate(next); setShaftDialog(null); }} />
    )}
    {antennaSetup && workspace === "cellular" && (
      <AntennaPickerDialog
        key={`${antennaSetup.modelId || ""}-${antennaSetup.tab}`}
        mode="view"
        plan={plan}
        mutate={mutate}
        value={antennaSetup.modelId}
        initialTab={antennaSetup.tab}
        title="Antenna"
        locked={Boolean(cellular?.busy)}
        onPick={() => setAntennaSetup(null)}
        onCancel={() => setAntennaSetup(null)}
      />
    )}
    <div className="app">
      <div className="workspace">
        <div className="workspace-content">
          <>
            <Ribbon
              activePage={tab}
              onProjects={() => navigate("/")}
              onPageChange={(page) => { if (page === "design") setPlanView(false); setTab(page); }}
              importActions={{ drawings: openFloorBatch, building: importBuilding, logs: importLogs, template }}
              availablePages={[
                ["alignment", "Geo alignment"],
                ...(workspace === "wifi" ? [["cabling", "Cabling"], ["capacity", "Capacity"]] : []),
              ]}
              designPlanOpen={showPlan}
              onOpenDesignPlan={() => { setPlanView(true); setMulti([]); setSelected(null); }}
              settingsPanel={<SettingsPanel {...panelProps} ribbon />}
              plan={plan}
              mutate={mutate}
              optimization={optimization}
              labelMode={labelMode}
              setLabelMode={setLabelMode}
              labelScale={labelScale}
              setLabelScale={setLabelScale}
              stackMode={stackMode}
              setStackMode={setStackMode}
              showTools={tab === "design" && !showPlan}
              properties={tab === "design" ? { context: propertyContext, plan, projectName, mutate, edit: patchObj,
                editCurve, cellular, wifiDesign: cableDesign, actions: propertyActions } : null}
              propertyRequest={propertyRequest}
              onPropertiesVisible={setPropertiesVisible}
              workspace={workspace}
              dasOptions={dasOptions}
              setDasOptions={setDasOptions}
              onRiserAction={(action) => {
                if (action === "standard") {
                  setDasOptions((options) => ({ ...options, riserChannels: 1 }));
                  switchTool("riser");
                } else if (action === "multi") {
                  setPlacementCount(dasOptions.riserChannels > 1 ? dasOptions.riserChannels : 4);
                  setShaftDialog({ action });
                } else setShaftDialog({ action });
              }}
              onOpenCableCatalogue={() => setCableCatalogueOpen(true)}
              tool={tool}
              setTool={switchTool}
              selectionMode={selectionMode}
              setSelectionMode={setSelectionMode}
              snap={snap}
              snapGrid={snapGrid}
              setSnapGrid={setSnapGrid}
              setSnap={setSnap}
              onUndo={undo}
              onRedo={redo}
              canUndo={historySize.past > 0}
              canRedo={historySize.future > 0}
              hasSelection={Boolean((selected && obj) || multi.length > 1)}
              editActions={{
                copy: () => copySel(),
                paste: () => pasteSel(),
                duplicate: duplicateSel,
                group: groupSel,
                ungroup: ungroupSel,
                canPaste: Boolean(clipboard.current.data),
                canGroup: multi.length > 1 && !(selectedGroup && liveMembers(plan, selectedGroup).length === multi.length),
                canUngroup: Boolean(selectedGroup),
              }}
              onDelete={deleteObj}
              onJoinWalls={joinSelectedWalls}
                canJoinWalls={selectedFragments.length >= 2}
                canConnectWallEnds={canConnectWallEnds}
              panelMode={panelMode}
              openPanel={openRightPanel}
              isStatic={plan.property?.static !== false}
              onStaticChange={setStatic}
              showMeasurements={showMeasurements}
              onShowMeasurementsChange={setShowMeasurements}
              view={view}
              setView={setView}
              zoom={zoom}
              setZoom={setZoom}
              hiddenLayers={hiddenLayers}
              setHiddenLayers={setHiddenLayers}
              overlays={[
                  {
                    id: "heatmap",
                    // cellular: the prediction map (RSRP / SINR), the same switch as Show / Hide map in Prediction
                    label: workspace === "cellular" ? "Prediction map (RSRP / SINR)" : "Signal heatmap",
                    checked: workspace === "cellular" ? cellular.show : heatmap,
                    onChange: workspace === "cellular" ? cellular.setShow : setHeatmap,
                    defaultOn: workspace === "cellular",
                  },
                  {
                    id: "logs",
                    label: "Measured log points",
                    checked: logsVisible,
                    onChange: setLogsVisible,
                    defaultOn: true,
                  },
                  {
                    id: "loggrid",
                    label: "Logs aggregated to grid",
                    checked: logGrid,
                    onChange: setLogGrid,
                    defaultOn: false,
                  },
                  {
                    id: "rn",
                    label: "Room names",
                    checked: showRoomNames,
                    onChange: setShowRoomNames,
                    defaultOn: true,
                  },
                  {
                    id: "fn",
                    label: "Furniture names",
                    checked: showFurnitureNames,
                    onChange: setShowFurnitureNames,
                    defaultOn: true,
                  },
                  {
                    id: "wn",
                    label: workspace === "cellular" ? "Antenna names" : "Wi-Fi AP names",
                    checked: showWifiNames,
                    onChange: setShowWifiNames,
                    defaultOn: true,
                  },
                  workspace === "cellular" && {
                    id: "dasnames",
                    label: "DAS equipment names",
                    checked: showDasNames,
                    onChange: setShowDasNames,
                    defaultOn: true,
                  },
                  workspace === "cellular" && {
                    id: "antpower",
                    label: "Antenna port power (2D)",
                    checked: showAntennaPortPower,
                    onChange: setShowAntennaPortPower,
                    defaultOn: true,
                  },
                  workspace === "cellular" && {
                    id: "anteirp",
                    label: "Antenna EIRP (2D)",
                    checked: showAntennaEirp,
                    onChange: setShowAntennaEirp,
                    defaultOn: true,
                  },
                  workspace === "cellular" && {
                    id: "daslengths",
                    label: "Cable lengths (2D)",
                    checked: showDasCableLengths,
                    onChange: setShowDasCableLengths,
                    defaultOn: false,
                  },
                  workspace === "wifi" && {
                    id: "cables",
                    label: "Cables (Wi-Fi cabling)",
                    checked: showCables,
                    onChange: setShowCablesChoice,
                    defaultOn: Boolean(plan.cabling?.racks?.length),
                  },
                ].filter(Boolean)}
              heatmapOpacity={heatmapOpacity}
              setHeatmapOpacity={setHeatmapOpacity}
              legendSections={legendSections}
              setLegendSections={setLegendSections}
              onDownloadImage={downloadPlot}
              onCellularReports={() => setCellularReportsOpen(true)}
              imageBusy={imageBusy}
              onWifiReports={() => setWifiReportsOpen(true)}
            />
          </>
          {!(tab === "settings" || tab === "network" || cellularReportsOpen || (tab === "design" && !showPlan && catalogueDialogOpen) || showPlan) && <div className="floor-tabs" role="tablist" aria-label="Floors">
            <div className="floor-tabs-scroll" ref={floorTabsRef}>
              {floorsInOrder(plan.floors).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  role="tab"
                  aria-selected={!showPlan && floorId === f.id}
                  className={`floor-tab ${!showPlan && floorId === f.id ? "active" : ""}`}
                  title={`${f.name} (double-click to rename, right-click to move its contents)`}
                  onClick={() => openFloor(f.id)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (plan.floors.length > 1) moveFloor(f.id);
                  }}
                  onDoubleClick={() => setRenameFloorId(f.id)}
                >
                  <span aria-hidden="true">&#x25A4;</span> {f.name}
                </button>
              ))}
              <button type="button" className="floor-tab floor-tab-add" onClick={addFloor} title="Add a floor, empty or a copy of one" aria-label="Add floor">
                ＋
              </button>
            </div>
            <div className="floor-tabs-nav">
              <button type="button" aria-label="Scroll floors left" onClick={() => floorTabsRef.current?.scrollBy({ left: -160, behavior: "smooth" })}>
                ‹
              </button>
              <button type="button" aria-label="Scroll floors right" onClick={() => floorTabsRef.current?.scrollBy({ left: 160, behavior: "smooth" })}>
                ›
              </button>
            </div>
          </div>}
          <main className={`main ${tab === "design" ? "main-editor" : ""}`}>
            {rfMenu && (
              <RfContextMenu at={rfMenu.at} name={plan.sources.find((x) => x.id === rfMenu.item.id)?.name}
                onClose={closeRfMenu}
                onProperties={() => { setRfDialogId(rfMenu.item.id); setRfMenu(null); }} />
            )}
            {rfDialogId && propertyContext.item?.id === rfDialogId && (
              <RfPropertiesDialog title={`${propertyContext.item.name || "Equipment"}: properties`} onClose={() => setRfDialogId(null)}
                properties={{ context: propertyContext, plan, projectName, mutate, edit: patchObj,
                  editCurve, cellular, wifiDesign: cableDesign, actions: propertyActions }} />
            )}
            {message && (
              <div className="notice" role="status" onMouseEnter={() => setMessageHeld(true)} onMouseLeave={() => setMessageHeld(false)}>
                <span>{message}</span>
                <button onClick={() => { setMessage(""); setMessageHeld(false); }}>×</button>
              </div>
            )}
            {floorSized && (
              <div className="notice floor-size-bar" role="status" data-floor-sized>
                <span>
                  {floorSized.floorIds.map((id) => plan.floors.find((f) => f.id === id)?.name).filter(Boolean).join(", ")} resized. Is it right?
                  {floorSized.warnings.map((w) => <small key={w} style={{ display: "block" }}>{w}</small>)}
                </span>
                <span>
                  <button type="button" onClick={() => setFloorSized(null)} data-floor-size-keep>Keep</button>
                  <button type="button" onClick={undoFloorSize} data-floor-size-undo>Undo</button>
                </span>
              </div>
            )}
            {busy && (
              <div className="notice" role="status">
                Processing floor plan or session…
              </div>
            )}
            <div className="main-editor-content" hidden={tab !== "design" || showPlan}>
              <DesignPanel
                {...panelProps}
                active={tab === "design" && !showPlan}
                onCatalogueDialogChange={setCatalogueDialogOpen}
                cableCatalogueOpen={cableCatalogueOpen}
                setCableCatalogueOpen={setCableCatalogueOpen}
              />
            </div>
            {workspace === "wifi" && <div className="main-editor-content" hidden={!showPlan}>
              <WifiDesignPlan
                selection={toPlanSelection(selected, WIFI_PLAN_SELECTION)}
                onSelectionChange={(item) => inspectPlanItem(item, WIFI_PLAN_SELECTION)}
                plan={plan}
                mutate={mutate}
                floorId={floorId}
                projectName={projectName}
                cablingState={wifiCablingState}
                setMessage={setMessage}
                onOpenCabling={() => setTab("cabling")}
                onExport={() => setWifiReportsOpen(true)}
                onOpenFloor={(id, sourceId) => { openFloor(id); selectEntity({ type: "source", id: sourceId }); }}
              />
            </div>}
            {workspace === "cellular" && <div className="main-editor-content" hidden={!showPlan}>
              <DasSchematic
                propertiesActive={propertiesVisible}
                selection={toPlanSelection(selected, DAS_PLAN_SELECTION)}
                onSelectionChange={(item, activate) => inspectPlanItem(item, DAS_PLAN_SELECTION, activate)}
                active={tab === "design" && showPlan}
                plan={plan}
                mutate={mutate}
                uid={uid}
                carrier={dasCarrier}
                budget={cellular.budget}
                projectName={projectName}
                setMessage={setMessage}
                onExportReports={() => setCellularReportsOpen(true)}
                onOpenFloor={(id, sourceId) => {
                  openFloor(id);
                  if (sourceId) selectEntity({ type: "source", id: sourceId });
                }}
              />
            </div>}
            {tab === "alignment" && <AlignmentPanel {...panelProps} />}
            {tab === "cabling" && <CablingPanel {...panelProps} projectName={projectName} />}
            {tab === "settings" && <SettingsPanel {...panelProps} />}
            {tab === "capacity" && <CapacityPanel {...panelProps} rtMaps={rt.active ? rt.maps : null} />}
          </main>
        </div>
      </div>
      {tab === "design" && showPlan && (
        <WorkspaceFooter
          designPlan={{
            components: plan.sources.filter((source) => workspace === "cellular"
              ? source.kind === "das" || source.kind === "cellular"
              : source.kind === "wifi").length,
            connections: workspace === "cellular"
              ? (plan.cellular?.cables || []).length
              : (cableDesign?.runs || []).length,
            floors: plan.floors.length,
            componentLabel: workspace === "cellular" ? "DAS components" : "access points",
            connectionLabel: workspace === "cellular" ? "cable connections" : "cable runs",
          }}
        />
      )}
      {tab === "design" && !showPlan && (
      <WorkspaceFooter
        tool={tool}
        onCursor={() => switchTool("select")}
        view={view}
        onViewChange={setView}
        outputBand={optOnMap && optimization.show !== "off" ? optimization.opt?.settingsUsed.band : null}
        outputBands={Object.keys(optimization.altRuns).sort((a, b) => Number(a) - Number(b))}
        onBandChange={optimization.chooseBand}
        bandBusy={optimization.busy}
        zoom={zoom}
        onZoom={setZoom}
        floorName={plan.floors.find((f) => f.id === floorId)?.name}
        rooms={rooms.length}
        area={totalArea}
        unit={measurementUnit}
        sources={sources.length}
        saveState={saveState}
        showMeasurements={showMeasurements}
        onShowMeasurementsChange={setShowMeasurements}
        isStatic={plan.property?.static !== false}
        onStaticChange={setStatic}
        hiddenLayers={hiddenLayers}
        onHiddenLayersChange={setHiddenLayers}
        workspace={workspace}
        selectionMode={selectionMode}
      />
      )}
      {floorBatch && (
        <MultiFloorImport
          key={floorBatch.at}
          plan={plan}
          workspace={workspace}
          initialFiles={floorBatch.files}
          onApply={applyFloorBatch}
          onClose={() => setFloorBatch(null)}
        />
      )}
      {moveFloorFrom && (
        <MoveFloorDialog plan={plan} currentFloorId={moveFloorFrom} onMove={applyFloorMove} onClose={() => setMoveFloorFrom(null)} />
      )}
      {floorToRename && (
        <RenameFloorDialog
          key={floorToRename.id}
          floor={floorToRename}
          onClose={() => setRenameFloorId(null)}
          onRename={(name) => {
            if (name !== floorToRename.name) mutate((current) => ({
              ...current,
              floors: current.floors.map((floor) => floor.id === floorToRename.id ? { ...floor, name } : floor),
            }));
            setRenameFloorId(null);
          }}
          onSettings={() => {
            setRenameFloorId(null);
            propertyActions.settings();
          }}
        />
      )}
      {floorSize && (
        <FloorSizeDialog plan={beforeRoomEdit(plan, floorSize.room)} start={floorSize} onApply={applyFloorSize} onClose={() => setFloorSize(null)} />
      )}
      {addFloorOpen && (
        <AddFloorDialog plan={plan} currentFloorId={floorId} initialMode={addFloorOpen === "copy" ? "copy" : "empty"}
          onAdd={createFloor} onClose={() => setAddFloorOpen(false)} />
      )}
      {wifiReportsOpen && workspace === "wifi" && (
        <WifiReports
          plan={plan}
          selected={wifiReportsSelected}
          setSelected={setWifiReportsSelected}
          hasPrediction={Boolean(rt.jobId && rt.result?.floors?.length)}
          hasAps={wifiHasAps}
          hasOptimisedDesign={wifiHasOptimisedDesign}
          hasOptimisedComparison={wifiHasOptimisedComparison}
          onClose={() => setWifiReportsOpen(false)}
          onOpenCabling={() => { setWifiReportsOpen(false); setTab("cabling"); }}
          onExport={downloadSelectedWifiReports}
          wifiBands={wifiExportBands}
          optimisedBands={wifiOptimisedBands}
        />
      )}
      {cellularReportsOpen && workspace === "cellular" && (
        <CellularReports
          plan={plan}
          onClose={() => setCellularReportsOpen(false)}
          captureProject={captureReportProject}
          prediction={cellular}
          onSaveSettings={(settings, metadata) => mutate((p) => ({ ...p, cellularReport: settings,
            ...(metadata ? { reportCentre: { ...(p.reportCentre || {}), metadata } } : {}) }))}
        />
      )}
    </div>
    </MeasurementUnitProvider>
  );
}
