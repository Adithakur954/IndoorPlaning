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

const COLORS = { slab: "#d9dfdc", wall: "#b9c4c0", glass: "#9fd3e6", wifi: "#7c3aed", cellular: "#0891b2", das: "#ea580c", cable: "#334155", estimated: "#94a3b8" };
const WALL_T = 0.12;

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
    note: heatmap.note || "Saved prediction result; colours per cell, not interpolated.",
    jobId: heatmap.jobId || null,
    modelVersion: heatmap.modelVersion || null,
  };
  return mesh;
}

/**
 * The customer model as a Three.js group. options: { name, snapshotKey,
 * heatmaps: [{ key, label, floorId, xCentersM, zCentersM, cellSizeM, values (rows z),
 * colorOf(v) -> [r,g,b], legend, mask?, jobId?, modelVersion? }] }.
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
      const geometry = s.kind === "das" ? new THREE.BoxGeometry(0.5, 0.3, 0.35) : new THREE.SphereGeometry(0.28, 16, 10);
      const mesh = new THREE.Mesh(geometry, material(COLORS[s.kind], { emissive: "#000000" }));
      mesh.position.set(Number(s.x), y + h, Number(s.z));
      mesh.name = s.name || s.id;
      const model = s.kind === "cellular" ? catalogue.antennas?.[s.antennaModelId]?.name || s.antennaModelId : s.model || s.partId || null;
      mesh.userData = {
        layer: "equipment",
        kind: "equipment",
        id: s.id,
        name: s.name || s.id,
        type: s.kind === "das" ? `DAS ${s.dasType || "part"}` : s.kind === "wifi" ? "Wi-Fi access point" : "Cellular antenna",
        floor: floor.name || floor.id,
        heightAboveFloorM: h,
        model: engineering ? model || null : null,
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
      mesh.userData = { kind: "equipment", layer: "equipment", type: "Equipment rack", name: mesh.name, floor: floor.name || floor.id };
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
      line.userData = { kind: "tray", layer: "cables", type: "Cable tray", floor: floor.name || floor.id, name: line.name,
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
    const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: route.estimated ? COLORS.estimated : COLORS.cable }));
    let length = 0;
    for (let i = 1; i < route.points.length; i++) {
      const a = route.points[i - 1],
        b = route.points[i];
      length += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    }
    line.name = `${from?.name || cable.from} to ${to?.name || cable.to}`;
    line.userData = {
      layer: "cables",
      kind: "cable",
      id: cable.id,
      name: line.name,
      cable: engineering ? catalogue.cables?.[cable.cableId]?.name || cable.cableId || null : null,
      routeLengthM: Math.round(length * 100) / 100,
      ...(engineering ? { linkBudgetLengthM: cableLengthM(plan, cable) } : {}),
      heights: route.estimated ? "estimated" : "as designed",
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
