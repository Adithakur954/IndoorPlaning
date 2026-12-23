// Physical shaft identity is independent of feeder geometry and floor-entry IDs.
// Legacy suggestions are deliberately unconfirmed; no cable route is changed.
import { migratePhysicalShafts } from "../cellular/physicalShafts.js";

export function shaftGroups(entries) {
  const valid = entries.filter(
    (e) =>
      e && e.id && e.floorId && Number.isFinite(e.x) && Number.isFinite(e.z),
  );
  const groups = new Map();
  const explicitName = (e) => {
    if (e.shaftName) return String(e.shaftName).trim();
    const match = String(e.name || "").match(/\bshaft\s+([A-Za-z0-9][A-Za-z0-9 _-]*)/i);
    return match ? `Shaft ${match[1].replace(/\s*[·|].*$/, "").trim()}` : null;
  };
  const addToGroup = (id, name, e, inferred = false) => {
    if (!groups.has(id)) groups.set(id, { id, name: name || id, inferred, entries: [] });
    groups.get(id).entries.push(e);
  };
  for (const e of valid.filter((e) => e.shaftId)) {
    addToGroup(e.shaftId, e.shaftName || e.shaftId, e, false);
  }
  // Ravindra and older imported plans stored the shaft name on each floor
  // entry but did not persist a shared shaftId. A declared name is sufficient
  // identity and must not be treated as an inferred spatial suggestion.
  for (const e of valid.filter((x) => !x.shaftId)) {
    const name = explicitName(e);
    if (!name) continue;
    const id = `named:${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
    addToGroup(id, name, e, false);
  }
  const grouped = new Set([...groups.values()].flatMap((g) => g.entries.map((e) => e.id)));
  const free = valid
    .filter((e) => !grouped.has(e.id) && e.shaftMode !== "unassigned")
    .sort((a, b) => a.id.localeCompare(b.id));
  // A minimum spanning forest exposes a strong spatial separation without a
  // project-specific radius or a fixed shaft count. Same-floor collisions stop
  // suggestions from merging neighbouring shafts into one column.
  const edges = [];
  for (let i = 0; i < free.length; i++)
    for (let j = i + 1; j < free.length; j++)
      edges.push({
        i,
        j,
        d: Math.hypot(free[i].x - free[j].x, free[i].z - free[j].z),
      });
  edges.sort((a, b) => a.d - b.d || a.i - b.i || a.j - b.j);
  const roots = free.map((_, i) => i);
  const root = (i) => {
    while (roots[i] !== i) i = roots[i];
    return i;
  };
  const tree = [];
  for (const e of edges) {
    const a = root(e.i),
      b = root(e.j);
    if (a !== b) {
      roots[b] = a;
      tree.push(e);
    }
  }
  let cutoff = 0.001,
    ratio = 4;
  for (let i = 1; i < tree.length; i++) {
    const r = tree[i].d / Math.max(tree[i - 1].d, 0.001);
    if (r > ratio) {
      ratio = r;
      cutoff = tree[i - 1].d;
    }
  }
  roots.forEach((_, i) => (roots[i] = i));
  const members = free.map((e) => [e]);
  for (const e of tree) {
    if (e.d > cutoff + 0.000001) continue;
    const a = root(e.i),
      b = root(e.j);
    if (
      a === b ||
      members[a].some((x) => members[b].some((y) => x.floorId === y.floorId))
    )
      continue;
    roots[b] = a;
    members[a].push(...members[b]);
  }
  for (let i = 0; i < free.length; i++)
    if (root(i) === i && members[i].length > 1) {
      const list = members[i].sort((a, b) => a.id.localeCompare(b.id));
      const id = `suggested:${list[0].id}`;
      groups.set(id, {
        id,
        name: "Suggested shaft group",
        inferred: true,
        entries: list,
      });
    }
  const result = [...groups.values()].sort(
    (a, b) =>
      Math.min(...a.entries.map((e) => e.x)) -
        Math.min(...b.entries.map((e) => e.x)) || a.id.localeCompare(b.id),
  );
  let suggestion = 0;
  for (const g of result)
    if (g.inferred) g.name = `Suggested shaft group ${++suggestion}`;
  const assigned = new Set(result.flatMap((g) => g.entries.map((e) => e.id)));
  return {
    groups: result,
    unassigned: valid.filter((e) => !assigned.has(e.id)),
  };
}

export function cellularShaftGroups(plan) {
  return shaftGroups(
    (plan.sources || []).filter(
      (s) => s.kind === "das" && s.dasType === "riser",
    ),
  );
}

export function assignShaft(plan, entryIds, id, name) {
  const ids = new Set(entryIds);
  const shafts = plan.cellular?.physicalShafts;
  return migratePhysicalShafts({
    ...plan,
    ...(id && shafts?.some((shaft) => shaft.id === id) && {
      cellular: { ...plan.cellular, physicalShafts: shafts.map((shaft) =>
        shaft.id === id ? { ...shaft, name: String(name || id).trim() } : shaft) },
    }),
    sources: plan.sources.map((s) =>
      ids.has(s.id)
        ? {
            ...s,
            shaftId: id || null,
            shaftName: id ? String(name || id).trim() : null,
            shaftMode: id ? "assigned" : "unassigned",
          }
        : id && s.shaftId === id
          ? { ...s, shaftName: String(name || id).trim() }
          : s,
    ),
  });
}
