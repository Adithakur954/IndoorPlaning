// Standalone customer 3D viewer. Bundled with Three.js into one script and
// inlined into Interactive_3D_Viewer.html (scripts/customer-viewer-plugin.mjs),
// so it runs from file:// with no server and no network. The model is the
// Building_Model.glb written by src/infra/export/customerModel.js, embedded as
// base64 in the page or opened with the file picker (large models).
//
// Model conventions (glTF extras = Object3D.userData):
//   root  userData.kind "building"; floors are children with kind "floor"
//   every mesh/line has userData.layer: slabs | walls | equipment | cables | heatmap
//   heatmaps: userData.heatmapKey, label, legend [{ color, label, areaM2? }], legendStats?
//   equipment: userData.kind "equipment" with its metadata fields
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { receiverShare } from "../infra/cellular/mapCells.js";

const LAYERS = [
  ["slabs", "Floor slabs"],
  ["walls", "Walls"],
  ["equipment", "Equipment"],
  ["cables", "Cables"],
  ["heatmap", "Heatmap"],
];
const DEVICE_TYPES = [
  ["antenna", "Omni antennas"], ["panel-antenna", "Panel antennas"], ["splitter", "Splitters"],
  ["coupler", "Couplers"], ["combiner", "Combiners"], ["source", "BTS sources"],
  ["other-passive", "Other passive equipment"], ["active-equipment", "Active equipment"],
  ["cable-tray", "Cable trays"], ["feeder-cable", "Feeder cables"], ["jumper", "Jumpers"], ["riser", "Risers"], ["riser-cable", "Riser cables"],
];
const HIDDEN_KEYS = new Set(["kind", "layer", "heatmapKey", "legend", "floorId"]);

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "on") for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
    else if (k === "text") node.textContent = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

