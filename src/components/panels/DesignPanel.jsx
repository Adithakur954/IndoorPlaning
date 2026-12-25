import LogManager from "../planner/LogManager.jsx";
import ReviewPanel from "../planner/ReviewPanel.jsx";
import CollisionsPanel from "../planner/CollisionsPanel.jsx";
import RotateControls from "../planner/RotateControls.jsx";
import React, { useEffect, useMemo, useState } from "react";
import Plan2D from "../planner/Plan2D.jsx";
import Plan3D from "../planner/Plan3D.jsx";
import RoomMaterials from "../planner/RoomMaterials.jsx";
import RoomTopology from "../planner/RoomTopology.jsx";
import { EditorToolOptions } from "../planner/EditorMenu.jsx";
import Field from "../ui/Field.jsx";
import InfoPopover from "../ui/InfoPopover.jsx";
import { FloorPropertyFields } from "../planner/PropertiesRibbon.jsx";
import { quickPropertyGroups } from "../planner/propertySelection.js";
import { formatArea, useMeasurementUnit } from "../../utils/measurementUnits.jsx";

const DEFAULT_PANEL_WIDTH = 340;
const MIN_PANEL_WIDTH = 260;
const MAX_PANEL_WIDTH = 760;
const getPanelMaxWidth = () =>
  Math.min(
    MAX_PANEL_WIDTH,
    Math.max(MIN_PANEL_WIDTH, window.innerWidth - 240 - 360),
  );
import MapLegend from "../planner/MapLegend.jsx";
import CellularPanel, { CellularAntennaInspector } from "../planner/CellularPanel.jsx";
import ClearDasDesign from "../planner/ClearDasDesign.jsx";
import CellularLegend from "../planner/CellularLegend.jsx";
import { DasCableInspector, DasPartInspector, DasToolBar } from "../planner/DasInspector.jsx";
import PartPickerDialog, { PART_TYPES } from "../planner/PartPickerDialog.jsx";
import AntennaPickerDialog from "../planner/AntennaPickerDialog.jsx";
import { defaultAntennaModel } from "../../infra/cellular/model.js";
import { dasTypeLabel } from "../../infra/cellular/das.js";
import { antennaEirps as eirpsOf, designPreview, planDiffPreview } from "../../infra/cellular/autoDesign.js";
import { BUILDING_EQUIPMENT_NAMES } from "../../infra/cellular/equipmentNames.js";
import { cellularOf } from "../../infra/cellular/model.js";
import PredictionPanel from "../planner/PredictionPanel.jsx";
import OptimizationPanel from "../planner/OptimizationPanel.jsx";
import { uid } from "../../models/plan.js";
import { AntennaPortCount, PortManager } from "../planner/PortControls.jsx";
import { areaOf, pointsOf, resizePolygonPoints } from "../../utils/geometry.js";
import { num } from "../../utils/number.js";
import { ownThickness, wallThicknessOf } from "../../utils/wallSolids.js";
import { distanceAlongWall, mergeableWalls, roomOutlineFromWalls } from "../../utils/wallRoom.js";
import { applyGeometryFixes } from "../../utils/buildingValidation.js";
import { shaftEntries } from "../../infra/cellular/physicalShafts.js";
import { wifiRiserCableCount, wifiRiserServedFloors } from "../../infra/wifi/floorPlanOverlay.js";

