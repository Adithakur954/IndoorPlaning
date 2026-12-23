import { cableEndpoints } from "./physicalPorts.js";
import { physicalComponentId, rfComponentId } from "./physicalShafts.js";

const FEED_COLORS = ["#1d4ed8", "#b45309", "#047857", "#7e22ce", "#be123c", "#0e7490"];

function indexWires(cables, endpoint) {
  const indexed = new Map();
  for (const cable of cables) {
    const id = cable[endpoint];
    if (!indexed.has(id)) indexed.set(id, []);
    indexed.get(id).push(cable);
  }
  return indexed;
}

// Use the whole network, so a shaft keeps its feed even if the BTS is hidden.
export function schematicFeeds(sources, cables, plan) {
  const sourcesById = new Map(sources.map((source) => [source.id, source]));
  const wireGraph = !plan ? cables : cables.map((cable) => {
    const ends = cableEndpoints(plan, cable);
    return { ...cable, from: rfComponentId(cable.from, ends?.from?.port), to: rfComponentId(cable.to, ends?.to?.port) };
  });
  const outgoing = indexWires(wireGraph, "from");
  const feeds = sources.filter((source) => source.dasType === "source").map((source, index) => ({
    id: source.id,
    name: source.name || "BTS",
    color: FEED_COLORS[index % FEED_COLORS.length],
  }));
  const nodeFeeds = new Map();
  const cableFeeds = new Map();
  const add = (index, id, feed) => {
    if (!index.has(id)) index.set(id, new Set());
    index.get(id).add(feed);
  };
  for (const feed of feeds) {
    const stack = [feed.id];
    const visited = new Set();
    while (stack.length) {
      const id = stack.pop();
      if (visited.has(id)) continue;
      visited.add(id);
      add(nodeFeeds, physicalComponentId(id), feed.id);
      for (const cable of outgoing.get(id) || []) {
        const target = sourcesById.get(physicalComponentId(cable.to));
        if (!target || target.dasType === "source") continue;
        add(cableFeeds, cable.id, feed.id);
        stack.push(cable.to);
      }
    }
  }
  return { feeds, nodeFeeds, cableFeeds };
}

export function schematicTrace(cables, selected) {
  const edge = selected.type === "cable" ? cables.find((cable) => cable.id === selected.id) : null;
  const wireIds = new Set(edge ? [edge.id] : []);
  const nodeIds = new Set();
  if (selected.type === "cable" && !edge) return { wireIds, nodeIds };
  const walk = (start, endpoint, next) => {
    const indexed = indexWires(cables, endpoint);
    const visited = new Set();
    const stack = [start];
    while (stack.length) {
      const id = stack.pop();
      if (visited.has(id)) continue;
      visited.add(id);
      nodeIds.add(id);
      for (const cable of indexed.get(id) || []) {
        wireIds.add(cable.id);
        stack.push(cable[next]);
      }
    }
  };
  walk(edge?.from ?? selected.id, "to", "from");
  walk(edge?.to ?? selected.id, "from", "to");
  return { wireIds, nodeIds };
}

export const SHAFT_LANE_SPACING = 12;
export const SHAFT_LANE_START = 24;

// Run vertical feeders in distinct slots beside the source column. Their
// schematic coordinates are independent of the cable path on the floor plan.
// A cable to a part drawn below on another floor (a riser run) leaves the
// bottom of its part: down / downIndex / downCount number those runs, the one
// nearest straight below first. The other outputs leave the right side:
// outputIndex / outputCount number those.
export function schematicWireLanes(cables, positions, items) {
  const departures = indexWires(cables, "from");
  const crossByColumn = new Map();
  const wires = new Map();
  for (const outputs of departures.values()) {
    const from = positions.get(outputs[0].from);
    const isDown = (cable) => items.get(cable.from).floorId !== items.get(cable.to).floorId && positions.get(cable.to).y > from.y;
    const downs = outputs.filter(isDown).sort((a, b) =>
      Math.abs(positions.get(a.to).x - from.x) - Math.abs(positions.get(b.to).x - from.x) || positions.get(a.to).x - positions.get(b.to).x);
    downs.forEach((cable, index) => wires.set(cable.id, { cross: true, down: true, downIndex: index, downCount: downs.length, outputIndex: 0, outputCount: 1 }));
    const sorted = outputs.filter((cable) => !isDown(cable)).sort((a, b) => positions.get(a.to).y - positions.get(b.to).y);
    sorted.forEach((cable, index) => {
      const cross = items.get(cable.from).floorId !== items.get(cable.to).floorId;
      wires.set(cable.id, { cross, outputIndex: index, outputCount: sorted.length });
      if (!cross) return;
      const column = positions.get(cable.from).x;
      if (!crossByColumn.has(column)) crossByColumn.set(column, []);
      crossByColumn.get(column).push(cable);
    });
  }
  for (const cablesInColumn of crossByColumn.values()) {
    cablesInColumn.sort((a, b) => positions.get(a.to).y - positions.get(b.to).y);
    cablesInColumn.forEach((cable, index) => {
      wires.get(cable.id).lane = SHAFT_LANE_START + index * SHAFT_LANE_SPACING;
    });
  }
  return wires;
}
