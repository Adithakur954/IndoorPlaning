// Customer architectural model for Building_Model.glb and the standalone
// viewer. Separate from the RF solver scene (sceneExport.js): this one is for
// people. Y-up, metres, building coordinates (x east, z south, y = height),
// one group per floor, layers in userData.layer, metadata in userData (glTF
// extras). Heatmaps come only from saved prediction maps passed in; nothing is
// interpolated or invented. Prices, licences and credentials are never part
// of the model.
import { WIFI_AP_COLORS, drawWifiApFace } from "./wifiApFace.js";
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { boundaryAreas, pointsOf } from "../../utils/geometry.js";
import { buildWalls } from "../../utils/wallGraph.js";
import { floorWallSolids } from "../../utils/wallSolids.js";
import { materialColors } from "../../config/materialColors.js";
import { cableLengthM, cableRoute3D, dasCatalogue } from "../cellular/das.js";
import { floorTrays } from "../core/pathway.js";
import { schematicFeeds } from "../cellular/schematicWires.js";
import { expandRouteFloors } from "./verticalRoutes.js";
import { physicalShaftPaths } from "./shaftPaths.js";
import { shaftTubeGeometry } from "./shaftGeometry.js";

const COLORS = { slab: "#e0ded5", outdoor: "#cbd2c4", wall: "#ccd1cc", furniture: "#a48a70", wifi: WIFI_AP_COLORS.current, wifiOptimised: WIFI_AP_COLORS.added, das: "#b25b37", cable: "#243449", estimated: "#64748b" };
const SLAB_DEPTH = 0.08;
const DEVICE_COLORS = { source: "#a0492d", splitter: "#137363", coupler: "#225192", combiner: "#643b96", riser: "#3c5559", omni: "#263a68", panel: "#1d4ed8" };

const material = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, ...extra });

function slab(room, points, y, userData) {
  const shape = new THREE.Shape(points.map((p) => new THREE.Vector2(p.x, -p.z)));
  for (const ring of room.holes || []) {
    if (ring.length >= 3) shape.holes.push(new THREE.Path(ring.map((p) => new THREE.Vector2(p.x, -p.z))));
  }
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: SLAB_DEPTH, bevelEnabled: false });
  geometry.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geometry, material(room.outdoorSlab ? COLORS.outdoor : COLORS.slab));
  mesh.position.y = y - SLAB_DEPTH;
  mesh.userData = { layer: "slabs", ...userData };
  return mesh;
}

