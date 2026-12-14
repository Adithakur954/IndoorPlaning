export const BUILDING_EQUIPMENT_NAMES = "building-sequence";

const prefixes = { source: "BTS", splitter: "SP", coupler: "CP", combiner: "CB", riser: "R" };
// an inline part placed as an attenuator is numbered AT1, AT2... (not CB)
const prefixOf = (source) => source.kind === "cellular" ? "A"
  : source.kind === "das" ? (source.role === "attenuator" ? "AT" : prefixes[source.dasType]) : null;
const nameNumber = (name, prefix) => {
  const match = new RegExp(`^${prefix}([1-9]\\d*)$`, "i").exec(name || "");
  return match ? Number(match[1]) : 0;
};

export function nextEquipmentName(plan, source) {
  const prefix = prefixOf(source);
  const max = (plan.sources || []).reduce((n, item) => Math.max(n, nameNumber(item.name, prefix)), 0);
  return `${prefix}${Math.max(max, plan.equipmentSequence?.[prefix] || 0) + 1}`;
}

// Existing labels follow device IDs, so moving floors or reordering the list
// preserves their names. Only new devices (or a device changing type) are numbered.
export function syncEquipmentNames(previous, next) {
  if (next.equipmentNaming !== BUILDING_EQUIPMENT_NAMES || previous?.sources === next.sources) return next;
  const old = new Map((previous?.equipmentNaming === BUILDING_EQUIPMENT_NAMES ? previous.sources : []).map((item) => [item.id, item]));
  const counters = { ...next.equipmentSequence };
  for (const [prefix, number] of Object.entries(previous?.equipmentSequence || {}))
    counters[prefix] = Math.max(counters[prefix] || 0, number);
  const chosen = new Map();
  const used = new Set(next.sources.filter((item) => !prefixOf(item)).map((item) => item.name?.toUpperCase()));
  const added = [];
  for (const item of next.sources) {
    const prefix = prefixOf(item);
    if (!prefix) continue;
    const earlier = old.get(item.id);
    const name = earlier && prefixOf(earlier) === prefix ? earlier.name : null;
    const number = nameNumber(name, prefix);
    if (number && !used.has(name.toUpperCase())) {
      counters[prefix] = Math.max(counters[prefix] || 0, number);
      chosen.set(item.id, name);
      used.add(name.toUpperCase());
    } else added.push(item);
  }
  // Ground and the upper floors are numbered first, followed by basements.
  const levels = new Map([...next.floors].sort((a, b) =>
    Number(a.elevation < 0) - Number(b.elevation < 0) || a.elevation - b.elevation,
  ).map((floor, index) => [floor.id, index]));
  const natural = new Intl.Collator("en", { numeric: true });
  added.sort((a, b) => (levels.get(a.floorId) ?? Infinity) - (levels.get(b.floorId) ?? Infinity) ||
    natural.compare(a.name || "", b.name || "") || a.id.localeCompare(b.id));
  for (const item of added) {
    const prefix = prefixOf(item);
    let name;
    do {
      counters[prefix] = (counters[prefix] || 0) + 1;
      name = `${prefix}${counters[prefix]}`;
    } while (used.has(name));
    chosen.set(item.id, name);
    used.add(name);
  }
  return {
    ...next,
    equipmentSequence: counters,
    sources: next.sources.map((item) => {
      const name = chosen.get(item.id);
      if (!name || name === item.name) return item;
      const originalName = item.originalName || (old.get(item.id)?.originalName ?? (!previous ? item.name : undefined));
      return { ...item, name, ...(originalName && { originalName }) };
    }),
  };
}
