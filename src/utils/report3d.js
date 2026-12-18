// A 3D picture of one floor for the Word reports: floor slabs, walls (with their door and window gaps, in the
// colour of their material), the access points with their names and, when given, the prediction heatmap on
// the floor. It is drawn off-screen at a fixed size with its own camera framed on the building, so it never
// depends on what the 3D view on screen shows (or whether it is open), and never comes out cut off or blank.
// Browser only (WebGL). Returns { bytes, width, height } like renderFloorImage, or null without WebGL.
import * as THREE from "three";
import { bbox, boundaryAreas, pointsOf } from "./geometry.js";
import { buildWalls } from "./wallGraph.js";
import { floorWallSolids } from "./wallSolids.js";
import { heatmapCanvas } from "./heatmapImage.js";
import { materialColors, materialLabels } from "../config/materialColors.js";
import { cableRoute3D } from "../infra/cellular/das.js";
import { openEndedBands } from "./logOverlay.js";

// legend text of one colour band (the same wording as the 2D report maps)
const fmt = (v) => (Number.isFinite(v) ? String(Math.round(v)) : "");
const bandLabel = (r) =>
  !Number.isFinite(r.min) ? `< ${fmt(r.max)}` : !Number.isFinite(r.max) ? `≥ ${fmt(r.min)}` : `${fmt(r.min)} to ${fmt(r.max)}`;

const W = 1800;
const VIEW_H = 1050;
const TITLE_H = 44;
const LEGEND_H = 80;

const slab = (shape, y, color) => {
  const pts = pointsOf(shape);
  if (pts.length < 3) return null;
  // the shape is drawn in (x, -z) and laid flat: after rotateX(-90°) it lies at (x, y, z)
  const s = new THREE.Shape(pts.map((p) => new THREE.Vector2(p.x, -p.z)));
  // a shaft or courtyard of a room found from walls stays open
  for (const ring of shape.holes || [])
    if (ring.length >= 3) s.holes.push(new THREE.Path(ring.map((p) => new THREE.Vector2(p.x, -p.z))));
  const g = new THREE.ShapeGeometry(s);
  g.rotateX(-Math.PI / 2);
  const m = new THREE.Mesh(
    g,
    new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1 }),
  );
  m.position.y = y;
  return m;
};

const label = (text, size) => {
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d");
  ctx.font = "700 44px sans-serif";
  c.width = Math.ceil(ctx.measureText(text).width) + 28;
  c.height = 64;
  ctx.font = "700 44px sans-serif";
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = "#111827";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 14, c.height / 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
  sprite.scale.set((size * c.width) / c.height, size, 1);
  sprite.renderOrder = 10;
  return sprite;
};

export async function render3dImage(options) {
  // If WebGL is unavailable in a desktop WebView, draw the same saved project
  // geometry as a clearly identified isometric vector fallback.
  if (typeof document === "undefined") return null;
  try {
    return await draw3d(options);
  } catch (error) {
    console.warn("report-3d-renderer-failed", { floorId: options.floorId, message: error?.message || String(error) });
    try {
      return drawIsometricFallback(options, error?.message || "WebGL rendering unavailable");
    } catch (fallbackError) {
      console.warn("report-3d-fallback-failed", { floorId: options.floorId, message: fallbackError?.message || String(fallbackError) });
      return null;
    }
  }
}

