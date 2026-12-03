// Customer architectural model for Building_Model.glb and the standalone
// viewer. Separate from the RF solver scene (sceneExport.js): this one is for
// people. Y-up, metres, building coordinates (x east, z south, y = height),
// one group per floor, layers in userData.layer, metadata in userData (glTF
// extras). Heatmaps come only from saved prediction maps passed in; nothing is
// interpolated or invented. Prices, licences and credentials are never part
// of the model.
import * as THREE from "three";
import { pointsOf } from "../../utils/geometry.js";
import { cableLengthM, cableRoute3D, dasCatalogue } from "../cellular/das.js";
import { floorTrays } from "../core/pathway.js";
import { schematicFeeds } from "../cellular/schematicWires.js";

const COLORS = { slab: "#d9dfdc", wall: "#b9c4c0", glass: "#9fd3e6", wifi: "#7c3aed", cellular: "#0891b2", das: "#ea580c", cable: "#334155", estimated: "#94a3b8" };
const WALL_T = 0.12;
const DEVICE_COLORS = { source: "#a0492d", splitter: "#137363", coupler: "#225192", combiner: "#643b96", riser: "#3c5559", omni: "#263a68", panel: "#1d4ed8" };

const material = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, ...extra });

function wallBox(a, b, y0, height, thickness, color, userData) {
  const dx = b.x - a.x,
    dz = b.z - a.z;
  const len = Math.hypot(dx, dz);
  if (!(len > 1e-3)) return null;
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(len, height, thickness), material(color));
  mesh.position.set((a.x + b.x) / 2, y0 + height / 2, (a.z + b.z) / 2);
  mesh.rotation.y = -Math.atan2(dz, dx);
  mesh.userData = { layer: "walls", ...userData };
  return mesh;
}

function slab(points, y, userData) {
  const shape = new THREE.Shape(points.map((p) => new THREE.Vector2(p.x, -p.z)));
  const geometry = new THREE.ShapeGeometry(shape);
  geometry.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geometry, material(COLORS.slab, { side: THREE.DoubleSide }));
  mesh.position.y = y;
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
    note: heatmap.note || "Saved prediction result; colours per cell, not interpolated.",
    jobId: heatmap.jobId || null,
    modelVersion: heatmap.modelVersion || null,
  };
  return mesh;
}

function rfGeometry(node, catalogue) {
  if (node.kind === "cellular") {
    const model = catalogue.antennas?.[node.antennaModelId];
    return model?.type === "panel" ? new THREE.BoxGeometry(0.16, 0.46, 0.12) : new THREE.CylinderGeometry(0.06, 0.06, 0.38, 8);
  }
  switch (node.dasType) {
    case "source": return new THREE.BoxGeometry(0.52, 0.5, 0.38);
    case "splitter": return new THREE.BoxGeometry(0.26, 0.12, 0.26);
    case "coupler": return new THREE.CylinderGeometry(0.075, 0.075, 0.32, 8);
    case "combiner": return new THREE.BoxGeometry(0.3, 0.16, 0.2);
    case "riser": return new THREE.CylinderGeometry(0.065, 0.065, 0.7, 8);
    default: return new THREE.BoxGeometry(0.22, 0.16, 0.18);
  }
}

/**
 * The customer model as a Three.js group. options: { name, snapshotKey,
 * heatmaps: [{ key, label, floorId, xCentersM, zCentersM, cellSizeM, values (rows z),
 * colorOf(v) -> [r,g,b], legend, legendStats?, mask?, jobId?, modelVersion? }] }.
 * Returns { group, summary }.
 */