/** An RGBA canvas of a saved map: one pixel per cell, transparent where there is no sample in the area. */
function heatmapCanvas(heatmap) {
  const { xCentersM: xs, zCentersM: zs, values, colorOf } = heatmap;
  const canvas = document.createElement("canvas");
  canvas.width = xs.length;
  canvas.height = zs.length;
  const ctx = canvas.getContext("2d");
  const img = ctx.createImageData(xs.length, zs.length);
  zs.forEach((_, iz) =>
    xs.forEach((_, ix) => {
      const v = values[iz]?.[ix];
      const i = (iz * xs.length + ix) * 4;
      if (heatmap.mask && !heatmap.mask[iz * xs.length + ix]) return;
      if (typeof v !== "number" || !Number.isFinite(v)) return;
      const [r, g, b] = colorOf(v);
      img.data.set([r, g, b, 215], i);
    }),
  );
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function heatmapPlane(heatmap, elevation) {
  const { xCentersM: xs, zCentersM: zs, cellSizeM: c } = heatmap;
  const x0 = xs[0] - c / 2,
    x1 = xs[xs.length - 1] + c / 2,
    z0 = zs[0] - c / 2,
    z1 = zs[zs.length - 1] + c / 2;
  const texture = new THREE.CanvasTexture(heatmapCanvas(heatmap));
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  const geometry = new THREE.PlaneGeometry(x1 - x0, z1 - z0);
  geometry.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: texture, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
  mesh.position.set((x0 + x1) / 2, elevation + 0.06, (z0 + z1) / 2);
  mesh.name = `${heatmap.label} (${heatmap.floorName || heatmap.floorId})`;
  mesh.renderOrder = 2;
  mesh.userData = {
    layer: "heatmap",
    kind: "heatmap",
    heatmapKey: heatmap.key,
    label: heatmap.label,
    floorId: heatmap.floorId,
    legend: heatmap.legend || [],
    legendStats: heatmap.legendStats || null,
    note: heatmap.note || "Saved prediction values. Viewer smoothing changes presentation only.",
    jobId: heatmap.jobId || null,
    modelVersion: heatmap.modelVersion || null,
    // Wi-Fi: which band and which design (current or optimised) the map belongs to, for the viewer's side by side
    band: heatmap.band ?? null,
    variant: heatmap.variant ?? null,
    metric: heatmap.metric ?? null,
    carrierId: heatmap.carrierId ?? null,
    carrierLabel: heatmap.carrierLabel ?? null,
    frequencyMHz: heatmap.frequencyMHz ?? null,
    // Wi-Fi: the bands the map is coloured with, and its raw values (row by row) with each cell's evaluated share in
    // 16ths, so the viewer can re-colour it with other thresholds and recount the area of each band
    ranges: heatmap.ranges || null,
    grid: { ...(heatmap.grid || {
      nx: xs.length, values: heatmap.values.flat().map((v) => Number.isFinite(v) ? v : null),
      weights: heatmap.values.flat().map((_, i) => !heatmap.mask || heatmap.mask[i] ? 16 : 0), cellSizeM: c,
    }), ...(heatmap.mask ? { mask: heatmap.mask } : {}) },
  };
  return mesh;
}

// A Wi-Fi AP: a ceiling-mounted disc, large enough to see from a whole-building view.
const WIFI_AP_GEOMETRY = () => new THREE.CylinderGeometry(0.45, 0.45, 0.1, 40);

// Symbols drawn on the equipment, so an AP or a rack reads as what it is from any distance and over any heatmap
// colour, with or without its name label. Canvas textures exist only in a browser; elsewhere (tests) the parts
// keep a plain colour.
function iconTexture(size, draw) {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  draw(canvas.getContext("2d"), size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
const iconCache = new Map();
// the AP's face: a white disc with a coloured ring and the Wi-Fi fan
function wifiFace(color) {
  if (!iconCache.has(color)) iconCache.set(color, iconTexture(256, (ctx, n) => drawWifiApFace(ctx, color, n / 2, n / 2 - 2)));
  return iconCache.get(color);
}
function wifiApMaterials(color) {
  const face = wifiFace(color);
  if (!face) return material(color, { emissive: "#000000" });
  // unlit faces keep the symbol's colours true under the viewer's lights; the rim is the AP's colour
  const icon = new THREE.MeshBasicMaterial({ map: face, transparent: true });
  return [material(color, { emissive: "#000000" }), icon, icon];
}
// a rack: dark cabinet with rack-unit lines on its sides and "RACK" on its top
function rackMaterials() {
  const side = iconTexture(128, (ctx, n) => {
    ctx.fillStyle = "#1f2937"; ctx.fillRect(0, 0, n, n);
    ctx.strokeStyle = "#9ca3af"; ctx.lineWidth = 3;
    ctx.strokeRect(6, 6, n - 12, n - 12);
    for (let y = 20; y < n - 12; y += 14) { ctx.beginPath(); ctx.moveTo(16, y); ctx.lineTo(n - 16, y); ctx.stroke(); }
  });
  const top = iconTexture(256, (ctx, n) => {
    ctx.fillStyle = "#1f2937"; ctx.fillRect(0, 0, n, n);
    ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 14; ctx.strokeRect(7, 7, n - 14, n - 14);
    ctx.fillStyle = "#ffffff"; ctx.font = `bold ${n * 0.26}px Arial, sans-serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("RACK", n / 2, n / 2);
  });
  if (!side || !top) return material("#1f2937", { emissive: "#000000" });
  const sideMat = new THREE.MeshBasicMaterial({ map: side });
  const topMat = new THREE.MeshBasicMaterial({ map: top });
  // BoxGeometry faces: +x, -x, +y (top), -y, +z, -z
  return [sideMat, sideMat, topMat, sideMat, sideMat, sideMat];
}

function rfGeometry(node, catalogue) {
  if (node.kind === "wifi") return WIFI_AP_GEOMETRY();
  if (node.kind === "cellular") {
    const model = catalogue.antennas?.[node.antennaModelId];
    return model?.type === "panel" ? new THREE.BoxGeometry(0.16, 0.46, 0.12) : new THREE.CylinderGeometry(0.06, 0.06, 0.38, 16);
  }
  switch (node.dasType) {
    case "source": return new THREE.BoxGeometry(0.52, 0.5, 0.38);
    case "splitter": return new THREE.BoxGeometry(0.26, 0.12, 0.26);
    case "coupler": return new THREE.CylinderGeometry(0.075, 0.075, 0.32, 16);
    case "combiner": return new THREE.BoxGeometry(0.3, 0.16, 0.2);
    case "riser": return new THREE.CylinderGeometry(0.065, 0.065, 0.7, 16);
    default: return new THREE.BoxGeometry(0.22, 0.16, 0.18);
  }
}

/**
 * The customer model as a Three.js group. options: { name, snapshotKey,
 * heatmaps: [{ key, label, floorId, xCentersM, zCentersM, cellSizeM, values (rows z),
 * colorOf(v) -> [r,g,b], legend, legendStats?, mask?, jobId?, modelVersion? }] }.
 * Returns { group, summary }.
 */
// wifiDesigns: the optimiser's designs, [{ band, sources }]: their APs are added as a design of their own
// (userData.variant "optimised" + band), next to the current APs (variant "current").
// network: "wifi" | "cellular" keeps the model to one network (a Wi-Fi export has no antennas or DAS parts, a
// cellular one no access points or Wi-Fi racks); null keeps everything.
export function buildCustomerModel(plan, { name = "Building", snapshotKey = null, heatmaps = [], wifiRoutes = [], wifiDesigns = [], floorIds = null, antennaPowers = new Map(), engineering = true, network = null } = {}) {
  const wifiOn = network !== "cellular";
  const cellularOn = network !== "wifi";
  const root = new THREE.Group();
  root.name = name;
  root.userData = {
    kind: "building",
    name,
    units: "metres",
    // how areas are shown first (the project unit); the viewer can switch
    areaUnit: plan.property?.unit === "ft" ? "ft" : "m",
    axes: "x east, y up, z south (building coordinates)",
    snapshotKey,
    network,
    note: "Customer model for viewing. It is not the RF solver scene; heatmaps are saved prediction results.",
  };
  const summary = { floors: 0, walls: 0, slabs: 0, equipment: 0, cables: 0, heatmaps: 0 };
  const catalogue = plan.cellular ? dasCatalogue(plan) : { antennas: {}, cables: {} };
  const architecture = { ...plan, rooms: (plan.rooms || []).filter((room) => !room.outdoorSlab),
    doors: plan.doors || [], windows: plan.windows || [] };
  const floors = (plan.floors || []).filter((floor) => !floorIds || floorIds.includes(floor.id))
    .sort((a, b) => (Number(a.elevation) || 0) - (Number(b.elevation) || 0));
  const included = new Set(floors.map((floor) => floor.id));
  const verticalRoutes = [];
  const connected = new Set((plan.cellular?.cables || []).map((cable) => cable.to));
  const feeds = schematicFeeds((plan.sources || []).filter((node) => node.kind === "das" || node.kind === "cellular"), plan.cellular?.cables || [], plan);
  const feedPalette = ["#1d4ed8", "#b45309", "#047857", "#7e22ce", "#be123c", "#0e7490"];
  const connectedEquipment = new Map();
  const cableReportRefs = new Map((plan.cellular?.cables || []).map((cable, i) => [cable.id, `RF-C${String(i + 1).padStart(3, "0")}`]));
  for (const cable of plan.cellular?.cables || []) {
    if (!connectedEquipment.has(cable.from)) connectedEquipment.set(cable.from, []);
    if (!connectedEquipment.has(cable.to)) connectedEquipment.set(cable.to, []);
    connectedEquipment.get(cable.from).push(cable.to);
    connectedEquipment.get(cable.to).push(cable.from);
  }
  for (const floor of floors) {
    const group = new THREE.Group();
    group.name = floor.name || floor.id;
    group.userData = { kind: "floor", layer: "floor", floorId: floor.id, name: floor.name || floor.id, elevation: Number(floor.elevation) || 0 };
    const y = Number(floor.elevation) || 0;
    const rooms = (plan.rooms || []).filter((room) => room.floorId === floor.id);
    for (const room of rooms.length ? rooms : boundaryAreas(plan, floor.id)) {
      const pts = pointsOf(room).map((p) => ({ x: Number(p.x), z: Number(p.z) }));
      if (pts.length < 3) continue;
      const meta = { kind: "room", name: room.name || room.id, roomId: room.id, material: room.material || null };
      group.add(slab(room, pts, y, meta));
      summary.slabs++;
    }
    const walls = floorWallSolids(architecture, floor.id, { merged: buildWalls(architecture, floor.id), y0: y });
    for (const solid of walls) {
      if (!solid.positions.length) continue;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(solid.positions, 3));
      geometry.computeVertexNormals();
      const color = materialColors[solid.material] || COLORS.wall;
      const mesh = new THREE.Mesh(geometry, material(color, { flatShading: true }));
      mesh.userData = { layer: "walls", kind: "wall", material: solid.material };
      group.add(mesh);
      summary.walls += solid.ranges.length;
    }
    const furniture = new Map();
    for (const f of (plan.furniture || []).filter((item) => item.floorId === floor.id)) {
      const [x, z, width, depth, height] = [f.x, f.z, f.width, f.depth, f.height || 0.8].map(Number);
      if (![x, z, width, depth, height].every(Number.isFinite) || Math.min(width, depth, height) <= 0) continue;
      const color = materialColors[f.material] || COLORS.furniture;
      const geometry = new THREE.BoxGeometry(width, height, depth).translate(x + width / 2, y + height / 2, z + depth / 2);
      if (!furniture.has(color)) furniture.set(color, []);
      furniture.get(color).push(geometry);
    }
    for (const [color, boxes] of furniture) {
      const mesh = new THREE.Mesh(mergeGeometries(boxes), material(color));
      boxes.forEach((box) => box.dispose());
      mesh.name = `${floor.name || floor.id} furniture`;
      mesh.userData = { layer: "furniture", kind: "furniture", floorId: floor.id };
      group.add(mesh);
    }
    const kinds = [...(wifiOn ? ["wifi"] : []), ...(cellularOn ? ["cellular", "das"] : [])];
    for (const s of (plan.sources || []).filter((x) => x.floorId === floor.id && kinds.includes(x.kind))) {
      const h = Number(s.heightM) || (s.kind === "das" ? 1.5 : 2.8);
      const antenna = s.kind === "cellular" ? catalogue.antennas?.[s.antennaModelId] : null;
      const deviceType = s.kind === "cellular" ? (antenna?.type === "panel" ? "panel-antenna" : "antenna") : s.kind === "wifi" ? "access-point" : s.dasType || "other-passive";
      const mesh = new THREE.Mesh(rfGeometry(s, catalogue), s.kind === "wifi" ? wifiApMaterials(COLORS.wifi) : material(s.kind === "cellular" ? DEVICE_COLORS[antenna?.type === "panel" ? "panel" : "omni"] : DEVICE_COLORS[s.dasType] || COLORS.das, { emissive: "#000000" }));
      // a Wi-Fi AP hangs just under its mounting height (the disc's top at the ceiling)
      mesh.position.set(Number(s.x), y + h - (s.kind === "wifi" ? 0.04 : 0), Number(s.z));
      if (antenna?.type === "panel") mesh.rotation.y = Number(s.rotation) || 0;
      mesh.name = s.name || s.id;
      const model = antenna?.name || (s.kind === "cellular" ? s.antennaModelId : s.model || s.partId || null);
      const cataloguePart = s.kind === "cellular" ? antenna : s.dasType === "splitter" ? catalogue.splitters?.[s.partId]
        : s.dasType === "coupler" ? catalogue.couplers?.[s.partId] : s.dasType === "combiner" ? catalogue.inline?.[s.partId]
          : s.dasType === "riser" ? catalogue.risers?.[s.partId] : null;
      const portConnections = (plan.cellular?.cables || []).filter((c) => c.from === s.id || c.to === s.id).map((c) => {
        const direction = c.from === s.id ? "OUT" : "IN";
        const equipmentId = c.from === s.id ? c.to : c.from;
        return { direction, port: c.port || null, equipmentId,
          equipmentName: plan.sources.find((item) => item.id === equipmentId)?.name || equipmentId };
      });
      const splitter = s.dasType === "splitter" ? catalogue.splitters?.[s.partId] : null;
      const coupler = s.dasType === "coupler" ? catalogue.couplers?.[s.partId] : null;
      const combiner = s.dasType === "combiner" ? catalogue.inline?.[s.partId] : null;
      const displayName = s.kind === "cellular" ? antenna?.name
        : s.dasType === "splitter" && splitter?.ways ? `${splitter.ways}-way splitter`
          : s.dasType === "coupler" && Number.isFinite(coupler?.couplingDb) ? `${coupler.couplingDb} dB directional coupler`
            : s.dasType === "combiner" && combiner ? `Combiner ${combiner.inputs}×${combiner.outputs}`
              : s.dasType === "source" ? "BTS source" : s.dasType || null;
      mesh.userData = {
        layer: "equipment",
        deviceType,
        kind: "equipment",
        id: s.id,
        name: s.name || s.id,
        type: s.kind === "das" ? `DAS ${s.dasType || "part"}` : s.kind === "wifi" ? "Wi-Fi access point" : antenna?.name || "Omni antenna",
        floor: floor.name || floor.id,
        floorId: floor.id,
        heightAboveFloorM: h,
        ...(s.kind!=="wifi"?{editorSymbol:{item:{kind:s.kind,dasType:s.dasType,mount:s.mount,azimuthDeg:s.azimuthDeg},
          part:{ways:splitter?.ways,inputs:combiner?.inputs,outputs:combiner?.outputs,couplingDb:coupler?.couplingDb}}}:{}),
        ...(s.kind==="das"&&s.dasType==="riser"?{shaft:s.shaftName||"Unassigned floor entry",shaftId:s.shaftId||null}:{}),
        model: engineering ? model || null : null,
        displayName: displayName || null,
        outputCount: s.dasType === "splitter" ? splitter?.ways ?? null : s.dasType === "combiner" ? combiner?.outputs ?? null : null,
        couplingDb: s.dasType === "coupler" ? coupler?.couplingDb ?? null : null,
        configuration: s.dasType === "combiner" && combiner ? `${combiner.inputs} inputs / ${combiner.outputs} outputs` : null,
        manufacturer: engineering ? cataloguePart?.manufacturer || cataloguePart?.vendor || null : null,
        ports: engineering ? portConnections.map((connection) => `${connection.direction} ${connection.port || "-"}: ${connection.equipmentName}`).join("; ") : null,
        portConnections: engineering ? portConnections : null,
        connectedEquipment: engineering ? (connectedEquipment.get(s.id) || []).map((id) => plan.sources.find((item) => item.id === id)?.name || id).join(", ") : null,
        feedColor: feeds.nodeFeeds.get(s.id)?.size === 1 ? feedPalette[feeds.feeds.findIndex((f) => f.id === [...feeds.nodeFeeds.get(s.id)][0]) % feedPalette.length] : null,
        ...(s.kind === "wifi" ? { wifi: true, variant: "current", band: s.band ?? null, channel: s.channel ?? null, txPowerDbm: s.txPowerDbm ?? null } : {}),
        ...(s.kind === "cellular" && engineering ? {
          enteredPortPowerDbm: !connected.has(s.id) && Number.isFinite(s.inputPowerDbm) ? s.inputPowerDbm : null,
          sector: s.sectorId ?? null, antennaPowers: antennaPowers.get(s.id) || [],
        } : {}),
      };
      group.add(mesh);
      summary.equipment++;
    }
    // the optimiser's design of each band: its APs (kept and new), shown with that band's optimised heatmap
    for (const design of wifiDesigns) {
      for (const s of (design.sources || []).filter((x) => x.kind === "wifi" && x.floorId === floor.id)) {
        const h = Number(s.heightM) || 2.8;
        const added = s.origin === "optimized";
        const mesh = new THREE.Mesh(WIFI_AP_GEOMETRY(), wifiApMaterials(added ? COLORS.wifiOptimised : COLORS.wifi));
        mesh.position.set(Number(s.x), y + h - 0.04, Number(s.z));
        mesh.name = s.name || s.id;
        mesh.userData = {
          layer: "equipment", deviceType: "access-point", kind: "equipment", id: `${s.id}@${design.band}`,
          name: s.name || s.id, type: added ? "Wi-Fi access point (added by the optimiser)" : "Wi-Fi access point",
          floor: floor.name || floor.id, floorId: floor.id, heightAboveFloorM: h,
          wifi: true, added, variant: "optimised", band: String(design.band), channel: s.channel ?? null, txPowerDbm: s.txPowerDbm ?? null,
        };
        group.add(mesh);
      }
    }
    // Wi-Fi cabling (racks, trays): not part of a cellular model
    for (const rack of (wifiOn ? plan.cabling?.racks || [] : []).filter((item) => item.floorId === floor.id)) {
      if (![rack.x, rack.z].every(Number.isFinite)) continue;
      const height = rack.heightM > 0 ? rack.heightM : 1.5;
      // at least 0.8 m across, so the rack symbol reads from a whole-floor view
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.8, rack.widthM || 0.6), height, Math.max(0.8, rack.depthM || 0.6)), rackMaterials());
      mesh.position.set(rack.x, y + height / 2, rack.z);
      mesh.name = rack.name || rack.id;
      const served = wifiRoutes.filter((run) => run.rackId === rack.id).map((run) => run.apName);
      mesh.userData = { kind: "equipment", layer: "equipment", deviceType: "rack", type: "Equipment rack", name: mesh.name, floor: floor.name || floor.id,
        floorId: floor.id, positionM: `x ${Number(rack.x).toFixed(2)}, z ${Number(rack.z).toFixed(2)}`, room: rack.roomName || null,
        accessPointsServed: served.length ? served.join(", ") : null, cablesM: served.length
          ? Math.round(wifiRoutes.filter((run) => run.rackId === rack.id).reduce((sum, run) => sum + (run.permanentLinkM || 0), 0) * 10) / 10 : null };
      group.add(mesh);
      summary.equipment++;
    }
    for (const tray of wifiOn ? floorTrays(plan.cabling?.pathway, floor.id) : []) {
      if (!tray.points.every((p) => [p.x, p.z].every(Number.isFinite))) continue;
      const height = tray.heightM ?? plan.cabling.pathway.trayHeightsM?.[floor.id];
      const level = Number.isFinite(height) ? height : 2.7;
      const geometry = new THREE.BufferGeometry().setFromPoints(tray.points.map((p) => new THREE.Vector3(p.x, y + level, p.z)));
      const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: "#804718" }));
      line.name = tray.name || tray.id;
      line.userData = { kind: "tray", layer: "cables", deviceType: "cable-tray", type: "Cable tray", floor: floor.name || floor.id, name: line.name,
        heightAboveFloorM: level, heightBasis: Number.isFinite(height) ? "Recorded" : "Estimated" };
      group.add(line);
    }
    for (const h of heatmaps.filter((x) => x.floorId === floor.id)) {
      group.add(heatmapPlane({ ...h, floorName: floor.name }, y));
      summary.heatmaps++;
    }
    root.add(group);
    summary.floors++;
  }
  for (const run of wifiOn ? wifiRoutes || [] : []) {
    const points = expandRouteFloors(run.route3d?.points || [], floors);
    if (points.length < 2 || !included.has(run.floorId)) continue;
    const geometry = new THREE.BufferGeometry().setFromPoints(points.map((p) => new THREE.Vector3(p.x, p.y, p.z)));
    const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: run.check === "ok" ? "#1f8a4c" : "#b45309" }));
    const rack = plan.cabling?.racks?.find((r) => r.id === run.rackId);
    line.name = run.apName + " to " + (rack?.name || run.rackId);
    line.userData = {
      layer: "cables", kind: "cable", deviceType: "ethernet-cable", id: run.apId, variant: "current",
      name: line.name, reportCableId: run.apName, wifiCable: true,
      from: run.apName, to: rack?.name || run.rackId,
      cable: run.cableName, routeLengthM: run.permanentLinkM,
      horizontalM: run.horizontalM ?? null, verticalM: run.verticalM ?? null, slackM: run.slackM ?? null,
      check: run.check ?? null, lengthBasis: run.lengthBasis ?? null,
      heights: run.lengthBasis, estimated: run.route3d.estimated,
      routePoints: points, servedFloorIds: [...new Set(points.map((p) => p.floorId))],
    };
    verticalRoutes.push({ network: "wifi", shaftId:run.riserId, points:run.route3d.points, name: line.name, estimated: run.route3d.estimated });
    const group = root.children.find((g) => g.userData.floorId === run.floorId) || root;
    group.add(line);
    summary.cables++;
  }
  // cables: between floors, so kept on the floor of their source part
  for (const cable of cellularOn ? plan.cellular?.cables || [] : []) {
    const from = plan.sources.find((s) => s.id === cable.from), to = plan.sources.find((s) => s.id === cable.to);
    if (!included.has(from?.floorId) || !included.has(to?.floorId)) continue;
    const route = cableRoute3D(plan, cable);
    if (route.points.length < 2) continue;
    const rawRoutePoints=route.points;
    route.points = expandRouteFloors(route.points, floors);
    const feedIds = feeds.cableFeeds.get(cable.id) || new Set();
    const feedIndex = feeds.feeds.findIndex((feed) => feedIds.size === 1 && feed.id === [...feedIds][0]);
    const isJumper = Boolean(catalogue.cables?.[cable.cableId]?.fixedLengthM);
    const displayRadiusM = isJumper ? 0.026 : 0.042;
    const line = new THREE.Mesh(shaftTubeGeometry(route.points, displayRadiusM), new THREE.MeshBasicMaterial({ color: route.estimated ? COLORS.estimated : feedIndex >= 0 ? feedPalette[feedIndex % feedPalette.length] : COLORS.cable }));
    let length = 0;
    for (let i = 1; i < route.points.length; i++) {
      const a = route.points[i - 1],
        b = route.points[i];
      length += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    }
    line.name = `${from?.name || cable.from} to ${to?.name || cable.to}`;
    line.userData = {
      layer: "cables",
      deviceType: isJumper ? "jumper" : from?.floorId !== to?.floorId ? "riser-cable" : "feeder-cable",
      kind: "cable",
      id: cable.id,
      reportCableId: cableReportRefs.get(cable.id),
      ...(cable.continuousFeederId && { continuousFeederId: cable.continuousFeederId, feederSegment: cable.feederSegment }),
      ...(from?.shaftId && { fromShaftId: from.shaftId }),
      ...(to?.shaftId && { toShaftId: to.shaftId }),
      name: line.name,
      cable: engineering ? catalogue.cables?.[cable.cableId]?.name || cable.cableId || null : null,
      routeLengthM: Math.round(length * 100) / 100,
      ...(engineering ? { linkBudgetLengthM: cableLengthM(plan, cable) } : {}),
      heights: route.estimated ? "estimated" : "as designed",
      from: from?.name || cable.from,
      to: to?.name || cable.to,
      estimated: route.estimated,
      routeWarnings: route.issues,
      routePoints: route.points, displayRadiusM, servedFloorIds: [...new Set(route.points.map((p) => p.floorId))],
    };
    verticalRoutes.push({ network: "cellular", fromId:cable.from,toId:cable.to, points:rawRoutePoints, name: line.name, estimated: route.estimated,issues:route.issues });
    const group = root.children.find((g) => g.userData.floorId === from?.floorId) || root;
    group.add(line);
    summary.cables++;
  }
  const shaftResult=physicalShaftPaths(plan,verticalRoutes,floors);
  root.userData.shaftSummary={unassignedEntries:cellularOn?shaftResult.unassigned:0,
    inferredGroups:cellularOn?shaftResult.paths.filter(p=>p.network==="cellular"&&p.inferred).length:0,
    ambiguousRoutes:verticalRoutes.filter(r=>r.issues?.some(i=>i.includes("changes floor"))).length};
  // Identity comes from project risers, never the number of vertical segments.
  // Once a project has declared shaft identities, inferred groupings remain
  // diagnostics only. Legacy projects with no identities still get their
  // suggestions rendered so they can be reviewed and assigned.
  const hasDeclaredCellularShaft = shaftResult.paths.some((p) => p.network === "cellular" && !p.inferred);
  for (const path of shaftResult.paths.filter(p =>
    (p.network === "wifi" ? wifiOn : cellularOn) &&
    (p.network !== "cellular" || !hasDeclaredCellularShaft || !p.inferred))) {
    if (!path.floors.length) continue;
    const wifi = path.network === "wifi", kind = wifi ? "wifi-riser-path" : "rf-shaft-path";
    const name = `${path.name}${path.inferred ? " (inferred)" : ""}`;
    const bottom = path.floors[0];
    const routePoints = path.routePoints;
    const mesh = new THREE.Mesh(shaftTubeGeometry(routePoints),
      material(wifi ? "#0e7490" : "#b45309", { transparent:true,opacity:.35,depthWrite:false }));
    mesh.name = name;
    mesh.userData = { layer:"pathways",kind:"pathway",deviceType:kind,name,network:path.network,
      routeKind:"shaft",routePoints,servedFloorIds:[...new Set(routePoints.map((p)=>p.floorId))],
      shaftId:path.id,assignmentBasis:path.inferred?"Inferred grouping — confirm in the project":"Project shaft identity",
      centrelineBasis:path.centrelineBasis,
      ...(wifi?{variant:"current"}:{}),
      floors:path.floors.map((f)=>f.name||f.id).join(" → "),
      positionM:`x ${path.x.toFixed(2)}, z ${path.z.toFixed(2)}`, estimated:Boolean(path.estimated),
      routeStatus:path.inferred ? "Unconfirmed shaft group; not a surveyed physical shaft" : path.estimated ? "Estimated route — confirm shaft and heights" : "As-designed cable route",
      symbolNote:"Schematic shaft-location marker; not measured shaft dimensions", cableCount:path.cables.length };
    const floorGroup = root.children.find((g)=>g.userData.floorId===bottom.id);
    floorGroup.add(mesh);
    for (const floor of path.floors) {
      const marker = new THREE.Mesh(new THREE.CylinderGeometry(.4,.4,.07,24),material(wifi ? "#0e7490" : "#b45309"));
      const entry=path.entries.find(e=>e.floorId===floor.id)||routePoints.find(p=>p.floorId===floor.id);
      marker.position.set(entry.x,floor.elevation+.08,entry.z);
      marker.name = `${name} · ${floor.name||floor.id}`;
      marker.userData = { layer:"pathways",kind:"pathway",deviceType:wifi ? "wifi-floor-entry" : "rf-floor-entry",
        name:marker.name,floorId:floor.id,network:path.network,shaft:name,
        shaftId:path.id,assignmentBasis:mesh.userData.assignmentBasis,
        ...(wifi?{variant:"current"}:{}),
        positionM:`x ${entry.x.toFixed(2)}, z ${entry.z.toFixed(2)}`,estimated:Boolean(path.estimated),
        symbolNote:"Shaft location on this floor; opening dimensions not surveyed" };
      root.children.find((g)=>g.userData.floorId===floor.id).add(marker);
      if(Math.hypot(entry.x-path.x,entry.z-path.z)>.001){
        const y=floor.elevation+.08;
        const guide=new THREE.Line(new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(path.x,y,path.z),new THREE.Vector3(entry.x,y,path.z),new THREE.Vector3(entry.x,y,entry.z)
        ]),new THREE.LineBasicMaterial({color:wifi?"#0e7490":"#b45309",transparent:true,opacity:.45}));
        guide.name=`${name} · ${floor.name||floor.id} entry location guide`;
        guide.userData={layer:"pathways",kind:"pathway",pathDeviceType:kind,floorId:floor.id,offsetGuide:true,
          ...(wifi?{variant:"current"}:{}),name:guide.name,symbolNote:"Schematic guide to the floor entry; not a cable route or surveyed shaft bend"};
        root.children.find(g=>g.userData.floorId===floor.id).add(guide);
      }
    }
  }
  return { group: root, summary };
}

/** Building_Model.glb bytes (browser: needs a canvas for heatmap textures). */
export async function customerModelGlb(plan, options = {}) {
  const { GLTFExporter } = await import("three/addons/exporters/GLTFExporter.js");
  const { group, summary } = buildCustomerModel(plan, options);
  const glb = await new GLTFExporter().parseAsync(group, { binary: true, onlyVisible: false });
  return { bytes: new Uint8Array(glb), summary };
}
