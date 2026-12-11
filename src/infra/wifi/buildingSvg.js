import { LABEL_W, NODE_H, NODE_W, nodeHeight } from "../cellular/designPlanView.js";

const esc = (value) => String(value ?? "").replace(/[&<>\"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&apos;" })[char]);
const orderFloors = (floors) => [...floors].sort((a, b) => (+b.elevation || 0) - (+a.elevation || 0));
const key = (type, id) => `${type}:${id}`;
const statusColor = (check) => ({ ok: "#0b7660", "near limit": "#d98200", "too long": "#c0392b", "PoE issue": "#c0392b", "unrouted": "#6b8079" })[check] || "#6b8079";
const clampIndex = (index, count) => (index + 1) / (count + 1);

function orthogonalPath(start, end, obstacles) {
  const xs = new Set([start.x, end.x]);
  const ys = new Set([start.y, end.y]);
  for (const node of obstacles) {
    xs.add(node.x - 10); xs.add(node.x + node.w + 10);
    ys.add(node.y - 10); ys.add(node.y + node.h + 10);
  }
  const xValues = [...xs].sort((a, b) => a - b);
  const yValues = [...ys].sort((a, b) => a - b);
  const inside = (x, y) => obstacles.some((node) => x > node.x + 0.1 && x < node.x + node.w - 0.1 && y > node.y + 0.1 && y < node.y + node.h - 0.1);
  const clear = (a, b) => obstacles.every((node) => {
    if (a.y === b.y) return !(a.y > node.y + 0.1 && a.y < node.y + node.h - 0.1 && Math.min(Math.max(a.x, b.x), node.x + node.w - 0.1) > Math.max(Math.min(a.x, b.x), node.x + 0.1));
    return !(a.x > node.x + 0.1 && a.x < node.x + node.w - 0.1 && Math.min(Math.max(a.y, b.y), node.y + node.h - 0.1) > Math.max(Math.min(a.y, b.y), node.y + 0.1));
  });
  const nx = xValues.length, total = nx * yValues.length;
  const pointAt = (index) => ({ x: xValues[index % nx], y: yValues[Math.floor(index / nx)] });
  const startIndex = yValues.indexOf(start.y) * nx + xValues.indexOf(start.x);
  const endIndex = yValues.indexOf(end.y) * nx + xValues.indexOf(end.x);
  const previous = new Int32Array(total).fill(-2);
  const queue = [startIndex]; previous[startIndex] = -1;
  for (let head = 0; head < queue.length && previous[endIndex] === -2; head++) {
    const index = queue[head], xi = index % nx, yi = Math.floor(index / nx), at = pointAt(index);
    for (const next of [xi > 0 ? index - 1 : -1, xi + 1 < nx ? index + 1 : -1, yi > 0 ? index - nx : -1, yi + 1 < yValues.length ? index + nx : -1]) {
      if (next < 0 || previous[next] !== -2) continue;
      const to = pointAt(next);
      if (inside(to.x, to.y) || !clear(at, to)) continue;
      previous[next] = index; queue.push(next);
    }
  }
  if (previous[endIndex] === -2) return null;
  const points = [];
  for (let at = endIndex; at >= 0; at = previous[at]) points.push(pointAt(at));
  points.reverse();
  const compact = points.filter((point, index) => index === 0 || index === points.length - 1 || !((points[index - 1].x === point.x && point.x === points[index + 1].x) || (points[index - 1].y === point.y && point.y === points[index + 1].y)));
  return compact.slice(1).reduce((path, point, index) => {
    const prev = compact[index];
    return `${path} ${point.y === prev.y ? `H${point.x}` : `V${point.y}`}`;
  }, `M${compact[0].x},${compact[0].y}`);
}

function segmentsOf(path) {
  const segments = [];
  let x = 0, y = 0;
  for (const match of path.matchAll(/([MHV])(-?\d+(?:\.\d+)?)(?:,(-?\d+(?:\.\d+)?))?/g)) {
    const command = match[1], value = Number(match[2]);
    if (command === "M") { x = value; y = Number(match[3]); continue; }
    const next = command === "H" ? { x: value, y } : { x, y: value };
    segments.push({ x1: x, y1: y, x2: next.x, y2: next.y, length: Math.hypot(next.x - x, next.y - y) });
    x = next.x; y = next.y;
  }
  return segments;
}

