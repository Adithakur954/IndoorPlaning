const sortName = (a, b) => String(a?.name || a?.id || "").localeCompare(String(b?.name || b?.id || ""), undefined, { numeric: true });

/**
 * Paginate and position an authoritative DAS network as a feeder drawing.
 * Antennas keep one reserved row each; internal equipment is centred over its
 * downstream antenna rows. The layout only changes drawing coordinates: every
 * cable and port remains the one in the supplied network graph.
 */
export function layoutFeederNetwork(network, floors, options = {}) {
  const cfg = {
    width: 842,
    height: 595,
    margin: 34,
    top: 468,
    bottom: 74,
    antennaRowsPerPage: 10,
    minAntennaRowGap: 30,
    sourceX: 66,
    antennaX: 670,
    symbolRadius: 5,
    cableLabelWidth: 38,
    ...options,
  };
  const nodes = network.nodes || [];
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const edges = (network.edges || []).filter((edge) => nodeById.has(edge.from) && nodeById.has(edge.to));
  const incoming = new Map(), outgoing = new Map();
  for (const edge of edges) {
    if (!incoming.has(edge.to)) incoming.set(edge.to, []);
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
    incoming.get(edge.to).push(edge);
    outgoing.get(edge.from).push(edge);
  }
  const elevation = (id) => Number(floors.find((floor) => floor.id === id)?.elevation) || 0;
  const terminals = nodes.filter((node) => node.kind === "cellular").sort((a, b) =>
    elevation(b.floorId) - elevation(a.floorId) || sortName(a, b));
  const endpoints = terminals.length
    ? terminals
    : (network.terminals || []).sort(sortName);
  const columns = network.columns || [];
  const rankById = new Map(columns.flatMap((column, rank) => column.map((node) => [node.id, rank])));
  const maxNetworkRank = Math.max(1, ...rankById.values());
  const order = [...nodes].sort((a, b) => (rankById.get(b.id) || 0) - (rankById.get(a.id) || 0));
  const pages = [];
  const pageCapacity = Math.max(1, Math.min(cfg.antennaRowsPerPage,
    Math.floor((cfg.top - cfg.bottom) / cfg.minAntennaRowGap) + 1));
  const endpointPage = new Map();

  for (let start = 0; start < endpoints.length; start += pageCapacity) {
    const pageEndpoints = endpoints.slice(start, start + pageCapacity);
    const terminalSlot = new Map(pageEndpoints.map((node, index) => [node.id, index]));
    const included = new Set(), queue = pageEndpoints.map((node) => node.id);
    while (queue.length) {
      const id = queue.pop();
      if (included.has(id)) continue;
      included.add(id);
      for (const edge of incoming.get(id) || []) queue.push(edge.from);
    }
    const descendants = new Map();
    for (const node of order) {
      if (!included.has(node.id)) continue;
      const rows = new Set(terminalSlot.has(node.id) ? [terminalSlot.get(node.id)] : []);
      for (const edge of outgoing.get(node.id) || [])
        for (const row of descendants.get(edge.to) || []) rows.add(row);
      descendants.set(node.id, [...rows].sort((a, b) => a - b));
    }

    const rowGap = pageEndpoints.length <= 1
      ? cfg.minAntennaRowGap
      : Math.min(cfg.minAntennaRowGap, (cfg.top - cfg.bottom) / (pageEndpoints.length - 1));
    const totalRowsHeight = rowGap * Math.max(0, pageEndpoints.length - 1);
    const topRow = cfg.top - Math.max(0, (cfg.top - cfg.bottom - totalRowsHeight) / 2);
    const rowY = pageEndpoints.map((_, index) => topRow - index * rowGap);
    const positioned = new Map();
    for (const id of included) {
      const rowIndexes = descendants.get(id) || [];
      const y = rowIndexes.length
        ? rowIndexes.reduce((sum, row) => sum + rowY[row], 0) / rowIndexes.length
        : (cfg.top + cfg.bottom) / 2;
      const node = nodeById.get(id);
      const rank = rankById.get(id) || 0;
      const x = node.kind === "cellular"
        ? cfg.antennaX
        : cfg.sourceX + (cfg.antennaX - cfg.sourceX - 36) * rank / maxNetworkRank;
      positioned.set(id, { x, y, rank, descendantRows: rowIndexes });
    }

    // In a multi-input or cyclic graph, two physical parts may inherit the same
    // endpoint centre. Spread only those colliding symbols within their own
    // row band so the authoritative connections stay legible and unchanged.
    const byRank = new Map();
    for (const id of included) {
      if (nodeById.get(id).kind === "cellular") continue;
      const rank = positioned.get(id).rank;
      if (!byRank.has(rank)) byRank.set(rank, []);
      byRank.get(rank).push(id);
    }
    for (const ids of byRank.values()) {
      ids.sort((a, b) => positioned.get(a).y - positioned.get(b).y || sortName(nodeById.get(a), nodeById.get(b)));
      for (let i = 1; i < ids.length; i++) {
        const before = positioned.get(ids[i - 1]), current = positioned.get(ids[i]);
        if (before.y - current.y < cfg.symbolRadius * 2 + 3)
          current.y = before.y - cfg.symbolRadius * 2 - 3;
      }
      const top = positioned.get(ids[0]).y, bottom = positioned.get(ids.at(-1)).y;
      const overflow = Math.max(0, top - cfg.top, cfg.bottom - bottom);
      if (overflow) for (const id of ids) positioned.get(id).y += top > cfg.top ? -overflow : overflow;
    }

    const pageIndex = pages.length;
    for (const endpoint of pageEndpoints) endpointPage.set(endpoint.id, pageIndex);
    const pageEdges = edges.filter((edge) => included.has(edge.from) && included.has(edge.to));
    const edgeGroups = new Map();
    for (const edge of pageEdges) {
      if (!edgeGroups.has(edge.from)) edgeGroups.set(edge.from, []);
      edgeGroups.get(edge.from).push(edge);
    }
    const routes = [];
    for (const [from, group] of edgeGroups) {
      group.sort((a, b) => String(a.port || "").localeCompare(String(b.port || ""), undefined, { numeric: true }) || sortName(nodeById.get(a.to), nodeById.get(b.to)));
      const a = positioned.get(from);
      for (const [laneIndex, edge] of group.entries()) {
        const b = positioned.get(edge.to);
        const left = a.x + cfg.symbolRadius + 1;
        const right = b.x - cfg.symbolRadius - 1;
        const middle = (left + right) / 2;
        const lane = Math.max(left, Math.min(right, middle + (laneIndex - (group.length - 1) / 2) * 2.5));
        const labelY = (a.y + b.y) / 2 + (laneIndex - (group.length - 1) / 2) * 6;
        routes.push({
          edge,
          points: [
            { x: left, y: a.y },
            { x: lane, y: a.y },
            { x: lane, y: b.y },
            { x: right, y: b.y },
          ],
          label: { x: Math.max(cfg.margin, Math.min(cfg.width - cfg.margin - cfg.cableLabelWidth, lane - cfg.cableLabelWidth / 2)), y: labelY },
        });
      }
    }
    const usedLabels = [];
    const labelBlocked = (box) => {
      if (usedLabels.some((other) => box.x1 < other.x2 && box.x2 > other.x1 && box.y1 < other.y2 && box.y2 > other.y1)) return true;
      for (const { node, x, y } of positioned.size ? [...included].map((id) => ({ node: nodeById.get(id), ...positioned.get(id) })) : []) {
        const antenna = node.kind === "cellular";
        const label = antenna
          ? { x1: x + 8, x2: x + 108, y1: y - 9, y2: y + 7 }
          : { x1: x - 20, x2: x + 20, y1: y - 17, y2: y + 12 };
        if (box.x1 < label.x2 && box.x2 > label.x1 && box.y1 < label.y2 && box.y2 > label.y1) return true;
      }
      return false;
    };
    for (const route of routes) {
      const original = { ...route.label };
      const shifts = [0, cfg.cableLabelWidth, -cfg.cableLabelWidth, cfg.cableLabelWidth * 2, -cfg.cableLabelWidth * 2, cfg.cableLabelWidth * 3, -cfg.cableLabelWidth * 3];
      const offsets = [0, 9, -9, 18, -18, 27, -27, 36, -36, 45, -45, 54, -54, 63, -63, 72, -72, 81, -81, 90, -90, 99, -99, 108, -108, 117, -117, 126, -126];
      const candidates = shifts.flatMap((dx) => offsets.map((dy) => ({ x: original.x + dx, y: original.y + dy })))
        .filter((point) => point.x >= cfg.margin && point.x + cfg.cableLabelWidth <= cfg.width - cfg.margin && point.y - 1 >= cfg.bottom && point.y + 8 <= cfg.top)
        .sort((a, b) => Math.abs(a.x - original.x) + Math.abs(a.y - original.y) - (Math.abs(b.x - original.x) + Math.abs(b.y - original.y)));
      const chosen = candidates.find((point) => !labelBlocked({ x1: point.x - 1, x2: point.x + cfg.cableLabelWidth, y1: point.y - 1, y2: point.y + 8 }));
      if (chosen) {
        route.label.x = chosen.x;
        route.label.y = chosen.y;
        const placement = { x1: chosen.x - 1, x2: chosen.x + cfg.cableLabelWidth, y1: chosen.y - 1, y2: chosen.y + 8 };
        usedLabels.push(placement);
      } else {
        route.annotationOverlap = true;
        usedLabels.push({ x1: original.x - 1, x2: original.x + cfg.cableLabelWidth, y1: original.y - 1, y2: original.y + 8 });
      }
    }
    const ref = `RF-S${String(network.index || 1).padStart(2, "0")}-${String(pageIndex + 1).padStart(3, "0")}`;
    const page = {
      ref,
      endpoints: pageEndpoints,
      nodes: [...included].map((id) => ({ node: nodeById.get(id), ...positioned.get(id) })),
      routes,
      rowGap,
      bounds: { left: cfg.margin, right: cfg.width - cfg.margin, bottom: cfg.bottom, top: cfg.top },
      labelWidth: cfg.cableLabelWidth,
    };
    page.validation = validateFeederPage(page, cfg);
    pages.push(page);
  }

  return { pages, endpointPage, config: cfg };
}

