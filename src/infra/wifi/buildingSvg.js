import { designPlanLayout } from "../cellular/designPlanView.js";
const esc = (value) => String(value ?? "").replace(/[&<>\"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]);
const COLORS = { ok: "#1f8a4c", "near limit": "#d98200", PoE: "#c0392b", "too long": "#c0392b" };
const orderFloors = (floors) => [...floors].sort((a, b) => (+b.elevation || 0) - (+a.elevation || 0));
const dims = { rack: [150, 48], switch: [152, 42], patchPanel: [152, 42], riser: [30, 30], cable: [152, 38], ap: [152, 42] };
const label = (s) => esc(s || "");
const key = (type, id) => `${type}:${id}`;

/** Build a component-only, editable schematic. Coordinates are plan-relative view positions. */
export function buildWifiBuildingSvg({ plan, design, racks = [], risers = [], selected = null, filter = {}, zoom = 1, pan = { x: 0, y: 0 } }) {
  const floors = orderFloors(plan.floors || []);
  if (!floors.length) return null;
  const aps = (plan.sources || []).filter((item) => item.kind === "wifi");
  const runs = design?.runs || [];
  const apById = new Map(aps.map((item) => [item.id, item]));
  const rackById = new Map(racks.map((item) => [item.id, item]));
  const runByAp = new Map(runs.map((item) => [item.apId, item]));
  const riserIds = [...new Set([...risers.map((item) => item.id), ...runs.map((run) => run.riserId).filter(Boolean)])];
  const riserById = new Map([...risers, ...riserIds.filter((id) => !risers.some((r) => r.id === id)).map((id) => ({ id, name: "Riser" }))].map((item) => [item.id, item]));
  const saved = plan.wifiDesignPlan || {};
  const positions = saved.pos || {};
  const hidden = new Set(saved.hidden || []);
  const hiddenCables = new Set((saved.hiddenCables || []).map((item) => String(item).startsWith("cable:") ? item : `cable:${item}`));
  const componentRows = (floor) => racks.filter((rack) => rack.floorId === floor.id).reduce((sum, rack) => {
    const summary = (design?.racks || []).find((item) => item.rackId === rack.id);
    return sum + 1 + (summary?.switches || 0) + (summary?.patchPanels || 0);
  }, 0);
  const maxRows = Math.max(1, ...floors.map((floor) => Math.max(aps.filter((a) => a.floorId === floor.id).length, componentRows(floor))));
  const X = { floor: 18, rack: 190, switch: 382, patchPanel: 570, riser: 822, cable: 900, ap: 1110 };
  let width = 1420;
  const header = 0;
  const floorMap = new Map();
  let y = header;
  floors.forEach((floor) => {
    const floorAps = aps.filter((ap) => ap.floorId === floor.id).sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id), undefined, { numeric: true }));
    const floorRacks = racks.filter((rack) => rack.floorId === floor.id);
    const floorRuns = runs.filter((run) => run.floorId === floor.id).sort((a, b) => String(a.apName || a.apId).localeCompare(String(b.apName || b.apId), undefined, { numeric: true }));
    const rows = Math.max(1, floorAps.length, componentRows(floor), floorRuns.length);
    floorMap.set(floor.id, { floor, y, oldY: y, floorAps, floorRacks, floorRuns, baseHeight: 52 + rows * 58 });
    y += 52 + rows * 58 + 10;
  });
  const nodes = [];
  const edges = [];
  const selectedRunIds = new Set();
  const selectedId = selected && ["switch", "patchPanel"].includes(selected.type) ? selected.id.split("~", 1)[0] : selected?.id;
  if (selected) {
    const matched = selected.type === "ap" || selected.type === "cable" ? runs.filter((run) => run.apId === selectedId)
      : selected.type === "riser" ? runs.filter((run) => run.riserId === selectedId)
        : ["rack", "switch", "patchPanel"].includes(selected.type) ? runs.filter((run) => run.rackId === selectedId) : [];
    matched.forEach((run) => selectedRunIds.add(run.apId));
  }
  const visibleFloor = (id) => !filter.floorId || filter.floorId === "all" || filter.floorId === id;
  const visibleRun = (run) => visibleFloor(run.floorId) && (!filter.status || filter.status === "all" || (run.check || "unrouted") === filter.status) && (!filter.rackId || filter.rackId === "all" || run.rackId === filter.rackId) && (!filter.branchOnly || selectedRunIds.has(run.apId));
  const visibleType = (type) => !filter.type || filter.type === "all" || filter.type === type || (type === "cable" && filter.type === "cable");
  const componentPosition = (type, id, floorId, index, yFloor) => {
    const [w, h] = dims[type];
    const stored = positions[key(type, id)];
    const x = stored && stored.floorId === floorId ? Number(stored.x) : X[type];
    const py = stored && stored.floorId === floorId ? yFloor + Number(stored.dy) : yFloor + 44 + index * 58;
    return { x: Math.max(172, Math.min(width - w - 12, x)), y: Math.max(yFloor + 36, py), w, h };
  };
  const addNode = (type, id, floorId, index, floorInfo, title, subtitle, color, options = {}) => {
    const k = key(type, id);
    const p = componentPosition(type, id, floorId, index, floorInfo.y);
    const node = { key: k, layoutId: type === "riser" ? `${k}@${floorId}` : k, type, id, floorId, ...p, title, subtitle, color, ...options };
    nodes.push(node);
    return node;
  };
  for (const info of floorMap.values()) {
    if (!visibleFloor(info.floor.id)) continue;
    const { floor, y: fy, floorAps, floorRacks, floorRuns } = info;
    const visibleRunList = floorRuns.filter((run) => (visibleType("cable") || visibleType("ap")) && visibleRun(run));
    for (const rack of floorRacks.filter((item) => (!filter.rackId || filter.rackId === "all" || filter.rackId === item.id))) {
      const idx = floorRacks.findIndex((item) => item.id === rack.id);
      const summary = (design?.racks || []).find((item) => item.rackId === rack.id) || {};
      const made = {};
      if (visibleType("rack") && !hidden.has(key("rack", rack.id))) made.rack = addNode("rack", rack.id, floor.id, idx, info, rack.name || "Rack", "Equipment rack", "#0d7662", { summary });
      if (visibleType("switch") && !hidden.has(key("switch", rack.id))) made.switch = addNode("switch", rack.id, floor.id, idx, info, `${summary.switches || 0} × PoE switch`, `${summary.poeAllocatedW || 0} W allocated`, "#4c8073", { summary });
      if (visibleType("patchPanel") && !hidden.has(key("patchPanel", rack.id))) made.patchPanel = addNode("patchPanel", rack.id, floor.id, idx, info, `${summary.patchPanels || 0} × patch panel`, `${summary.apCount || 0} AP drops`, "#8170ad", { summary });
      if (made.rack && made.switch) edges.push({ id: `rack-switch:${rack.id}`, from: made.rack, to: made.switch, color: "#497369", rackId: rack.id });
      if (made.switch && made.patchPanel) edges.push({ id: `switch-panel:${rack.id}`, from: made.switch, to: made.patchPanel, color: "#497369", rackId: rack.id });
    }
    for (const run of visibleRunList) {
      const ap = apById.get(run.apId);
      if (!ap) continue;
      const i = floorRuns.findIndex((item) => item.apId === run.apId);
      const color = COLORS[run.check] || "#87968f";
      const cableVisible = visibleType("cable") && !hiddenCables.has(key("cable", run.apId));
      const apVisible = visibleType("ap") && !hidden.has(key("ap", ap.id));
      const cable = cableVisible ? addNode("cable", run.apId, floor.id, i, info, run.cableName || "Ethernet cable", `${Number(run.permanentLinkM || 0).toFixed(1)} m · ${run.check || "unrouted"}`, color, { run }) : null;
      const apNode = apVisible ? addNode("ap", ap.id, floor.id, i, info, ap.name || "Access point", `${Number(run.portPowerW || 0)} W PoE`, color, { run }) : null;
      const rack = rackById.get(run.rackId);
      const panel = nodes.find((node) => node.type === "patchPanel" && node.id === run.rackId && node.floorId === rack?.floorId);
      if (panel && cable) edges.push({ id: `cable:${run.apId}`, from: panel, to: cable, color, apId: run.apId, rackId: run.rackId });
      if (run.riserId) {
        const riser = riserById.get(run.riserId);
        const riserFloor = floorMap.get(floor.id);
        if (riser && riserFloor && cable && visibleType("riser") && !hidden.has(key("riser", riser.id))) {
          const ri = Math.max(0, risers.findIndex((item) => item.id === riser.id));
          const riserNode = nodes.find((node) => node.type === "riser" && node.id === riser.id && node.floorId === floor.id) || addNode("riser", riser.id, floor.id, ri, riserFloor, riser.name || "Riser", "Vertical pathway", "#7c3aed", { riser });
          edges.push({ id: `riser:${run.apId}`, from: cable, to: riserNode, color, apId: run.apId, rackId: run.rackId });
        }
      }
      if (cable && apNode) edges.push({ id: `ap:${run.apId}`, from: cable, to: apNode, color, apId: run.apId, rackId: run.rackId });
    }
    for (const ap of floorAps.filter((item) => !runByAp.has(item.id) && visibleType("ap") && !hidden.has(key("ap", item.id)))) {
      const idx = floorAps.findIndex((item) => item.id === ap.id);
      addNode("ap", ap.id, floor.id, idx, info, ap.name || "Access point", "Not routed", "#87968f");
    }
  }
  for (const run of runs.filter((item) => item.riserId)) {
    const rack = rackById.get(run.rackId);
    if (rack?.floorId === run.floorId) continue;
    const rackInfo = rack && floorMap.get(rack.floorId);
    const apInfo = floorMap.get(run.floorId);
    const panel = nodes.find((node) => node.type === "patchPanel" && node.id === run.rackId && node.floorId === rack?.floorId);
    if (!rackInfo || !apInfo || !panel || !visibleFloor(rack.floorId) || !visibleFloor(run.floorId) || !visibleType("riser")) continue;
    const riser = riserById.get(run.riserId);
    if (!riser || hidden.has(key("riser", riser.id))) continue;
    const i = Math.max(0, risers.findIndex((item) => item.id === riser.id));
    const source = nodes.find((node) => node.type === "riser" && node.id === riser.id && node.floorId === run.floorId);
    const dest = nodes.find((node) => node.type === "riser" && node.id === riser.id && node.floorId === rack.floorId)
      || addNode("riser", riser.id, rack.floorId, i, rackInfo, riser.name || "Riser", "Vertical pathway", "#7c3aed", { riser });
    const color = COLORS[run.check] || "#87968f";
    edges.push({ id: `riser-rack:${run.apId}`, from: panel, to: dest, color, apId: run.apId, rackId: run.rackId });
    if (source) edges.push({ id: `riser-span:${run.apId}`, from: dest, to: source, color, apId: run.apId, rackId: run.rackId, vertical: true });
  }
  // Include risers even when no current cable uses them, so they remain selectable.
  for (const riser of risers) {
    if (!visibleType("riser") || hidden.has(key("riser", riser.id))) continue;
    for (const info of floorMap.values()) {
      if (riser.floorIds?.length && !riser.floorIds.includes(info.floor.id)) continue;
      if (!visibleFloor(info.floor.id)) continue;
      if (!nodes.some((node) => node.type === "riser" && node.id === riser.id && node.floorId === info.floor.id)) addNode("riser", riser.id, info.floor.id, 0, info, riser.name || "Riser", "Vertical pathway", "#7c3aed", { riser });
    }
  }
  // Reuse cellular's floor-band/riser-grid layout with an adapter graph. Only
  // presentation records are adapted; canonical Wi-Fi plan and cabling stay untouched.
  const layoutSources = nodes.map((node) => ({ id: node.layoutId, kind: "das", dasType: "coupler", floorId: node.floorId, name: node.title }));
  // Lay Wi-Fi's rack-to-AP path through the same floor-band grid used by cellular.
  const layoutCables = edges.map((edge, index) => ({ id: `edge-${index}`, from: edge.from.layoutId, to: edge.to.layoutId, port: String(index), lengthM: 0 }));
  const layoutPos = {};
  for (const node of nodes) {
    const savedPlace = positions[node.key];
    if (savedPlace && savedPlace.floorId === node.floorId) layoutPos[node.layoutId] = savedPlace;
  }
  const layoutPlan = {
    floors,
    sources: layoutSources,
    cellular: { cables: layoutCables },
    designPlan: { version: 2, pos: layoutPos, hidden: [], hiddenCables: [] },
  };
  const arranged = designPlanLayout(layoutPlan, new Set(layoutSources.map((item) => item.id)), new Set(layoutCables.map((item) => item.id)));
  for (const node of nodes) {
    const p = arranged.pos.get(node.layoutId);
    if (p) {
      node.x = p.x;
      node.y = p.y;
    }
  }
  width = Math.max(width, ...nodes.map((node) => node.x + node.w + 50));
  for (const band of arranged.bands) {
    const info = floorMap.get(band.floor.id);
    if (info) { info.y = band.y; info.height = band.h; }
  }
  const selectedPath = selected ? new Set(selectedRunIds) : null;
  const edgesMarkup = edges.map((edge) => {
    const x1 = edge.from.x + edge.from.w; const y1 = edge.from.y + edge.from.h / 2;
    const x2 = edge.to.x; const y2 = edge.to.y + edge.to.h / 2;
    const bend = (x1 + x2) / 2;
    const active = !selected || (edge.apId && selectedPath.has(edge.apId)) || (selected.type === "rack" && selected.id === edge.rackId) || (selectedPath && [...selectedPath].some((apId) => runByAp.get(apId)?.rackId === edge.rackId));
    if (filter.branchOnly && !active) return "";
    const cableEdge = edge.apId ? `data-wifi-cable-id="${esc(edge.apId)}"` : "";
    return `<path data-wifi-edge-id="${esc(edge.id)}" ${cableEdge} d="M ${x1} ${y1} H ${bend} V ${y2} H ${x2}" fill="none" stroke="${edge.color}" stroke-width="${active ? 3 : 1.5}"${edge.vertical ? ' stroke-dasharray="8 5"' : ""} opacity="${active ? 1 : .16}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join("");
  const shownNodes = filter.branchOnly && selected ? nodes.filter((node) => !nodeMarkupIsDim(node)) : nodes;
  function nodeMarkupIsDim(node) {
    return selected && !((selected.type === node.type && selected.id === node.id) || (node.run && selectedPath?.has(node.run.apId)) || (["switch", "patchPanel", "rack"].includes(node.type) && selectedPath && [...selectedPath].some((apId) => runByAp.get(apId)?.rackId === node.id)) || (node.type === "riser" && selectedPath && [...selectedPath].some((apId) => runByAp.get(apId)?.riserId === node.id)));
  }
  const nodeMarkup = shownNodes.map((node) => {
    const [w, h] = dims[node.type];
    const k = node.key;
    const active = !selected || (selected.type === node.type && selected.id === node.id) || (node.run && selectedPath?.has(node.run.apId)) || (["switch", "patchPanel", "rack"].includes(node.type) && selectedPath && [...selectedPath].some((apId) => runByAp.get(apId)?.rackId === node.id)) || (node.type === "riser" && selectedPath && [...selectedPath].some((apId) => runByAp.get(apId)?.riserId === node.id));
    const selectedStroke = selected?.type === node.type && selected.id === node.id;
    const opacity = active ? 1 : .2;
    const color = node.color;
    const fill = node.type === "rack" ? "#172c3a" : node.type === "switch" ? "#e8f2ef" : node.type === "patchPanel" ? "#f0edfa" : "#fff";
    const titleColor = node.type === "rack" ? "#fff" : "#1e293b";
    const subColor = node.type === "rack" ? "#dbe7ed" : color;
    const floorX = node.x; const floorY = node.y;
    const icon = ({ rack: "R", switch: "SW", patchPanel: "PP", riser: "↑", cable: "C", ap: "AP" })[node.type];
    const badge = node.type === "riser" ? `<path d="M ${floorX + 15} ${floorY} l 15 15 -15 15 -15 -15 Z" fill="#7c3aed" stroke="#fff" stroke-width="2"/>` : `<rect x="${floorX}" y="${floorY}" width="${w}" height="${h}" rx="7" fill="${fill}" stroke="${selectedStroke ? "#0d7662" : color}" stroke-width="${selectedStroke ? 3.5 : 2}"/><path d="M ${floorX + 6} ${floorY + 1} V ${floorY + h - 1}" stroke="${color}" stroke-width="6" stroke-linecap="round"/><rect x="${floorX + 13}" y="${floorY + 10}" width="22" height="22" rx="4" fill="#334155"/><text x="${floorX + 24}" y="${floorY + 24}" text-anchor="middle" font-size="${icon.length > 1 ? 7 : 9}" font-weight="700" fill="#fff" pointer-events="none">${icon}</text>`;
    const textX = node.type === "riser" ? floorX + 15 : floorX + 42;
    const textY = node.type === "riser" ? floorY + 48 : floorY + 17;
    return `<g data-wifi-node-key="${esc(k)}" data-wifi-type="${esc(node.type)}" data-wifi-id="${esc(node.id)}" data-wifi-floor-id="${esc(node.floorId)}" data-x="${floorX}" data-y="${floorY}" role="button" tabindex="0" aria-label="${label(node.type)} ${label(node.title)}" opacity="${opacity}" style="cursor:grab"><title>${label(node.title)} · ${label(node.subtitle)}</title>${badge}<text x="${textX}" y="${textY}" font-size="10.5" font-weight="700" fill="${titleColor}" pointer-events="none">${label(node.title)}</text><text x="${textX}" y="${textY + 15}" font-size="9" fill="${subColor}" pointer-events="none">${label(node.subtitle)}</text></g>`;
  }).join("");
  const visibleRuns = runs.filter(visibleRun);
  const height = Math.max(header + 40, [...floorMap.values()].reduce((max, info) => Math.max(max, info.y + info.height + 10), 0));
  const vbW = width / Math.max(.4, zoom); const vbH = height / Math.max(.4, zoom);
  const vbX = Math.max(0, Math.min(width - vbW, (width - vbW) / 2 + (pan.x || 0)));
  const vbY = Math.max(0, Math.min(height - vbH, (height - vbH) / 2 + (pan.y || 0)));
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vbX} ${vbY} ${vbW} ${vbH}" width="${width}" height="${height}" font-family="Arial, Helvetica, sans-serif">`, `<rect width="${width}" height="${height}" fill="#fff"/>`];
  for (const info of floorMap.values()) {
    if (!visibleFloor(info.floor.id)) continue;
    out.push(`<rect x="0" y="${info.y}" width="${width}" height="${info.height}" fill="#${floors.indexOf(info.floor) % 2 ? "f7faf9" : "ffffff"}" data-band="${esc(info.floor.id)}"/>`);
    out.push(`<rect x="165" y="${info.y}" width="${width - 165}" height="${info.height}" fill="none" stroke="#dce7e2"/>`);
    out.push(`<text x="14" y="${info.y + 28}" font-size="15" font-weight="700" fill="#24443b">${label(info.floor.name || info.floor.id)}</text><text x="14" y="${info.y + 47}" font-size="11" fill="#71877f">${(+info.floor.elevation || 0).toFixed(1)} m</text>`);
  }
  out.push(`<line x1="165" y1="0" x2="165" y2="${height}" stroke="#dce7e2"/>`);
  out.push(edgesMarkup, nodeMarkup, "</svg>");
  return { svg: out.join("\n"), width, height, floors: floorMap.size, nodes, edges, bands: [...floorMap.values()].map(({ floor, y, height }) => ({ floorId: floor.id, y, height })) };
}