function placeEdgeLabels(edges, nodes) {
  const labels = [];
  const intersects = (box, segment) => segment.y1 === segment.y2
    ? segment.y1 > box.top && segment.y1 < box.bottom && Math.min(Math.max(segment.x1, segment.x2), box.right) > Math.max(Math.min(segment.x1, segment.x2), box.left)
    : segment.x1 > box.left && segment.x1 < box.right && Math.min(Math.max(segment.y1, segment.y2), box.bottom) > Math.max(Math.min(segment.y1, segment.y2), box.top);
  for (const edge of edges) {
    const width = Math.max(18, edge.label.length * 5.6);
    const ownSegments = segmentsOf(edge.path);
    const candidates = [];
    for (const segment of [...ownSegments].sort((a, b) => b.length - a.length)) {
      for (const fraction of [0.5, 0.35, 0.65, 0.2, 0.8]) {
        if (segment.y1 === segment.y2) {
          const x = segment.x1 + (segment.x2 - segment.x1) * fraction;
          const anchors = [x, segment.x1 - width / 2 - 8, segment.x1 + width / 2 + 8, segment.x2 - width / 2 - 8, segment.x2 + width / 2 + 8];
          for (const anchorX of anchors) for (const offset of [12, 22, 34, 48]) candidates.push({ x: anchorX, y: segment.y1 - offset }, { x: anchorX, y: segment.y1 + offset });
        } else {
          const y = segment.y1 + (segment.y2 - segment.y1) * fraction;
          for (const offset of [width / 2 + 8, width / 2 + 18, width / 2 + 30]) candidates.push({ x: segment.x1 - offset, y }, { x: segment.x1 + offset, y });
        }
      }
    }
    const fit = candidates.find(({ x, y }) => {
      const box = { left: x - width / 2, right: x + width / 2, top: y - 10, bottom: y + 2 };
      if (box.left < LABEL_W) return false;
      if (nodes.some((node) => box.left < node.x + node.w && box.right > node.x && box.top < node.y + node.h && box.bottom > node.y)) return false;
      if (edges.some((other) => segmentsOf(other.path).some((segment) => intersects(box, segment)))) return false;
      if (labels.some((other) => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top)) return false;
      return true;
    });
    if (fit) { edge.labelX = fit.x; edge.labelY = fit.y; }
    labels.push({ left: edge.labelX - width / 2, right: edge.labelX + width / 2, top: edge.labelY - 10, bottom: edge.labelY + 2 });
  }
}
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

