import { designPlanLayout, LABEL_W, NODE_H, NODE_W, nodeHeight } from "../cellular/designPlanView.js";
import { schematicWireLanes } from "../cellular/schematicWires.js";

const esc = (value) => String(value ?? "").replace(/[&<>\"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&apos;" })[char]);
const orderFloors = (floors) => [...floors].sort((a, b) => (+b.elevation || 0) - (+a.elevation || 0));
const key = (type, id) => `${type}:${id}`;
const positionKey = (type, id, floorId) => type === "riser" ? `${type}:${id}@${floorId}` : key(type, id);
const statusColor = (check) => ({ ok: "#0b7660", "near limit": "#d98200", "too long": "#c0392b", "PoE issue": "#c0392b", "unrouted": "#6b8079" })[check] || "#6b8079";
const clampIndex = (index, count) => (index + 1) / (count + 1);

function nodeAdapter(type, id, floorId, name, subtitle, color, detailLines = []) {
  return {
    id,
    kind: "das",
    dasType: type === "rack" ? "source" : type,
    floorId,
    name,
    color,
    wifiType: type,
    wifiName: name,
    wifiSubtitle: subtitle,
    wifiDetailLines: detailLines,
    radioUnits: detailLines.map((text, index) => ({ id: `${id}-detail-${index}`, name: text, operator: "", band: "", enabled: true })),
  };
}

function edgePath(a, b, lane, fromHeight = NODE_H) {
  if (!a || !b) return null;
  if (lane?.down) {
    const x1 = Math.min(a.x + NODE_W / 2 + lane.downIndex * 8, a.x + NODE_W - 8);
    const y1 = a.y + fromHeight;
    const x2 = b.x + NODE_W / 2;
    const straight = Math.abs(x2 - x1) < 1;
    const d = straight ? `M${x1},${y1} V${b.y}` : `M${x1},${y1} V${y1 + 10 + lane.downIndex * 3} H${x2} V${b.y}`;
    return { d, right: Math.max(x1, x2) + 20, label: null };
  }
  const outputIndex = lane?.outputIndex || 0;
  const outputCount = lane?.outputCount || 1;
  const laneOffset = lane?.lane ?? 12 + outputIndex * 8;
  const x1 = a.x + NODE_W;
  const y1 = a.y + Math.max(6, Math.min(fromHeight - 6, fromHeight * clampIndex(outputIndex, outputCount)));
  const x2 = b.x;
  const y2 = b.y + Math.max(6, Math.min(NODE_H - 6, NODE_H * clampIndex(lane?.inputIndex || 0, lane?.inputCount || 1)));
  if (x2 - x1 >= Math.max(24, laneOffset + 12)) {
    const mx = x1 + laneOffset;
    return { d: `M${x1},${y1} H${mx} V${y2} H${x2}`, right: x2, label: { x: mx + 4, y: (y1 + y2) / 2 - 4 } };
  }
  const mx = x1 + laneOffset;
  const midY = Math.abs(y2 - y1) > NODE_H + 8 ? (y1 + y2) / 2 : Math.max(y1, y2) + NODE_H + outputIndex * 3;
  const approach = x2 - 14 - Math.max(0, laneOffset - 24);
  return { d: `M${x1},${y1} H${mx} V${midY} H${Math.max(0, approach)} V${y2} H${x2}`, right: Math.max(mx, approach), label: { x: mx + 4, y: midY - 4 } };
}

function shaftPath(a, b, lane) {
  if (!a || !b) return null;
  const down = b.y > a.y;
  const index = lane?.downIndex ?? lane?.outputIndex ?? 0;
  const count = lane?.downCount ?? lane?.outputCount ?? 1;
  const xLane = Math.max(a.x + NODE_W, b.x + NODE_W) + 22 + index * 9;
  const y1 = a.y + Math.max(6, Math.min(NODE_H - 6, NODE_H * clampIndex(index, count)));
  const y2 = b.y + Math.max(6, Math.min(NODE_H - 6, NODE_H * clampIndex(lane?.inputIndex || 0, lane?.inputCount || 1)));
  const sideA = a.x + NODE_W;
  const sideB = b.x + NODE_W;
  const d = `M${sideA},${y1} H${xLane} V${y2} H${sideB}`;
  return { d, right: xLane + 18, label: null };
}

