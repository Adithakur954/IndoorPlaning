// Adding one floor of a several-floor design (Optimise › Design N floors) to
// the plan, instead of every floor at once. The design has one power budget:
// the parts that feed a floor (the riser, the splitter or coupler on the floor
// below, up to the BTS) may have been changed for it. So one floor brings:
//   - every antenna, part and cable of that floor as designed (the floor's
//     current DAS is replaced),
//   - the designed version of every part upstream of it, with the cables into
//     them, so the floor is fed as the design calculated.
// Other floors keep their current network. `upstreamChanged` names the parts on
// other floors that the floor brought with it and that differ from the plan.

import { cellularOf } from "./model.js";

const isDas = (s) => s.kind === "cellular" || s.kind === "das";

export function applyDesignedFloor(current, designed, floorId) {
  const cur = new Map((current.sources || []).map((s) => [s.id, s]));
  const des = new Map((designed.sources || []).map((s) => [s.id, s]));
  const curCables = cellularOf(current).cables || [];
  const desCables = cellularOf(designed).cables || [];
  const into = new Map();
  for (const c of desCables) into.set(c.to, [...(into.get(c.to) || []), c]);

  // the floor's own designed DAS, then everything upstream of it in the design
  const take = new Set((designed.sources || []).filter((s) => s.floorId === floorId && isDas(s)).map((s) => s.id));
  const queue = [...take];
  while (queue.length) {
    const id = queue.pop();
    for (const c of into.get(id) || []) {
      if (take.has(c.from) || !des.has(c.from)) continue;
      take.add(c.from);
      queue.push(c.from);
    }
  }
  const upstreamChanged = [...take]
    .filter((id) => des.get(id).floorId !== floorId)
    .filter((id) => JSON.stringify(cur.get(id)) !== JSON.stringify(des.get(id)))
    .map((id) => des.get(id));

  // the floor's current DAS goes (the design replaces it); other floors stay
  const dropped = (s) => isDas(s) && s.floorId === floorId && !take.has(s.id);
  const sources = [
    ...(current.sources || []).filter((s) => !dropped(s)).map((s) => (take.has(s.id) ? des.get(s.id) : s)),
    ...[...take].filter((id) => !cur.has(id)).map((id) => des.get(id)),
  ];
  const present = new Set(sources.map((s) => s.id));
  // a cable belongs with the part it feeds
  const fromDesign = desCables.filter((c) => take.has(c.to));
  const designedIds = new Set(fromDesign.map((c) => c.id));
  const cables = [
    // a cable the design re-routed keeps only its designed version
    ...curCables.filter((c) => !take.has(c.to) && !designedIds.has(c.id)),
    ...fromDesign,
  ].filter((c) => present.has(c.from) && present.has(c.to));

  return {
    plan: { ...current, sources, cellular: { ...(current.cellular || {}), cables } },
    upstreamChanged,
  };
}