/** Build the Wi-Fi all-floor plan using the cellular riser grid and node spacing. */
export function buildWifiBuildingSvg({ plan, design, racks = [], risers = [], selected = null, filter = {}, zoom = 1, pan = { x: 0, y: 0 }, dragPosition = null }) {
  const floors = orderFloors(plan.floors || []);
  if (!floors.length) return null;
  const aps = (plan.sources || []).filter((item) => item.kind === "wifi" && floors.some((f) => f.id === item.floorId));
  const runs = design?.runs || [];
  const runByAp = new Map(runs.map((run) => [run.apId, run]));
  const rackById = new Map(racks.map((item) => [item.id, item]));
  const riserById = new Map(risers.map((item) => [item.id, item]));
  const savedOrder = plan.wifiDesignPlan?.apOrder || {};
  const savedPositions = plan.wifiDesignPlan?.pos || {};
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
        adapters.push(adapter);
        const node = { key: `${key("riser", riser.id)}@${floor.id}`, layoutId: id, id: riser.id, type: "riser", floorId: floor.id, title: adapter.wifiName, subtitle: adapter.wifiSubtitle, color: adapter.color, riser, w: NODE_W, h: NODE_H };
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
  const groupKey = (...parts) => JSON.stringify(parts);
  const addRun = (map, id, fields, run) => {
    let group = map.get(id);
    if (!group) { group = { ...fields, runs: [] }; map.set(id, group); }
    if (!group.runs.some((item) => item.apId === run.apId)) group.runs.push(run);
    return group;
  };
  const sameFloorGroups = new Map();
  const rackRiserGroups = new Map();
  const branchGroups = new Map();
  const riserSpanGroups = new Map();
  for (const run of runVisible) {
    const rack = rackById.get(run.rackId);
    const ap = aps.find((item) => item.id === run.apId);
    if (!rack || !ap || !visibleRackIds.has(rack.id) || !nodes.some((node) => node.type === "ap" && node.id === ap.id)) continue;
    const servesRoute = (candidate) => {
      if (!candidate) return false;
      const served = candidate?.floorIds?.length ? candidate.floorIds : floors.map((floor) => floor.id);
      return served.includes(rack.floorId) && served.includes(ap.floorId);
    };
    const riser = servesRoute(riserById.get(run.riserId)) ? riserById.get(run.riserId) : risers.find(servesRoute);
    if (rack.floorId === ap.floorId && !riser) {
      const id = groupKey("same", rack.id, rack.floorId);
      addRun(sameFloorGroups, id, { rackId: rack.id, floorId: rack.floorId }, run);
      continue;
    }
    if (!riser || !riserNodes.get(riser.id)?.has(rack.floorId) || !riserNodes.get(riser.id)?.has(ap.floorId)) continue;
    const rackKey = groupKey("rack-riser", rack.id, riser.id, rack.floorId);
    addRun(rackRiserGroups, rackKey, { rackId: rack.id, riserId: riser.id, floorId: rack.floorId }, run);
    const branchKey = groupKey("branch", rack.id, riser.id, ap.floorId);
    addRun(branchGroups, branchKey, { rackId: rack.id, riserId: riser.id, floorId: ap.floorId }, run);
    const from = floors.findIndex((floor) => floor.id === rack.floorId);
    const to = floors.findIndex((floor) => floor.id === ap.floorId);
    const first = Math.min(from, to), last = Math.max(from, to);
    for (let i = first; i < last; i++) {
      const upper = floors[i], lower = floors[i + 1];
      if (!riserNodes.get(riser.id)?.has(upper.id) || !riserNodes.get(riser.id)?.has(lower.id)) continue;
      addRun(riserSpanGroups, groupKey("span", riser.id, upper.id, lower.id), { riserId: riser.id, upperFloorId: upper.id, lowerFloorId: lower.id }, run);
    }
  }
  const floorRackCount = Math.max(0, ...floors.map((floor) => racks.filter((rack) => rack.floorId === floor.id).length));
  const rackColumnX = LABEL_W + 12;
  const riserColumnX = rackColumnX + Math.max(1, floorRackCount) * (NODE_W + 18);
  const riserColumnIndex = new Map(risers.map((riser, index) => [riser.id, index]));
  const apColumnX = riserColumnX + Math.max(1, risers.length) * (NODE_W + 18) + 350;
  const apFirstY = 112;
  const apStep = 64;
  const fixedBands = [];
  let fixedHeight = 0;
  const floorApOrder = new Map();
  for (const floor of floors) {
    const apNodes = nodes.filter((node) => node.type === "ap" && node.floorId === floor.id);
    const sourceOrder = apNodes.map((node) => node.id);
    const saved = (savedOrder[floor.id] || []).filter((id) => sourceOrder.includes(id));
    const ordered = [...saved, ...sourceOrder.filter((id) => !saved.includes(id))];
    if (dragPosition?.floorId === floor.id && Number.isFinite(dragPosition.slotIndex)) {
      const apId = String(dragPosition.key || "").slice(3);
      const current = ordered.indexOf(apId);
      if (current >= 0) {
        ordered.splice(current, 1);
        ordered.splice(Math.max(0, Math.min(ordered.length, dragPosition.slotIndex)), 0, apId);
      }
    }
    floorApOrder.set(floor.id, ordered);
    const rackCount = racks.filter((rack) => rack.floorId === floor.id).length;
    const savedBottom = nodes.filter((node) => node.floorId === floor.id).reduce((bottom, node) => {
      const place = savedPositions[node.key] || (node.type === "riser" ? savedPositions[`riser:${node.id}@${floor.id}`] || savedPositions[`riser:${node.id}`] : null);
      return place?.floorId === floor.id ? Math.max(bottom, Number(place.dy || 0) + node.h + 20) : bottom;
    }, 0);
    const h = Math.max(160, apFirstY + Math.max(1, ordered.length) * apStep + 18, 18 + Math.max(1, rackCount) * (NODE_H + 18) + 20, savedBottom);
    fixedBands.push({ floor, y: fixedHeight, h });
    fixedHeight += h;
  }
  for (const band of fixedBands) {
    const racksOnFloor = racks.filter((rack) => rack.floorId === band.floor.id);
    for (const node of nodes.filter((item) => item.type === "rack" && item.floorId === band.floor.id)) {
      const index = racksOnFloor.findIndex((rack) => rack.id === node.id);
      node.x = rackColumnX + index * (NODE_W + 18); node.y = band.y + 18 + index * (NODE_H + 18);
    }
    for (const node of nodes.filter((item) => item.type === "riser" && item.floorId === band.floor.id)) {
      node.x = riserColumnX + (riserColumnIndex.get(node.id) || 0) * (NODE_W + 18);
      node.y = band.y + 18;
    }
    const apsOnFloor = floorApOrder.get(band.floor.id) || [];
    apsOnFloor.forEach((id, index) => {
      const node = nodes.find((item) => item.type === "ap" && item.id === id && item.floorId === band.floor.id);
      if (node) { node.x = apColumnX; node.y = band.y + apFirstY + index * apStep; }
    });
  }
  for (const band of fixedBands) {
    for (const node of nodes.filter((item) => item.floorId === band.floor.id)) {
      const place = savedPositions[node.key] || (node.type === "riser" ? savedPositions[`riser:${node.id}@${band.floor.id}`] || savedPositions[`riser:${node.id}`] : null);
      if (place?.floorId === band.floor.id) { node.x = Math.max(LABEL_W + 8, Number(place.x)); node.y = band.y + Math.max(0, Number(place.dy)); }
      if (dragPosition?.key === node.key && Number.isFinite(dragPosition.x) && Number.isFinite(dragPosition.y)) { node.x = Math.max(LABEL_W + 8, dragPosition.x); node.y = Math.max(band.y, dragPosition.y); }
    }
  }  let width = Math.max(LABEL_W + 24 + 210 + 40, apColumnX + NODE_W + 100, ...nodes.map((node) => node.x + node.w + 100));
  const nodeByLayout = new Map(nodes.map((node) => [node.layoutId, node]));
  const apNode = (run) => nodeByLayout.get(`ap:${run.apId}`);
  const rackNode = (group) => nodeByLayout.get(`rack:${group.rackId}`);
  const riserNode = (riserId, floorId) => nodeByLayout.get(`riser:${riserId}@${floorId}`);
  const groupColor = (group) => {
    const colors = new Set(group.runs.map((run) => statusColor(run.check)));
    return colors.size === 1 ? colors.values().next().value : "#6b8079";
  };
  const countLabel = (count) => `${count} cable${count === 1 ? "" : "s"}`;
  const portY = (node, index, count) => node.y + Math.max(6, Math.min(node.h - 6, node.h * clampIndex(index, count)));
  const edges = [];
  const cableRuns = runVisible.filter((run) => nodes.some((node) => node.type === "ap" && node.id === run.apId));
  const rackTrunks = new Map();
  const addRackTrunk = (rackId, group) => {
    if (!rackTrunks.has(rackId)) rackTrunks.set(rackId, []);
    rackTrunks.get(rackId).push(group);
  };
  for (const group of sameFloorGroups.values()) addRackTrunk(group.rackId, group);
  for (const group of rackRiserGroups.values()) addRackTrunk(group.rackId, group);
  for (const [rackId, groups] of rackTrunks) groups.forEach((group, index) => { group.sourcePortIndex = index; group.sourcePortCount = groups.length; });
  const riserInputs = new Map();
  for (const group of rackRiserGroups.values()) {
    const id = groupKey(group.riserId, group.floorId);
    if (!riserInputs.has(id)) riserInputs.set(id, []);
    riserInputs.get(id).push(group);
  }
  for (const groups of riserInputs.values()) groups.forEach((group, index) => { group.targetPortIndex = index; group.targetPortCount = groups.length; });
  const riserBranches = new Map();
  for (const group of branchGroups.values()) {
    const id = groupKey(group.riserId, group.floorId);
    if (!riserBranches.has(id)) riserBranches.set(id, []);
    riserBranches.get(id).push(group);
  }
  for (const groups of riserBranches.values()) groups.forEach((group, index) => { group.sourcePortIndex = index; group.sourcePortCount = groups.length; });

  const addTrunk = ({ id, segment, path, runs, color, labelX, labelY, crossFloor = false }) => {
    if (!path || !runs.length) return;
    edges.push({ id, kind: "trunk", segment, apId: runs[0].apId, apIds: runs.map((run) => run.apId), run: runs[0], runs, color, path, label: countLabel(runs.length), labelX, labelY, crossFloor });
  };
  const addBranch = (run, path, labelX, labelY, segment) => {
    if (!path) return;
    edges.push({ id: `branch:${run.apId}`, kind: "branch", segment, apId: run.apId, apIds: [run.apId], run, runs: [run], color: statusColor(run.check), path, label: `${Number(run.permanentLinkM || 0).toFixed(1)} m`, labelX, labelY, crossFloor: false });
  };
  const apTrunkX = apColumnX - 150;
  const corridorForFloor = (floorId) => {
    const apCenters = nodes.filter((node) => node.floorId === floorId && node.type === "ap")
      .map((node) => node.y + node.h / 2)
      .sort((a, b) => a - b);
    if (apCenters.length) return apCenters[Math.floor(apCenters.length / 2)];
    return Math.max(0, ...nodes.filter((node) => node.floorId === floorId).map((node) => node.y + node.h)) + 18;
  };
  const floorTrunkX = (floorId) => {
    const floorNodes = nodes.filter((node) => node.floorId === floorId);
    const blocked = (x) => floorNodes.some((node) => x > node.x - 4 && x < node.x + node.w + 4);
    if (!blocked(apTrunkX)) return apTrunkX;
    for (let step = 1; step <= 40; step++) for (const x of [apTrunkX + step * 16, apTrunkX - step * 16]) if (x > LABEL_W + 8 && !blocked(x)) return x;
    return apTrunkX;
  };
  const apRunsByFloor = new Map();
  const addFloorRun = (run) => {
    const ap = apNode(run);
    if (!ap) return;
    if (!apRunsByFloor.has(ap.floorId)) apRunsByFloor.set(ap.floorId, []);
    const group = apRunsByFloor.get(ap.floorId);
    if (!group.some((item) => item.apId === run.apId)) group.push(run);
  };
  for (const group of sameFloorGroups.values()) {
    const rack = rackNode(group);
    const apsForGroup = group.runs.map(apNode).filter(Boolean);
    if (!rack || !apsForGroup.length) continue;
    const y = corridorForFloor(group.floorId);
    const rackY = portY(rack, group.sourcePortIndex, group.sourcePortCount);
    const path = orthogonalPath({ x: rack.x + NODE_W, y: rackY }, { x: floorTrunkX(group.floorId), y }, nodes.filter((node) => node.floorId === group.floorId));
    if (path) addTrunk({ id: `trunk:same:${group.rackId}:${group.floorId}`, segment: "same-floor-trunk", path, runs: group.runs, color: groupColor(group), labelX: (rack.x + NODE_W + floorTrunkX(group.floorId)) / 2, labelY: y - 6 });
    group.runs.forEach(addFloorRun);
  }
  for (const group of rackRiserGroups.values()) {
    const rack = rackNode(group), riser = riserNode(group.riserId, group.floorId);
    if (!rack || !riser) continue;
    const x1 = rack.x + NODE_W, x2 = riser.x + NODE_W / 2;
    const y1 = portY(rack, group.sourcePortIndex, group.sourcePortCount);
    const endY = riser.y + riser.h;
    const path = orthogonalPath({ x: x1, y: y1 }, { x: x2, y: endY }, nodes.filter((node) => node.floorId === group.floorId));
    if (path) addTrunk({ id: `trunk:rack-riser:${group.rackId}:${group.riserId}:${group.floorId}`, segment: "rack-to-riser-trunk", path, runs: group.runs, color: groupColor(group), labelX: (x1 + x2) / 2, labelY: endY + 12 });
  }
  for (const group of riserSpanGroups.values()) {
    const upper = riserNode(group.riserId, group.upperFloorId), lower = riserNode(group.riserId, group.lowerFloorId);
    if (!upper || !lower) continue;
    const upperX = upper.x + NODE_W / 2, lowerX = lower.x + NODE_W / 2;
    const upperBottom = upper.y + NODE_H, lowerTop = lower.y;
    const gapY = (upperBottom + lowerTop) / 2;
    const obstacles = nodes.filter((node) => node.floorId === group.upperFloorId || node.floorId === group.lowerFloorId);
    const path = orthogonalPath({ x: upperX, y: upperBottom }, { x: lowerX, y: lowerTop }, obstacles);
    if (path) addTrunk({ id: `trunk:riser:${group.riserId}:${group.upperFloorId}:${group.lowerFloorId}`, segment: "between-floors-trunk", path, runs: group.runs, color: groupColor(group), labelX: (upperX + lowerX) / 2 + 32, labelY: gapY - 10, crossFloor: true });
  }
  for (const group of branchGroups.values()) {
    const riser = riserNode(group.riserId, group.floorId);
    if (!riser) continue;
    const y1 = portY(riser, group.sourcePortIndex, group.sourcePortCount);
    const corridorY = corridorForFloor(group.floorId);
    const start = { x: riser.x + NODE_W, y: y1 }, end = { x: floorTrunkX(group.floorId), y: corridorY };
    const path = orthogonalPath(start, end, nodes.filter((node) => node.floorId === group.floorId));
    if (path) addTrunk({ id: `trunk:riser-branch:${group.riserId}:${group.floorId}:${group.rackId}`, segment: "riser-branch-trunk", path, runs: group.runs, color: groupColor(group), labelX: riser.x + NODE_W + 52, labelY: corridorY - 6 });
    group.runs.forEach(addFloorRun);
  }
  for (const [floorId, floorRuns] of apRunsByFloor) {
    const apsOnFloor = floorRuns.map(apNode).filter(Boolean);
    if (!apsOnFloor.length) continue;
    const corridorY = corridorForFloor(floorId);
    const branchYs = apsOnFloor.map((node) => node.y + node.h / 2);
    const low = Math.min(corridorY, ...branchYs), high = Math.max(corridorY, ...branchYs);
    const trunkX = floorTrunkX(floorId);
    addTrunk({ id: `trunk:ap-column:${floorId}`, segment: "ap-column-trunk", path: `M${trunkX},${low} V${high}`, runs: floorRuns, color: groupColor({ runs: floorRuns }), labelX: trunkX + 42, labelY: corridorY - 6 });
    for (const run of floorRuns) {
      const ap = apNode(run);
      const cy = ap.y + ap.h / 2;
      const trunkX = floorTrunkX(floorId);
      const others = nodes.filter((node) => node.floorId === floorId && node !== ap);
      const boundaryX = ap.x >= trunkX ? ap.x : ap.x + NODE_W;
      const directBlocked = others.some((node) => cy > node.y + 0.1 && cy < node.y + node.h - 0.1 && Math.min(Math.max(trunkX, boundaryX), node.x + node.w - 0.1) > Math.max(Math.min(trunkX, boundaryX), node.x + 0.1));
      if (!directBlocked) {
        addBranch(run, `M${trunkX},${cy} H${boundaryX}`, (trunkX + boundaryX) / 2, cy - 12, "ap-column-branch");
        continue;
      }
      const localPath = orthogonalPath({ x: trunkX, y: cy }, { x: boundaryX, y: cy }, others);
      if (localPath) {
        addBranch(run, localPath, (trunkX + boundaryX) / 2, cy - 12, "ap-column-branch");
        continue;
      }
      const clearVertical = (x) => !others.some((node) => x > node.x + 0.1 && x < node.x + node.w - 0.1 && Math.min(corridorY, cy) < node.y + node.h - 0.1 && Math.max(corridorY, cy) > node.y + 0.1);
      const clearHorizontal = (x1, x2) => !others.some((node) => cy > node.y + 0.1 && cy < node.y + node.h - 0.1 && Math.min(Math.max(x1, x2), node.x + node.w - 0.1) > Math.max(Math.min(x1, x2), node.x + 0.1));
      const routeSide = (side) => {
        let channelX = ap.x + (side > 0 ? NODE_W + 12 : -12);
        for (let step = 0; step < 40; step++) {
          const boundaryX = side > 0 ? ap.x + NODE_W : ap.x;
          if (clearVertical(channelX) && clearHorizontal(channelX, boundaryX)) return { channelX, boundaryX, side };
          channelX += side * 16;
        }
        return null;
      };
      const preferredSide = ap.x + NODE_W / 2 >= trunkX ? 1 : -1;
      const route = routeSide(preferredSide) || routeSide(-preferredSide) || { channelX: ap.x + NODE_W + 12, boundaryX: ap.x + NODE_W };
      addBranch(run, `M${trunkX},${cy} V${corridorY} H${route.channelX} V${cy} H${route.boundaryX}`, route.channelX + route.side * 42, (corridorY + cy) / 2 - 6, "ap-column-branch");
    }
  }
  placeEdgeLabels(edges, nodes);
  const edgeMarkup = edges.map((edge) => {
    const path = edge.path;
    const active = !selected || edge.apIds.some((id) => selectedRunIds.has(id));
    const stroke = active ? 3 : 1.8;
    const opacity = selected && !active ? 0.18 : 1;
    const dash = edge.crossFloor ? ' stroke-dasharray="7 4"' : "";
    const text = `<text x="${edge.labelX}" y="${edge.labelY}" class="das-edge-len" text-anchor="middle">${esc(edge.label)}</text>`;
    const title = edge.kind === "trunk" ? `${countLabel(edge.runs.length)} · ${edge.runs.map((run) => run.apName || run.apId).join(", ")}` : `${edge.run.apName || edge.apId} · ${edge.run.cableName || "Ethernet cable"} · ${Number(edge.run.permanentLinkM || 0).toFixed(1)} m · ${edge.run.check || "unrouted"}`;
    return `<g data-wifi-cable-id="${esc(edge.apId)}" data-wifi-cable-ids="${esc(edge.apIds.join(","))}" data-wifi-edge-id="${esc(edge.id)}" role="button" tabindex="0" aria-label="${esc(title)}" opacity="${opacity}"><title>${esc(title)}</title><path d="${path}" fill="none" stroke="transparent" stroke-width="12"/><path d="${path}" fill="none" stroke="#fff" stroke-width="${stroke + 3}"${dash}/><path d="${path}" fill="none" stroke="${edge.color}" stroke-width="${stroke}"${dash} stroke-linecap="round" stroke-linejoin="round" pointer-events="none"/>${text}</g>`;
  }).join("");
  width = Math.max(width, ...nodes.map((node) => node.x + node.w + 100));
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
    const shorten = (value, limit) => { const text = String(value ?? ""); return text.length > limit ? `${text.slice(0, limit - 1)}…` : text; };
    const typeLabel = node.type === "rack" ? "rack" : node.type === "riser" ? "riser" : "ap";
    const subtitle = node.subtitle || "";
    const displayTitle = shorten(node.title, 13);
    const displaySubtitle = shorten(subtitle, 13);
    const titleFit = displayTitle !== String(node.title) ? ` textLength="${NODE_W - titleX - 8}" lengthAdjust="spacingAndGlyphs"` : "";
    const subtitleFit = displaySubtitle !== String(subtitle) ? ` textLength="${NODE_W - titleX - 8}" lengthAdjust="spacingAndGlyphs"` : "";
    const textLines = lines.map((line, index) => `<text x="12" y="${NODE_H + 2 + (index + 1) * 13 - 3}" class="das-node-ru"><title>${esc(line)}</title>${esc(line.length > 22 ? `${line.slice(0, 21)}…` : line)}</text>`).join("");
    const divider = lines.length ? `<line x1="10" x2="${NODE_W - 6}" y1="${lineY}" y2="${lineY}" class="das-node-ru-rule"/>` : "";
    const dash = node.type === "riser" ? ' stroke-dasharray="4 3"' : "";
    return `<g data-wifi-node-key="${esc(node.key)}" data-wifi-type="${typeLabel}" data-wifi-id="${esc(node.id)}" data-wifi-floor-id="${esc(node.floorId)}" data-x="${node.x}" data-y="${node.y}" role="button" tabindex="0" aria-label="${esc(typeLabel)} ${esc(node.title)}" opacity="${active ? 1 : 0.25}" style="cursor:grab"><title>${esc(node.title)} · ${esc(subtitle)}</title><rect class="das-node-box" x="${node.x}" y="${node.y}" width="${NODE_W}" height="${h}" rx="7" fill="#fff" stroke="${selectedNode ? "#ea580c" : node.color}" stroke-width="${selectedNode ? 2.5 : 1.4}"${dash}/><rect x="${node.x}" y="${node.y}" width="6" height="${h}" rx="3" fill="${node.color}"/><rect x="${node.x + 10}" y="${node.y + 12}" width="${iconWidth}" height="20" rx="4" fill="${node.type === "riser" ? "#57534e" : "#334155"}"/><text x="${node.x + 10 + iconWidth / 2}" y="${node.y + 25.5}" text-anchor="middle" font-size="${iconFont}" font-weight="700" fill="#fff" pointer-events="none">${esc(icon)}</text><text x="${node.x + titleX}" y="${node.y + 18}" class="das-node-name"${titleFit} pointer-events="none"><title>${esc(node.title)}</title>${esc(displayTitle)}</text><text x="${node.x + titleX}" y="${node.y + 34}" class="das-node-sub"${subtitleFit} pointer-events="none"><title>${esc(subtitle)}</title>${esc(displaySubtitle)}</text>${divider}${textLines}</g>`;
  }).join("");
  const height = Math.max(120, fixedHeight + 10);
  const vbW = width / Math.max(.4, zoom), vbH = height / Math.max(.4, zoom);
  const vbX = Math.max(0, Math.min(width - vbW, (width - vbW) / 2 + (pan.x || 0)));
  const vbY = Math.max(0, Math.min(height - vbH, (height - vbH) / 2 + (pan.y || 0)));
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vbX} ${vbY} ${vbW} ${vbH}" width="${width}" height="${height}" font-family="Inter, Arial, Helvetica, sans-serif">`, `<rect width="${width}" height="${height}" fill="#fff"/>`];
  for (const band of fixedBands) {
    if (!visibleFloor(band.floor.id)) continue;
    const fill = fixedBands.indexOf(band) % 2 ? "#f7faf9" : "#ffffff";
    const highlighted = dragPosition?.targetFloorId === band.floor.id;
    out.push(`<rect x="0" y="${band.y}" width="${width}" height="${band.h}" fill="${highlighted ? "#e8f2ff" : fill}" data-band="${esc(band.floor.id)}"/>${highlighted ? `<rect x="2" y="${band.y + 2}" width="${width - 4}" height="${band.h - 4}" fill="none" stroke="#2563eb" stroke-width="3" stroke-dasharray="8 5" pointer-events="none"/>` : ""}<line x1="0" y1="${band.y + band.h}" x2="${width}" y2="${band.y + band.h}" stroke="#dce7e2"/><text x="14" y="${band.y + 26}" class="das-band-name" textLength="110" lengthAdjust="spacingAndGlyphs"><title>${esc(band.floor.name || band.floor.id)}</title>${esc(String(band.floor.name || band.floor.id).slice(0, 24))}</text><text x="14" y="${band.y + 44}" class="das-band-sub">${(+band.floor.elevation || 0).toFixed(1)} m</text><line x1="${LABEL_W}" y1="${band.y}" x2="${LABEL_W}" y2="${band.y + band.h}" stroke="#e6eeeb"/>`);
  }
  out.push(edgeMarkup, nodeMarkup, "</svg>");
  return { svg: out.join("\n"), width, height, floors: fixedBands.length, nodes, edges, bands: fixedBands.map(({ floor, y, h }) => ({ floorId: floor.id, y, height: h })) };
}
