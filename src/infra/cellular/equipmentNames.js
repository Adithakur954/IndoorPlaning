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

// The DAS prefixes a removed or replaced DAS design frees.
const DAS_PREFIXES = ["A", "SP", "CP", "AT"];
/**
 * After a DAS design was removed or replaced: its numbers start again after the
 * highest name still in the plan (a building with no antennas left starts at A1).
 * Ordinary deletions never do this: their numbers are not used again.
 */
export function restartDasNumbers(plan) {
  const sequence = { ...(plan.equipmentSequence || {}) };
  for (const prefix of DAS_PREFIXES)
    sequence[prefix] = (plan.sources || []).filter((s) => prefixOf(s) === prefix).reduce((n, s) => Math.max(n, nameNumber(s.name, prefix)), 0);
  return { ...plan, equipmentSequence: sequence, equipmentSequenceRestart: true };
}
const withoutRestart = (plan) => {
  if (!plan.equipmentSequenceRestart) return plan;
  const { equipmentSequenceRestart: _drop, ...rest } = plan; // eslint-disable-line no-unused-vars
  return rest;
};

// Existing labels follow device IDs, so moving floors or reordering the list
// preserves their names. Only new devices (or a device changing type) are numbered;
// a device that comes back with its own free name (a saved design made live
// again, a new design) keeps it.
export function syncEquipmentNames(previous, next) {
  if (next.equipmentNaming !== BUILDING_EQUIPMENT_NAMES || previous?.sources === next.sources) return withoutRestart(next);
  const old = new Map((previous?.equipmentNaming === BUILDING_EQUIPMENT_NAMES ? previous.sources : []).map((item) => [item.id, item]));
  const counters = { ...next.equipmentSequence };
  if (!next.equipmentSequenceRestart)
    for (const [prefix, number] of Object.entries(previous?.equipmentSequence || {}))
      counters[prefix] = Math.max(counters[prefix] || 0, number);
  const chosen = new Map();
  const used = new Set(next.sources.filter((item) => !prefixOf(item)).map((item) => item.name?.toUpperCase()));
  const added = [];
  // devices already there keep their names before a new one may take its own
  for (const item of [...next.sources].sort((a, b) => Number(!old.has(a.id)) - Number(!old.has(b.id)))) {
    const prefix = prefixOf(item);
    if (!prefix) continue;
    const earlier = old.get(item.id);
    const name = earlier ? (prefixOf(earlier) === prefix ? earlier.name : null) : previous ? item.name : null;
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
    ...withoutRestart(next),
    equipmentSequence: counters,
    sources: next.sources.map((item) => {
      const name = chosen.get(item.id);
      if (!name || name === item.name) return item;
      const originalName = item.originalName || (old.get(item.id)?.originalName ?? (!previous ? item.name : undefined));
      return { ...item, name, ...(originalName && { originalName }) };
    }),
  };
}