async function drawIsometricFallback({ plan, floorId, aps = [], title = "" }, reason) {
  const rooms = (plan.rooms || []).filter((r) => r.floorId === floorId);
  const areas = [...rooms, ...boundaryAreas(plan, floorId)];
  if (!areas.length) return null;
  const W = 1800, H = 1050, canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");
  const project = (p) => ({ x: (p.x - p.z) * 0.72, y: (p.x + p.z) * 0.34 - (p.y || 0) * 0.9 });
  const raw = areas.flatMap((area) => pointsOf(area).map(project));
  for (const wall of plan.interiorWalls || []) if (wall.floorId === floorId) {
    raw.push(project({ x: +wall.x1, z: +wall.z1 }), project({ x: +wall.x2, z: +wall.z2 }));
  }
  for (const item of aps) raw.push(project({ x: item.x, z: item.z, y: item.heightM || 1.5 }));
  if (!raw.length) return null;
  const minX = Math.min(...raw.map((p) => p.x)), maxX = Math.max(...raw.map((p) => p.x));
  const minY = Math.min(...raw.map((p) => p.y)), maxY = Math.max(...raw.map((p) => p.y));
  const s = Math.min((W - 180) / Math.max(1, maxX - minX), (H - 210) / Math.max(1, maxY - minY));
  const at = (p) => ({ x: 90 + (p.x - minX) * s, y: 84 + (p.y - minY) * s });
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#193c39"; ctx.font = "700 24px sans-serif"; ctx.fillText(title, 24, 36);
  ctx.fillStyle = "#7c3aed"; ctx.font = "600 15px sans-serif";
  ctx.fillText(`ISOMETRIC FALLBACK FROM PROJECT GEOMETRY | ${reason}`, 24, 62);
  for (const area of areas) {
    const pts = pointsOf(area).map((p) => at(project(p)));
    if (pts.length < 3) continue;
    ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y); pts.slice(1).forEach((p) => ctx.lineTo(p.x, p.y)); ctx.closePath();
    ctx.fillStyle = "#e8eeec"; ctx.fill(); ctx.strokeStyle = "#647874"; ctx.lineWidth = 2; ctx.stroke();
  }
  for (const wall of (plan.interiorWalls || []).filter((w) => w.floorId === floorId)) {
    const a = at(project({ x: +wall.x1, z: +wall.z1 })), b = at(project({ x: +wall.x2, z: +wall.z2 }));
    ctx.strokeStyle = wall.material === "glass" ? "#77a9b8" : "#415753"; ctx.lineWidth = Math.max(2, (+wall.thickness || 0.12) * s * 0.5);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  }
  const cables = plan.cellular?.cables || [];
  const byId = new Map((plan.sources || []).map((item) => [item.id, item]));
  for (const cable of cables) {
    const route = cableRoute3D(plan, cable), pts = route.points.filter((p) => p.floorId === floorId).map((p) => at(project(p)));
    if (pts.length < 2) continue;
    ctx.strokeStyle = route.estimated ? "#94a3b8" : "#0e7490"; ctx.lineWidth = 3; ctx.setLineDash(route.estimated ? [8, 6] : []);
    ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y); pts.slice(1).forEach((p) => ctx.lineTo(p.x, p.y)); ctx.stroke(); ctx.setLineDash([]);
  }
  for (const ap of aps) {
    const p = at(project({ x: ap.x, z: ap.z, y: ap.heightM || 1.5 }));
    ctx.fillStyle = ap.color || (ap.kind === "das" ? "#ea580c" : "#0891b2"); ctx.beginPath(); ctx.arc(p.x, p.y, 7, 0, Math.PI * 2); ctx.fill();
    if (ap.name) { ctx.font = "11px sans-serif"; ctx.fillStyle = "#173c39"; ctx.fillText(ap.name, p.x + 8, p.y - 5); }
  }
  ctx.fillStyle = "#35504a"; ctx.font = "14px sans-serif";
  ctx.fillText(`Saved rooms: ${rooms.length} | RF devices: ${aps.length} | RF routes: ${cables.filter((c) => byId.has(c.from) && byId.has(c.to)).length}`, 24, H - 24);
  const blob = await new Promise((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(Error("Fallback canvas image encoding failed")), "image/png"));
  return { bytes: new Uint8Array(await blob.arrayBuffer()), width: W, height: H, fallback: true };
}