function decodeBase64(text) {
  const bin = atob(text.trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

export function startViewer(container = document.getElementById("viewer")) {
  const status = document.getElementById("status");
  const say = (text) => status && (status.textContent = text);
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  container.append(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#eef3f1");
  scene.add(new THREE.HemisphereLight("#ffffff", "#7a8a85", 2.2));
  const sun = new THREE.DirectionalLight("#ffffff", 1.4);
  sun.position.set(30, 60, 20);
  scene.add(sun);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 5000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  const state = { root: null, floors: [], heatmaps: [], floor: "all", exploded: false, gap: 6, layers: new Set(LAYERS.map(([id]) => id)), deviceTypes: new Set(DEVICE_TYPES.map(([id]) => id)), heatmap: null, selected: null,
    labelMode: "type", labelSize: 1, labelAntennas: true, labelPassive: true, labelBts: true, labelRisers: true, labelCables: false, labelSprites: [] };
  window.__viewer = { state, scene, camera, controls, renderer, THREE };

  const resize = () => {
    const w = container.clientWidth || 800,
      h = container.clientHeight || 600;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  window.addEventListener("resize", resize);
  resize();
  renderer.setAnimationLoop(() => {
    controls.update();
    updateLabels();
    renderer.render(scene, camera);
  });

  function labelText(data) {
    const id = data.name || data.id || "RF device";
    if (data.kind === "cable") {
      const length = Number.isFinite(data.routeLengthM) ? `${data.routeLengthM.toFixed(2)} m` : null;
      const detail = state.labelMode === "model" ? data.cable : data.deviceType;
      return [data.reportCableId || "RF cable", detail, length].filter(Boolean).join(" | ");
    }
    if (state.labelMode === "id") return id;
    if (state.labelMode === "model") return [id, data.model].filter(Boolean).join(" | ");
    return [id, data.displayName || data.type].filter(Boolean).join(" | ");
  }

  function paintLabel(sprite, text) {
    const canvas = document.createElement("canvas");
    canvas.width = 768;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");
    ctx.font = "600 40px Arial, sans-serif";
    const width = Math.min(canvas.width, Math.ceil(ctx.measureText(text).width + 36));
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "rgba(255,255,255,.94)";
    ctx.strokeStyle = "rgba(34,59,56,.45)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(2, 3, width - 4, 118, 18);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#183e3a";
    ctx.textBaseline = "middle";
    ctx.fillText(text, 18, 64, width - 36);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    sprite.material.map?.dispose();
    sprite.material.map = texture;
    sprite.material.needsUpdate = true;
    sprite.userData.labelWidth = width / canvas.height;
  }

  function addObjectLabel(object) {
    const data = object.userData || {};
    if (!(data.kind === "equipment" || data.kind === "cable")) return;
    if (!object.geometry) return;
    object.geometry.computeBoundingBox();
    const bounds = object.geometry.boundingBox;
    if (!bounds) return;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthTest: false, depthWrite: false }));
    sprite.renderOrder = 100;
    sprite.userData = { labelFor: object, labelKind: data.kind };
    object.add(sprite);
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    sprite.position.set(center.x, bounds.max.y + Math.max(0.12, size.y * 0.16), center.z);
    paintLabel(sprite, labelText(data));
    state.labelSprites.push(sprite);
  }

  function updateLabels() {
    if (!state.root || !state.labelSprites.length) return;
    const size = new THREE.Box3().setFromObject(state.root).getSize(new THREE.Vector3()).length() || 10;
    const selected = state.selected;
    const ordered = [...state.labelSprites].sort((a, b) => Number(b.userData.labelFor === selected) - Number(a.userData.labelFor === selected));
    const occupied = [];
    const rect = renderer.domElement.getBoundingClientRect();
    for (const sprite of ordered) {
      const object = sprite.userData.labelFor, data = object.userData || {};
      let visible = state.labelMode !== "off" && object.visible && object.parent?.visible !== false;
      if (data.kind === "cable") visible = visible && state.labelCables;
      else if (["antenna", "panel-antenna"].includes(data.deviceType)) visible = visible && state.labelAntennas;
      else if (data.deviceType === "source") visible = visible && state.labelBts;
      else if (data.deviceType === "riser" || data.deviceType === "riser-cable") visible = visible && state.labelRisers;
      else visible = visible && state.labelPassive;
      if (!visible) { sprite.visible = false; continue; }
      const world = sprite.getWorldPosition(new THREE.Vector3());
      const distance = camera.position.distanceTo(world);
      if (state.floor === "all" && distance > size * 0.42 && object !== selected) { sprite.visible = false; continue; }
      const px = distance * 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / Math.max(1, rect.height);
      const width = THREE.MathUtils.clamp(sprite.userData.labelWidth * 64, 76, 220) * state.labelSize;
      const height = 24 * state.labelSize;
      sprite.scale.set(px * width, px * height, 1);
      const projected = world.project(camera);
      const x = (projected.x + 1) * rect.width / 2, y = (1 - projected.y) * rect.height / 2;
      const box = { x1: x - width / 2, x2: x + width / 2, y1: y - height / 2, y2: y + height / 2 };
      const collision = occupied.some((b) => box.x1 < b.x2 + 5 && box.x2 + 5 > b.x1 && box.y1 < b.y2 + 3 && box.y2 + 3 > b.y1);
      sprite.visible = projected.z > -1 && projected.z < 1 && !collision;
      if (sprite.visible) occupied.push(box);
    }
  }

  function apply() {
    if (!state.root) return;
    state.floors.forEach((f, i) => {
      f.object.visible = state.floor === "all" || state.floor === f.id;
      f.object.position.y = state.exploded && state.floor === "all" ? i * state.gap : 0;
    });
    state.root.traverse((o) => {
      const layer = o.userData?.layer;
      if (!layer || o.userData.kind === "floor") return;
      let on = state.layers.has(layer);
      if (layer === "heatmap") on = on && o.userData.heatmapKey === state.heatmap;
      if (o.userData?.deviceType) on = on && state.deviceTypes.has(o.userData.deviceType);
      o.visible = on;
    });
    updateLabels();
    legend();
    rfLegend();
  }

  function fit() {
    if (!state.root) return;
    const box = new THREE.Box3();
    state.root.traverse((o) => {
      if (o.isMesh && o.visible && o.parent?.visible !== false) box.expandByObject(o);
    });
    if (box.isEmpty()) box.setFromObject(state.root);
    const centre = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3()).length() || 10;
    controls.target.copy(centre);
    camera.position.copy(centre).add(new THREE.Vector3(size * 0.55, size * 0.6, size * 0.75));
    camera.near = size / 500;
    camera.far = size * 20;
    camera.updateProjectionMatrix();
    controls.update();
  }

  // ---- side panel ----------------------------------------------------------------------------
  const panel = document.getElementById("panel");
  const info = el("div", { class: "info", id: "info", text: "Click equipment or a cable for its details." });
  const legendBox = el("div", { class: "legend", id: "legend" });
  const rfLegendBox = el("div", { class: "rf-legend", id: "rf-legend" });
  function legend() {
    legendBox.replaceChildren();
    legendBox.hidden = true;
    const h = state.heatmaps.find((x) => x.key === state.heatmap);
    if (!h || !state.layers.has("heatmap")) return;
    legendBox.hidden = false;
    legendBox.append(el("strong", { text: "Legend" }), el("small", { text: h.label }));
    const all = state.floor === "all";
    const maps = all ? h.maps : h.maps.filter((map) => map.floorId === state.floor);
    const first = maps[0];
    if (!first) {
      legendBox.append(el("small", { text: "No saved heatmap for this floor." }));
      return;
    }
    const stats = maps.map((map) => map.legendStats);
    const hasStats = stats.every(Boolean);
    const hasAreaStats = stats.every((row) => Number.isFinite(row?.evaluatedAreaM2));
    const evaluatedArea = hasAreaStats ? stats.reduce((sum, row) => sum + row.evaluatedAreaM2, 0) : 0;
    const sampleCount = hasStats ? stats.reduce((sum, row) => sum + row.sampleCount, 0) : 0;
    if (hasStats) {
      const scope = all ? "All floors with this heatmap" : state.floors.find((floor) => floor.id === state.floor)?.name;
      if (scope) legendBox.append(el("small", { text: scope }));
      const description = hasAreaStats
        ? evaluatedArea ? "% of evaluated area in each band" : "No evaluated area in this view."
        : sampleCount ? "% of receiver samples at or above each threshold" : "No receiver samples in this view.";
      legendBox.append(el("small", { text: description }));
    }
    const areaShare = (area) => ` (${((100 * area) / evaluatedArea).toFixed(1)}%)`;
    for (const [i, item] of (first.legend || []).entries()) {
      let share = "";
      if (evaluatedArea) {
        share = areaShare(maps.reduce((sum, map) => sum + (map.legend[i]?.areaM2 || 0), 0));
      } else if (!hasAreaStats && sampleCount && maps.every((map) => Number.isFinite(map.legend?.[i]?.countAtOrAbove))) {
        const count = maps.reduce((sum, map) => sum + map.legend[i].countAtOrAbove, 0);
        share = ` (${receiverShare(count, sampleCount)})`;
      }
      legendBox.append(el("div", { class: "legend-row" }, el("span", { class: "swatch", style: `background:${item.color}` }),
        el("span", { text: item.label + share })));
    }
    if (evaluatedArea) {
      const noSignalArea = stats.reduce((sum, row) => sum + row.noSignalAreaM2, 0);
      if (noSignalArea > 0) legendBox.append(el("div", { class: "legend-row", text: `No signal${areaShare(noSignalArea)}` }));
    }
    if (sampleCount) {
      const average = stats.reduce((sum, row) => sum + row.sum, 0) / sampleCount;
      legendBox.append(el("small", { class: "legend-average", text: `Sample average: ${average.toFixed(2)} ${stats[0].unit}` }));
    }
    if (Number.isFinite(first.legendStats?.target)) {
      legendBox.append(el("small", { text: `Target: ${first.legendStats.target} ${first.legendStats.unit}` }));
    }
    if (first.note) legendBox.append(el("small", { text: first.note }));
  }
  function rfLegend() {
    rfLegendBox.replaceChildren();
    rfLegendBox.append(el("strong", { text: "RF equipment legend" }));
    for (const [id, label] of DEVICE_TYPES) {
      const present = [];
      state.root?.traverse((o) => { if (o.userData?.deviceType === id) present.push(o); });
      if (!present.length) continue;
      const control = el("input", { type: "checkbox", checked: state.deviceTypes.has(id) ? "" : null, "aria-label": `Show ${label.toLowerCase()}`,
        on: { change: (e) => { if (e.target.checked) state.deviceTypes.add(id); else state.deviceTypes.delete(id); apply(); } } });
      const item = el("label", { class: `rf-legend-item${state.deviceTypes.has(id) ? "" : " is-off"}`, title: `Show or hide ${label.toLowerCase()}` }, control, ` ${label} (${present.length})`);
      rfLegendBox.append(item);
    }
  }
  function select(object) {
    if (state.selected?.material?.emissive) state.selected.material.emissive.set(state.selected.userData.__emissive || "#000000");
    state.selected = object;
    if (!object) {
      info.textContent = "Click equipment or a cable for its details.";
      return;
    }
    if (object.material?.emissive) {
      object.userData.__emissive = `#${object.material.emissive.getHexString()}`;
      object.material.emissive.set("#ff8a00");
    }
    const rows = Object.entries(object.userData).filter(([k, v]) => !HIDDEN_KEYS.has(k) && !k.startsWith("__") && v !== null && v !== "" && typeof v !== "object");
    info.replaceChildren(el("strong", { text: object.userData.name || object.name || "Item" }),
      el("table", {}, ...rows.map(([k, v]) => el("tr", {}, el("th", { text: k }), el("td", { text: String(v) })))));
    if (object.userData.antennaPowers?.length) {
      const power = (value) => Number.isFinite(value) ? `${value.toFixed(2)} dBm` : "Unavailable";
      info.append(el("table", {}, el("tr", {}, ...["Carrier / sector", "Antenna input", "Peak EIRP"].map((label) => el("th", { text: label }))),
        ...object.userData.antennaPowers.map((row) => el("tr", {}, ...[[row.carrier, row.sector].filter(Boolean).join(" / "),
          power(row.portDbm), power(row.eirpDbm)].map((value) => el("td", { text: value }))))));
    }
  }

  function buildPanel() {
    panel.replaceChildren();
    const floorSel = el("select", { id: "floor", on: { change: (e) => { state.floor = e.target.value; apply(); fit(); } } },
      el("option", { value: "all", text: "All floors" }), ...state.floors.map((f) => el("option", { value: f.id, text: f.name })));
    const explode = el("input", { type: "checkbox", id: "exploded", on: { change: (e) => { state.exploded = e.target.checked; apply(); fit(); } } });
    const heat = el("select", { id: "heatmap", on: { change: (e) => { state.heatmap = e.target.value || null; apply(); } } },
      el("option", { value: "", text: "No heatmap" }), ...state.heatmaps.map((h) => el("option", { value: h.key, text: h.label })));
    const labelMode = el("select", { id: "label-mode", "aria-label": "Equipment label mode", on: { change: (e) => {
      state.labelMode = e.target.value;
      for (const sprite of state.labelSprites) paintLabel(sprite, labelText(sprite.userData.labelFor.userData));
      updateLabels();
    } } }, el("option", { value: "off", text: "Off" }), el("option", { value: "id", text: "Equipment ID" }),
      el("option", { value: "type", text: "ID + type / rating", selected: "" }), el("option", { value: "model", text: "ID + model" }));
    const labelSize = el("input", { type: "range", min: "0.7", max: "1.5", step: "0.1", value: "1", "aria-label": "Label size", on: { input: (e) => { state.labelSize = Number(e.target.value); updateLabels(); } } });
    const labelChecks = [["labelAntennas", "Show antenna labels"], ["labelPassive", "Show passive device labels"], ["labelBts", "Show BTS labels"], ["labelRisers", "Show riser labels"], ["labelCables", "Show cable labels"]]
      .map(([key, text]) => el("label", {}, el("input", { type: "checkbox", checked: state[key] ? "" : null, on: { change: (e) => { state[key] = e.target.checked; updateLabels(); } } }), ` ${text}`));
    const layers = LAYERS.map(([id, label]) => el("label", {}, el("input", { type: "checkbox", checked: "", "data-layer": id,
      on: { change: (e) => { if (e.target.checked) state.layers.add(id); else state.layers.delete(id); apply(); } } }), ` ${label}`));
    const shot = el("button", { type: "button", id: "screenshot", on: { click: () => {
      renderer.render(scene, camera);
      const a = el("a", { href: renderer.domElement.toDataURL("image/png"), download: "Building_Model_view.png" });
      document.body.append(a);
      a.click();
      a.remove();
    } }, text: "Screenshot (PNG)" });
    panel.append(
      el("h2", { text: state.root.userData.name || "Building model" }),
      el("label", {}, "Floor ", floorSel),
      el("label", {}, explode, " Exploded floors"),
      el("fieldset", {}, el("legend", { text: "Layers" }), ...layers),
      el("fieldset", {}, el("legend", { text: "Equipment labels" }), el("label", {}, "Labels ", labelMode), el("label", {}, "Size ", labelSize), ...labelChecks),
      el("fieldset", {}, el("legend", { text: "RF Equipment Legend" }), rfLegendBox),
      el("label", {}, "Heatmap ", heat),
      legendBox,
      el("div", { class: "buttons" }, el("button", { type: "button", id: "fit", on: { click: fit }, text: "Fit view" }), shot),
      info,
      el("small", { class: "note", text: state.root.userData.note || "" }),
    );
  }

  const ray = new THREE.Raycaster();
  ray.params.Line = { threshold: 0.15 };
  let down = null;
  renderer.domElement.addEventListener("pointerdown", (e) => (down = [e.clientX, e.clientY]));
  renderer.domElement.addEventListener("pointerup", (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4 || !state.root) return;
    const r = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const hit = ray.intersectObject(state.root, true).find((h) => {
      let o = h.object, visible = true;
      for (let p = o; p; p = p.parent) visible = visible && p.visible;
      return visible && ["equipment", "cables"].includes(o.userData.layer);
    });
    select(hit?.object || null);
  });

  function load(buffer) {
    say("Loading model…");
    new GLTFLoader().parse(buffer, "", (gltf) => {
      if (state.root) scene.remove(state.root);
      const root = gltf.scene.children.length === 1 && gltf.scene.children[0].userData.kind === "building" ? gltf.scene.children[0] : gltf.scene;
      state.root = root;
      scene.add(gltf.scene);
      state.floors = [];
      state.heatmaps = [];
      state.labelSprites = [];
      root.traverse((o) => {
        if (o.userData.kind === "floor") state.floors.push({ id: o.userData.floorId, name: o.userData.name || o.name, elevation: o.userData.elevation || 0, object: o });
        if (o.userData.layer === "heatmap") {
          const { heatmapKey: key, label } = o.userData;
          let heatmap = state.heatmaps.find((h) => h.key === key);
          if (!heatmap) {
            heatmap = { key, label, maps: [] };
            state.heatmaps.push(heatmap);
          }
          heatmap.maps.push(o.userData);
          if (o.isMesh && o.material) {
            o.material.transparent = true;
            o.material.depthWrite = false;
          }
        }
        if (o.userData.kind === "equipment" || o.userData.kind === "cable") addObjectLabel(o);
      });
      state.floors.sort((a, b) => a.elevation - b.elevation);
      state.heatmap = state.heatmaps[0]?.key || null;
      buildPanel();
      rfLegend();
      const heat = document.getElementById("heatmap");
      if (heat && state.heatmap) heat.value = state.heatmap;
      apply();
      fit();
      say("");
      window.__viewerReady = true;
    }, (error) => say(`The model could not be read: ${error.message || error}`));
  }

  const embedded = document.getElementById("model-data");
  if (embedded && embedded.textContent.trim()) load(decodeBase64(embedded.textContent));
  else {
    say("Open Building_Model.glb (from the same export) to view it.");
    const pick = el("input", { type: "file", accept: ".glb,model/gltf-binary", id: "model-file", on: { change: async (e) => {
      const file = e.target.files[0];
      if (file) load(await file.arrayBuffer());
    } } });
    panel.append(el("label", {}, "Model file ", pick));
  }
  return state;
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => startViewer());
  else startViewer();
}
