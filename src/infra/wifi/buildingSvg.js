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

/** Build the Wi-Fi all-floor plan using the cellular riser grid and node spacing. */
export function buildWifiBuildingSvg({ plan, design, racks = [], risers = [], selected = null, filter = {}, zoom = 1, pan = { x: 0, y: 0 }, dragPosition = null }) {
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
      const position = positions[key("ap", ap.id)];
      if (position && position.floorId === ap.floorId) adapter.wifiPosition = position;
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
  const layoutOnly = [];
  const branchAdapter = (id, floorId) => {
    const item = nodeAdapter("branch", id, floorId, "", "", "#6b8079");
    layoutOnly.push(item);
    return item.id;
  };
  for (const run of runVisible) {
    const rack = rackById.get(run.rackId);
    const ap = aps.find((item) => item.id === run.apId);
    if (!rack || !ap || !visibleRackIds.has(rack.id) || !nodes.some((node) => node.type === "ap" && node.id === ap.id)) continue;
    if (rack.floorId === ap.floorId) {
      const id = groupKey("same", rack.id, rack.floorId);
      const group = addRun(sameFloorGroups, id, { rackId: rack.id, floorId: rack.floorId }, run);
      group.anchorId ||= branchAdapter(`branch:${id}`, rack.floorId);
      continue;
    }
    const riser = riserById.get(run.riserId);
    if (!riser || !riserNodes.get(riser.id)?.has(rack.floorId) || !riserNodes.get(riser.id)?.has(ap.floorId)) continue;
    const rackKey = groupKey("rack-riser", rack.id, riser.id, rack.floorId);
    addRun(rackRiserGroups, rackKey, { rackId: rack.id, riserId: riser.id, floorId: rack.floorId }, run);
    const branchKey = groupKey("branch", rack.id, riser.id, ap.floorId);
    const branch = addRun(branchGroups, branchKey, { rackId: rack.id, riserId: riser.id, floorId: ap.floorId }, run);
    branch.anchorId ||= branchAdapter(`branch:${branchKey}`, ap.floorId);
    const from = floors.findIndex((floor) => floor.id === rack.floorId);
    const to = floors.findIndex((floor) => floor.id === ap.floorId);
    const first = Math.min(from, to), last = Math.max(from, to);
    for (let i = first; i < last; i++) {
      const upper = floors[i], lower = floors[i + 1];
      if (!riserNodes.get(riser.id)?.has(upper.id) || !riserNodes.get(riser.id)?.has(lower.id)) continue;
      addRun(riserSpanGroups, groupKey("span", riser.id, upper.id, lower.id), { riserId: riser.id, upperFloorId: upper.id, lowerFloorId: lower.id }, run);
    }
  }
  const layoutById = new Map([...adapters, ...layoutOnly].map((item) => [item.id, item]));
  const synthetic = [];
  const syntheticKeys = new Set();
  const addLayoutEdge = (from, to, port) => {
    if (!layoutById.has(from) || !layoutById.has(to)) return;
    const pair = `${from}>${to}`;
    if (syntheticKeys.has(pair)) return;
    syntheticKeys.add(pair);
    synthetic.push({ id: `layout-${synthetic.length}`, from, to, port: String(port ?? synthetic.length), lengthM: 0 });
  };
  for (const group of sameFloorGroups.values()) {
    addLayoutEdge(`rack:${group.rackId}`, group.anchorId, group.rackId);
    for (const run of group.runs) addLayoutEdge(group.anchorId, `ap:${run.apId}`, run.apName || run.apId);
  }
  for (const group of rackRiserGroups.values()) {
    addLayoutEdge(`rack:${group.rackId}`, `riser:${group.riserId}@${group.floorId}`, group.rackId);
  }
  // Arrange each shaft from the top floor down, regardless of which end is the rack.
  // This gives the cellular layout a clear, reserved vertical riser lane in both cases.
  for (const group of riserSpanGroups.values()) {
    addLayoutEdge(`riser:${group.riserId}@${group.upperFloorId}`, `riser:${group.riserId}@${group.lowerFloorId}`, group.riserId);
  }
  for (const group of branchGroups.values()) {
    addLayoutEdge(`riser:${group.riserId}@${group.floorId}`, group.anchorId, group.riserId);
    for (const run of group.runs) addLayoutEdge(group.anchorId, `ap:${run.apId}`, run.apName || run.apId);
  }
  const layoutPositions = {};
  for (const adapter of adapters) {
    const place = adapter.wifiPosition;
    if (place) layoutPositions[adapter.id] = place;
  }
  const layoutPlan = { floors, sources: [...adapters, ...layoutOnly], cellular: { cables: synthetic }, designPlan: { version: 2, pos: layoutPositions } };
  const arranged = designPlanLayout(layoutPlan, new Set([...adapters, ...layoutOnly].map((item) => item.id)), new Set(synthetic.map((item) => item.id)));
  const positionsByLayout = arranged.pos;
  let width = Math.max(LABEL_W + 24 + 210 + 40, ...nodes.map((node) => (positionsByLayout.get(node.layoutId)?.x || 0) + node.w + 100));
  for (const node of nodes) {
    const place = positionsByLayout.get(node.layoutId);
    if (place) { node.x = place.x; node.y = place.y; }
  }
  // Keep the riser immediately beside its rack on the rack floor. APs are laid
  // out to the right of their physical source, leaving a clear cable lane.
  for (const group of rackRiserGroups.values()) {
    const rack = nodes.find((node) => node.type === "rack" && node.id === group.rackId);
    const riser = nodes.find((node) => node.type === "riser" && node.id === group.riserId && node.floorId === group.floorId);
    if (!rack || !riser) continue;
    rack.x = Math.max(LABEL_W + 12 + NODE_W + 18, rack.x);
    riser.x = rack.x - NODE_W - 18;
    riser.y = rack.y;
  }
  if (dragPosition) {
    const dragged = nodes.find((node) => node.key === dragPosition.key);
    if (dragged) { dragged.x = dragPosition.x; dragged.y = dragPosition.y; }
  }
  for (const node of nodes.filter((item) => item.type === "ap")) {
    const run = runByAp.get(node.id);
    const rack = run && rackNodeFor(run.rackId);
    const riser = run?.riserId && nodes.find((item) => item.type === "riser" && item.id === run.riserId && item.floorId === node.floorId);
    const source = rack?.floorId === node.floorId ? rack : riser;
    if (source) node.x = Math.max(node.x, source.x + NODE_W + 72, rack?.floorId === node.floorId ? rack.x + NODE_W + 72 : 0);
  }
  function rackNodeFor(id) { return nodes.find((node) => node.type === "rack" && node.id === id); }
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
  for (const group of sameFloorGroups.values()) {
    const rack = rackNode(group);
    const apsForGroup = group.runs.map(apNode).filter(Boolean);
    if (!rack || !apsForGroup.length) continue;
    const branchX = rack.x + NODE_W + 18;
    const rackY = portY(rack, group.sourcePortIndex, group.sourcePortCount);
    const branchYs = apsForGroup.map((node) => node.y + node.h / 2);
    const low = Math.min(rackY, ...branchYs), high = Math.max(rackY, ...branchYs);
    addTrunk({ id: `trunk:same:${group.rackId}:${group.floorId}`, segment: "same-floor-trunk", path: `M${rack.x + NODE_W},${rackY} H${branchX} V${low} V${high}`, runs: group.runs, color: groupColor(group), labelX: branchX + 38, labelY: rack.y - 6 });
    for (const run of group.runs) {
      const ap = apNode(run);
      if (!ap) continue;
      const cy = ap.y + NODE_H / 2;
      const endX = ap.x;
      const d = `M${branchX},${cy} H${endX}`;
      addBranch(run, d, (branchX + endX) / 2, cy - 6, "same-floor-branch");
    }
  }
  for (const group of rackRiserGroups.values()) {
    const rack = rackNode(group), riser = riserNode(group.riserId, group.floorId);
    if (!rack || !riser) continue;
    const x1 = rack.x, x2 = riser.x + NODE_W;
    const y1 = portY(rack, group.sourcePortIndex, group.sourcePortCount);
    const y2 = portY(riser, group.targetPortIndex, group.targetPortCount);
    const mx = (x1 + x2) / 2;
    addTrunk({ id: `trunk:rack-riser:${group.rackId}:${group.riserId}:${group.floorId}`, segment: "rack-to-riser-trunk", path: `M${x1},${y1} H${mx} V${y2} H${x2}`, runs: group.runs, color: groupColor(group), labelX: (x1 + x2) / 2, labelY: Math.min(rack.y, riser.y) - 6 });
  }
  for (const group of riserSpanGroups.values()) {
    const upper = riserNode(group.riserId, group.upperFloorId), lower = riserNode(group.riserId, group.lowerFloorId);
    if (!upper || !lower) continue;
    const upperX = upper.x + NODE_W / 2, lowerX = lower.x + NODE_W / 2;
    const upperBottom = upper.y + NODE_H, lowerTop = lower.y;
    const gapY = (upperBottom + lowerTop) / 2;
    addTrunk({ id: `trunk:riser:${group.riserId}:${group.upperFloorId}:${group.lowerFloorId}`, segment: "between-floors-trunk", path: `M${upperX},${upperBottom} V${gapY} H${lowerX} V${lowerTop}`, runs: group.runs, color: groupColor(group), labelX: upperX + 40, labelY: gapY - 10, crossFloor: true });
  }
  for (const group of branchGroups.values()) {
    const riser = riserNode(group.riserId, group.floorId);
    const apsForGroup = group.runs.map(apNode).filter(Boolean);
    if (!riser || !apsForGroup.length) continue;
    const rack = rackNode(group);
    const sameFloorRackRight = rack?.floorId === group.floorId ? rack.x + NODE_W : 0;
    const branchX = Math.max(riser.x + NODE_W, sameFloorRackRight) + 18;
    const y1 = portY(riser, group.sourcePortIndex, group.sourcePortCount);
    const branchYs = apsForGroup.map((node) => node.y + node.h / 2);
    const low = Math.min(...branchYs), high = Math.max(...branchYs);
    const blockers = nodes.filter((node) => node.floorId === group.floorId && node.type !== "ap");
    const corridorY = Math.max(riser.y + riser.h, ...blockers.map((node) => node.y + node.h)) + 12;
    addTrunk({ id: `trunk:riser-branch:${group.riserId}:${group.floorId}:${group.rackId}`, segment: "riser-branch-trunk", path: `M${riser.x + NODE_W},${y1} V${corridorY} H${branchX} V${low} V${high}`, runs: group.runs, color: groupColor(group), labelX: branchX + 38, labelY: corridorY - 6 });
    for (const run of group.runs) {
      const ap = apNode(run);
      if (!ap) continue;
      const cy = ap.y + NODE_H / 2;
      const endX = ap.x;
      addBranch(run, `M${branchX},${cy} H${endX}`, (branchX + endX) / 2, cy - 6, "riser-to-ap-branch");
    }
  }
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
  const height = Math.max(120, arranged.height + 10);
  const vbW = width / Math.max(.4, zoom), vbH = height / Math.max(.4, zoom);
  const vbX = Math.max(0, Math.min(width - vbW, (width - vbW) / 2 + (pan.x || 0)));
  const vbY = Math.max(0, Math.min(height - vbH, (height - vbH) / 2 + (pan.y || 0)));
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vbX} ${vbY} ${vbW} ${vbH}" width="${width}" height="${height}" font-family="Inter, Arial, Helvetica, sans-serif">`, `<rect width="${width}" height="${height}" fill="#fff"/>`];
  for (const band of arranged.bands) {
    if (!visibleFloor(band.floor.id)) continue;
    const fill = arranged.bands.indexOf(band) % 2 ? "#f7faf9" : "#ffffff";
    out.push(`<rect x="0" y="${band.y}" width="${width}" height="${band.h}" fill="${fill}" data-band="${esc(band.floor.id)}"/><line x1="0" y1="${band.y + band.h}" x2="${width}" y2="${band.y + band.h}" stroke="#dce7e2"/><text x="14" y="${band.y + 26}" class="das-band-name" textLength="110" lengthAdjust="spacingAndGlyphs"><title>${esc(band.floor.name || band.floor.id)}</title>${esc(String(band.floor.name || band.floor.id).slice(0, 24))}</text><text x="14" y="${band.y + 44}" class="das-band-sub">${(+band.floor.elevation || 0).toFixed(1)} m</text><line x1="${LABEL_W}" y1="${band.y}" x2="${LABEL_W}" y2="${band.y + band.h}" stroke="#e6eeeb"/>`);
  }
  out.push(edgeMarkup, nodeMarkup, "</svg>");
  return { svg: out.join("\n"), width, height, floors: arranged.bands.length, nodes, edges, bands: arranged.bands.map(({ floor, y, h }) => ({ floorId: floor.id, y, height: h })) };
}