async function draw3d({ plan, floorId, cells = [], ranges = [], aps = [], rfLegend = [], title = "", legendTitle = "Signal (dBm):" }) {
  const rooms = plan.rooms.filter((r) => r.floorId === floorId);
  const areas = [...rooms, ...boundaryAreas(plan, floorId)];
  if (!areas.length) return null;
  const boxes = areas.map(bbox);
  const minX = Math.min(...boxes.map((b) => b.minX)),
    maxX = Math.max(...boxes.map((b) => b.maxX)),
    minZ = Math.min(...boxes.map((b) => b.minZ)),
    maxZ = Math.max(...boxes.map((b) => b.maxZ));
  const spanX = maxX - minX,
    spanZ = maxZ - minZ,
    span = Math.max(spanX, spanZ, 4);
  const cx = (minX + maxX) / 2,
    cz = (minZ + maxZ) / 2;

  const view = document.createElement("canvas");
  view.width = W;
  view.height = VIEW_H;
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas: view, antialias: true, preserveDrawingBuffer: true, alpha: false });
  } catch (error) {
    throw new Error(`WebGL renderer creation failed: ${error?.message || error}`);
  }
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#f4f7f6");
  scene.add(new THREE.AmbientLight(0xffffff, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(cx + span, span * 1.6, cz + span * 1.2);
  scene.add(sun);

  // ground and floor slabs
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(spanX + span * 0.08, spanZ + span * 0.08),
    new THREE.MeshLambertMaterial({ color: "#e4e9e7" }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(cx, -0.05, cz);
  scene.add(ground);
  for (const a of areas) {
    const m = slab(a, 0, "#fbfcfb");
    if (m) scene.add(m);
  }

  // the prediction on the floor
  const heat = cells.length && ranges.length
    ? heatmapCanvas(cells, areas, ranges, Math.max(2, Math.min(12, 2048 / span)))
    : null;
  if (heat) {
    const tex = new THREE.CanvasTexture(heat.canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(heat.widthM, heat.heightM),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.92, depthWrite: false }),
    );
    plane.rotation.x = -Math.PI / 2;
    plane.position.set(heat.x + heat.widthM / 2, 0.04, heat.z + heat.heightM / 2);
    scene.add(plane);
  }

  // walls: real height and each wall's own thickness (never thinner than stays
  // visible on a large building), corners joined, doors and windows cut out:
  // the same solids as the 3D view (wallSolids.js)
  const usedMaterials = new Set();
  for (const g of floorWallSolids(plan, floorId, {
    merged: buildWalls(plan, floorId),
    minThickness: span / 450,
  })) {
    usedMaterials.add(g.material);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(g.positions, 3));
    geometry.computeVertexNormals();
    scene.add(
      new THREE.Mesh(
        geometry,
        new THREE.MeshLambertMaterial({ color: materialColors[g.material] || materialColors.drywall }),
      ),
    );
  }

  // access points: a marker at mounting height, a thin stem to the floor and the name above
  const apR = Math.max(0.35, span / 140);
  for (const ap of aps) {
    const h = Number(ap.heightM) || 2.5;
    const geometry = ap.kind === "das" ? (ap.dasType === "source" ? new THREE.BoxGeometry(apR * 3, apR * 2, apR * 2)
      : ap.dasType === "coupler" ? new THREE.CylinderGeometry(apR * 0.65, apR * 0.65, apR * 1.8, 8)
        : new THREE.BoxGeometry(apR * 1.8, apR * 0.8, apR * 1.4))
      : ap.antennaType === "panel" ? new THREE.BoxGeometry(apR * 0.8, apR * 2.6, apR * 0.55) : new THREE.CylinderGeometry(apR * 0.32, apR * 0.32, apR * 1.8, 8);
    const dot = new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ color: ap.color || (ap.kind === "das" ? "#ea580c" : "#0891b2"), emissive: ap.color || "#0891b2", emissiveIntensity: 0.2 }));
    dot.position.set(ap.x, h, ap.z);
    scene.add(dot);
    const stem = ap.kind === "das" ? null : new THREE.Mesh(
      new THREE.CylinderGeometry(apR * 0.12, apR * 0.12, h, 8),
      new THREE.MeshBasicMaterial({ color: "#475569" }),
    );
    stem.position.set(ap.x, h / 2, ap.z);
    if (stem) scene.add(stem);
    if (ap.name) {
      const s = label(ap.name, apR * 2.4);
      s.position.set(ap.x, h + apR * 3.2, ap.z);
      scene.add(s);
    }
  }

  const sources = plan.sources.filter((s) => s.kind === "das" || s.kind === "cellular");
  const sourceById = new Map(sources.map((s) => [s.id, s]));
  const rfCables = [];
  for (const cable of plan.cellular?.cables || []) {
    const a = sourceById.get(cable.from), b = sourceById.get(cable.to);
    if (!a || !b || a.floorId !== floorId || b.floorId !== floorId) continue;
    const route = cableRoute3D(plan, cable);
    const points = route.points.filter((p) => p.floorId === floorId);
    if (points.length < 2) continue;
    const geometry = new THREE.BufferGeometry().setFromPoints(points.map((p) => new THREE.Vector3(p.x, p.y, p.z)));
    scene.add(new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: route.estimated ? "#94a3b8" : "#0e7490" })));
    rfCables.push(route.estimated ? "Estimated feeder" : "RF feeder route");
  }

  // camera: from the south-east, above, the whole floor in view
  const camera = new THREE.PerspectiveCamera(32, W / VIEW_H, span / 200, span * 20);
  const target = new THREE.Vector3(cx, 0, cz);
  const dir = new THREE.Vector3(0.55, 0.75, 1).normalize();
  // distance at which the floor's bounding sphere fits the narrower field of view
  const radius = Math.hypot(spanX, spanZ) / 2 + 2;
  const fovV = THREE.MathUtils.degToRad(camera.fov);
  const fovH = 2 * Math.atan(Math.tan(fovV / 2) * camera.aspect);
  const dist = (radius / Math.sin(Math.min(fovV, fovH) / 2)) * 0.74;
  camera.position.copy(target).addScaledVector(dir, dist);
  camera.lookAt(target);
  renderer.setPixelRatio(1);
  renderer.setSize(W, VIEW_H, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.render(scene, camera);

  // the page image: title, the 3D view, the legend
  const bandPercentages = [];
  if (cells.length && ranges.length) {
    const bands = openEndedBands(ranges);
    const totalArea = cells.reduce((sum, cell) => sum + (Number(cell.step) > 0 ? Number(cell.step) ** 2 : 1), 0);
    for (const range of bands) {
      const area = cells.reduce((sum, cell) => {
        if (!Number.isFinite(cell.dbm)) return sum;
        const min = Number(range.min ?? -Infinity), max = Number(range.max ?? Infinity);
        return cell.dbm >= min && cell.dbm < max
          ? sum + (Number(cell.step) > 0 ? Number(cell.step) ** 2 : 1)
          : sum;
      }, 0);
      bandPercentages.push(totalArea ? (area / totalArea) * 100 : NaN);
    }
  }
  const legendItems = ranges.length && heat
    ? ranges.map((r, i) => {
        const pct = bandPercentages[i];
        return { color: r.color, label: `${bandLabel(r)}${Number.isFinite(pct) ? ` (${pct.toFixed(1)}%)` : ""}` };
      })
    : [];
  const height = TITLE_H + VIEW_H + LEGEND_H + (rfLegend.length ? 28 + Math.ceil((rfLegend.length + 1) / 5) * 26 : 0);
  const out = document.createElement("canvas");
  out.width = W;
  out.height = height;
  const ctx = out.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, height);
  ctx.fillStyle = "#193c39";
  ctx.font = "700 22px sans-serif";
  ctx.textBaseline = "middle";
  ctx.fillText(title, 14, TITLE_H / 2);
  ctx.drawImage(view, 0, TITLE_H);
  let x = 14,
    y = TITLE_H + VIEW_H + 18;
  ctx.font = "14px sans-serif";
  const item = (color, text) => {
    if (x + 26 + ctx.measureText(text).width > W - 14) {
      x = 14;
      y += 28;
    }
    ctx.fillStyle = color;
    ctx.fillRect(x, y - 9, 18, 18);
    ctx.fillStyle = "#35504a";
    ctx.fillText(text, x + 26, y);
    x += 26 + ctx.measureText(text).width + 18;
  };
  if (legendItems.length) {
    ctx.fillStyle = "#35504a";
    ctx.fillText(legendTitle, x, y);
    x += ctx.measureText(legendTitle).width + 14;
    for (const r of legendItems) item(r.color, r.label);
    x = 14;
    y += 30;
  }
  ctx.fillStyle = "#35504a";
  ctx.fillText("Walls:", x, y);
  x += ctx.measureText("Walls:").width + 14;
  for (const m of usedMaterials) if (materialLabels[m]) item(materialColors[m], materialLabels[m]);
  if (rfLegend.length) {
    x = 14;
    y += 25;
    ctx.fillStyle = "#35504a";
    ctx.fillText("RF feeds:", x, y);
    x += ctx.measureText("RF feeds:").width + 14;
    for (const feed of rfLegend) item(feed.color, feed.label);
  }
  if (aps.some((ap) => ap.kind === "das" || ap.kind === "cellular")) {
    x += 20;
    item("#0891b2", "RF antenna");
    item("#ea580c", "DAS equipment");
    if (rfCables.length) item("#0e7490", "RF feeder cable");
    if (rfCables.some((name) => name.startsWith("Estimated"))) item("#94a3b8", "Estimated route");
  }

  // free the GPU memory of this picture
  scene.traverse((o) => {
    o.geometry?.dispose?.();
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of mats) {
      m.map?.dispose?.();
      m.dispose?.();
    }
  });
  renderer.dispose();
  renderer.forceContextLoss?.();

  const blob = await new Promise((resolve, reject) =>
    out.toBlob((b) => (b ? resolve(b) : reject(Error("Could not draw the 3D view."))), "image/png"),
  );
  return { bytes: new Uint8Array(await blob.arrayBuffer()), width: W, height };
}