export function buildCustomerModel(plan, { name = "Building", snapshotKey = null, heatmaps = [], floorIds = null, antennaPowers = new Map(), engineering = true } = {}) {
  const root = new THREE.Group();
  root.name = name;
  root.userData = {
    kind: "building",
    name,
    units: "metres",
    axes: "x east, y up, z south (building coordinates)",
    snapshotKey,
    note: "Customer model for viewing. It is not the RF solver scene; heatmaps are saved prediction results.",
  };
  const summary = { floors: 0, walls: 0, slabs: 0, equipment: 0, cables: 0, heatmaps: 0 };
  const catalogue = plan.cellular ? dasCatalogue(plan) : { antennas: {}, cables: {} };
  const floors = (plan.floors || []).filter((floor) => !floorIds || floorIds.includes(floor.id))
    .sort((a, b) => (Number(a.elevation) || 0) - (Number(b.elevation) || 0));
  const included = new Set(floors.map((floor) => floor.id));
  const connected = new Set((plan.cellular?.cables || []).map((cable) => cable.to));
  const feeds = schematicFeeds((plan.sources || []).filter((node) => node.kind === "das" || node.kind === "cellular"), plan.cellular?.cables || []);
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
    for (const room of (plan.rooms || []).filter((r) => r.floorId === floor.id)) {
      const pts = pointsOf(room).map((p) => ({ x: Number(p.x), z: Number(p.z) }));
      if (pts.length < 3) continue;
      const meta = { kind: "room", name: room.name || room.id, roomId: room.id, material: room.material || null };
      group.add(slab(pts, y, meta));
      summary.slabs++;
      if (room.outdoorSlab) continue;
      const height = Number(room.height) || 3;
      pts.forEach((a, i) => {
        const w = wallBox(a, pts[(i + 1) % pts.length], y, height, WALL_T, COLORS.wall, { kind: "wall", room: room.name || room.id, material: room.material || null });
        if (w) {
          group.add(w);
          summary.walls++;
        }
      });
    }
    for (const wall of (plan.interiorWalls || []).filter((w) => w.floorId === floor.id)) {
      const w = wallBox({ x: +wall.x1, z: +wall.z1 }, { x: +wall.x2, z: +wall.z2 }, y, Number(wall.height) || 3, Number(wall.thickness) || WALL_T,
        wall.material === "glass" ? COLORS.glass : COLORS.wall, { kind: "wall", material: wall.material || null });
      if (w) {
        group.add(w);
        summary.walls++;
      }
    }
    for (const s of (plan.sources || []).filter((x) => x.floorId === floor.id && ["wifi", "cellular", "das"].includes(x.kind))) {
      const h = Number(s.heightM) || (s.kind === "das" ? 1.5 : 2.8);
      const antenna = s.kind === "cellular" ? catalogue.antennas?.[s.antennaModelId] : null;
      const deviceType = s.kind === "cellular" ? (antenna?.type === "panel" ? "panel-antenna" : "antenna") : s.kind === "wifi" ? "active-equipment" : s.dasType || "other-passive";
      const mesh = new THREE.Mesh(rfGeometry(s, catalogue), material(s.kind === "cellular" ? DEVICE_COLORS[antenna?.type === "panel" ? "panel" : "omni"] : DEVICE_COLORS[s.dasType] || COLORS.das, { emissive: "#000000" }));
      mesh.position.set(Number(s.x), y + h, Number(s.z));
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
        ...(s.kind === "wifi" ? { band: s.band ?? null, channel: s.channel ?? null, txPowerDbm: s.txPowerDbm ?? null } : {}),
        ...(s.kind === "cellular" && engineering ? {
          enteredPortPowerDbm: !connected.has(s.id) && Number.isFinite(s.inputPowerDbm) ? s.inputPowerDbm : null,
          sector: s.sectorId ?? null, antennaPowers: antennaPowers.get(s.id) || [],
        } : {}),
      };
      group.add(mesh);
      summary.equipment++;
    }
    for (const rack of (plan.cabling?.racks || []).filter((item) => item.floorId === floor.id)) {
      if (![rack.x, rack.z].every(Number.isFinite)) continue;
      const height = rack.heightM > 0 ? rack.heightM : 1.5;
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(rack.widthM || 0.6, height, rack.depthM || 0.6), material(COLORS.das));
      mesh.position.set(rack.x, y + height / 2, rack.z);
      mesh.name = rack.name || rack.id;
      mesh.userData = { kind: "equipment", layer: "equipment", deviceType: "other-passive", type: "Equipment rack", name: mesh.name, floor: floor.name || floor.id };
      group.add(mesh);
      summary.equipment++;
    }
    for (const tray of floorTrays(plan.cabling?.pathway, floor.id)) {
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
  // cables: between floors, so kept on the floor of their source part
  for (const cable of plan.cellular?.cables || []) {
    const from = plan.sources.find((s) => s.id === cable.from), to = plan.sources.find((s) => s.id === cable.to);
    if (!included.has(from?.floorId) || !included.has(to?.floorId)) continue;
    const route = cableRoute3D(plan, cable);
    if (route.points.length < 2) continue;
    const geometry = new THREE.BufferGeometry().setFromPoints(route.points.map((p) => new THREE.Vector3(p.x, p.y, p.z)));
    const feedIds = feeds.cableFeeds.get(cable.id) || new Set();
    const feedIndex = feeds.feeds.findIndex((feed) => feedIds.size === 1 && feed.id === [...feedIds][0]);
    const isJumper = Boolean(catalogue.cables?.[cable.cableId]?.fixedLengthM);
    const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: route.estimated ? COLORS.estimated : feedIndex >= 0 ? feedPalette[feedIndex % feedPalette.length] : COLORS.cable }));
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
      name: line.name,
      cable: engineering ? catalogue.cables?.[cable.cableId]?.name || cable.cableId || null : null,
      routeLengthM: Math.round(length * 100) / 100,
      ...(engineering ? { linkBudgetLengthM: cableLengthM(plan, cable) } : {}),
      heights: route.estimated ? "estimated" : "as designed",
      from: from?.name || cable.from,
      to: to?.name || cable.to,
      estimated: route.estimated,
    };
    const group = root.children.find((g) => g.userData.floorId === from?.floorId) || root;
    group.add(line);
    summary.cables++;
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
