// Port aware, source rooted view of the configured DAS graph for engineering
// drawings. This deliberately consumes the same node/cable records used by
// das.js and never infers additional RF stages.
const portName = (node, cable) => {
  if (cable.fromFeederPort) return cable.fromFeederPort;
  if (node?.dasType === "coupler") return cable.port === "tap" ? "Tap" : "Through";
  if (cable.port) return cable.port.replace(/^out(\d+)$/, "Out $1").replace(/^\w/, (x) => x.toUpperCase());
  return "Out";
};

export function sourceNetworkLayouts(nodes, cables) {
  const declared = new Set(nodes.map((node) => node.id));
  const usedPhysical = new Set();
  const logical = new Map();
  for (const edge of cables) for (const [id, physicalId, label, node] of [
    [edge.rfFrom, edge.from, edge.fromFeederPort, edge.fromNode],
    [edge.rfTo, edge.to, edge.toFeederPort, edge.toNode],
  ]) {
    if (id && id !== physicalId && node && declared.has(physicalId))
      logical.set(id, { ...node, id, name: `${node.name} · ${label.replace(/ · (In|Out)$/, "")}` });
    else usedPhysical.add(physicalId);
  }
  if (logical.size) {
    const mapped = new Set([...logical.values()].map((node) => JSON.parse(node.id)[1]));
    nodes = [...nodes.filter((node) => !mapped.has(node.id) || usedPhysical.has(node.id)), ...logical.values()];
    cables = cables.map((edge) => ({ ...edge, from: edge.rfFrom || edge.from, to: edge.rfTo || edge.to }));
  }
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const validEdges = cables.filter((edge) => byId.has(edge.from) && byId.has(edge.to));
  const outgoing = new Map(), incoming = new Map();
  for (const edge of validEdges) {
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
    if (!incoming.has(edge.to)) incoming.set(edge.to, []);
    outgoing.get(edge.from).push(edge);
    incoming.get(edge.to).push(edge);
  }
  const sources = nodes.filter((node) => node.dasType === "source");
  const layouts = sources.map((source) => {
    const reachable = new Set([source.id]), queue = [source.id], edges = new Set();
    for (let i = 0; i < queue.length; i++) {
      for (const edge of outgoing.get(queue[i]) || []) {
        edges.add(edge.id);
        if (!reachable.has(edge.to)) { reachable.add(edge.to); queue.push(edge.to); }
      }
    }
    // Kahn layering preserves directed sequence. Nodes left behind are marked
    // cyclic and drawn in a separate warning lane rather than silently lost.
    const degree = new Map([...reachable].map((id) => [id, (incoming.get(id) || []).filter((e) => reachable.has(e.from)).length]));
    const rank = new Map([[source.id, 0]]), ready = [source.id];
    for (let i = 0; i < ready.length; i++) {
      const id = ready[i];
      for (const edge of outgoing.get(id) || []) if (reachable.has(edge.to)) {
        rank.set(edge.to, Math.max(rank.get(edge.to) ?? 0, (rank.get(id) || 0) + 1));
        degree.set(edge.to, degree.get(edge.to) - 1);
        if (degree.get(edge.to) === 0) ready.push(edge.to);
      }
    }
    const processed = new Set(ready);
    const cyclic = [...reachable].filter((id) => !processed.has(id));
    const cycleRank = Math.max(0, ...rank.values()) + 1;
    cyclic.forEach((id) => rank.set(id, cycleRank));
    const columns = [];
    for (const id of reachable) (columns[rank.get(id)] ||= []).push(byId.get(id));
    const terminals = [...reachable]
      .filter((id) => byId.get(id)?.kind === "cellular" || !(outgoing.get(id) || []).some((e) => reachable.has(e.to)))
      .map((id) => byId.get(id));
    return {
      source, nodes: [...reachable].map((id) => byId.get(id)),
      edges: validEdges.filter((edge) => edges.has(edge.id)).map((edge) => ({ ...edge, fromNode: byId.get(edge.from), toNode: byId.get(edge.to),
        outputLabel: portName(byId.get(edge.from), edge), inputLabel: edge.toFeederPort || "In" })),
      columns, terminals, cyclic, multiInput: [...reachable].filter((id) => (incoming.get(id) || []).filter((e) => reachable.has(e.from)).length > 1),
    };
  });
  // Merge source traces when they converge on any shared physical node. This
  // view is used by the detailed schematic so combiners show all configured
  // inputs once; `layouts` remains source-specific for sector allocation.
  const parent = new Map(sources.map((source) => [source.id, source.id]));
  const find = (id) => parent.get(id) === id ? id : (parent.set(id, find(parent.get(id))), parent.get(id));
  const join = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(rb, ra); };
  const owners = new Map();
  layouts.forEach((layout) => layout.nodes.forEach((node) => {
    if (owners.has(node.id)) join(layout.source.id, owners.get(node.id));
    else owners.set(node.id, layout.source.id);
  }));
  const groups = new Map();
  for (const layout of layouts) {
    const key = find(layout.source.id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(layout);
  }
  const networks = [...groups.values()].map((group) => {
    const sourceIds = new Set(group.map((item) => item.source.id));
    const reachable = new Set(group.flatMap((item) => item.nodes.map((node) => node.id)));
    const edgeIds = new Set(group.flatMap((item) => item.edges.map((edge) => edge.id)));
    const edges = validEdges.filter((edge) => edgeIds.has(edge.id));
    const indegree = new Map([...reachable].map((id) => [id, edges.filter((edge) => edge.to === id).length]));
    const rank = new Map([...sourceIds].map((id) => [id, 0]));
    const queue = [...sourceIds];
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i];
      for (const edge of outgoing.get(id) || []) if (reachable.has(edge.to) && edgeIds.has(edge.id)) {
        rank.set(edge.to, Math.max(rank.get(edge.to) ?? 0, (rank.get(id) || 0) + 1));
        indegree.set(edge.to, indegree.get(edge.to) - 1);
        if (indegree.get(edge.to) === 0) queue.push(edge.to);
      }
    }
    const processed = new Set(queue);
    const cyclic = [...reachable].filter((id) => !processed.has(id));
    const cycleRank = Math.max(0, ...rank.values()) + 1;
    cyclic.forEach((id) => rank.set(id, cycleRank));
    const columns = [];
    for (const id of reachable) (columns[rank.get(id)] ||= []).push(byId.get(id));
    const terminals = [...reachable]
      .filter((id) => byId.get(id)?.kind === "cellular" || !(outgoing.get(id) || []).some((edge) => edgeIds.has(edge.id)))
      .map((id) => byId.get(id));
    return { source: group[0].source, sources: group.map((item) => item.source), nodes: [...reachable].map((id) => byId.get(id)), edges,
      columns, terminals, cyclic, multiInput: [...reachable].filter((id) => edges.filter((edge) => edge.to === id).length > 1) };
  });
  const reached = new Set(layouts.flatMap((item) => item.nodes.map((node) => node.id)));
  return { layouts, networks, disconnected: nodes.filter((node) => !reached.has(node.id)), invalidEdges: cables.filter((edge) => !byId.has(edge.from) || !byId.has(edge.to)) };
}