export function validateFeederPage(page, cfg = {}) {
  const width = cfg.width || 842, height = cfg.height || 595, margin = cfg.margin || 34;
  const errors = [];
  const symbols = page.nodes.map(({ node, x, y }) => ({
    id: node.id, x1: x - 6, x2: x + 6, y1: y - 6, y2: y + 6,
  }));
  for (const box of symbols) {
    if (box.x1 < margin || box.x2 > width - margin || box.y1 < margin || box.y2 > height - margin)
      errors.push(`equipment ${box.id} is outside the page margin`);
  }
  for (let i = 0; i < symbols.length; i++) for (let j = i + 1; j < symbols.length; j++) {
    const a = symbols[i], b = symbols[j];
    if (a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1)
      errors.push(`equipment ${a.id} overlaps ${b.id}`);
  }
  for (const { node, x, y } of page.nodes) {
    const textRight = x + (node.kind === "cellular" ? 108 : 86);
    if (textRight > width - margin || y - 9 < margin || y + 5 > height - margin)
      errors.push(`equipment ${node.id} label is outside the page margin`);
  }
  for (const route of page.routes) {
    if (route.points.some((point) => point.x < margin || point.x > width - margin || point.y < margin || point.y > height - margin))
      errors.push(`cable ${route.edge.id} route is outside the page margin`);
    const label = route.label;
    if (label && (label.x < margin || label.x + (page.labelWidth || 38) > width - margin || label.y - 1 < margin || label.y + 8 > height - margin))
      errors.push(`cable ${route.edge.id} annotation is outside the page margin`);
    if (route.annotationOverlap) errors.push(`cable ${route.edge.id} annotation overlaps other drawing content`);
  }
  const endpoints = page.nodes.filter(({ node }) => node.kind === "cellular").sort((a, b) => b.y - a.y);
  for (let i = 1; i < endpoints.length; i++) {
    if (endpoints[i - 1].node.id !== endpoints[i].node.id && endpoints[i - 1].y - endpoints[i].y < 12)
      errors.push(`antenna rows ${endpoints[i - 1].node.id} and ${endpoints[i].node.id} overlap`);
  }
  return { valid: errors.length === 0, errors };
}
