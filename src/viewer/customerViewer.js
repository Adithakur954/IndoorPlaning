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
import { splitDraftBand, thresholdDraft, validateThresholdDraft } from "../utils/thresholdDraft.js";
import { chooseHeatmap, designOf, frequencyKey, frequencyLabel, metricUnit, rasteriseGrid, thresholdScope, vocabulary } from "./presentation.js";
import { shaftTubeGeometry } from "../infra/export/shaftGeometry.js";
import { equipmentIconCanvas, equipmentSymbolDescriptor } from "./equipmentIcons.js";
import { isAntenna, powerCarrierKey, powerCarriers, powerFilterResults } from "./powerFilter.js";

const LAYERS = [
  ["slabs", "Floor slabs"],
  ["walls", "Walls"],
  ["equipment", "Equipment"],
  ["cables", "Cables"],
  ["heatmap", "Heatmap"],
  ["pathways", "Vertical pathways"],
];
const DEVICE_TYPES = [
  ["access-point", "Wi-Fi access points"], ["rack", "Equipment racks"],
  ["antenna", "Omni antennas"], ["panel-antenna", "Panel antennas"], ["splitter", "Splitters"],
  ["coupler", "Couplers"], ["combiner", "Combiners"], ["source", "BTS sources"],
  ["other-passive", "Other passive equipment"], ["active-equipment", "Active equipment"],
  ["cable-tray", "Cable trays"], ["ethernet-cable", "Ethernet cables"], ["feeder-cable", "Feeder cables"], ["jumper", "Jumpers"], ["riser", "Riser floor entries"], ["riser-cable", "Riser cables"],
  ["wifi-riser-path", "Wi-Fi cable risers"], ["wifi-floor-entry", "Wi-Fi riser floor entries"],
  ["rf-shaft-path", "DAS feeder shaft paths"], ["rf-floor-entry", "DAS shaft floor entries"],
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
    compare: false, compareRight: null, sideTitles: [], areaDisplay: "m", editing: null, collapsed: new Set(),
    closed:new Set(),routes:[],surface:"smooth",colouring:"project",
    equipmentObjects:[],equipmentSprites:[],symbolTextures:new Map(),showSymbols:true,symbolSize:26,powerMatchIds:new Set(),
    powerFilter:{metric:"eirpDbm",carrier:"",sector:"all",operator:"all",low:"",high:""},powerHighlights:true };
  const network = () => state.root?.userData.network === "wifi" ? "wifi" : "cellular";
  const words = () => vocabulary(network());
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
      updateEquipmentSymbols(ports[0]);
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
      updateEquipmentSymbols(port);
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
    if (data.kind === "pathway") return "labelRisers";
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
    if(data.offsetGuide)return;
    if (!["equipment", "cable", "pathway"].includes(data.kind)) return;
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
    if (data.routeKind === "shaft") {
      sprite.position.copy(new THREE.Box3().setFromBufferAttribute(object.geometry.attributes.position).getCenter(new THREE.Vector3()));
    } else if (data.kind === "cable" && object.geometry?.attributes?.position) {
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
      if (state.floor === "all" && distance > size * 0.42 && object !== selected && !data.wifi && !data.wifiCable && data.kind !== "pathway" && data.deviceType !== "rack") { sprite.visible = false; continue; }
      const px = distance * 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / Math.max(1, rect.height);
      // the label keeps its canvas's shape: 24 px high, as wide as its text
      const height = 24 * state.labelSize;
      const width = sprite.userData.labelWidth * height;
      sprite.scale.set(px * width, px * height, 1);
      const projected = world.project(camera);
      const x = (projected.x + 1) * rect.width / 2, y = (1 - projected.y) * rect.height / 2;
      // the label's screen box (a label drawn above its point has its centre below it: sprite.center)
      const base = data.kind==="equipment"&&!data.wifi&&data.deviceType!=="rack"&&state.showSymbols
        ? -(state.symbolSize*(object===selected?1.25:1)/2+6)/height : (sprite.userData.baseCy ??= sprite.center.y);
      const boxAt = (cy) => ({ x1: x - width / 2, x2: x + width / 2, y1: y - (1 - cy) * height, y2: y + cy * height });
      const collides = (box) => occupied.some((b) => box.x1 < b.x2 + 5 && box.x2 + 5 > b.x1 && box.y1 < b.y2 + 3 && box.y2 + 3 > b.y1);
      // Wi-Fi labels (APs, racks, Ethernet lengths) are few and all wanted: one that would overlap another is
      // moved up or down beside it instead of being hidden; other labels are hidden on overlap, as before
      const keep = object===selected || data.wifi || data.wifiCable || data.deviceType === "rack";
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

  function addEquipmentSymbol(object){
    const data=object.userData;
    if(data.kind!=="equipment"||data.wifi||data.deviceType==="rack")return;
    const shape=object.geometry?object:object.children.find(c=>c.geometry);
    if(!shape)return;
    shape.geometry.computeBoundingBox();
    const sprite=new THREE.Sprite(new THREE.SpriteMaterial({transparent:true,depthTest:false,depthWrite:false}));
    sprite.position.copy(shape.geometry.boundingBox.getCenter(new THREE.Vector3()));
    sprite.userData={symbolFor:object};sprite.renderOrder=90;
    object.add(sprite);state.equipmentSprites.push(sprite);
  }
  function updateEquipmentSymbols(port){
    const height=port?.height||size().h;
    for(const sprite of state.equipmentSprites){
      const object=sprite.userData.symbolFor,data=object.userData;
      let visible=state.showSymbols;for(let p=object;p;p=p.parent)visible=visible&&p.visible;
      sprite.visible=visible;if(!visible)continue;
      const selected=state.selected===object,matched=state.powerHighlights&&state.powerFilter.operator!=="all"&&state.powerMatchIds.has(data.id);
      const key=JSON.stringify([equipmentSymbolDescriptor(data),selected,matched]);
      if(sprite.userData.iconKey!==key){
        let texture=state.symbolTextures.get(key);
        if(!texture){texture=new THREE.CanvasTexture(equipmentIconCanvas(data,{selected,matched}));texture.colorSpace=THREE.SRGBColorSpace;state.symbolTextures.set(key,texture);}
        sprite.material.map=texture;sprite.material.needsUpdate=true;sprite.userData.iconKey=key;
      }
      const world=sprite.getWorldPosition(new THREE.Vector3());
      const projected=world.clone().project(camera);
      sprite.visible=projected.z>-1&&projected.z<1;
      const px=camera.position.distanceTo(world)*2*Math.tan(THREE.MathUtils.degToRad(camera.fov/2))/Math.max(1,height);
      const diameter=state.symbolSize*(selected?1.25:matched?1.1:1);
      sprite.scale.set(px*diameter,px*diameter,1);sprite.renderOrder=selected?110:matched?105:90;
    }
  }

  // What one view shows: a heatmap, and the Wi-Fi design (current, or one band's optimised design) that goes with it.
  const heatOf = (key) => state.heatmaps.find((x) => x.key === key) || null;
  const sideFor = (heat) => ({ heatmapKey: heat?.key ?? null, variant: heat?.variant === "optimised" ? "optimised" : "current", band: heat?.band ?? null, heat });
  // Compare: the left half shows the main choice, the right half its own choice (any KPI, band or design the model
  // holds: current 2.4 vs optimised 5 GHz, 2.4 vs 5 GHz of one design, ...). Offered when there are two maps or more.
  const canCompare = () => state.heatmaps.length > 0;
  // the right half's first map: the optimised design of the same band and KPI, else the other band, else any other map
  function defaultRight() {
    const h = heatOf(state.heatmap);
    const others = state.heatmaps.filter((x) => x.key !== h?.key);
    const score = (x) => (x.metric === h?.metric ? 4 : 0) + (x.band === h?.band && x.variant === "optimised" ? 2 : 0) + (x.variant !== "optimised" ? 1 : 0);
    return [...others].sort((a, b) => score(b) - score(a))[0]?.key ?? h?.key ?? null;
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
      if (o.userData.servedFloorIds?.length && state.floor !== "all") on = on && o.userData.servedFloorIds.includes(state.floor);
      if (layer === "heatmap") on = on && o.userData.heatmapKey === side.heatmapKey;
      if (o.userData?.deviceType) on = on && state.deviceTypes.has(o.userData.deviceType);
      if (o.userData?.pathDeviceType) on = on && state.deviceTypes.has(o.userData.pathDeviceType);
      // Wi-Fi APs and their cables: the design of this view only
      if (layer !== "heatmap" && o.userData.variant === "optimised") on = on && side.variant === "optimised" && o.userData.band === side.band;
      else if (layer !== "heatmap" && o.userData.variant === "current") on = on && side.variant !== "optimised";
      o.visible = on;
    });
  }
  function apply() {
    if (!state.root) return;
    state.floors.forEach((f, i) => {
      f.object.visible = state.floor === "all" || state.floor === f.id;
      f.object.position.y = state.exploded && state.floor === "all" ? i * state.gap : 0;
    });
    const offsets = new Map(state.floors.map((f)=>[f.id,f.object.position.y]));
    for (const object of state.routes) {
      const points = object.userData.routePoints.map((p)=>new THREE.Vector3(p.x,p.y+(offsets.get(p.floorId)||0),p.z));
      const geometry = object.userData.routeKind === "shaft"
        ? shaftTubeGeometry(points)
        : new THREE.BufferGeometry().setFromPoints(points);
      object.geometry.dispose();object.geometry=geometry;geometry.computeBoundingSphere();
      for (const sprite of object.children.filter((c)=>c.isSprite)) sprite.position.copy(object.userData.routeKind === "shaft"
        ? new THREE.Box3().setFromBufferAttribute(geometry.attributes.position).getCenter(new THREE.Vector3())
        : pointHalfway(geometry.attributes.position,object.userData.wifiCable ? .2 : .5));
    }
    const sides = viewSides();
    for (const side of sides) if (side.heat) renderHeatmap(side.heat);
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
    restoreControl();
    updatePowerResults();
  }

  function fit() {
    if (!state.root) return;
    state.root.updateMatrixWorld(true);
    const box = new THREE.Box3();
    state.root.traverse((o) => {
      let visible=o.visible;for(let p=o.parent;p;p=p.parent)visible=visible&&p.visible;
      if ((o.isMesh||o.isLine) && visible && o.geometry) {
        o.geometry.computeBoundingBox();box.union(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld));
      }
    });
    if (box.isEmpty()) box.setFromObject(state.root);
    const centre = box.getCenter(new THREE.Vector3());
    const span = box.getSize(new THREE.Vector3()).length() || 10;
    controls.target.copy(centre);
    const aspect=(sizeOfView=>sizeOfView.w/(viewSides().length*sizeOfView.h))(size());
    const halfFov=Math.min(THREE.MathUtils.degToRad(camera.fov/2),Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov/2))*aspect));
    const distance=(span/2)/Math.sin(halfFov)*1.12;
    camera.position.copy(centre).add(new THREE.Vector3(.55,.6,.75).normalize().multiplyScalar(distance));
    camera.near = span / 500;
    camera.far = span * 20;
    camera.updateProjectionMatrix();
    controls.update();
  }

  // ---- side panel ----------------------------------------------------------------------------
  const panel = document.getElementById("panel");
  const info = el("div", { class: "info", id: "info" });
  const legendBox = el("div", { class: "legend", id: "legend", "data-section":"legend" });
  const rfLegendBox = el("div", { class: "rf-legend", id: "rf-legend" });
  let powerControls=null;
  function focusEquipment(object){
    if(!object)return;
    const data=object.userData;
    if(state.floor!=="all"&&state.floor!==data.floorId){state.floor=data.floorId;document.getElementById("floor").value=state.floor;}
    state.layers.add("equipment");state.deviceTypes.add(data.deviceType);
    const layer=panel.querySelector('[data-layer="equipment"]');if(layer)layer.checked=true;
    apply();state.root.updateMatrixWorld(true);select(object);
    const center=object.getWorldPosition(new THREE.Vector3());
    const direction=camera.position.clone().sub(controls.target).normalize();
    if(!direction.lengthSq())direction.set(.55,.6,.75).normalize();
    controls.target.copy(center);camera.position.copy(center).addScaledVector(direction,6);
    camera.near=.02;camera.updateProjectionMatrix();controls.update();
  }
  function updatePowerResults(){
    if(!powerControls){state.powerMatchIds.clear();return;}
    const filter=state.powerFilter;
    const antennas=state.equipmentObjects.filter(o=>isAntenna(o.userData));
    const sectors=uniq(antennas.flatMap(o=>(o.userData.antennaPowers||[]).filter(r=>powerCarrierKey(r)===filter.carrier).map(r=>String(r.sector??"")))).filter(Boolean).sort();
    if(filter.sector!=="all"&&!sectors.includes(filter.sector))filter.sector="all";
    powerControls.sector.replaceChildren(el("option",{value:"all",text:"All sectors"}),...sectors.map(s=>el("option",{value:s,text:s})));
    powerControls.sector.value=filter.sector;
    const result=powerFilterResults(antennas.map(o=>o.userData),filter,state.floor);
    state.powerMatchIds=new Set(result.matches.map(r=>r.antenna.id));
    powerControls.status.textContent=result.error||`${result.matches.length} of ${result.total} antennas match · ${result.unavailable} unavailable`;
    powerControls.status.className=result.error?"power-error":"note";
    const previous=powerControls.antenna.value;
    powerControls.antenna.replaceChildren(el("option",{value:"",text:"Select an antenna to locate…"}),...result.matches
      .sort((a,b)=>String(a.antenna.name).localeCompare(String(b.antenna.name),undefined,{numeric:true}))
      .map(({antenna:a,values})=>el("option",{value:a.id,text:`${a.name||a.id} · ${a.floor||a.floorId} · ${values.length?values.map(v=>v.toFixed(2)).join(" / ")+" dBm":"Unavailable"}`})));
    powerControls.antenna.value=state.powerMatchIds.has(previous)?previous:"";
    powerControls.antenna.disabled=!result.matches.length;
    powerControls.low.disabled=filter.operator==="all";
    powerControls.lowLabel.firstChild.textContent=filter.operator==="between"?"Minimum (dBm)":"Value (dBm)";
    powerControls.low.setAttribute("aria-label",filter.operator==="between"?"Minimum (dBm)":"Value (dBm)");
    powerControls.highLabel.hidden=filter.operator!=="between";
  }
  function powerPanel(){
    powerControls=null;
    if(network()==="wifi")return null;
    const antennas=state.equipmentObjects.filter(o=>isAntenna(o.userData));
    if(!antennas.length)return null;
    const carriers=powerCarriers(antennas.map(o=>o.userData));
    const filter=state.powerFilter;
    if(!carriers.some(c=>c.id===filter.carrier))filter.carrier=carriers[0]?.id||"";
    const box=el("fieldset",{"data-section":"antenna-power"},el("legend",{text:"Antenna EIRP / port power"}));
    const choose=(id,label,values,value,change)=>{
      const s=el("select",{id,"aria-label":label,on:{change:e=>{change(e.target.value);updatePowerResults();}}},...values.map(([v,t])=>el("option",{value:v,text:t})));
      s.value=value;box.append(el("label",{},label,s));return s;
    };
    choose("power-metric","Metric",[["eirpDbm","Peak EIRP (dBm)"],["portDbm","Antenna input / port power (dBm)"]],filter.metric,v=>filter.metric=v);
    const carrier=choose("power-carrier","Carrier / band",carriers.map(c=>[c.id,c.label]),filter.carrier,v=>{filter.carrier=v;filter.sector="all";});
    carrier.disabled=!carriers.length;
    const sector=choose("power-sector","Sector",[["all","All sectors"]],filter.sector,v=>filter.sector=v);
    const operator=choose("power-operator","Filter",[["all","All antennas"],["below","Below (<)"],["above","Above (>)"],["between","Between (inclusive)"],["equal","Exactly (=)"]],filter.operator,v=>filter.operator=v);
    operator.disabled=!carriers.length;
    const number=(id,label,key)=>{
      const input=el("input",{id,type:"number",step:"any",value:filter[key],"aria-label":label,on:{input:e=>{filter[key]=e.target.value;updatePowerResults();}}});
      const wrapper=el("label",{},label,input);box.append(wrapper);return [input,wrapper];
    };
    const [low,lowLabel]=number("power-low","Value (dBm)","low"),[high,highLabel]=number("power-high","Maximum (dBm)","high");
    const status=el("small",{id:"power-count",role:"status"});
    const antenna=el("select",{id:"power-antenna","aria-label":"Locate antenna",on:{change:e=>focusEquipment(state.equipmentObjects.find(o=>o.userData.id===e.target.value))}});
    const highlight=el("input",{type:"checkbox",checked:state.powerHighlights?"":null,on:{change:e=>state.powerHighlights=e.target.checked}});
    box.append(status,el("label",{},"Antenna",antenna),el("label",{},highlight," Highlight filter matches"),
      el("small",{class:"note",text:carriers.length?"Matches are yellow; the selected antenna is orange. Values use this carrier/sector's exported results. Counts follow the floor selector.":"Power results are unavailable in this export. Re-export with engineering values and evaluated carrier budgets to enable filtering."}));
    powerControls={sector,status,antenna,low,lowLabel,highLabel};
    return box;
  }
  function legend() {
    legendBox.replaceChildren();
    legendBox.hidden = true;
    const sides = viewSides();
    if (!sides[0].heat || !state.layers.has("heatmap")) return;
    legendBox.hidden = false;
    if (state.closed.has("legend")) { legendBox.hidden=true;return; }
    const closed = state.collapsed.has("legend");
    legendBox.classList.toggle("collapsed", closed);
    legendBox.append(el("button", { type: "button", class: "section-toggle", "aria-expanded": String(!closed), title: closed ? "Show the legend" : "Hide the legend",
      text: "Legend", on: { click: () => { toggleSection("legend"); legend(); } } }));
    legendBox.append(sectionActions("legend",()=>legend()));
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
        const map = sides[0].heat;
        tools.append(el("button", { type: "button", id: "edit-thresholds", class: state.editing ? "active" : null, "aria-expanded": String(Boolean(state.editing)),
          text: sides.length>1?"Edit left thresholds":"Edit thresholds", on: { click: () => { state.editing = state.editing ? null : startDraft(map); legend(); } } }));
      }
      const right=sides[1]?.heat;
      if(right?.maps.some((m)=>m.grid&&m.ranges)&&thresholdScope(right,network())!==thresholdScope(sides[0].heat,network()))
        tools.append(el("button",{type:"button",id:"edit-right-thresholds",text:"Edit right thresholds",on:{click:()=>{state.editing=startDraft(right);legend();}}}));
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
    if (first.__gradient ?? stats[0]?.smooth) {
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
  const rangesOf = (map) => state.thresholds?.[thresholdScope(map,network())] || toRanges(map?.maps.find((m)=>m.ranges)?.ranges);
  function startDraft(map) {
    return { metric:map.metric,scope:thresholdScope(map,network()),mapKey:map.key,error:"",...thresholdDraft(rangesOf(map)) };
  }
  function renderHeatmap(heatmap) {
    const ranges=rangesOf(heatmap);
    if (!ranges?.length) return;
    for (const mesh of heatmap.meshes) {
      const data=mesh.userData;if(!data.grid)continue;
      const colouring=state.colouring === "project" ? (data.legendStats?.smooth||data.ranges?.some((r)=>r.smooth) ? "gradient":"bands") : state.colouring;
      const signature=JSON.stringify([state.surface,colouring,ranges]);
      if(data.__renderKey===signature)continue;
      const raster=rasteriseGrid(data.grid,ranges,{surface:state.surface,colouring});if(!raster)continue;
      const canvas=document.createElement("canvas");canvas.width=raster.width;canvas.height=raster.height;
      canvas.getContext("2d").putImageData(new ImageData(raster.data,raster.width,raster.height),0,0);
      const texture=new THREE.CanvasTexture(canvas);
      texture.magFilter=state.surface==="grid"?THREE.NearestFilter:THREE.LinearFilter;
      texture.minFilter=texture.magFilter;texture.colorSpace=THREE.SRGBColorSpace;
      mesh.material.map?.dispose();mesh.material.map=texture;mesh.material.needsUpdate=true;data.__renderKey=signature;
      data.__gradient=colouring==="gradient";
    }
  }
  // a map in other bands: its texture redrawn from the raw values, its legend recounted with the cells' area shares
  function recolour(heatmap, ranges) {
    for (const mesh of heatmap.meshes) {
      const data = mesh.userData;
      const { grid } = data;
      if (!grid) continue;
      const nx = grid.nx, nz = grid.values.length / nx, cell = grid.cellSizeM ** 2;
      const area = ranges.map(() => 0);
      const counts=ranges.map(()=>0);
      let evaluated = 0, noSignal = 0,sum=0,sampleCount=0;
      grid.values.forEach((v, i) => {
        const a = ((grid.weights?.[i] ?? 16) / 16) * cell;
        if (a > 0) evaluated += a;
        if (!Number.isFinite(v)) { if (a > 0) noSignal += a; return; }
        const band = bandIndexOf(v, ranges);
        if (a > 0) {area[band] += a;counts[band]++;sum+=v;sampleCount++;}
      });
      const unit = data.legendStats?.unit || "";
      const cumulative=Boolean(data.legendStats?.cumulative);
      data.legend = ranges.map((r, i) => ({ color: r.color, min: Number.isFinite(r.min) ? r.min : null, max: Number.isFinite(r.max) ? r.max : null,
        name: r.name || null, label: cumulative ? `≥ ${Number.isFinite(r.min)?r.min:"−∞"} ${unit}` : bandRangeLabel(r, unit),
        areaM2:cumulative?area.slice(i).reduce((a,b)=>a+b,0):area[i],countAtOrAbove:Number.isFinite(r.min)?counts.slice(i).reduce((a,b)=>a+b,0):null })).reverse();
      const original=data.legendStats||{};
      data.legendStats = { ...original,...(!cumulative||Number.isFinite(original.evaluatedAreaM2)?{evaluatedAreaM2:evaluated,noSignalAreaM2:noSignal}:{}),cumulative,
        sampleCount:Number.isFinite(original.sampleCount)?original.sampleCount:sampleCount,sum:Number.isFinite(original.sum)?original.sum:sum };
      delete data.__renderKey;
    }
  }
  function applyThresholds(scope, ranges) {
    state.thresholds = { ...state.thresholds, [scope]: ranges };
    for (const h of state.heatmaps.filter((x) => thresholdScope(x,network()) === scope)) recolour(h, ranges);
  }
  // the editor: rows from the highest band down; "+" splits a band (the new one takes its upper part), "×" removes one
  function thresholdEditor() {
    const d = state.editing;
    const unit = metricUnit(d.metric);
    const scopeText=network()==="wifi"?"all Wi-Fi bands and exported designs":frequencyLabel(heatOf(d.mapKey),network());
    const box = el("div", { class: "threshold-editor" }, el("small", { text: `${(KPI_NAMES[d.metric] || d.metric).replace(/ \(.*\)/, "")} thresholds (${unit}), highest first. Applies to ${scopeText}.` }));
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
    const exported = () => toRanges(heatOf(d.mapKey)?.maps.find((m) => m.ranges)?.ranges);
    box.append(el("div", { class: "buttons" },
      el("button", { type: "button", id: "apply-thresholds", text: "Apply", on: { click: () => {
        try {
          applyThresholds(d.scope, validateThresholdDraft(d));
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
    rfLegendBox.append(el("strong", { text: network() === "wifi" ? "Wi-Fi equipment legend" : "Cellular RF equipment legend" }));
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
      const example=present.find(o=>o.userData.kind==="equipment"&&!o.userData.wifi&&o.userData.deviceType!=="rack");
      if(example){const icon=equipmentIconCanvas(example.userData);icon.className="equipment-key-icon";icon.setAttribute("aria-hidden","true");item.insertBefore(icon,control.nextSibling);}
      rfLegendBox.append(item);
    }
  }
  // The Wi-Fi map choice: KPI, band and design (current / optimised), each its own drop-down. A combination the
  // model does not have is not offered; changing one choice keeps the others where it can.
  const KPI_NAMES = { rssi: "RSSI (dBm)", snr: "SNR (dB)", rsrp: "RSRP (dBm)", sinr: "SINR (dB)" };
  const designName = (design) => design === "optimised" ? words().optimised : words().current;
  const uniq = (list) => [...new Set(list)];
  const sideName = (h) => !h ? "No heatmap" : h.band && h.metric
    ? `${designName(designOf(h))} · ${frequencyLabel(h,network())} · ${KPI_NAMES[h.metric] || h.metric.toUpperCase()}` : h.label;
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
      const best=chooseHeatmap(state.heatmaps,now,want,network());
      state[slotKey[slot]] = best?.key ?? null;
      apply();
    };
    make("kpi", "KPI", (e) => {
      if (!e.target.value) { state[slotKey[slot]] = null; apply(); return; }
      pick({ metric: e.target.value });
    });
    make("band", words().frequency, (e) => pick({ frequency: e.target.value }));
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
    const sectionTitle=(box,text)=>{const heading=box.querySelector("legend .section-heading")||box.querySelector("legend");heading.textContent=text;};
    if (choiceBoxes.left) sectionTitle(choiceBoxes.left,comparing ? "Left view" : "Heatmap");
    if (choiceBoxes.right) {
      choiceBoxes.right.hidden = !comparing || state.closed.has("right-view");
      sectionTitle(choiceBoxes.right,"Right view");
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
      const bands = uniq(all.filter((x) => !h || x.metric === h.metric).map((x) => frequencyKey(x,network()))).sort((a,b)=>String(a).localeCompare(String(b),undefined,{numeric:true}));
      fill(selects.band, bands, (v) => frequencyLabel(all.find((m)=>frequencyKey(m,network())===v),network()), h ? frequencyKey(h,network()) : null);
      const designs = uniq(all.filter((x) => !h || (x.metric === h.metric && frequencyKey(x,network()) === frequencyKey(h,network()))).map(designOf));
      fill(selects.design, designs, designName, h ? designOf(h) : null);
      selects.band.disabled = !h || bands.length < 2;
      selects.design.disabled = !h || designs.length < 2;
    }
  }
  // "Compare": splits the view in two halves with the same camera, each with its own map and design
  const compareBox = el("label", { class: "compare", hidden: "" });
  const compareInput = el("input", { type: "checkbox", id: "compare", on: { change: (e) => {
    state.compare = e.target.checked;
    if (state.compare && !heatOf(state.compareRight)) state.compareRight = defaultRight();
    apply();fit();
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
      info.textContent = words().details;
      return;
    }
    if (lit(object)) {
      object.userData.__emissive = `#${lit(object).emissive.getHexString()}`;
      lit(object).emissive.set("#ff8a00");
    }
    const rows = Object.entries(object.userData).filter(([k, v]) => !HIDDEN_KEYS.has(k) && !k.startsWith("__") && v !== null && v !== "" && typeof v !== "object");
    info.replaceChildren(el("strong", { text: object.userData.name || object.name || "Item" }),
      el("table", {}, ...rows.map(([k, v]) => el("tr", {}, el("th", { text: k }), el("td", { text: String(v) })))));
    for(const warning of object.userData.routeWarnings||[])info.append(el("p",{class:"note",text:warning}));
    if (object.userData.antennaPowers?.length) {
      const power = (value) => Number.isFinite(value) ? `${value.toFixed(2)} dBm` : "Unavailable";
      info.append(el("table", {}, el("tr", {}, ...["Carrier / sector", "Antenna input", "Peak EIRP"].map((label) => el("th", { text: label }))),
        ...object.userData.antennaPowers.map((row) => el("tr", {}, ...[[row.carrier, row.sector].filter(Boolean).join(" / "),
          power(row.portDbm), power(row.eirpDbm)].map((value) => el("td", { text: value }))))));
    }
  }

  // Every panel section opens and closes from its title, so the part you need is in view without scrolling.
  function savePanels() {
    try { localStorage.setItem(`viewerPanels:${network()}`,JSON.stringify({collapsed:[...state.collapsed],closed:[...state.closed]})); } catch { /* offline storage may be unavailable */ }
  }
  function restoreControl() {
    const control=document.getElementById("restore-panels");
    if(control){control.hidden=!state.closed.size;control.textContent=`Restore closed sections (${state.closed.size})`;}
  }
  function sectionActions(id,onToggle) {
    return el("span",{class:"section-actions"},
      el("button",{type:"button",text:"−",title:"Minimise or expand this section","aria-label":`Minimise or expand ${id}`,
        on:{click:(e)=>{e.stopPropagation();toggleSection(id);onToggle();}}}),
      el("button",{type:"button",text:"×",title:"Close this section; restore it from Restore closed sections","aria-label":`Close ${id}`,
        on:{click:(e)=>{e.stopPropagation();state.closed.add(id);savePanels();panel.querySelector(`[data-section="${id}"]`)?.setAttribute("hidden","");restoreControl();}}}));
  }
  function toggleSection(id) {
    if (state.collapsed.has(id)) state.collapsed.delete(id);
    else state.collapsed.add(id);
    savePanels();
  }
  function collapsible(fieldset, id) {
    const title = fieldset.querySelector(":scope > legend");
    if (!title) return;
    fieldset.dataset.section=id;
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
    const text=title.textContent;
    title.replaceChildren(el("span",{class:"section-heading",text}),sectionActions(id,sync));
    if(state.closed.has(id))fieldset.hidden=true;
    sync();
  }
  function buildPanel() {
    panel.replaceChildren();
    choiceSelects.left = {};
    choiceSelects.right = {};
    delete choiceBoxes.left;
    delete choiceBoxes.right;
    const floorSel = el("select", { id: "floor", on: { change: (e) => { state.floor = e.target.value; apply(); fit(); } } },
      el("option", { value: "all", text: "All floors" }), ...state.floors.map((f) => el("option", { value: f.id, text: f.name })));
    const explode = el("input", { type: "checkbox", id: "exploded", on: { change: (e) => { state.exploded = e.target.checked; apply(); fit(); } } });
    floorSel.value=state.floor;explode.checked=state.exploded;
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
    labelMode.value=state.labelMode;labelSize.value=String(state.labelSize);
    const groups = new Set(state.labelSprites.map((sprite) => labelGroup(sprite.userData.labelFor.userData || {})));
    const wifiModel = state.root.userData.network === "wifi";
    const labelChecks = [["labelWifi", "Show Wi-Fi AP labels"], ["labelRacks", "Show rack labels"], ["labelAntennas", "Show antenna labels"],
      ["labelPassive", "Show passive device labels"], ["labelBts", "Show BTS labels"], ["labelRisers", wifiModel?"Show Wi-Fi riser labels":"Show DAS shaft/riser labels"],
      ["labelCables", wifiModel ? "Show cable lengths" : "Show cable labels"]]
      .filter(([key]) => groups.has(key))
      .map(([key, text]) => el("label", {}, el("input", { type: "checkbox", checked: state[key] ? "" : null, on: { change: (e) => { state[key] = e.target.checked; updateLabels(); } } }), ` ${text}`));
    const layers = LAYERS.map(([id, label]) => el("label", {}, el("input", { type: "checkbox", checked:state.layers.has(id)?"":null, "data-layer": id,
      on: { change: (e) => { if (e.target.checked) state.layers.add(id); else state.layers.delete(id); apply(); } } }), ` ${id==="pathways"?words().pathway:id==="equipment"?words().equipment:id==="cables"?(wifiModel?"Ethernet cables":"RF feeders / jumpers"):label}`));
    const canStyle=state.heatmaps.some((h)=>h.maps.some((m)=>m.grid&&m.ranges?.length));
    const appearance=el("fieldset",{"data-section":"appearance"},el("legend",{text:"Prediction appearance"}));
    const styleChoice=(id,label,choices,value,onChange)=>{
      const s=el("select",{id,"aria-label":label,disabled:canStyle?null:"",on:{change:(e)=>{onChange(e.target.value);apply();}}},
        ...choices.map(([v,text])=>el("option",{value:v,text})));s.value=value;
      appearance.append(el("label",{},label,s));
    };
    styleChoice("heatmap-surface","Surface",[["smooth","Smooth surface"],["grid","Receiver grid"]],state.surface,(v)=>state.surface=v);
    styleChoice("heatmap-colouring","Colouring",[["project","Exported project colours"],["gradient","Smooth gradient"],["bands","Discrete bands"]],state.colouring,(v)=>state.colouring=v);
    appearance.append(el("small",{class:"note",text:canStyle?"Display only: saved samples, thresholds and coverage statistics remain authoritative.":"Re-export this model with saved values and colour ranges to enable appearance and threshold editing."}));
    const pathways=el("fieldset",{"data-section":"pathways"},el("legend",{text:words().pathway}));
    const shafts=[];state.root.traverse((o)=>{if(o.userData.routeKind==="shaft")shafts.push(o);});
    for(const shaft of shafts)pathways.append(el("button",{type:"button",class:"shaft-focus",text:shaft.name,
      on:{click:()=>{
        if(wifiModel){const current=chooseHeatmap(state.heatmaps,heatOf(state.heatmap),{design:"current"},"wifi");if(current)state.heatmap=current.key;}
        state.layers.add("pathways");state.deviceTypes.add(shaft.userData.deviceType);
        if(state.floor!=="all"&&!shaft.userData.servedFloorIds.includes(state.floor)){state.floor=shaft.userData.servedFloorIds[0];floorSel.value=state.floor;}
        const checkbox=panel.querySelector('[data-layer="pathways"]');if(checkbox)checkbox.checked=true;
        apply();select(shaft);const center=new THREE.Box3().setFromObject(shaft).getCenter(new THREE.Vector3());const delta=center.clone().sub(controls.target);controls.target.copy(center);camera.position.add(delta);controls.update();}}}),
      el("small",{text:`${shaft.userData.floors} · ${shaft.userData.positionM}${shaft.userData.estimated?" · Estimated route":" · As-designed route"}`}));
    const shaftSummary=state.root.userData.shaftSummary||{};
    pathways.append(el("small",{class:"note",text:shafts.length?"Shafts use project identities. Suggested groups are inferred from floor entries and need confirmation in the project. Symbols do not state surveyed opening dimensions.":"No identified inter-floor shaft is included. Assign floor entries to a named shaft in the project, then export again."}));
    if(!wifiModel&&(shaftSummary.unassignedEntries||shaftSummary.ambiguousRoutes))pathways.append(el("small",{class:"note",text:`${shaftSummary.unassignedEntries||0} unassigned floor entries; ${shaftSummary.ambiguousRoutes||0} ambiguous cable transitions. These do not create additional shafts. Select a cable to review its route warnings.`}));
    const shot = el("button", { type: "button", id: "screenshot", on: { click: () => {
      renderAll();
      const a = el("a", { href: renderer.domElement.toDataURL("image/png"), download: "Building_Model_view.png" });
      document.body.append(a);
      a.click();
      a.remove();
    } }, text: "Screenshot (PNG)" });
    panel.append(
      el("h2", { text: state.root.userData.name || "Building model" }),
      el("small",{class:"workspace-title",text:words().title}),
      el("button",{type:"button",id:"restore-panels",hidden:"",on:{click:()=>{state.closed.clear();savePanels();buildPanel();apply();}}}),
      el("fieldset",{"data-section":"floors"},el("legend",{text:"Building floors"}),el("label", {}, "Floor ", floorSel),el("label", {}, explode, " Exploded floors")),
      el("fieldset", {}, el("legend", { text: "Layers" }), ...layers),
      powerPanel(),
      el("fieldset", {}, el("legend", { text: "Equipment labels" }), el("label", {}, "Labels ", labelMode), el("label", {}, "Size ", labelSize), ...labelChecks,
        ...(wifiModel?[]:[el("label",{},el("input",{id:"equipment-symbols",type:"checkbox",checked:state.showSymbols?"":null,on:{change:e=>state.showSymbols=e.target.checked}})," Show floor-plan equipment symbols"),
          el("label",{},"Symbol size",el("input",{id:"equipment-symbol-size",type:"range",min:"20",max:"56",step:"2",value:state.symbolSize,"aria-label":"Equipment symbol size",on:{input:e=>state.symbolSize=Number(e.target.value)}}))])),
      el("fieldset", {}, el("legend", { text: wifiModel ? "Wi-Fi equipment" : "RF Equipment Legend" }), rfLegendBox),
      split ? heatChoices : el("label", {}, "Heatmap ", heat),
      ...(split ? [heat] : []),
      compareBox,
      rightChoices,
      appearance,
      pathways,
      legendBox,
      el("div", { class: "buttons" }, el("button", { type: "button", id: "fit", on: { click: fit }, text: "Fit view" }), shot),
      el("fieldset",{"data-section":"details"},el("legend",{text:"Selection details"}),info),
      el("small", { class: "note", text: state.root.userData.note || "" }),
    );
    for (const fieldset of panel.querySelectorAll("fieldset"))
      collapsible(fieldset, fieldset.dataset.section || fieldset.querySelector(":scope > legend")?.textContent.trim().toLowerCase() || "section");
    restoreControl();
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
    const partOf = (o) => {if(o.userData.symbolFor)return o.userData.symbolFor; for (let p = o; p; p = p.parent) if (p.userData?.layer) return p; return o; };
    const hits = ray.intersectObject(state.root, true).filter((h) => {
      let o = h.object, visible = true;
      for (let p = o; p; p = p.parent) visible = visible && p.visible;
      return visible && (!h.object.isSprite||h.object.userData.symbolFor) && ["equipment", "cables", "pathways"].includes(partOf(o).userData.layer);
    });
    // Symbols render over geometry: pick them before a nearer feeder or shaft.
    const hit = hits.filter(h=>h.object.userData.symbolFor).sort((a,b)=>b.object.renderOrder-a.object.renderOrder||a.distance-b.distance)[0]||hits[0];
    select(hit ? partOf(hit.object) : null);
  });

  function load(buffer) {
    say("Loading model…");
    new GLTFLoader().parse(buffer, "", (gltf) => {
      if (state.sceneRoot) scene.remove(state.sceneRoot);
      const root = gltf.scene.children.length === 1 && gltf.scene.children[0].userData.kind === "building" ? gltf.scene.children[0] : gltf.scene;
      state.root = root;
      state.sceneRoot=gltf.scene;
      scene.add(gltf.scene);
      state.floors = [];
      state.heatmaps = [];
      state.labelSprites = [];
      for(const texture of state.symbolTextures.values())texture.dispose();
      state.symbolTextures=new Map();state.equipmentSprites=[];state.equipmentObjects=[];
      state.powerFilter={metric:"eirpDbm",carrier:"",sector:"all",operator:"all",low:"",high:""};state.powerMatchIds=new Set();powerControls=null;
      state.routes=[];state.floor="all";state.exploded=false;state.compare=false;state.selected=null;
      state.closed=new Set();state.collapsed=new Set();
      try {const saved=JSON.parse(localStorage.getItem(`viewerPanels:${network()}`)||"{}");state.closed=new Set(saved.closed||[]);state.collapsed=new Set(saved.collapsed||[]);}catch{/* no stored preferences */}
      root.updateMatrixWorld(true);
      root.traverse((o) => {
        if (o.userData.kind === "floor") state.floors.push({ id: o.userData.floorId, name: o.userData.name || o.name, elevation: o.userData.elevation || 0, object: o });
        if (o.userData.layer === "heatmap") {
          const { heatmapKey: key, label, band = null, variant = null, metric = null,carrierId=null,carrierLabel=null,frequencyMHz=null } = o.userData;
          let heatmap = state.heatmaps.find((h) => h.key === key);
          if (!heatmap) {
            heatmap = { key, label, band, variant, metric,carrierId,carrierLabel,frequencyMHz, maps: [], meshes: [] };
            state.heatmaps.push(heatmap);
          }
          heatmap.maps.push(o.userData);
          if (o.isMesh) heatmap.meshes.push(o);
          if (o.isMesh && o.material) {
            o.material.transparent = true;
            o.material.depthWrite = false;
          }
        }
        if (o.userData.routePoints?.length>1 && o.userData.servedFloorIds?.length>1 && o.geometry) state.routes.push(o);
        if (["equipment","cable","pathway"].includes(o.userData.kind)) addObjectLabel(o);
        if(o.userData.kind==="equipment"){state.equipmentObjects.push(o);addEquipmentSymbol(o);}
      });
      // Cross-floor routes must not inherit the visibility/offset of their
      // source floor. Their points carry their own floor anchors instead.
      for(const object of state.routes)root.attach(object);
      state.floors.sort((a, b) => a.elevation - b.elevation);
      // a Wi-Fi model has few cables: their lengths are shown from the start
      state.labelCables = root.userData.network === "wifi";
      state.heatmap = state.heatmaps[0]?.key || null;
      state.compare = document.body.dataset.splitView === "true" && state.heatmaps.length > 1;
      state.compareRight = state.compare ? defaultRight() : null;
      state.areaDisplay = root.userData.areaUnit === "ft" ? "ft" : "m";
      state.thresholds = {};
      state.editing = null;
      info.textContent=words().details;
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