export default function DesignPanel({
  active = true,
  propertiesContext = null,
  showProperties,
  onItemContextMenu,
  tidyRequest,
  wifiBand,
  zoom,
  setZoom,
  onZoomCommit,
  tool,
  setTool,
  selectionMode = "default",
  setSelectionMode,
  view,
  plan,
  floorId,
  snap,
  setSnap,
  snapGrid,
  endDrag,
  onWifiDrag,
  multi = [],
  moveDimensionPoint,
  selectionActions = null,
  toggleMulti,
  boxSelect,
  wallBoxSelect,
  rfBoxSelect,
  cadPick = null,
  isStatic,
  showRoomNames,
  showFurnitureNames = true,
  showWifiNames = true,
  showDasNames = true,
  showAntennaPortPower = true,
  showAntennaEirp = true,
  showDasCableLengths = false,
  showMeasurements = false,
  cableDesign = null,
  wifiCablingVisible = false,
  wifiCablingMessage = "",
  selected,
  setSelected,
  place,
  move,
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
  optimization,
  heatRanges,
  legendSections,
  setMetric,
  kpiOptions,
  metricRanges,
  overlay,
  setSelectedFloor,
  setTab,
  nestedNotes = [],
  convertRoomToBoundary,
  splitRoomInFour,
  makeRoomFromWalls,
  breakWall,
  mergeWalls,
  splitRoomIntoWalls,
  convertBoundaryToRoom,
  moveBoundaryTo,
  heatmap,
  heatmapOpacity,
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
  moveFloor,
  correctFloorSize,
  roomResize,
  clearFloor,
  warnings,
  panelMode,
  setPanelMode,
  moveWithContents,
  mapMode,
  hiddenLayers,
  mergeWall,
  snapWalls,
  setCollisionFocus,
  setMoveWithContents,
  setMapMode,
  rotateSelected,
  draftRooms,
  draftWalls,
  draftFurniture,
  draftFloorId,
  draftMethod,
  applyDraft,
  discardDraft,
  workspace = "wifi",
  cellular,
  dasCables = [],
  cableFrom = null,
  cableDraft = null,
  cablePoints = [],
  antennaPowers = {},
  antennaEirps = {},
  dasPorts = {},
  bendCable,
  dasOptions,
  setDasOptions,
  cancelCable,
  undoCableBend,
  unpickCable,
  cableSuggestion = null,
  nearConnections = null,
  drawingReset = 0,
  routeCable,
  portInfo = {},
  cablePick = null,
  cableStartPort = null,
  chooseCableEnd,
  startCableAt,
  locateEquipment,
  onCatalogueDialogChange,
  cableCatalogueOpen = false,
  setCableCatalogueOpen,
  labelMode,
  setLabelMode,
  labelScale,
  setLabelScale,
  stackMode,
  setStackMode,
}) {
  const unit = useMeasurementUnit();
  // an automatic DAS design shown on the plan until it is added or the plan changes
  const auto = workspace === "cellular" ? cellular?.panelUi?.autoDesign : null;
  const unchanged = auto && auto.sources === plan.sources && auto.cables === plan.cellular?.cables;
  const autoShown = unchanged ? auto.result || auto.building || null : null;
  const autoNew = autoShown && auto.view !== "old" ? autoShown : null; // "Now" shows the plan as it is
  // one floor's design, or a design of several floors (drawn on each of its floors)
  const autoPreview = useMemo(() => {
    const preview = autoNew && auto?.building === autoNew ? planDiffPreview(plan, autoNew.plan, floorId) : designPreview(autoNew, floorId);
    // the EIRP the new design gives each antenna on this floor (same band as the plan's labels)
    return preview && { ...preview, eirp: eirpsOf(autoNew.plan, cellular?.carrierId, floorId) };
  }, [autoNew, floorId, cellular?.carrierId]); // eslint-disable-line react-hooks/exhaustive-deps
  // the new design without its own prediction: the old design's heat map would mislead
  const autoNoMap = Boolean(autoPreview) && cellular?.proposalView !== "proposal";
  // a fault of the checks shown on its floor: selected on the plan, the prediction panel stays open
  const showItem = (onFloor, item) => {
    if (onFloor && onFloor !== floorId) setSelectedFloor(onFloor);
    const list = { room: plan.rooms, door: plan.doors, window: plan.windows, wall: plan.interiorWalls,
      source: plan.sources, dascable: plan.cellular?.cables }[item?.type];
    const found = list?.find((x) => x.id === item.id);
    if (!found) return;
    setSelected(item);
    // equipment and cables open in the ribbon's Properties tab, not the right panel
    if (item.type === "source" || item.type === "dascable") {
      setPanelMode("selection");
      showProperties?.();
    }
  };
  const wifiHoverMetric = workspace === "wifi" && ["rssi", "snr"].includes(metric)
    ? mapMode === "optimise" && optimization?.view === "coverage" && optimization?.show !== "off" ? "rssi" : metric
    : null;
  // Placement tools open the part picker. Cable routing shortcuts start drawing directly.
  const [partDialog, setPartDialog] = useState(false);
  useEffect(() => {
    setPartDialog(Boolean(PART_TYPES[tool]) && tool !== "dascable");
  }, [tool]);
  const pickerTool = cableCatalogueOpen ? "dascable" : tool;
  const pickerType = active && (partDialog || cableCatalogueOpen) ? PART_TYPES[pickerTool] : null;
  // the Place antenna tool opens the "Select antenna" window the same way
  // (model, datasheet and pattern: upload .msi / .zip, uploaded or default)
  const [antennaDialog, setAntennaDialog] = useState(false);
  useEffect(() => {
    setAntennaDialog(tool === "cellular" && workspace === "cellular");
  }, [tool, workspace]);
  useEffect(() => {
    onCatalogueDialogChange?.(Boolean(pickerType) || antennaDialog);
    return () => onCatalogueDialogChange?.(false);
  }, [pickerType, antennaDialog, onCatalogueDialogChange]);
  // the wall waiting for a click on the 2D plan that says where to split it
  const [splitPick, setSplitPick] = useState(null);
  // walls lit on the plan while the pointer is on a button that uses them
  const [wallHighlight, setWallHighlight] = useState([]);
  useEffect(() => setWallHighlight([]), [selected]);
  // the shared tool switch (footer Cursor, V) drops a pending wall split too
  useEffect(() => {
    if (drawingReset) setSplitPick(null);
  }, [drawingReset]);
  const floorWalls = obj && selected?.type === "wall"
    ? plan.interiorWalls.filter((w) => w.floorId === obj.floorId)
    : [];
  const wallTolerance = Math.max(0.3, Number(plan.wallThickness) || 0.2);
  const mergeCandidates = floorWalls.length && !obj.curve ? mergeableWalls(floorWalls.filter((wall) => !wall.curve), obj.id, wallTolerance) : [];
  const light = (ids) => ({
    onMouseEnter: () => setWallHighlight(ids),
    onMouseLeave: () => setWallHighlight([]),
    onFocus: () => setWallHighlight(ids),
    onBlur: () => setWallHighlight([]),
  });
  useEffect(() => {
    if (splitPick && !(selected?.type === "wall" && selected.id === splitPick)) setSplitPick(null);
  }, [selected, splitPick]);
  useEffect(() => {
    if (!splitPick) return undefined;
    const onKey = (e) => e.key === "Escape" && setSplitPick(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [splitPick]);
  const splitWallAt = (p) => {
    const wall = plan.interiorWalls.find((w) => w.id === splitPick);
    setSplitPick(null);
    if (wall) breakWall(wall.id, distanceAlongWall(wall, p));
  };
  const [panelWidth, setPanelWidthState] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("planner.panelWidth"));
      const maxWidth = window.innerWidth > 1100
        ? getPanelMaxWidth()
        : MAX_PANEL_WIDTH;
      return saved >= MIN_PANEL_WIDTH
        ? Math.min(saved, maxWidth)
        : Math.min(DEFAULT_PANEL_WIDTH, maxWidth);
    } catch {
      return DEFAULT_PANEL_WIDTH;
    }
  });
  const setPanelWidth = (width) => {
    const maxWidth = getPanelMaxWidth();
    const next = Math.round(
      Math.min(Math.max(width, MIN_PANEL_WIDTH), maxWidth),
    );
    setPanelWidthState(next);
    try {
      localStorage.setItem("planner.panelWidth", String(next));
    } catch {
      /* storage unavailable: the width just is not remembered */
    }
  };
  useEffect(() => {
    const clampPanelWidth = () => {
      if (window.innerWidth > 1100 && panelWidth > getPanelMaxWidth())
        setPanelWidth(getPanelMaxWidth());
    };
    window.addEventListener("resize", clampPanelWidth);
    return () => window.removeEventListener("resize", clampPanelWidth);
  }, [panelWidth]);
  const drag = React.useRef(null);
  const startResize = (e) => {
    drag.current = { x: e.clientX, width: panelWidth };
    e.currentTarget.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing-panel");
  };
  const moveResize = (e) => {
    if (drag.current)
      setPanelWidth(drag.current.width + (drag.current.x - e.clientX));
  };
  const endResize = () => {
    drag.current = null;
    document.body.classList.remove("resizing-panel");
  };
  const [sizeDirections, setSizeDirections] = useState({ width: 1, depth: 1 });
  useEffect(() => {
    setSizeDirections({ width: 1, depth: 1 });
  }, [selected?.id]);
  const draft =
    draftRooms && draftFloorId === floorId
      ? { rooms: draftRooms, walls: draftWalls, furniture: draftFurniture }
      : null;
  const polygonVertices =
    selected?.type === "room" && obj?.shape === "polygon" ? pointsOf(obj) : [];
  // a wall's exact length and direction (degrees counter-clockwise from +x on
  // screen); typing them moves its second end
  const wallDims =
    selected?.type === "wall" && obj
      ? {
          length: Math.round(Math.hypot(num(obj.x2) - num(obj.x1), num(obj.z2) - num(obj.z1)) * 1e4) / 1e4,
          angleDeg:
            Math.round(
              (((Math.atan2(-(num(obj.z2) - num(obj.z1)), num(obj.x2) - num(obj.x1)) * 180) / Math.PI + 360) % 360) * 100,
            ) / 100,
          // its own thickness, else what its material / the plan gives it
          thickness: wallThicknessOf(obj, plan),
          ...(obj.curve ? { radius: Math.round(Number(obj.curve.radius) * 1e4) / 1e4 } : {}),
        }
      : null;
  const movedKeys = new Set(propertiesContext ? quickPropertyGroups(propertiesContext, plan.equipmentNaming === BUILDING_EQUIPMENT_NAMES).flatMap(([, keys]) => keys) : []);
  const propertyDetails = propertiesContext?.selection?.id === obj?.id && Boolean(obj);
  // A click on a room, wall or part shows it in the ribbon's Properties tab
  // only ("selection"); the right panel opens for its full details when the
  // tab's "More details" / "Ports and details" asks for them ("details").
  const detailsMode = panelMode === "details";
  const sidebarOpen = Boolean(panelMode && panelMode !== "selection" && (!detailsMode || obj));
  const roomFieldKeys = obj?.wallBound
    ? // the outline comes from the walls: x / z move them, the rest is edited on the walls
      ["name", "x", "z", "height", "apMounting", "receiverGrid"]
    : obj?.shape === "circle"
      ? ["name", "shape", "x", "z", "radius", "height", "material", "apMounting", "receiverGrid"]
      : obj?.shape === "polygon"
        ? ["name", "shape", "x", "z", "height", "material", "apMounting", "receiverGrid"]
        : ["name", "shape", "x", "z", "width", "depth", "height", "material", "apMounting", "receiverGrid"];
  return (
    <>
      {draft && (
        <div className="trace-review-banner">
          <span>
            {draftMethod} preview: {draft.rooms.length} spaces,{" "}
            {draft.walls.length} walls, {draft.furniture.length} desk groups
          </span>
          <button className="primary" onClick={applyDraft}>
            Apply trace
          </button>
          <button onClick={discardDraft}>Discard</button>
        </div>
      )}
      <div
        className={`editor-grid ${sidebarOpen ? "" : "panel-closed"}`}
        style={{ "--panel-width": `${panelWidth}px` }}
      >
        <div className="view-stack">
          {workspace === "cellular" && dasOptions && (
            <DasToolBar
              tool={tool}
              plan={plan}
              dasOptions={dasOptions}
              setDasOptions={setDasOptions}
              cableFrom={cableFrom}
              cablePoints={cablePoints}
              cancelCable={cancelCable}
              undoCableBend={undoCableBend}
              cablePick={cablePick}
              cableStartPort={cableStartPort}
              chooseCableEnd={chooseCableEnd}
              view={view}
              cableSuggestion={cableSuggestion}
              nearConnections={nearConnections}
              onConnectNear={(n) => chooseCableEnd({ ...n, suggested: true })}
              startCableAt={startCableAt}
              onCableSettings={() => setCableCatalogueOpen(true)}
              onPartSettings={() => setPartDialog(true)}
            />
          )}
          {pickerType && dasOptions && (
            <PartPickerDialog
              key={pickerTool}
              tool={pickerTool}
              value={dasOptions[pickerType.option]}
              extras={{ connectors: dasOptions.cableConnectors, extraM: dasOptions.cableExtraM }}
              plan={plan}
              mutate={mutate}
              carrierMHz={Number(cellularOf(plan).carriers.find((x) => x.id === cellular?.carrierId)?.freqMHz) || null}
              onPick={(id, extras) => {
                setDasOptions((o) => ({
                  ...o,
                  [pickerType.option]: id,
                  ...(extras ? { cableConnectors: extras.connectors, cableExtraM: extras.extraM } : {}),
                }));
                if (cableCatalogueOpen) {
                  setCableCatalogueOpen(false);
                  if (tool !== "dascable") setTool("dascable");
                } else {
                  setPartDialog(false);
                }
              }}
              onCancel={() => {
                if (cableCatalogueOpen) {
                  setCableCatalogueOpen(false);
                } else {
                  setPartDialog(false);
                  setTool("select");
                }
              }}
            />
          )}
          {workspace === "cellular" && tool === "cellular" && !antennaDialog && (
            <div className="das-toolbar" role="toolbar" aria-label="Antenna tool options">
              <strong>Antenna: {defaultAntennaModel(plan)?.model || defaultAntennaModel(plan)?.name || "–"}</strong>
              <button type="button" onClick={() => setAntennaDialog(true)}>Change…</button>
              <small>Click on the plan to place it.</small>
            </div>
          )}
          {antennaDialog && (
            <AntennaPickerDialog
              plan={plan}
              mutate={mutate}
              value={defaultAntennaModel(plan)?.id}
              title="Antenna"
              locked={Boolean(cellular?.busy)}
              onPick={(id) => {
                mutate((p) => ({ ...p, cellular: { ...(p.cellular || {}), settings: { ...(p.cellular?.settings || {}), defaultAntennaModelId: id } } }));
                setAntennaDialog(false);
              }}
              onCancel={() => {
                setAntennaDialog(false);
                setTool("select");
              }}
            />
          )}
          {autoNoMap ? null : workspace === "cellular" && cellular?.hasResult && cellular.show ? (
            <CellularLegend cellular={cellular} floorId={floorId} showingVolume={view !== "2d" && Boolean(cellular.volumeFor?.(floorId))} />
          ) : (
          <MapLegend
            workspace={workspace}
            optimization={optimization}
            sections={legendSections}
            metric={metric}
            setMetric={setMetric}
            kpiOptions={kpiOptions}
            metricRanges={metricRanges}
            heatmap={heatmap}
            predictionMetric={predictionMetric}
            predictionRanges={heatRanges}
            predictions={predictions}
            overlay={overlay}
            provenance={
              optimization.opt && !optimization.busy && optimization.show !== "off" && mapMode === "optimise"
                ? "opt"
                : rt.active
                  ? "rt"
                  : "none"
            }
            hasLogs={logsVisible && plan.logs.some((l) => l.floorId === floorId)}
            kpiOnMap={
              (heatmap && predictions?.length > 0) ||
              (logsVisible && plan.logs.some((l) => l.floorId === floorId))
            }
            hasBoundary={(plan.boundaries || []).some((b) => b.floorId === floorId)}
            wifiBand={wifiBand}
            plan={plan}
            mutate={mutate}
          />
          )}
          {mapMode === "prediction" && (prediction.busy || prediction.run?.error) && (
            <div
              className={`map-status ${prediction.run?.error ? "error" : ""}`}
              role="status"
            >
              {prediction.run?.error
                ? prediction.run.error
                : `${prediction.run.phase}… updating the ray-traced prediction`}
            </div>
          )}
          {(view === "2d" || view === "split") && (
            <Plan2D
              {...{
                zoom,
                onZoom: setZoom,
                onZoomCommit,
                plan,
                floorId,
                tool,
                selectionMode,
                onSelectionModeChange: setSelectionMode,
                snap,
                snapGrid,
                onDragEnd: endDrag,
                onWifiDrag,
                wifiHeatmap: workspace === "wifi",
                multi,
                onToggleMulti: toggleMulti,
                onDimensionPoint: moveDimensionPoint,
                onBoxSelect: boxSelect,
                onWallBoxSelect: wallBoxSelect,
                onRfBoxSelect: rfBoxSelect,
                cadPick,
                isStatic,
                showRoomNames,
                showFurnitureNames,
                showWifiNames,
                showDasNames,
                showAntennaPortPower,
                showAntennaEirp,
                showDasCableLengths,
                showMeasurements,
                cables: cableDesign,
                racks: plan.cabling?.racks,
                risers: plan.cabling?.risers || [],
                wifiCablingVisible,
                wifiCablingMessage,
                labelMode,
                setLabelMode,
                labelScale,
                setLabelScale,
                stackMode,
                setStackMode,
                selected,
                onSelect: setSelected,
                onPlace: place,
                onMove: move,
                onMoveShapePart: moveShapePart,
                onCurveEdit: editCurve,
                predictions,
                probeMetric: workspace === "cellular" ? cellular.metric : wifiHoverMetric,
                overlay,
                heatmap: heatmap && !autoNoMap,
                heatmapOpacity,
                logsVisible,
                logGrid,
                metric,
                gridSize,
                aggregation,
                draft,
                hiddenLayers,
                dasCables,
                eirpMarks: workspace === "cellular" ? cellular?.eirpMarks || null : null,
                designPreview: autoPreview,
                nearConnections,
                onConnectNear: (n) => chooseCableEnd({ ...n, suggested: true }),
                cableFrom,
                cableDraft,
                antennaPowers,
                antennaEirps,
                dasPorts,
                portInfo,
                cablePick,
                cableStartPort,
                cablePoints,
                cableOptions: dasOptions,
                onCableOptionsChange: (fields) => setDasOptions((o) => ({ ...o, ...fields })),
                onCableUndoPoint: undoCableBend,
                onSnapChange: setSnap,
                onCableCancel: cancelCable,
                onItemContextMenu,
                onCableUnpick: unpickCable,
                onCableRoute: routeCable,
                onCableDelete: deleteObj,
                drawingReset,
                splitWallId: splitPick,
                onCableBend: bendCable,
                tidyRequest,
                highlightWalls: wallHighlight,
                onSplitWallAt: splitWallAt,
                onSplitWallCancel: () => setSplitPick(null),
              }}
            />
          )}
          {(view === "3d" || view === "split") && (
            <Plan3D
              {...{
                zoom,
                onZoom: setZoom,
                plan,
                floorId,
                tool,
                snap,
                snapGrid,
                onMoveShapePart: moveShapePart,
                onDragEnd: endDrag,
                onWifiDrag,
                wifiHeatmap: workspace === "wifi",
                isStatic,
                showRoomNames,
                showFurnitureNames,
                showWifiNames,
                showDasNames,
                showMeasurements,
                cables: cableDesign,
                racks: plan.cabling?.racks,
                risers: plan.cabling?.risers || [],
                wifiCablingVisible,
                wifiCablingMessage,
                labelMode,
                labelScale,
                stackMode,
                selected,
                onSelect: setSelected,
                onPlace: place,
                dasPorts,
                cablePick,
                cableStartPort,
                onMove: move,
                predictions,
                wifiProbeMetric: wifiHoverMetric,
                overlay,
                heatmap,
                heatmapOpacity,
                cellularVolume: workspace === "cellular" && cellular?.volumeFor ? {
                  forFloor: cellular.volumeFor,
                  metric: cellular.metric,
                  rsrpView: cellular.rsrpView,
                  ranges: cellular.ranges,
                } : null,
                logsVisible,
                logGrid,
                metric,
                gridSize,
                aggregation,
                hiddenLayers,
              }}
            />
          )}
        </div>
        {sidebarOpen && (
          <div
            className="panel-resizer"
            style={{ right: panelWidth }}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the right panel (double-click to reset)"
            title="Drag to resize · double-click to reset"
            onPointerDown={startResize}
            onPointerMove={moveResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onDoubleClick={() => setPanelWidth(DEFAULT_PANEL_WIDTH)}
          />
        )}
        {sidebarOpen && (
          <aside className="inspector">
            <div className="inspector-heading">
              <h3>
                {panelMode === "tools"
                  ? "Tools"
                  : panelMode === "cellular"
                    ? "Prediction"
                  : panelMode === "prediction"
                    ? "Prediction"
                  : panelMode === "optimize"
                    ? "Optimise AP placement"
                    : selected?.type === "wifiRiser"
                      ? "Wi-Fi riser properties"
                    : obj && selected.type === "dascable"
                      ? "Cable properties"
                    : obj && obj.kind === "das"
                      ? `${dasTypeLabel(obj) || "DAS part"} properties`
                    : obj && obj.kind === "cellular"
                      ? "Antenna properties"
                    : obj
                      ? `${selected.type[0].toUpperCase() + selected.type.slice(1)} properties`
                      : propertiesContext ? "Floor details" : "Floor properties"}
              </h3>
              <button
                className="inspector-close"
                type="button"
                aria-label="Close right panel"
                onClick={() => setPanelMode(null)}
              >
                &#x2715;
              </button>
            </div>
            {(panelMode === "prediction" || panelMode === "optimize") && (
              <div className="segmented mode-switch" role="group" aria-label="Mode">
                <button
                  type="button"
                  className={panelMode === "prediction" ? "active" : ""}
                  onClick={() => {
                    setMapMode("prediction");
                    setPanelMode("prediction");
                  }}
                >
                  A · Existing APs
                </button>
                <button
                  type="button"
                  className={panelMode === "optimize" ? "active" : ""}
                  onClick={() => {
                    setMapMode("optimise");
                    setPanelMode("optimize");
                  }}
                >
                  B · Optimised
                </button>
              </div>
            )}
            {panelMode === "tools" ? (
              <EditorToolOptions
                tool={tool}
                setTool={setTool}
                snap={snap}
                setSnap={setSnap}
                workspace={workspace}
              />
            ) : panelMode === "cellular" && workspace === "cellular" ? (
              <CellularPanel
                plan={plan}
                mutate={mutate}
                cellular={cellular}
                floorId={floorId}
                selectedSource={selected?.type === "source" ? obj : null}
                onShowItem={showItem}
                onFocusItem={(onFloor) => {
                  if (onFloor && onFloor !== floorId) setSelectedFloor(onFloor);
                }}
                setTool={setTool}
                setTab={setTab}
              />
            ) : panelMode === "optimize" ? (
              <OptimizationPanel
                plan={plan}
                optimization={optimization}
                setSelectedFloor={setSelectedFloor}
                setTab={setTab}
              />
            ) : panelMode === "prediction" ? (
              <PredictionPanel
                plan={plan}
                rt={rt}
                setRt={setRt}
                prediction={prediction}
                predictionMetric={predictionMetric}
                predictionRanges={predictionRanges}
                weakBelowDbm={weakBelowDbm}
                mutate={mutate}
                setTool={setTool}
                floorId={floorId}
                onShowItem={showItem}
              />
            ) : selected?.type === "shaft" && obj ? (
              <section className="inspector-fields" aria-label="Shaft entries">
                <strong>{obj.name}</strong>
                {shaftEntries(plan, obj.id).map((entry) => (
                  <button key={entry.id} type="button" onClick={() => locateEquipment?.(entry.id)}>
                    {entry.name} · {plan.floors.find((item) => item.id === entry.floorId)?.name || entry.floorId}
                  </button>
                ))}
              </section>
            ) : selected?.type === "wifiRiser" && obj ? (
              <div className="inspector-fields">
                <strong>{obj.name || "Wi-Fi riser"}</strong>
                <p>Floors served: {wifiRiserServedFloors(obj, plan.floors).map((item) => item.name || item.id).join(", ") || "None"}</p>
                <p>Cables routed through this riser: {wifiRiserCableCount(obj, cableDesign)}</p>
              </div>
            ) : obj ? (
              <>
                {workspace === "cellular" && (() => {
                  // Fix EIRP: why this part or cable changes in the suggested design
                  const change = cellular?.eirpChangeFor?.(selected);
                  return change && (
                    <section className="inspector-section eirp-inspector-note" data-eirp-note>
                      <h4>Fix EIRP change</h4>
                      <p><strong>{change.text}</strong></p>
                      <p className="hint">{change.why}</p>
                      {change.raised && <p className="hint">Raises: {change.raised}</p>}
                      {change.lowered && <p className="hint">Lowers: {change.lowered}</p>}
                      {change.neededFor.length > 0 && <p className="hint">Needed for: {change.neededFor.join("; ")}</p>}
                      <button type="button" onClick={() => {
                        cellular.setEirpActive(change.key);
                        cellular.setPanelUi?.((u) => ({ ...u, view: "optimise", optimise: "eirp", resume: true }));
                        setPanelMode("cellular");
                      }}>Back to the Fix EIRP results</button>
                    </section>
                  );
                })()}
                {selected.type === "source" && obj.kind === "cellular" && (
                  <>
                    <CellularAntennaInspector plan={plan} antenna={obj} mutate={mutate} cellular={cellular} surface={propertyDetails ? "details" : "all"} />
                    <div className="inspector-fields">
                      <AntennaPortCount plan={plan} antenna={obj} mutate={mutate} />
                      <PortManager plan={plan} componentId={obj.id} mutate={mutate} onConnect={startCableAt} onLocate={locateEquipment} />
                    </div>
                  </>
                )}
                {selected.type === "wall" && obj && !obj.curve && (
                  <div className="inspector-fields wall-constraint-controls">
                    <button type="button" onClick={() => addConstraint?.("dimension", obj.id)}>
                      Fix current length
                    </button>
                    {(() => {
                      const reference = multi.find((item) => item.type === "wall" && item.id !== obj.id);
                      return <>
                        <button type="button" disabled={!reference} onClick={() => reference && addConstraint?.("parallel", obj.id, reference.id)}>
                          Parallel to other selected wall
                        </button>
                        <button type="button" disabled={!reference} onClick={() => reference && addConstraint?.("perpendicular", obj.id, reference.id)}>
                          Perpendicular to other selected wall
                        </button>
                      </>;
                    })()}
                  </div>
                )}
                <div className="inspector-fields">
                  {(selected.type === "room"
                    ? roomFieldKeys
                    : selected.type === "dascable"
                      ? [] // DasCableInspector below
                    : selected.type === "source" && obj.kind === "das"
                      ? plan.equipmentNaming === BUILDING_EQUIPMENT_NAMES ? ["x", "z"] : ["name", "x", "z"]
                    : selected.type === "source" && workspace === "cellular"
                      ? ["x", "z"]
                    : selected.type === "source"
                      ? [
                          "name",
                          "kind",
                          "technology",
                          "antennaPattern",
                          "x",
                          "z",
                          "heightM",
                          "txPowerDbm",
                          "freqMHz",
                          "antennaGainDbi",
                          "azimuthDeg",
                          "beamwidthDeg",
                        ]
                      : selected.type === "dimension"
                        ? obj.kind
                          ? ["name"] // an angle / area: edited by dragging its points on the plan
                          : ["name", "x1", "z1", "x2", "z2"]
                      : selected.type === "boundary"
                        ? ["name", "height", "material"]
                      : selected.type === "wall"
                        ? obj.curve
                          ? ["name", "radius", "height", "thickness", "material"]
                          : ["name", "x1", "z1", "x2", "z2", "length", "angleDeg", "height", "thickness", "material"]
                        : selected.type === "furniture"
                          ? ["name", "x", "z", "width", "depth", "height"]
                          : obj.wallId
                            ? [
                                "offset",
                                "width",
                                "height",
                                ...(selected.type === "window" ? ["sillHeight"] : []),
                              ]
                          : [
                              "roomId",
                              "wallSide",
                              "offset",
                              "width",
                              "height",
                              ...(selected.type === "window"
                                ? ["sillHeight"]
                                : []),
                            ]
                  ).filter((key) => !movedKeys.has(key)).map((key) => {
                    const hasGrowthDirection =
                      selected.type === "room" &&
                      obj.shape === "rectangle" &&
                      (key === "width" || key === "depth");
                    const direction = sizeDirections[key] || 1;
                    const directionLabel =
                      key === "width"
                        ? direction > 0
                          ? "right"
                          : "left"
                        : direction > 0
                          ? "down"
                          : "up";
                    const field = (
                      <Field
                        label={
                          key === "heightM"
                            ? "Mounting height"
                            : selected.type === "wall" && key === "thickness"
                              ? ownThickness(obj) == null
                                ? "thickness (material default)"
                                : { measured: "thickness (from drawing)", estimated: "thickness (estimate: check)", manual: "thickness (set)" }[
                                    obj.thicknessStatus
                                  ] || "thickness"
                              : key.replace(/([A-Z])/g, " $1")
                        }
                        description={selected.type === "room" ? ({
                          shape: "Choose the room footprint shape. Polygon corners can be edited on the plan.",
                          height: "Room height is used for the ceiling and 3D building model.",
                          material: "Sets the wall material used for this room's walls and radio prediction.",
                          apMounting: "Choose whether the optimiser may place access points in this room.",
                          receiverGrid: "Choose whether this room is included in prediction receiver grids and coverage statistics.",
                        })[key] : undefined}
                        measurement={[
                          "x", "z", "width", "depth", "height", "radius", "heightM",
                          "x1", "x2", "z1", "z2", "offset", "sillHeight", "length", "thickness",
                        ].includes(key) ? "length" : undefined}
                        value={
                          wallDims && key in wallDims
                            ? wallDims[key]
                            : selected.type === "wall" && key === "height"
                              ? (obj.height ?? 3)
                              : (obj[key] ?? "")
                        }
                        type={
                          [
                            "x",
                            "z",
                            "width",
                            "depth",
                            "height",
                            "radius",
                            "heightM",
                            "txPowerDbm",
                            "freqMHz",
                            "antennaGainDbi",
                            "azimuthDeg",
                            "beamwidthDeg",
                            "x1",
                            "x2",
                            "z1",
                            "z2",
                            "offset",
                            "sillHeight",
                            "length",
                            "angleDeg",
                            "thickness",
                          ].includes(key)
                            ? "number"
                            : "text"
                        }
                        min={key === "radius" ? 0.1 : undefined}
                        options={
                          key === "shape"
                            ? ["rectangle", "circle", "polygon"]
                            : key === "apMounting" || key === "receiverGrid"
                              ? key === "receiverGrid"
                                ? ["included", "excluded"]
                                : ["allowed", "excluded"]
                            : key === "material"
                              ? [
                                  "drywall",
                                  "wood",
                                  "glass",
                                  "brick",
                                  "concrete",
                                  "metal",
                                ]
                              : key === "wallSide"
                                ? ["north", "south", "east", "west"]
                                : key === "antennaPattern"
                                  ? ["omni", "directional"]
                                  : key === "kind"
                                    ? [workspace] // a project holds one network
                                    : key === "roomId"
                                      ? rooms.map((r) => r.id)
                                      : null
                        }
                        onChange={(v) =>
                          key === "radius" && selected.type === "wall" && obj.curve
                            ? editCurve?.(obj.id, { radius: Number(v) })
                            : patchObj(key, v, hasGrowthDirection ? direction : 1)
                        }
                      />
                    );
                    if (!hasGrowthDirection) return React.cloneElement(field, { key });
                    return (
                      <div className="room-size-field" key={key}>
                        {field}
                        <button
                          className="room-growth-direction"
                          type="button"
                          aria-label={`Grow room ${key} toward the ${directionLabel}`}
                          title={`Grow toward the ${directionLabel}; click to reverse`}
                          onClick={() =>
                            setSizeDirections((current) => ({
                              ...current,
                              [key]: -direction,
                            }))
                          }
                        >
                          {key === "width"
                            ? direction > 0
                              ? "→"
                              : "←"
                            : direction > 0
                              ? "↓"
                              : "↑"}
                        </button>
                      </div>
                    );
                  })}
                </div>
                {selected.type === "room" && obj && correctFloorSize && (
                  <div className="room-whole-floor">
                    {roomResize?.room.id === obj.id && <small>Only this room changed. Was the import size wrong?</small>}
                    <button type="button" onClick={() => correctFloorSize(obj)} data-room-floor-size>
                      Correct whole floor instead…
                    </button>
                  </div>
                )}
                {selected.type === "boundary" && (
                  <div className="inspector-fields">
                    <Field
                      label="X (left edge)"
                      type="number"
                      measurement="length"
                      value={Math.min(...obj.points.map((q) => q.x))}
                      onChange={(v) => moveBoundaryTo(obj.id, "x", v)}
                    />
                    <Field
                      label="Z (top edge)"
                      type="number"
                      measurement="length"
                      value={Math.min(...obj.points.map((q) => q.z))}
                      onChange={(v) => moveBoundaryTo(obj.id, "z", v)}
                    />
                  </div>
                )}
                {(selected.type === "room" || selected.type === "boundary") && (
                  <>
                    <label className="property-hide-rooms move-contents">
                      <input
                        type="checkbox"
                        checked={moveWithContents}
                        onChange={(e) => setMoveWithContents(e.target.checked)}
                      />
                      <span>Move and rotate contents with the {selected.type}</span>
                    </label>
                    <div className="property-static-note">
                      On: furniture, Wi-Fi/cellular sources, inner walls and
                      rooms inside move and rotate together with it (doors and
                      windows always follow). Off: only the {selected.type}{" "}
                      moves.
                    </div>
                  </>
                )}
                {selectionActions && multi.length > 1 && (
                  <div className="review-note selection-actions">
                    <small>
                      {selectionActions.groupName
                        ? `${selectionActions.groupName}: ${multi.length} items (click any of them to select the group)`
                        : `${multi.length} items selected`}
                    </small>
                    <div className="button-row">
                      {multi.every((item) => item.type === "source") && <>
                        <button type="button" title="Place all selected RF elements on one horizontal line" onClick={selectionActions.alignHorizontal}>Horizontal line</button>
                        <button type="button" title="Place all selected RF elements on one vertical line" onClick={selectionActions.alignVertical}>Vertical line</button>
                      </>}
                      {selectionActions.groupName ? (
                        <button type="button" onClick={selectionActions.ungroup}>Ungroup</button>
                      ) : (
                        <button type="button" onClick={selectionActions.group}>Group</button>
                      )}
                      <button type="button" onClick={selectionActions.duplicate}>Duplicate</button>
                      <button type="button" onClick={selectionActions.copy}>Copy</button>
                      <button type="button" onClick={selectionActions.remove}>Delete all</button>
                    </div>
                  </div>
                )}
                {obj?.needsReview && (
                  <div className="review-note">
                    <small>
                      {obj.reviewNotes?.length
                        ? obj.reviewNotes.join(" ")
                        : `Read from the drawing with ${Math.round((obj.confidence ?? 0) * 100)}% confidence. Check it against the picture.`}
                    </small>
                    <button type="button" onClick={() => patchObj("needsReview", false)}>
                      Confirm
                    </button>
                  </div>
                )}
                {["room", "furniture", "wall", "boundary"].includes(selected.type) && (
                  <RotateControls
                    label={`Rotate ${selected.type === "wall" ? "wall" : selected.type}`}
                    onRotate={rotateSelected}
                    note={
                      selected.type === "room"
                        ? moveWithContents
                          ? "Turns about the room's centre together with its contents. 90° steps keep doors, windows and wall materials."
                          : "Turns only the room, about its centre. 90° steps keep doors, windows and wall materials."
                        : selected.type === "furniture"
                          ? "Turns about its own centre. Angles other than multiples of 90° use the box that encloses the turned desk."
                          : undefined
                    }
                  />
                )}
                {selected.type === "room" && obj.shape === "polygon" && !obj.wallBound && (
                  <section className="polygon-editor">
                    <div className="polygon-editor-heading">
                      <strong>Custom polygon</strong>
                      <span>{polygonVertices.length} vertices</span>
                    </div>
                    <Field
                      label="Vertex count"
                      type="number"
                      min={3}
                      step={1}
                      value={polygonVertices.length}
                      onChange={(value) =>
                        patchObj(
                          "polygonPoints",
                          resizePolygonPoints(polygonVertices, value),
                        )
                      }
                    />
                    <div className="polygon-vertices">
                      {polygonVertices.map((vertex, index) => (
                        <div className="polygon-vertex-row" key={index}>
                          <strong>V{index + 1}</strong>
                          <Field
                            label="X"
                            type="number"
                            measurement="length"
                            value={vertex.x}
                            onChange={(value) =>
                              patchObj(
                                "polygonPoints",
                                polygonVertices.map((point, pointIndex) =>
                                  pointIndex === index
                                    ? { ...point, x: value }
                                    : point,
                                ),
                              )
                            }
                          />
                          <Field
                            label="Z"
                            type="number"
                            measurement="length"
                            value={vertex.z}
                            onChange={(value) =>
                              patchObj(
                                "polygonPoints",
                                polygonVertices.map((point, pointIndex) =>
                                  pointIndex === index
                                    ? { ...point, z: value }
                                    : point,
                                ),
                              )
                            }
                          />
                        </div>
                      ))}
                    </div>
                    <div className="hint flex items-center gap-1">Polygon room <InfoPopover title="Polygon room" description="Drag a corner or wall in the 2D view to reshape the polygon." /></div>
                  </section>
                )}
                {selected.type === "room" && (
                  <div className="mini-stat">
                    Area: {formatArea(areaOf(obj), unit, 2)}
                  </div>
                )}
                {selected.type === "room" && (
                  <RoomMaterials room={obj} plan={plan} mutate={mutate} />
                )}
                {selected.type === "room" && obj.wallBound && (
                  <RoomTopology
                    room={obj}
                    plan={plan}
                    mutate={mutate}
                    onSelectWall={(id) => setSelected({ type: "wall", id })}
                  />
                )}
                {selected.type === "source" && obj.kind === "das" && (
                  <>
                    {plan.equipmentNaming === BUILDING_EQUIPMENT_NAMES && <p className="hint"><strong>{obj.name}</strong></p>}
                    <DasPartInspector surface={propertyDetails ? "details" : "all"} plan={plan} part={obj} mutate={mutate} cellular={cellular} onConnectPort={startCableAt} onLocate={locateEquipment} settingsActive={active} />
                    <button type="button" className="danger-text" onClick={deleteObj}>
                      Delete {obj.name} and its cables (Delete key)
                    </button>
                  </>
                )}
                {selected.type === "dascable" && (
                  <DasCableInspector surface={propertyDetails ? "details" : "all"} plan={plan} cable={obj} mutate={mutate} cellular={cellular} onDelete={deleteObj} onLocate={locateEquipment} />
                )}
                {selected.type === "source" && workspace === "wifi" && (
                  <div className="sectors">
                    <div className="section-title">
                      <h4>Sectors</h4>
                      <button
                        onClick={() =>
                          patchObj("sectors", [
                            ...(obj.sectors || []),
                            {
                              id: uid(),
                              name: `Sector ${(obj.sectors || []).length + 1}`,
                              azimuthDeg: 0,
                              beamwidthDeg: 120,
                              txPowerDbm: obj.txPowerDbm,
                              antennaGainDbi: obj.antennaGainDbi,
                              freqMHz: obj.freqMHz,
                            },
                          ])
                        }
                      >
                        + Sector
                      </button>
                    </div>
                    {(obj.sectors || []).map((s, i) => (
                      <div className="sector" key={s.id}>
                        <Field
                          label="Name"
                          value={s.name}
                          onChange={(v) =>
                            patchObj(
                              "sectors",
                              obj.sectors.map((a, j) =>
                                j === i ? { ...a, name: v } : a,
                              ),
                            )
                          }
                        />
                        {[
                          "azimuthDeg",
                          "beamwidthDeg",
                          "txPowerDbm",
                          "antennaGainDbi",
                          "freqMHz",
                        ].map((k) => (
                          <Field
                            key={k}
                            label={k}
                            type="number"
                            value={s[k]}
                            onChange={(v) =>
                              patchObj(
                                "sectors",
                                obj.sectors.map((a, j) =>
                                  j === i ? { ...a, [k]: v } : a,
                                ),
                              )
                            }
                          />
                        ))}
                        <button
                          className="danger-text"
                          onClick={() =>
                            patchObj(
                              "sectors",
                              obj.sectors.filter((_, j) => j !== i),
                            )
                          }
                        >
                          Remove sector
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {selected.type === "wall" &&
                  mergeWalls &&
                  mergeCandidates.map((other) => (
                    <button
                      key={other.id}
                      type="button"
                      className="secondary-button"
                      title={`Joins this wall and ${other.name || "the wall next to it"} (lit on the plan) into one straight wall. Doors and windows stay where they are.`}
                      {...light([obj.id, other.id])}
                      onClick={() => {
                        setWallHighlight([]);
                        mergeWalls(obj.id, other.id);
                      }}
                    >
                      {mergeCandidates.length > 1
                        ? `Merge with ${other.name || "wall"} into one wall`
                        : "Merge into one wall"}
                    </button>
                  ))}
                {selected.type === "wall" && !obj.curve && (
                  <button
                    type="button"
                    className={`secondary-button${splitPick === obj.id ? " active" : ""}`}
                    disabled={view === "3d"}
                    title={
                      view === "3d"
                        ? "Switch to the 2D view to pick the split point."
                        : "Then click on the wall where it should split into two walls. Esc cancels."
                    }
                    onClick={() => setSplitPick(splitPick === obj.id ? null : obj.id)}
                  >
                    {splitPick === obj.id ? "Click on the wall… (cancel)" : "Split wall at a point"}
                  </button>
                )}
                {selected.type === "wall" && (
                  <button
                    type="button"
                    className="secondary-button"
                    title="Makes one room from this wall and the walls joined to it end to end. An open chain (e.g. three sides) is closed with a straight side. The loose walls are replaced by the room's own walls."
                    {...light(
                      (() => {
                        const found = roomOutlineFromWalls(floorWalls, obj.id, wallTolerance);
                        return found.error ? [obj.id] : found.wallIds;
                      })(),
                    )}
                    onClick={() => {
                      setWallHighlight([]);
                      makeRoomFromWalls(obj.id);
                    }}
                  >
                    Make room from walls
                  </button>
                )}
                {selected.type === "room" && obj.shape !== "circle" && !obj.wallBound && (
                  <button
                    type="button"
                    className="secondary-button"
                    title="Replaces this room with separate walls, one per side, so each can be moved, split or deleted. Wall materials, height, doors and windows are kept."
                    onClick={() => splitRoomIntoWalls(obj.id)}
                  >
                    Split into {(obj.shape === "polygon" ? obj.polygonPoints?.length : 4) || 4} walls
                  </button>
                )}
                {selected.type === "room" && !obj.wallBound && (
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={[...plan.doors, ...plan.windows].some(
                      (o) => o.roomId === obj.id,
                    )}
                    title="Turns this room into the building outline (exterior wall, one floor slab). Rooms inside it stay. Not available while it has doors or windows."
                    onClick={() => convertRoomToBoundary(obj.id)}
                  >
                    Use as building boundary
                  </button>
                )}
                {selected.type === "boundary" && (
                  <button
                    type="button"
                    className="secondary-button"
                    title="Turns this outline back into an ordinary room. An upright four-corner outline becomes a rectangle room."
                    onClick={() => convertBoundaryToRoom(obj.id)}
                  >
                    Convert to room
                  </button>
                )}
                <button className="delete-button" onClick={deleteObj}>
                  Delete {selected.type}
                </button>
              </>
            ) : (
              <>
                {!propertiesContext && <FloorPropertyFields plan={plan} floor={floor} mutate={mutate} />}
                {plan.logs?.length > 0 && (
                  <LogManager
                    plan={plan}
                    mutate={mutate}
                    floorId={floorId}
                    metric={metric}
                  />
                )}
                {!propertiesContext && <>
                {plan.images?.[floorId] && (
                  <Field
                    label="Floor image rotation (°)"
                    type="number"
                    value={plan.images[floorId].rotationDeg || 0}
                    onChange={(v) =>
                      mutate((p) => ({
                        ...p,
                        images: {
                          ...p.images,
                          [floorId]: { ...p.images[floorId], rotationDeg: v },
                        },
                      }))
                    }
                  />
                )}
                {correctFloorSize && (
                  <button type="button" className="secondary" onClick={() => correctFloorSize()} data-floor-size-open>
                    Correct floor size…
                  </button>
                )}
                {plan.floors.length > 1 && moveFloor && (
                  <button type="button" className="secondary" onClick={() => moveFloor(floorId)} data-move-floor-open>
                    Move contents to another floor…
                  </button>
                )}
                {workspace === "cellular" && <ClearDasDesign plan={plan} floorId={floorId} mutate={mutate} />}
                <button className="delete-button" onClick={clearFloor}>
                  Clear this floor
                </button>
                {plan.floors.length > 1 && (
                  <button className="delete-button" onClick={deleteFloor}>
                    Delete floor
                  </button>
                )}
                <div className="hint">
                  Choose a drawing tool, then click the plan. Select an object
                  to edit it here. Drag rooms, sources, and furniture to
                  reposition them.
                </div>
                </>}
              </>
            )}
            {detailsMode && (
              <ReviewPanel
                plan={plan}
                floorId={floorId}
                onFix={(fixes) => mutate((p) => applyGeometryFixes(p, fixes))}
                onSelect={setSelected}
                onConfirm={(item) =>
                  mutate((p) => {
                    const list = { room: "rooms", door: "doors", window: "windows", wall: "interiorWalls" }[item.type];
                    return {
                      ...p,
                      [list]: p[list].map((x) =>
                        x.id === item.id ? { ...x, needsReview: false, confirmed: true } : x,
                      ),
                    };
                  })
                }
              />
            )}
            {detailsMode && (
              <CollisionsPanel
                plan={plan}
                floorId={floorId}
                onMergeWall={mergeWall}
                onSnapWalls={snapWalls}
                onFocus={setCollisionFocus}
              />
            )}
            {detailsMode && nestedNotes.length > 0 && (
              <div className="note-box">
                <strong>Rooms inside rooms</strong>
                {nestedNotes.map((w, i) => (
                  <p key={i}>{w}</p>
                ))}
                <small>
                  Shared walls count once and the inner room gets no second
                  floor. If the outer room is really the building outline, use
                  "Use as building boundary" in its properties.
                </small>
              </div>
            )}
            {detailsMode && warnings.length > 0 && (
              <div className="warning">
                <strong>Overlap warnings</strong>
                {warnings.map((w, i) => (
                  <p key={i}>{w}</p>
                ))}
              </div>
            )}
          </aside>
        )}
      </div>
    </>
  );
}