/** Build the Wi-Fi all-floor plan using the cellular riser grid and node spacing. */
export function buildWifiBuildingSvg({ plan, design, racks = [], risers = [], selected = null, filter = {}, zoom = 1, pan = { x: 0, y: 0 } }) {
  const floors = orderFloors(plan.floors || []);
  if (!floors.length) return null;
  const aps = (plan.sources || []).filter((item) => item.kind === "wifi" && floors.some((f) => f.id === item.floorId));
  const runs = design?.runs || [];
  const runByAp = new Map(runs.map((run) => [run.apId, run]));
  const rackById = new Map(racks.map((item) => [item.id, item]));
  const riserById = new Map(risers.map((item) => [item.id, item]));
  const positions = plan.wifiDesignPlan?.pos || {};
  const hidden = new Set(plan.wifiDesignPlan?.hidden || []);
  const hiddenCables = new Set((plan.wifiDesignPlan?.hiddenCables || []).map((item) => String(item).startsWith("cable:") ? item : `cable:${item}`));
  const visibleFloor = (id) => !filter.floorId || filter.floorId === "all" || filter.floorId === id;
  const rackAllowed = (rack) => (!filter.rackId || filter.rackId === "all" || filter.rackId === rack.id);
  const statusAllowed = (run) => (!filter.status || filter.status === "all" || (run.check || "unrouted") === filter.status);
  const type = filter.type || "all";
  const showWires = type === "all" || type === "cable";
  const constrainedRuns = (filter.rackId && filter.rackId !== "all") || (filter.status && filter.status !== "all");
  const showApNodes = type === "all" || type === "ap" || type === "cable";
  const showRackNodes = type === "all" || type === "rack" || type === "switch" || type === "patchPanel" || type === "cable";
  const showRiserNodes = type === "all" || type === "riser" || type === "cable";
  const selectedRackId = selected && ["rack", "switch", "patchPanel"].includes(selected.type) ? selected.id.split("~", 1)[0] : null;
  const selectedRunIds = new Set();
  if (selected) {
    if (["ap", "cable"].includes(selected.type)) runs.filter((run) => run.apId === selected.id).forEach((run) => selectedRunIds.add(run.apId));
    else if (selected.type === "riser") runs.filter((run) => run.riserId === selected.id).forEach((run) => selectedRunIds.add(run.apId));
    else if (selectedRackId) runs.filter((run) => run.rackId === selectedRackId).forEach((run) => selectedRunIds.add(run.apId));
  }
  const visibleRun = (run) => {
    const ap = aps.find((item) => item.id === run.apId);
    const rack = rackById.get(run.rackId);
    if (!ap || !rack || !statusAllowed(run) || !rackAllowed(rack)) return false;
    if (!showWires || hiddenCables.has(key("cable", run.apId)) || hidden.has(key("ap", ap.id)) || hidden.has(key("rack", rack.id))) return false;
    if (run.riserId && hidden.has(key("riser", run.riserId))) return false;
    if (filter.floorId && filter.floorId !== "all" && ap.floorId !== filter.floorId) return false;
    if (filter.branchOnly && selected && !selectedRunIds.has(run.apId)) return false;
    return true;
  };
  const activeRun = (run) => !selected || selectedRunIds.has(run.apId);
  const floorIds = new Set(floors.map((f) => f.id));
  const nodes = [];
  const addNode = (node) => { if (!nodes.some((item) => item.layoutId === node.layoutId)) nodes.push(node); };
  const adapters = [];
  const runVisible = runs.filter(visibleRun);
  const visibleRackIds = new Set();
  if (showRackNodes) {
    for (const rack of racks) {
      if (!floorIds.has(rack.floorId) || !visibleFloor(rack.floorId) || !rackAllowed(rack) || hidden.has(key("rack", rack.id))) continue;
      const summary = (design?.racks || []).find((item) => item.rackId === rack.id) || {};
      const rackRuns = runVisible.filter((run) => run.rackId === rack.id);
      if ((type === "cable" || filter.branchOnly || constrainedRuns) && !rackRuns.length) continue;
      const lines = [];
      if (type === "all" || type === "rack" || type === "switch" || type === "cable") {
        if (!hidden.has(key("switch", rack.id))) lines.push(`Switches: ${summary.switches || 0}`);
      }
      if (type === "all" || type === "rack" || type === "patchPanel" || type === "cable") {
        if (!hidden.has(key("patchPanel", rack.id))) lines.push(`Patch panels: ${summary.patchPanels || 0}`);
      }
      const adapter = nodeAdapter("rack", `rack:${rack.id}`, rack.floorId, rack.name || "Rack", `${summary.apCount || rackRuns.length} APs · ${summary.poeAllocatedW || 0} W PoE`, "#c2410c", lines);
      const layoutId = adapter.id;
      const position = positions[key("rack", rack.id)] || positions[key("switch", rack.id)] || positions[key("patchPanel", rack.id)];
      if (position && position.floorId === rack.floorId) adapter.wifiPosition = position;
      adapters.push(adapter);
      addNode({ key: key("rack", rack.id), layoutId, id: rack.id, type: "rack", floorId: rack.floorId, title: adapter.wifiName, subtitle: adapter.wifiSubtitle, color: adapter.color, detailLines: lines, rack, summary, w: NODE_W, h: nodeHeight(adapter) });
      visibleRackIds.add(rack.id);
    }
  }
  // Each physical shaft has one display node on every floor it serves. A floor-specific
  // saved position wins; old global/floor-scoped riser positions remain readable.
  const riserNodes = new Map();
  if (showRiserNodes) {
    for (const riser of risers) {
      const served = riser.floorIds?.length ? floors.filter((f) => riser.floorIds.includes(f.id)) : floors;
      for (const floor of served) {
        if (!visibleFloor(floor.id) || hidden.has(key("riser", riser.id))) continue;
        const id = `riser:${riser.id}@${floor.id}`;
        const adapter = nodeAdapter("riser", id, floor.id, riser.name || "Riser", "Vertical pathway", "#57534e");
        const specific = positions[positionKey("riser", riser.id, floor.id)];
        const legacy = positions[key("riser", riser.id)];
        adapter.wifiPosition = specific || (legacy?.floorId === floor.id ? legacy : null);
        adapters.push(adapter);
        const nodeKey = key("riser", riser.id);
        const node = { key: positionKey("riser", riser.id, floor.id), layoutId: id, id: riser.id, type: "riser", floorId: floor.id, title: adapter.wifiName, subtitle: adapter.wifiSubtitle, color: adapter.color, riser, w: NODE_W, h: NODE_H };
        addNode(node);
        if (!riserNodes.has(riser.id)) riserNodes.set(riser.id, new Map());
        riserNodes.get(riser.id).set(floor.id, node);
      }
    }
  }
  if (showApNodes) {
    for (const ap of aps) {
      if (!visibleFloor(ap.floorId) || hidden.has(key("ap", ap.id))) continue;
      const run = runByAp.get(ap.id);
      if ((type === "cable" || filter.branchOnly || constrainedRuns) && !runVisible.some((item) => item.apId === ap.id)) continue;
      const adapter = nodeAdapter("ap", `ap:${ap.id}`, ap.floorId, ap.name || "Access point", run ? `${Number(run.portPowerW || 0)} W PoE` : "Not routed", "#0e7490");
      adapters.push(adapter);
      addNode({ key: key("ap", ap.id), layoutId: adapter.id, id: ap.id, type: "ap", floorId: ap.floorId, title: adapter.wifiName, subtitle: adapter.wifiSubtitle, color: adapter.color, ap, run, w: NODE_W, h: NODE_H });
    }
  }
  const layoutById = new Map(adapters.map((item) => [item.id, item]));
  const synthetic = [];
  const syntheticKeys = new Set();
  const addLayoutEdge = (from, to, port) => {
    if (!layoutById.has(from) || !layoutById.has(to)) return;
    const pair = `${from}>${to}`;
    if (syntheticKeys.has(pair)) return;
    syntheticKeys.add(pair);
    synthetic.push({ id: `layout-${synthetic.length}`, from, to, port: String(port ?? synthetic.length), lengthM: 0 });
  };
  for (const run of runVisible) {
    const rack = rackById.get(run.rackId);
    const ap = aps.find((item) => item.id === run.apId);
    if (!rack || !ap || !visibleRackIds.has(rack.id) || !nodes.some((n) => n.type === "ap" && n.id === ap.id)) continue;
    if (rack.floorId === ap.floorId) {
      addLayoutEdge(`rack:${rack.id}`, `ap:${ap.id}`, ap.name || ap.id);
      continue;
    }
    const riser = riserById.get(run.riserId);
    const rackRiser = riserNodes.get(riser?.id)?.get(rack.floorId);
    const apRiser = riserNodes.get(riser?.id)?.get(ap.floorId);
    if (!riser || !rackRiser || !apRiser) continue;
    addLayoutEdge(`rack:${rack.id}`, rackRiser.layoutId, ap.name || ap.id);
    addLayoutEdge(rackRiser.layoutId, apRiser.layoutId, ap.name || ap.id);
    addLayoutEdge(apRiser.layoutId, `ap:${ap.id}`, ap.name || ap.id);
  }
  const layoutPositions = {};
  for (const adapter of adapters) {
    const place = adapter.wifiPosition;
    if (place) layoutPositions[adapter.id] = place;
  }
  const layoutPlan = { floors, sources: adapters, cellular: { cables: synthetic }, designPlan: { version: 2, pos: layoutPositions } };
  const arranged = designPlanLayout(layoutPlan, new Set(adapters.map((item) => item.id)), new Set(synthetic.map((item) => item.id)));
  const positionsByLayout = arranged.pos;
  for (const node of nodes) {
    const p = positionsByLayout.get(node.layoutId);
    if (p) { node.x = p.x; node.y = p.y; }
  }
  const bandMap = new Map(arranged.bands.map((band) => [band.floor.id, band]));
  let width = Math.max(LABEL_W + 24 + 210 + 40, ...nodes.map((node) => (node.x || 0) + node.w + 100));
  const edges = [];
  const cableRuns = runVisible.filter((run) => {
    const ap = aps.find((item) => item.id === run.apId);
    return ap && visibleFloor(ap.floorId) && nodes.some((n) => n.type === "ap" && n.id === ap.id);
  });
  const runByRack = new Map();
  const runByRiserFloor = new Map();
  for (const run of cableRuns) {
    const rack = rackById.get(run.rackId);
    const ap = aps.find((item) => item.id === run.apId);
    if (!rack || !ap || !nodes.some((n) => n.type === "rack" && n.id === rack.id)) continue;
    if (rack.floorId === ap.floorId) {
      edges.push({ id: `cable:${run.apId}`, apId: run.apId, from: `rack:${rack.id}`, to: `ap:${ap.id}`, segment: "same-floor", crossFloor: false, run, color: statusColor(run.check) });
      continue;
    }
    const riser = riserById.get(run.riserId);
    const a = riserNodes.get(riser?.id)?.get(rack.floorId);
    const b = riserNodes.get(riser?.id)?.get(ap.floorId);
    if (!riser || !a || !b) continue; // never draw a cross-floor cable that skips its riser
    const rackKey = `rack-riser:${rack.id}:${riser.id}:${rack.floorId}`;
    if (!runByRack.has(rackKey)) runByRack.set(rackKey, []);
    runByRack.get(rackKey).push(run);
    const riserKey = `riser-span:${riser.id}:${rack.floorId}:${ap.floorId}`;
    if (!runByRiserFloor.has(riserKey)) runByRiserFloor.set(riserKey, []);
    runByRiserFloor.get(riserKey).push(run);
    edges.push({ id: `riser-ap:${run.apId}`, apId: run.apId, from: `riser:${riser.id}@${ap.floorId}`, to: `ap:${ap.id}`, segment: "riser-to-ap", crossFloor: false, run, color: statusColor(run.check) });
  }
  for (const [groupKey, groupRuns] of runByRack) {
    const [, rackId, riserId, floorId] = groupKey.split(":");
    for (const run of groupRuns) edges.push({ id: `rack-riser:${run.apId}`, apId: run.apId, from: `rack:${rackId}`, to: `riser:${riserId}@${floorId}`, segment: "rack-to-riser", crossFloor: false, run, color: statusColor(run.check) });
  }
  for (const [groupKey, groupRuns] of runByRiserFloor) {
    const [, riserId, fromFloor, toFloor] = groupKey.split(":");
    for (const run of groupRuns) edges.push({ id: `riser-span:${run.apId}`, apId: run.apId, from: `riser:${riserId}@${fromFloor}`, to: `riser:${riserId}@${toFloor}`, segment: "between-floors", crossFloor: true, vertical: true, run, color: statusColor(run.check) });
  }
  const wireNodes = new Map(nodes.map((node) => [node.layoutId, node]));
  const wirePositions = new Map(nodes.map((node) => [node.layoutId, { x: node.x, y: node.y }]));
  const wireItems = new Map(nodes.map((node) => [node.layoutId, { id: node.layoutId, floorId: node.floorId }]));
  const incomingCount = new Map();
  for (const edge of edges) incomingCount.set(edge.to, (incomingCount.get(edge.to) || 0) + 1);
  const incomingIndex = new Map();
  const laneEdges = edges.map((edge) => {
    const inputIndex = incomingIndex.get(edge.to) || 0;
    incomingIndex.set(edge.to, inputIndex + 1);
    return { id: edge.id, from: edge.from, to: edge.to, inputIndex, inputCount: incomingCount.get(edge.to) };
  });
  const lanes = schematicWireLanes(laneEdges, wirePositions, wireItems);
  for (const edge of laneEdges) Object.assign(lanes.get(edge.id) || {}, { inputIndex: edge.inputIndex, inputCount: edge.inputCount });
  const edgeMarkup = edges.map((edge) => {
    const from = wireNodes.get(edge.from), to = wireNodes.get(edge.to);
    if (!from || !to) return "";
    const lane = lanes.get(edge.id) || { outputIndex: 0, outputCount: 1 };
    const path = edge.vertical ? shaftPath(from, to, lane) : edgePath(from, to, lane, from.h || nodeHeight(layoutById.get(from.layoutId)));
    if (!path) return "";
    edge.path = path.d;
    edge.pathRight = path.right;
    edge.label = edge.segment === "same-floor" || edge.segment === "riser-to-ap" ? `${Number(edge.run.permanentLinkM || 0).toFixed(1)} m` : "";
    const isActive = activeRun(edge.run);
    const dim = selected && !isActive;
    const stroke = isActive ? 3 : 1.8;
    const dash = edge.crossFloor ? ' stroke-dasharray="7 4"' : "";
    const labelX = path.label?.x ?? (from.x + NODE_W + to.x) / 2;
    const labelY = path.label?.y ?? (from.y + NODE_H / 2 + to.y + NODE_H / 2) / 2 - 4;
    const text = edge.label ? `<text x="${labelX}" y="${labelY}" class="das-edge-len" text-anchor="middle">${esc(edge.label)}</text>` : "";
    return `<g data-wifi-cable-id="${esc(edge.apId)}" data-wifi-edge-id="${esc(edge.id)}" role="button" tabindex="0" aria-label="Cable ${esc(edge.run.apName || edge.apId)} ${esc(edge.label || "between floors")}" opacity="${dim ? 0.18 : 1}"><title>${esc(edge.run.apName || edge.apId)} · ${esc(edge.run.cableName || "Ethernet cable")} · ${Number(edge.run.permanentLinkM || 0).toFixed(1)} m · ${esc(edge.run.check || "unrouted")}</title><path d="${path.d}" fill="none" stroke="transparent" stroke-width="12"/><path d="${path.d}" fill="none" stroke="#fff" stroke-width="${stroke + 3}"${dash}/><path d="${path.d}" fill="none" stroke="${edge.color}" stroke-width="${stroke}"${dash} stroke-linecap="round" stroke-linejoin="round" pointer-events="none"/>${text}</g>`;
  }).join("");
  width = Math.max(width, ...edges.map((edge) => (edge.pathRight || 0) + 32));
  const selectedVisibleRunIds = new Set(cableRuns.filter(activeRun).map((run) => run.apId));
  const nodeMarkup = nodes.map((node) => {
    const selectedNode = selected?.type === node.type && selected.id === node.id;
    const onSelectedPath = [...selectedRunIds].some((apId) => {
      const run = runByAp.get(apId);
      return node.type === "rack" ? run?.rackId === node.id : node.type === "riser" ? run?.riserId === node.id : false;
    });
    const active = !selected || selectedNode || (node.run && selectedVisibleRunIds.has(node.run.apId)) || onSelectedPath || (node.type === "rack" && selectedRackId === node.id && selectedVisibleRunIds.size > 0);
    const lines = node.type === "rack" ? node.detailLines : [];
    const h = node.h;
    const icon = node.type === "rack" ? "R" : node.type === "riser" ? "↑" : "AP";
    const iconWidth = icon.length > 1 ? 22 : 20;
    const iconFont = icon.length > 1 ? 7.5 : 10;
    const lineY = NODE_H;
    const titleX = 40;
    const typeLabel = node.type === "rack" ? "rack" : node.type === "riser" ? "riser" : "ap";
    const subtitle = node.subtitle || "";
    const textLines = lines.map((line, index) => `<text x="12" y="${NODE_H + 2 + (index + 1) * 13 - 3}" class="das-node-ru"><title>${esc(line)}</title>${esc(line.length > 22 ? `${line.slice(0, 21)}…` : line)}</text>`).join("");
    const divider = lines.length ? `<line x1="10" x2="${NODE_W - 6}" y1="${lineY}" y2="${lineY}" class="das-node-ru-rule"/>` : "";
    const dash = node.type === "riser" ? ' stroke-dasharray="4 3"' : "";
    return `<g data-wifi-node-key="${esc(node.key)}" data-wifi-type="${typeLabel}" data-wifi-id="${esc(node.id)}" data-wifi-floor-id="${esc(node.floorId)}" data-x="${node.x}" data-y="${node.y}" role="button" tabindex="0" aria-label="${esc(typeLabel)} ${esc(node.title)}" opacity="${active ? 1 : 0.25}" style="cursor:grab"><title>${esc(node.title)} · ${esc(subtitle)}</title><rect class="das-node-box" x="${node.x}" y="${node.y}" width="${NODE_W}" height="${h}" rx="7" fill="#fff" stroke="${selectedNode ? "#ea580c" : node.color}" stroke-width="${selectedNode ? 2.5 : 1.4}"${dash}/><rect x="${node.x}" y="${node.y}" width="6" height="${h}" rx="3" fill="${node.color}"/><rect x="${node.x + 10}" y="${node.y + 12}" width="${iconWidth}" height="20" rx="4" fill="${node.type === "riser" ? "#57534e" : "#334155"}"/><text x="${node.x + 10 + iconWidth / 2}" y="${node.y + 25.5}" text-anchor="middle" font-size="${iconFont}" font-weight="700" fill="#fff" pointer-events="none">${esc(icon)}</text><text x="${node.x + titleX}" y="${node.y + 18}" class="das-node-name" pointer-events="none">${esc(String(node.title).slice(0, 15))}</text><text x="${node.x + titleX}" y="${node.y + 34}" class="das-node-sub" pointer-events="none">${esc(String(subtitle).slice(0, 16))}</text>${divider}${textLines}</g>`;
  }).join("");
  const height = Math.max(120, arranged.height + 10);
  const vbW = width / Math.max(.4, zoom), vbH = height / Math.max(.4, zoom);
  const vbX = Math.max(0, Math.min(width - vbW, (width - vbW) / 2 + (pan.x || 0)));
  const vbY = Math.max(0, Math.min(height - vbH, (height - vbH) / 2 + (pan.y || 0)));
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vbX} ${vbY} ${vbW} ${vbH}" width="${width}" height="${height}" font-family="Inter, Arial, Helvetica, sans-serif">`, `<rect width="${width}" height="${height}" fill="#fff"/>`];
  for (const band of arranged.bands) {
    if (!visibleFloor(band.floor.id)) continue;
    const fill = arranged.bands.indexOf(band) % 2 ? "#f7faf9" : "#ffffff";
    out.push(`<rect x="0" y="${band.y}" width="${width}" height="${band.h}" fill="${fill}" data-band="${esc(band.floor.id)}"/><line x1="0" y1="${band.y + band.h}" x2="${width}" y2="${band.y + band.h}" stroke="#dce7e2"/><text x="14" y="${band.y + 26}" class="das-band-name">${esc(band.floor.name || band.floor.id)}</text><text x="14" y="${band.y + 44}" class="das-band-sub">${(+band.floor.elevation || 0).toFixed(1)} m</text><line x1="${LABEL_W}" y1="${band.y}" x2="${LABEL_W}" y2="${band.y + band.h}" stroke="#e6eeeb"/>`);
  }
  out.push(edgeMarkup, nodeMarkup, "</svg>");
  return { svg: out.join("\n"), width, height, floors: arranged.bands.length, nodes, edges, bands: arranged.bands.map(({ floor, y, h }) => ({ floorId: floor.id, y, height: h })) };
}
