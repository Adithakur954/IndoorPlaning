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
//   Wi-Fi: heatmaps and APs carry userData.band and userData.variant ("current" | "optimised"); an optimised
//   heatmap is shown with that band's optimised APs, a current one with the current APs. "Side by side" shows
//   the current design (left) and the optimised design (right) of the same band, under one camera.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { receiverShare } from "../infra/cellular/mapCells.js";
import { AREA_DISPLAYS, badgeColors, bandIndexOf, bandRangeLabel, formatBandArea } from "../utils/thresholdBands.js";
import { splitDraftBand, thresholdDraft, validateThresholdDraft } from "../infra/wifi/thresholdDraft.js";

const LAYERS = [
  ["slabs", "Floor slabs"],
  ["walls", "Walls"],
  ["equipment", "Equipment"],
  ["cables", "Cables"],
  ["heatmap", "Heatmap"],
];
const DEVICE_TYPES = [
  ["access-point", "Wi-Fi access points"], ["rack", "Equipment racks"],
  ["antenna", "Omni antennas"], ["panel-antenna", "Panel antennas"], ["splitter", "Splitters"],
  ["coupler", "Couplers"], ["combiner", "Combiners"], ["source", "BTS sources"],
  ["other-passive", "Other passive equipment"], ["active-equipment", "Active equipment"],
  ["cable-tray", "Cable trays"], ["ethernet-cable", "Ethernet cables"], ["feeder-cable", "Feeder cables"], ["jumper", "Jumpers"], ["riser", "Risers"], ["riser-cable", "Riser cables"],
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
    labelMode: "type", labelSize: 1, labelAntennas: true, labelWifi: true, labelRacks: true, labelPassive: true, labelBts: true, labelRisers: true, labelCables: false, labelSprites: [],
    compare: false, compareRight: null, sideTitles: [], areaDisplay: "m", editing: null, collapsed: new Set() };
  window.__viewer = { state, scene, camera, controls, renderer, THREE };

  const size = () => ({ w: container.clientWidth || 800, h: container.clientHeight || 600 });
  const resize = () => {
    const { w, h } = size();
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  window.addEventListener("resize", resize);
  resize();
  if (getComputedStyle(container).position === "static") container.style.position = "relative";
  // the two halves of "Side by side": the same camera, each half with its own design
  const viewports = () => {
    const { w, h } = size();
    const sides = viewSides();
    if (sides.length < 2) return [{ side: sides[0], x: 0, width: w, height: h }];
    return sides.map((side, i) => ({ side, x: (i * w) / 2, width: w / 2, height: h }));
  };
  function renderAll() {
    const ports = viewports();
    if (ports.length === 1) {
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, ports[0].width, ports[0].height);
      camera.aspect = ports[0].width / ports[0].height;
      camera.updateProjectionMatrix();
      updateLabels(ports[0]);
      renderer.render(scene, camera);
      return;
    }
    renderer.setScissorTest(true);
    for (const port of ports) {
      showSide(port.side);
      renderer.setViewport(port.x, 0, port.width, port.height);
      renderer.setScissor(port.x, 0, port.width, port.height);
      camera.aspect = port.width / port.height;
      camera.updateProjectionMatrix();
      updateLabels(port);
      renderer.render(scene, camera);
    }
    renderer.setScissorTest(false);
  }
  renderer.setAnimationLoop(() => {
    controls.update();
    renderAll();
  });

  // Which "Show … labels" switch a label belongs to. Only the switches for what the model holds are offered, so a
  // Wi-Fi model shows Wi-Fi terms (APs, racks, cables) and a cellular one antennas, DAS parts, BTS and risers.
  function labelGroup(data) {
    if (data.kind === "cable") return "labelCables";
    if (data.wifi) return "labelWifi";
    if (data.deviceType === "rack") return "labelRacks";
    if (["antenna", "panel-antenna"].includes(data.deviceType)) return "labelAntennas";
    if (data.deviceType === "source") return "labelBts";
    if (data.deviceType === "riser" || data.deviceType === "riser-cable") return "labelRisers";
    return "labelPassive";
  }
  function labelText(data) {
    const id = data.name || data.id || "RF device";
    if (data.kind === "cable" && data.wifiCable) {
      // Ethernet run: which AP to which rack, and how long (the permanent link)
      const length = Number.isFinite(data.routeLengthM) ? `${data.routeLengthM.toFixed(1)} m` : null;
      return [`${data.from} → ${data.to}`, state.labelMode === "model" ? data.cable : null, length].filter(Boolean).join(" · ");
    }
    if (data.kind === "cable") {
      const length = Number.isFinite(data.routeLengthM) ? `${data.routeLengthM.toFixed(2)} m` : null;
      const detail = state.labelMode === "model" ? data.cable : data.deviceType;
      return [data.reportCableId || "RF cable", detail, length].filter(Boolean).join(" | ");
    }
    if (state.labelMode === "id" || (data.wifi && state.labelMode !== "model")) return id;
    if (state.labelMode === "model") return [id, data.model].filter(Boolean).join(" | ");
    return [id, data.displayName || data.type].filter(Boolean).join(" | ");
  }

  function paintLabel(sprite, text) {
    // the canvas is cut to the text's width: the sprite shows the whole canvas, so empty canvas beside the
    // text would squeeze the label into a narrow, unreadable box
    const canvas = document.createElement("canvas");
    canvas.height = 128;
    let ctx = canvas.getContext("2d");
    ctx.font = "600 40px Arial, sans-serif";
    const width = Math.min(768, Math.ceil(ctx.measureText(text).width + 36));
    canvas.width = width;
    ctx = canvas.getContext("2d");
    ctx.font = "600 40px Arial, sans-serif";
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

  function pointHalfway(position, fraction = 0.5) {
    const points = [];
    for (let i = 0; i < position.count; i++) points.push(new THREE.Vector3().fromBufferAttribute(position, i));
    const lengths = points.slice(1).map((p, i) => p.distanceTo(points[i]));
    let rest = lengths.reduce((a, b) => a + b, 0) * fraction;
    for (let i = 0; i < lengths.length; i++) {
      if (rest <= lengths[i] && lengths[i] > 0) return points[i].clone().lerp(points[i + 1], rest / lengths[i]);
      rest -= lengths[i];
    }
    return points[0]?.clone() || new THREE.Vector3();
  }
  function addObjectLabel(object) {
    const data = object.userData || {};
    if (!(data.kind === "equipment" || data.kind === "cable")) return;
    // a part with several materials (an AP symbol, a rack) is loaded as a group of meshes, one per material
    const shape = object.geometry ? object : object.children.find((c) => c.geometry);
    if (!shape) return;
    shape.geometry.computeBoundingBox();
    const bounds = shape.geometry.boundingBox.clone().applyMatrix4(shape === object ? new THREE.Matrix4() : shape.matrix);
    if (!bounds) return;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthTest: false, depthWrite: false }));
    sprite.renderOrder = 100;
    sprite.userData = { labelFor: object, labelKind: data.kind };
    object.add(sprite);
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    if (data.kind === "cable" && object.geometry?.attributes?.position) {
      // a cable's label sits on the cable (a bend's box centre can be off the line): half-way along an RF cable; an
      // Ethernet run starts at its AP and its routes share the trunk to the rack, so its label goes on the AP's own
      // stretch (a fifth of the way), where it does not land on the other runs' labels
      sprite.position.copy(pointHalfway(object.geometry.attributes.position, data.wifiCable ? 0.2 : 0.5));
    } else if (data.wifi || data.deviceType === "rack") {
      // drawn ABOVE the point on screen (sprite centre below the label), so from any angle, top-down too, the AP
      // disc or the rack stays visible under its label
      sprite.center.set(0.5, -0.45);
      sprite.position.set(center.x, bounds.max.y + 0.05, center.z);
    } else {
      sprite.position.set(center.x, bounds.max.y + Math.max(0.12, size.y * 0.16), center.z);
    }
    paintLabel(sprite, labelText(data));
    state.labelSprites.push(sprite);
  }

  function updateLabels(port) {
    if (!state.root || !state.labelSprites.length) return;
    const size = new THREE.Box3().setFromObject(state.root).getSize(new THREE.Vector3()).length() || 10;
    const selected = state.selected;
    // placed in order: the selected item, then Wi-Fi APs and racks, then the rest; a later label moves aside
    const rank = (sprite) => {
      const d = sprite.userData.labelFor.userData || {};
      return sprite.userData.labelFor === selected ? 0 : d.wifi || d.deviceType === "rack" ? 1 : 2;
    };
    const ordered = [...state.labelSprites].sort((a, b) => rank(a) - rank(b));
    const occupied = [];
    const rect = port ? { width: port.width, height: port.height } : renderer.domElement.getBoundingClientRect();
    for (const sprite of ordered) {
      const object = sprite.userData.labelFor, data = object.userData || {};
      // an Ethernet run's length follows its own switch, not the name-label mode
      let visible = (state.labelMode !== "off" || data.wifiCable) && object.visible && object.parent?.visible !== false;
      visible = visible && state[labelGroup(data)];
      if (!visible) { sprite.visible = false; continue; }
      const world = sprite.getWorldPosition(new THREE.Vector3());
      const distance = camera.position.distanceTo(world);
      // far away, only the Wi-Fi APs keep their labels (the few things a customer looks for); the rest would crowd
      if (state.floor === "all" && distance > size * 0.42 && object !== selected && !data.wifi && !data.wifiCable && data.deviceType !== "rack") { sprite.visible = false; continue; }
      const px = distance * 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / Math.max(1, rect.height);
      // the label keeps its canvas's shape: 24 px high, as wide as its text
      const height = 24 * state.labelSize;
      const width = sprite.userData.labelWidth * height;
      sprite.scale.set(px * width, px * height, 1);
      const projected = world.project(camera);
      const x = (projected.x + 1) * rect.width / 2, y = (1 - projected.y) * rect.height / 2;
      // the label's screen box (a label drawn above its point has its centre below it: sprite.center)
      const base = sprite.userData.baseCy ??= sprite.center.y;
      const boxAt = (cy) => ({ x1: x - width / 2, x2: x + width / 2, y1: y - (1 - cy) * height, y2: y + cy * height });
      const collides = (box) => occupied.some((b) => box.x1 < b.x2 + 5 && box.x2 + 5 > b.x1 && box.y1 < b.y2 + 3 && box.y2 + 3 > b.y1);
      // Wi-Fi labels (APs, racks, Ethernet lengths) are few and all wanted: one that would overlap another is
      // moved up or down beside it instead of being hidden; other labels are hidden on overlap, as before
      const keep = data.wifi || data.wifiCable || data.deviceType === "rack";
      const shifts = keep ? [0, 1, -1, 2, -2, 3, -3, 4, -4] : [0];
      let cy = base;
      let free = false;
      for (const k of shifts) {
        cy = base + k * 1.15;
        if (!collides(boxAt(cy))) { free = true; break; }
      }
      if (!free && keep) cy = base;
      sprite.center.y = cy;
      sprite.visible = projected.z > -1 && projected.z < 1 && (free || keep);
      if (sprite.visible) occupied.push(boxAt(cy));
    }
  }

  // What one view shows: a heatmap, and the Wi-Fi design (current, or one band's optimised design) that goes with it.
  const heatOf = (key) => state.heatmaps.find((x) => x.key === key) || null;
  const sideFor = (heat) => ({ heatmapKey: heat?.key ?? null, variant: heat?.variant === "optimised" ? "optimised" : "current", band: heat?.band ?? null, heat });
  // Compare: the left half shows the main choice, the right half its own choice (any KPI, band or design the model
  // holds: current 2.4 vs optimised 5 GHz, 2.4 vs 5 GHz of one design, ...). Offered when there are two maps or more.
  const canCompare = () => state.heatmaps.length > 1;
  // the right half's first map: the optimised design of the same band and KPI, else the other band, else any other map
  function defaultRight() {
    const h = heatOf(state.heatmap);
    const others = state.heatmaps.filter((x) => x.key !== h?.key);
    const score = (x) => (x.metric === h?.metric ? 4 : 0) + (x.band === h?.band && x.variant === "optimised" ? 2 : 0) + (x.variant !== "optimised" ? 1 : 0);
    return [...others].sort((a, b) => score(b) - score(a))[0]?.key ?? null;
  }
  function viewSides() {
    const left = heatOf(state.heatmap);
    const right = state.compare && canCompare() && left && state.layers.has("heatmap") ? heatOf(state.compareRight) : null;
    return right ? [sideFor(left), sideFor(right)] : [sideFor(left)];
  }
  function showSide(side) {
    state.root.traverse((o) => {
      const layer = o.userData?.layer;
      if (!layer || o.userData.kind === "floor") return;
      let on = state.layers.has(layer);
      if (layer === "heatmap") on = on && o.userData.heatmapKey === side.heatmapKey;
      if (o.userData?.deviceType) on = on && state.deviceTypes.has(o.userData.deviceType);
      // Wi-Fi APs and their cables: the design of this view only
      if (o.userData.variant === "optimised") on = on && side.variant === "optimised" && o.userData.band === side.band;
      else if (o.userData.variant === "current") on = on && side.variant !== "optimised";
      o.visible = on;
    });
  }
  function apply() {
    if (!state.root) return;
    state.floors.forEach((f, i) => {
      f.object.visible = state.floor === "all" || state.floor === f.id;
      f.object.position.y = state.exploded && state.floor === "all" ? i * state.gap : 0;
    });
    const sides = viewSides();
    showSide(sides[0]);
    // the titles over the two halves
    for (const t of state.sideTitles) t.remove();
    state.sideTitles = sides.length < 2 ? [] : sides.map((side, i) => {
      const t = el("div", { class: "side-title", style: `position:absolute;top:8px;left:${i ? "calc(50% + 8px)" : "8px"};padding:4px 10px;border-radius:6px;background:rgba(255,255,255,.92);border:1px solid #c9d8d3;font:600 13px Arial,sans-serif;color:#183e3a;pointer-events:none`,
        text: `${i ? "Right" : "Left"}: ${sideName(side.heat)}` });
      container.append(t);
      return t;
    });
    if (sides.length > 1) {
      const line = el("div", { class: "side-title", style: "position:absolute;top:0;bottom:0;left:50%;width:2px;background:#9fb5ae;pointer-events:none" });
      container.append(line);
      state.sideTitles.push(line);
    }
    legend();
    rfLegend();
    compareControl();
    syncHeatmapChoices();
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
    const sides = viewSides();
    if (!sides[0].heat || !state.layers.has("heatmap")) return;
    legendBox.hidden = false;
    const closed = state.collapsed.has("legend");
    legendBox.classList.toggle("collapsed", closed);
    legendBox.append(el("button", { type: "button", class: "section-toggle", "aria-expanded": String(!closed), title: closed ? "Show the legend" : "Hide the legend",
      text: "Legend", on: { click: () => { toggleSection("legend"); legend(); } } }));
    if (closed) return;
    const editable = sides[0].heat.maps.some((map) => map.grid && map.ranges);
    const withArea = sides.some((side) => side.heat.maps.some((map) => map.legendStats && !map.legendStats.cumulative && Number.isFinite(map.legendStats.evaluatedAreaM2)));
    if (withArea || editable) {
      const tools = el("div", { class: "legend-tools" });
      if (withArea) {
        tools.append(el("select", { id: "area-display", "aria-label": "Show in the legend", on: { change: (e) => { state.areaDisplay = e.target.value; legend(); } } },
          ...AREA_DISPLAYS.map(([id, label]) => el("option", { value: id, text: label, selected: state.areaDisplay === id ? "" : null }))));
      }
      if (editable) {
        const metric = sides[0].heat.metric;
        tools.append(el("button", { type: "button", id: "edit-thresholds", class: state.editing ? "active" : null, "aria-expanded": String(Boolean(state.editing)),
          text: "Edit thresholds", on: { click: () => { state.editing = state.editing ? null : startDraft(metric); legend(); } } }));
      }
      legendBox.append(tools);
    }
    if (state.editing) {
      thresholdEditor();
      return;
    }
    // compare: one block per half, each with its own map's shares
    sides.forEach((side, i) => legendFor(side.heat, sides.length > 1 ? `${i ? "Right" : "Left"}: ${sideName(side.heat)}` : side.heat.label));
  }
  function legendFor(h, title) {
    legendBox.append(el("small", { class: "legend-title", text: title }));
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
        ? evaluatedArea ? (stats[0].cumulative ? "% of evaluated area at or above the lower edge" : "% of evaluated area in each band") : "No evaluated area in this view."
        : sampleCount ? "% of receiver samples at or above each threshold" : "No receiver samples in this view.";
      legendBox.append(el("small", { text: description }));
    }
    if (stats[0]?.smooth) {
      const stops = (first.legend || []).filter((row) => Number.isFinite(row.min)).toReversed();
      if (stops.length > 1) {
        const min = stops[0].min;
        const span = stops[stops.length - 1].min - min;
        const swatches = stops.map((row) => row.color + " " + (100 * (row.min - min) / span) + "%");
        legendBox.append(el("div", { "aria-hidden": "true",
          style: "height:9px;margin:6px 0;border-radius:3px;background:linear-gradient(to right," + swatches.join(",") + ")" }));
      }
    }
    const areaShare = (area) => ` (${((100 * area) / evaluatedArea).toFixed(1)}%)`;
    // Wi-Fi: the area in each band, as a bar with its name, percentage and (optionally) m² / sq ft
    if (evaluatedArea && !stats[0].cumulative && (first.legend || []).every((item) => Number.isFinite(item.areaM2))) {
      const row = (color, label, name, area) => {
        const pct = (100 * area) / evaluatedArea;
        const value = `${pct.toFixed(1)}%${state.areaDisplay !== "pct" ? ` · ${formatBandArea(area, state.areaDisplay)}` : ""}`;
        legendBox.append(el("div", { class: "band-share" },
          el("div", { class: "band-share-head" },
            el("span", { class: "band-share-range" }, el("span", { class: "swatch", style: `background:${color}` }), label),
            name ? el("span", { class: "band-share-name", style: Object.entries(badgeColors(color)).map(([k, v]) => `${k}:${v}`).join(";"), text: name }) : null,
            el("span", { class: "band-share-value", text: value })),
          el("div", { class: "band-share-bar" }, el("span", { style: `width:${Math.min(100, pct)}%;background:${color}` }))));
      };
      for (const [i, item] of first.legend.entries())
        row(item.color, item.label, item.name, maps.reduce((sum, map) => sum + (map.legend[i]?.areaM2 || 0), 0));
      const noSignalArea = stats.reduce((sum, row) => sum + (row.noSignalAreaM2 || 0), 0);
      if (noSignalArea > 0) row("#828f96", "No signal", null, noSignalArea);
      legendBox.append(el("small", { text: `Total evaluated area: ${formatBandArea(evaluatedArea, state.areaDisplay === "ft" ? "ft" : "m")}` }));
      if (Number.isFinite(first.legendStats?.target)) legendBox.append(el("small", { text: `Target: ${first.legendStats.target} ${first.legendStats.unit}` }));
      if (first.note) legendBox.append(el("small", { text: first.note }));
      return;
    }
    for (const [i, item] of (first.legend || []).entries()) {
      let share = "";
      if (evaluatedArea && (!stats[0].cumulative || Number.isFinite(item.areaM2))) {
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
  // ---- thresholds: the bands of one KPI, applied to every map of that KPI (all bands, designs and floors) ----
  const toRanges = (list) => (list || []).map((r) => ({ ...r, min: r.min ?? -Infinity, max: r.max ?? Infinity }));
  const rangesOf = (metric) => state.thresholds?.[metric] || toRanges(state.heatmaps.find((h) => h.metric === metric)?.maps.find((m) => m.ranges)?.ranges);
  function startDraft(metric) {
    return { metric, error: "", ...thresholdDraft(rangesOf(metric)) };
  }
  // a map in other bands: its texture redrawn from the raw values, its legend recounted with the cells' area shares
  function recolour(heatmap, ranges) {
    const hex = (c) => { const n = parseInt(String(c).replace("#", ""), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
    const colours = ranges.map((r) => hex(r.color));
    for (const mesh of heatmap.meshes) {
      const data = mesh.userData;
      const { grid } = data;
      if (!grid) continue;
      const nx = grid.nx, nz = grid.values.length / nx, cell = grid.cellSizeM ** 2;
      const canvas = document.createElement("canvas");
      canvas.width = nx;
      canvas.height = nz;
      const ctx = canvas.getContext("2d");
      const img = ctx.createImageData(nx, nz);
      const area = ranges.map(() => 0);
      let evaluated = 0, noSignal = 0;
      grid.values.forEach((v, i) => {
        const a = ((grid.weights[i] || 0) / 16) * cell;
        if (a > 0) evaluated += a;
        if (v == null) { if (a > 0) noSignal += a; return; }
        const band = bandIndexOf(v, ranges);
        if (a > 0) area[band] += a;
        img.data.set([...colours[band], 215], i * 4);
      });
      ctx.putImageData(img, 0, 0);
      const texture = new THREE.CanvasTexture(canvas);
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.NearestFilter;
      texture.colorSpace = THREE.SRGBColorSpace;
      mesh.material.map?.dispose();
      mesh.material.map = texture;
      mesh.material.needsUpdate = true;
      const unit = data.legendStats?.unit || "";
      data.legend = ranges.map((r, i) => ({ color: r.color, min: Number.isFinite(r.min) ? r.min : null, max: Number.isFinite(r.max) ? r.max : null,
        name: r.name || null, label: bandRangeLabel(r, unit), areaM2: area[i] })).reverse();
      data.legendStats = { ...data.legendStats, evaluatedAreaM2: evaluated, noSignalAreaM2: noSignal, cumulative: false };
    }
  }
  function applyThresholds(metric, ranges) {
    state.thresholds = { ...state.thresholds, [metric]: ranges };
    for (const h of state.heatmaps.filter((x) => x.metric === metric)) recolour(h, ranges);
  }
  // the editor: rows from the highest band down; "+" splits a band (the new one takes its upper part), "×" removes one
  function thresholdEditor() {
    const d = state.editing;
    const unit = d.metric === "rssi" ? "dBm" : "dB";
    const box = el("div", { class: "threshold-editor" }, el("small", { text: `${(KPI_NAMES[d.metric] || d.metric).replace(/ \(.*\)/, "")} bands (${unit}), highest first. They apply to every ${(KPI_NAMES[d.metric] || d.metric).replace(/ \(.*\)/, "")} map in this model.` }));
    const set = (next) => { state.editing = { ...d, ...next, error: "" }; legend(); };
    const edge = (index, label) => index < 0 || index >= d.edges.length
      ? el("input", { disabled: "", "aria-label": label, placeholder: index < 0 ? "−∞" : "+∞" })
      : el("input", { type: "text", inputmode: "decimal", "aria-label": label, value: d.edges[index],
        on: { change: (e) => set({ edges: d.edges.map((v, i) => (i === index ? e.target.value : v)) }) } });
    for (const i of d.colors.map((_, k) => k).reverse()) {
      box.append(el("div", { class: "threshold-row" },
        el("input", { type: "color", value: d.colors[i], "aria-label": `Band ${i + 1} colour`, on: { change: (e) => set({ colors: d.colors.map((v, k) => (k === i ? e.target.value : v)) }) } }),
        el("input", { type: "text", class: "threshold-name", maxlength: "24", placeholder: "Name", value: d.names[i] || "", "aria-label": `Band ${i + 1} name`,
          on: { change: (e) => set({ names: d.names.map((v, k) => (k === i ? e.target.value : v)) }) } }),
        edge(i - 1, `Band ${i + 1} lower threshold`), el("span", { text: "to" }), edge(i, `Band ${i + 1} upper threshold`),
        el("button", { type: "button", title: "Add a band: splits this one", "aria-label": `Add a band above band ${i + 1}`, text: "+", on: { click: () => set(splitDraftBand(d, i)) } }),
        el("button", { type: "button", "aria-label": `Remove band ${i + 1}`, text: "×", disabled: d.colors.length <= 2 ? "" : null,
          on: { click: () => set({ colors: d.colors.filter((_, k) => k !== i), names: d.names.filter((_, k) => k !== i), edges: d.edges.filter((_, k) => k !== Math.min(i, d.edges.length - 1)) }) } })));
    }
    if (d.error) box.append(el("p", { class: "threshold-error", role: "alert", text: d.error }));
    const exported = () => toRanges(state.heatmaps.find((h) => h.metric === d.metric)?.maps.find((m) => m.ranges)?.ranges);
    box.append(el("div", { class: "buttons" },
      el("button", { type: "button", id: "apply-thresholds", text: "Apply", on: { click: () => {
        try {
          applyThresholds(d.metric, validateThresholdDraft(d));
          state.editing = null;
          apply();
        } catch (err) {
          state.editing = { ...d, error: err.message };
          legend();
        }
      } } }),
      el("button", { type: "button", text: "Report's bands", title: "Back to the bands the report was exported with",
        on: { click: () => { state.editing = { ...d, ...thresholdDraft(exported()), error: "" }; legend(); } } }),
      el("button", { type: "button", text: "Cancel", on: { click: () => { state.editing = null; legend(); } } })));
    legendBox.append(box);
  }
  function rfLegend() {
    rfLegendBox.replaceChildren();
    rfLegendBox.append(el("strong", { text: state.root?.userData.network === "wifi" ? "Wi-Fi equipment legend" : "RF equipment legend" }));
    // counted in the design on screen (current, or the band's optimised design), not both together
    const side = state.root ? viewSides()[0] : null;
    const inDesign = (o) => o.userData.variant === "optimised" ? side?.variant === "optimised" && o.userData.band === side.band
      : o.userData.variant === "current" ? side?.variant !== "optimised" : true;
    for (const [id, label] of DEVICE_TYPES) {
      const present = [];
      state.root?.traverse((o) => { if (o.userData?.deviceType === id && inDesign(o)) present.push(o); });
      if (!present.length) continue;
      const control = el("input", { type: "checkbox", checked: state.deviceTypes.has(id) ? "" : null, "aria-label": `Show ${label.toLowerCase()}`,
        on: { change: (e) => { if (e.target.checked) state.deviceTypes.add(id); else state.deviceTypes.delete(id); apply(); } } });
      const item = el("label", { class: `rf-legend-item${state.deviceTypes.has(id) ? "" : " is-off"}`, title: `Show or hide ${label.toLowerCase()}` }, control, ` ${label} (${present.length})`);
      rfLegendBox.append(item);
    }
  }
  // The Wi-Fi map choice: KPI, band and design (current / optimised), each its own drop-down. A combination the
  // model does not have is not offered; changing one choice keeps the others where it can.
  const KPI_NAMES = { rssi: "RSSI (dBm)", snr: "SNR (dB)", rsrp: "RSRP (dBm)", sinr: "SINR (dB)" };
  const DESIGN_NAMES = { current: "Current design", optimised: "Optimised design" };
  const designOf = (h) => (h.variant === "optimised" ? "optimised" : "current");
  const uniq = (list) => [...new Set(list)];
  const sideName = (h) => !h ? "No heatmap" : h.band && h.metric
    ? `${DESIGN_NAMES[designOf(h)]} · ${h.band} GHz · ${KPI_NAMES[h.metric] || h.metric.toUpperCase()}` : h.label;
  // two slots: "left" (the main map, also the only one without compare) and "right" (the right half in compare)
  const slotKey = { left: "heatmap", right: "compareRight" };
  const choiceSelects = { left: {}, right: {} };
  const choiceBoxes = {};
  function heatmapChoices(slot) {
    const box = el("fieldset", { class: "heatmap-choices" }, el("legend", { text: "Heatmap" }));
    choiceBoxes[slot] = box;
    box.dataset.section = slot === "left" ? "heatmap" : "right-view";
    const prefix = slot === "left" ? "heatmap" : "right";
    const make = (id, label, change) => {
      const select = el("select", { id: `${prefix}-${id}`, "aria-label": `${slot === "right" ? "Right view " : ""}${label}`, on: { change } });
      choiceSelects[slot][id] = select;
      box.append(el("label", { class: "heatmap-choice" }, el("span", { text: label }), select));
    };
    const pick = (want) => {
      const now = heatOf(state[slotKey[slot]]);
      const base = { metric: now?.metric, band: now?.band, design: now ? designOf(now) : "current", ...want };
      // the exact combination, else the closest one that keeps what was just chosen
      const score = (h) => (h.metric === base.metric ? 4 : 0) + (h.band === base.band ? 2 : 0) + (designOf(h) === base.design ? 1 : 0);
      const keep = Object.keys(want)[0];
      const fits = state.heatmaps.filter((h) => keep === "design" ? designOf(h) === want.design : h[keep] === want[keep]);
      const best = [...fits].sort((a, b) => score(b) - score(a))[0];
      state[slotKey[slot]] = best?.key ?? null;
      apply();
    };
    make("kpi", "KPI", (e) => {
      if (!e.target.value) { state[slotKey[slot]] = null; apply(); return; }
      pick({ metric: e.target.value });
    });
    make("band", "Band", (e) => pick({ band: e.target.value }));
    make("design", "Design", (e) => pick({ design: e.target.value }));
    return box;
  }
  // a model whose maps have no band / KPI (cellular): the right half picks from the one list of maps
  function rightListChoice() {
    const box = el("fieldset", { class: "heatmap-choices" }, el("legend", { text: "Right view" }));
    choiceBoxes.right = box;
    box.dataset.section = "right-view";
    const select = el("select", { id: "heatmap-right", "aria-label": "Right view heatmap", on: { change: (e) => { state.compareRight = e.target.value || null; apply(); } } });
    choiceSelects.right.list = select;
    box.append(select);
    return box;
  }
  // the drop-downs show the chosen map; each lists only what exists with the other two choices
  function syncHeatmapChoices() {
    const comparing = viewSides().length > 1;
    if (choiceBoxes.left) choiceBoxes.left.querySelector("legend").textContent = comparing ? "Left view" : "Heatmap";
    if (choiceBoxes.right) {
      choiceBoxes.right.hidden = !comparing;
      choiceBoxes.right.querySelector("legend").textContent = "Right view";
    }
    if (choiceSelects.right.list) {
      choiceSelects.right.list.replaceChildren(...state.heatmaps.map((h) => el("option", { value: h.key, text: h.label })));
      choiceSelects.right.list.value = state.compareRight ?? "";
    }
    for (const slot of ["left", "right"]) {
      const selects = choiceSelects[slot];
      if (!selects.kpi) continue;
      const h = heatOf(state[slotKey[slot]]);
      const fill = (select, values, name, value, none) => {
        select.replaceChildren(...(none ? [el("option", { value: "", text: none })] : []),
          ...values.map((v) => el("option", { value: v, text: name(v) })));
        select.value = value ?? "";
      };
      const all = state.heatmaps;
      fill(selects.kpi, uniq(all.map((x) => x.metric)), (v) => KPI_NAMES[v] || v.toUpperCase(), h?.metric, slot === "left" ? "No heatmap" : null);
      const bands = uniq(all.filter((x) => !h || x.metric === h.metric).map((x) => x.band)).sort((a, b) => Number(a) - Number(b));
      fill(selects.band, bands, (v) => v + " GHz", h?.band);
      const designs = uniq(all.filter((x) => !h || (x.metric === h.metric && x.band === h.band)).map(designOf));
      fill(selects.design, designs, (v) => DESIGN_NAMES[v], h ? designOf(h) : null);
      selects.band.disabled = !h || bands.length < 2;
      selects.design.disabled = !h || designs.length < 2;
    }
  }
  // "Compare": splits the view in two halves with the same camera, each with its own map and design
  const compareBox = el("label", { class: "compare", hidden: "" });
  const compareInput = el("input", { type: "checkbox", id: "compare", on: { change: (e) => {
    state.compare = e.target.checked;
    if (state.compare && !heatOf(state.compareRight)) state.compareRight = defaultRight();
    apply();
  } } });
  compareBox.append(compareInput, " Compare (split view): left | right, each with its own map");
  function compareControl() {
    compareBox.hidden = !canCompare() || !heatOf(state.heatmap);
    compareInput.checked = state.compare && !compareBox.hidden;
  }
  function select(object) {
    // an AP symbol has several materials (rim + faces): its lit rim carries the highlight
    const lit = (o) => [o?.material, ...(o?.children || []).map((c) => c.material)].flat().find((m) => m?.emissive);
    if (lit(state.selected)) lit(state.selected).emissive.set(state.selected.userData.__emissive || "#000000");
    state.selected = object;
    if (!object) {
      info.textContent = "Click equipment or a cable for its details.";
      return;
    }
    if (lit(object)) {
      object.userData.__emissive = `#${lit(object).emissive.getHexString()}`;
      lit(object).emissive.set("#ff8a00");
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

  // Every panel section opens and closes from its title, so the part you need is in view without scrolling.
  function toggleSection(id) {
    if (state.collapsed.has(id)) state.collapsed.delete(id);
    else state.collapsed.add(id);
    try { localStorage.setItem("viewerCollapsed", JSON.stringify([...state.collapsed])); } catch { /* file:// without storage */ }
  }
  function collapsible(fieldset, id) {
    const title = fieldset.querySelector(":scope > legend");
    if (!title) return;
    const sync = () => {
      const closed = state.collapsed.has(id);
      fieldset.classList.toggle("collapsed", closed);
      title.setAttribute("aria-expanded", String(!closed));
    };
    title.classList.add("section-toggle");
    title.setAttribute("role", "button");
    title.setAttribute("tabindex", "0");
    title.title = "Show or hide this section";
    const flip = () => { toggleSection(id); sync(); };
    title.addEventListener("click", flip);
    title.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flip(); } });
    sync();
  }
  try { for (const id of JSON.parse(localStorage.getItem("viewerCollapsed") || "[]")) state.collapsed.add(id); } catch { /* none kept */ }
  function buildPanel() {
    panel.replaceChildren();
    choiceSelects.left = {};
    choiceSelects.right = {};
    delete choiceBoxes.left;
    delete choiceBoxes.right;
    const floorSel = el("select", { id: "floor", on: { change: (e) => { state.floor = e.target.value; apply(); fit(); } } },
      el("option", { value: "all", text: "All floors" }), ...state.floors.map((f) => el("option", { value: f.id, text: f.name })));
    const explode = el("input", { type: "checkbox", id: "exploded", on: { change: (e) => { state.exploded = e.target.checked; apply(); fit(); } } });
    const heat = el("select", { id: "heatmap", on: { change: (e) => { state.heatmap = e.target.value || null; apply(); } } },
      el("option", { value: "", text: "No heatmap" }), ...state.heatmaps.map((h) => el("option", { value: h.key, text: h.label })));
    // Wi-Fi maps carry their band, design and KPI: three separate choices instead of one long mixed list
    // (the list above stays, hidden, as the single source of the chosen map)
    const split = state.heatmaps.length > 0 && state.heatmaps.every((h) => h.band && h.metric);
    const heatChoices = split ? heatmapChoices("left") : null;
    const rightChoices = split ? heatmapChoices("right") : rightListChoice();
    if (split) heat.hidden = true;
    const labelMode = el("select", { id: "label-mode", "aria-label": "Equipment label mode", on: { change: (e) => {
      state.labelMode = e.target.value;
      for (const sprite of state.labelSprites) paintLabel(sprite, labelText(sprite.userData.labelFor.userData));
      updateLabels();
    } } }, el("option", { value: "off", text: "Off" }), el("option", { value: "id", text: "Equipment ID" }),
      el("option", { value: "type", text: state.root.userData.network === "wifi" ? "ID + type" : "ID + type / rating", selected: "" }), el("option", { value: "model", text: "ID + model" }));
    const labelSize = el("input", { type: "range", min: "0.7", max: "1.5", step: "0.1", value: "1", "aria-label": "Label size", on: { input: (e) => { state.labelSize = Number(e.target.value); updateLabels(); } } });
    const groups = new Set(state.labelSprites.map((sprite) => labelGroup(sprite.userData.labelFor.userData || {})));
    const wifiModel = state.root.userData.network === "wifi";
    const labelChecks = [["labelWifi", "Show Wi-Fi AP labels"], ["labelRacks", "Show rack labels"], ["labelAntennas", "Show antenna labels"],
      ["labelPassive", "Show passive device labels"], ["labelBts", "Show BTS labels"], ["labelRisers", "Show riser labels"],
      ["labelCables", wifiModel ? "Show cable lengths" : "Show cable labels"]]
      .filter(([key]) => groups.has(key))
      .map(([key, text]) => el("label", {}, el("input", { type: "checkbox", checked: state[key] ? "" : null, on: { change: (e) => { state[key] = e.target.checked; updateLabels(); } } }), ` ${text}`));
    const layers = LAYERS.map(([id, label]) => el("label", {}, el("input", { type: "checkbox", checked: "", "data-layer": id,
      on: { change: (e) => { if (e.target.checked) state.layers.add(id); else state.layers.delete(id); apply(); } } }), ` ${label}`));
    const shot = el("button", { type: "button", id: "screenshot", on: { click: () => {
      renderAll();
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
      el("fieldset", {}, el("legend", { text: wifiModel ? "Wi-Fi equipment" : "RF Equipment Legend" }), rfLegendBox),
      split ? heatChoices : el("label", {}, "Heatmap ", heat),
      ...(split ? [heat] : []),
      compareBox,
      rightChoices,
      legendBox,
      el("div", { class: "buttons" }, el("button", { type: "button", id: "fit", on: { click: fit }, text: "Fit view" }), shot),
      info,
      el("small", { class: "note", text: state.root.userData.note || "" }),
    );
    for (const fieldset of panel.querySelectorAll("fieldset"))
      collapsible(fieldset, fieldset.dataset.section || fieldset.querySelector(":scope > legend")?.textContent.trim().toLowerCase() || "section");
  }

  const ray = new THREE.Raycaster();
  ray.params.Line = { threshold: 0.15 };
  let down = null;
  renderer.domElement.addEventListener("pointerdown", (e) => (down = [e.clientX, e.clientY]));
  renderer.domElement.addEventListener("pointerup", (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4 || !state.root) return;
    const r = renderer.domElement.getBoundingClientRect();
    // side by side: pick in the half that was clicked, with that half's design shown
    const ports = viewports();
    const port = ports.find((p) => e.clientX - r.left >= p.x && e.clientX - r.left < p.x + p.width) || ports[0];
    if (ports.length > 1) {
      showSide(port.side);
      camera.aspect = port.width / port.height;
      camera.updateProjectionMatrix();
    }
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left - port.x) / port.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const partOf = (o) => { for (let p = o; p; p = p.parent) if (p.userData?.layer) return p; return o; };
    const hit = ray.intersectObject(state.root, true).find((h) => {
      let o = h.object, visible = true;
      for (let p = o; p; p = p.parent) visible = visible && p.visible;
      return visible && !h.object.isSprite && ["equipment", "cables"].includes(partOf(o).userData.layer);
    });
    select(hit ? partOf(hit.object) : null);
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
          const { heatmapKey: key, label, band = null, variant = null, metric = null } = o.userData;
          let heatmap = state.heatmaps.find((h) => h.key === key);
          if (!heatmap) {
            heatmap = { key, label, band, variant, metric, maps: [], meshes: [] };
            state.heatmaps.push(heatmap);
          }
          heatmap.maps.push(o.userData);
          if (o.isMesh) heatmap.meshes.push(o);
          if (o.isMesh && o.material) {
            o.material.transparent = true;
            o.material.depthWrite = false;
          }
        }
        if (o.userData.kind === "equipment" || o.userData.kind === "cable") addObjectLabel(o);
      });
      state.floors.sort((a, b) => a.elevation - b.elevation);
      // a Wi-Fi model has few cables: their lengths are shown from the start
      state.labelCables = root.userData.network === "wifi";
      state.heatmap = state.heatmaps[0]?.key || null;
      state.compareRight = null;
      state.areaDisplay = root.userData.areaUnit === "ft" ? "ft" : "m";
      state.thresholds = {};
      state.editing = null;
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
