const palette = ["#1564AE", "#BC451F", "#007A62", "#8644A4", "#825A00", "#007C8C", "#B32C68", "#4D6526"];
const unassigned = { name: "No downstream sector", color: "#687780" };
const extraColor = (i) => {
  const hue = (i * 137.508 % 360) / 60;
  const low = 0.19, high = 0.62, mid = low + (high - low) * (1 - Math.abs(hue % 2 - 1));
  const channels = [[high, mid, low], [mid, high, low], [low, high, mid], [low, mid, high], [mid, low, high], [high, low, mid]][Math.floor(hue)];
  return `#${channels.map((channel) => Math.round(channel * 255).toString(16).padStart(2, "0")).join("")}`;
};

export function reportSectorStyles(nodes, cables, sectors) {
  const legend = sectors.map((sector, i) => ({ ...sector, color: palette[i] || extraColor(i) }));
  const known = new Set(legend.map(({ id }) => id));
  const incoming = new Map();
  for (const cable of cables) {
    const to = cable.rfTo || cable.to;
    if (!incoming.has(to)) incoming.set(to, []);
    incoming.get(to).push(cable);
  }
  const edgeSectors = new Map();
  const antennaSectors = new Map();
  const seeds = new Map();
  for (const node of nodes.values()) {
    if (node.kind !== "cellular") continue;
    const id = known.has(node.sectorId) ? node.sectorId : legend[0]?.id;
    if (!id) continue;
    antennaSectors.set(node.id, id);
    if (!seeds.has(id)) seeds.set(id, []);
    seeds.get(id).push(node.id);
  }
  for (const [sector, queue] of seeds) {
    const visited = new Set(queue);
    for (let i = 0; i < queue.length; i++) {
      for (const edge of incoming.get(queue[i]) || []) {
        if (!edgeSectors.has(edge.id)) edgeSectors.set(edge.id, new Set());
        edgeSectors.get(edge.id).add(sector);
        const from = edge.rfFrom || edge.from;
        if (!visited.has(from)) {
          visited.add(from);
          queue.push(from);
        }
      }
    }
  }
  const styles = new Map(legend.map((entry) => [entry.id, entry]));
  return {
    legend,
    unassigned,
    antenna: (id) => styles.get(antennaSectors.get(id)),
    forCable: (id) => {
      const sectorsOnCable = edgeSectors.get(id);
      return sectorsOnCable ? legend.filter((sector) => sectorsOnCable.has(sector.id)) : [unassigned];
    },
  };
}

// Group floor changes into feeder branches, following intervening same-floor
// equipment. A second downstream branch gets its own lane on the diagram.
export function trunkBranches(cables) {
  const linked = cables.filter(({ fromNode, toNode }) => fromNode && toNode);
  const incoming = new Map(linked.map((cable) => [cable.rfTo || cable.to, cable]));
  const crossing = linked.filter(({ fromNode, toNode }) => fromNode.floorId !== toNode.floorId);
  const crossingIds = new Set(crossing.map(({ id }) => id));
  const children = new Map();
  const roots = [];
  for (const cable of crossing) {
    const seen = new Set([cable.id]);
    let upstream = incoming.get(cable.rfFrom || cable.from);
    while (upstream && !seen.has(upstream.id) && !crossingIds.has(upstream.id)) {
      seen.add(upstream.id);
      upstream = incoming.get(upstream.rfFrom || upstream.from);
    }
    if (!upstream || seen.has(upstream.id)) {
      roots.push(cable);
    } else {
      if (!children.has(upstream.id)) children.set(upstream.id, []);
      children.get(upstream.id).push(cable);
    }
  }
  const branches = [];
  const visited = new Set();
  for (const first of [...roots, ...crossing]) {
    if (visited.has(first.id)) continue;
    const branch = [];
    for (let cable = first; cable && !visited.has(cable.id); cable = children.get(cable.id)?.[0]) {
      branch.push(cable);
      visited.add(cable.id);
    }
    branches.push(branch);
  }
  return branches;
}

// Keep all equipment on its floor and place successive passive stages in
// adjacent columns. Invalid cyclic parts still appear in the final column.
export function floorTopology(nodes, cables) {
  const incoming = new Map(nodes.map((node) => [node.id, 0]));
  const children = new Map();
  for (const { from, to } of cables) {
    incoming.set(to, incoming.get(to) + 1);
    if (!children.has(from)) children.set(from, []);
    children.get(from).push(to);
  }
  const rank = new Map();
  const queue = nodes.filter((node) => !incoming.get(node.id)).map((node) => node.id);
  for (const id of queue) rank.set(id, 0);
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    for (const to of children.get(id) || []) {
      rank.set(to, Math.max(rank.get(to) ?? 0, rank.get(id) + 1));
      incoming.set(to, incoming.get(to) - 1);
      if (!incoming.get(to)) queue.push(to);
    }
  }
  const columns = [];
  const cyclic = new Set(nodes.filter(({ id }) => incoming.get(id) > 0).map(({ id }) => id));
  for (const node of nodes.filter(({ id }) => !cyclic.has(id))) {
    const x = rank.get(node.id) ?? 0;
    (columns[x] ??= []).push(node);
  }
  if (cyclic.size) columns.push(nodes.filter(({ id }) => cyclic.has(id)));
  return columns;
}
