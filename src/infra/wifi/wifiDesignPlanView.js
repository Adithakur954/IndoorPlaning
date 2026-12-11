export const WIFI_DESIGN_PLAN_VERSION = 1;
export const wifiDesignKey = (type, id) => `${type}:${id}`;

const knownWifiKey = (plan, key) => {
  const [type, id] = String(key).split(":", 2);
  const source = (plan.sources || []).find((item) => item.id === id && item.kind === "wifi");
  const parentId = ["switch", "patchPanel"].includes(type) ? id.split("~", 1)[0] : id;
  const rack = (plan.cabling?.racks || []).find((item) => item.id === parentId);
  const [riserId, positionFloorId] = type === "riser" && id.includes("@") ? [id.slice(0, id.lastIndexOf("@")), id.slice(id.lastIndexOf("@") + 1)] : [id, null];
  const riser = (plan.cabling?.risers || []).find((item) => item.id === riserId);
  const floorIds = new Set((plan.floors || []).map((floor) => floor.id));
  if (type === "ap" || type === "cable") return source?.floorId && floorIds.has(source.floorId) ? { type, floorId: source.floorId } : null;
  if (["rack", "switch", "patchPanel"].includes(type)) return rack && floorIds.has(rack.floorId) ? { type, floorId: rack.floorId } : null;
  if (type === "riser") {
    if (!riser) return null;
    if (positionFloorId) {
      const floor = floorIds.has(positionFloorId) && (!riser.floorIds?.length || riser.floorIds.includes(positionFloorId));
      return floor ? { type, floorId: positionFloorId } : null;
    }
    return { type, floorId: null };
  }
  return null;
};

export function currentWifiDesignPlan(plan) {
  const saved = plan?.wifiDesignPlan;
  if (saved && saved.version === WIFI_DESIGN_PLAN_VERSION) return saved;
  return { version: WIFI_DESIGN_PLAN_VERSION, pos: {}, hidden: [], hiddenCables: [] };
}

export function cleanWifiDesignPlan(plan) {
  const exists = Boolean(plan?.wifiDesignPlan) || (plan?.sources || []).some((source) => source.kind === "wifi") || (plan?.cabling?.racks || []).length > 0;
  if (!exists) return plan;
  const current = currentWifiDesignPlan(plan);
  const pos = Object.fromEntries(Object.entries(current.pos || {}).filter(([key, value]) => {
    const item = knownWifiKey(plan, key);
    return item && value && (item.floorId == null ? (value.floorId == null || (plan.floors || []).some((floor) => floor.id === value.floorId)) : value.floorId === item.floorId)
      && Number.isFinite(Number(value.x)) && Number.isFinite(Number(value.dy));
  }).map(([key, value]) => [key, { floorId: value.floorId, x: Math.round(Number(value.x)), dy: Math.max(0, Math.round(Number(value.dy))) }]));
  const hidden = [...new Set((current.hidden || []).filter((key) => key.startsWith("cable:") ? false : Boolean(knownWifiKey(plan, key))))];
  const hiddenCables = [...new Set((current.hiddenCables || []).filter((key) => {
    const apId = String(key).startsWith("cable:") ? String(key).slice(6) : String(key);
    return Boolean(knownWifiKey(plan, wifiDesignKey("ap", apId)));
  }).map((key) => String(key).startsWith("cable:") ? key : `cable:${key}`))];
  const out = { ...current, version: WIFI_DESIGN_PLAN_VERSION, pos, hidden, hiddenCables };
  if (JSON.stringify(out) === JSON.stringify(plan.wifiDesignPlan)) return plan;
  return { ...plan, wifiDesignPlan: out };
}

export function withWifiDesignPosition(plan, key, place) {
  const current = currentWifiDesignPlan(plan);
  const pos = { ...(current.pos || {}) };
  if (!place) delete pos[key];
  else pos[key] = { floorId: place.floorId, x: Math.round(place.x), dy: Math.max(0, Math.round(place.dy)) };
  return { ...plan, wifiDesignPlan: { ...current, pos } };
}

export function withWifiDesignVisibility(plan, { hide = [], show = [], hideCables = [], showCables = [], showAll = false } = {}) {
  const current = currentWifiDesignPlan(plan);
  const hidden = new Set(showAll ? [] : current.hidden || []);
  const hiddenCables = new Set(showAll ? [] : current.hiddenCables || []);
  hide.forEach((key) => hidden.add(key));
  show.forEach((key) => hidden.delete(key));
  hideCables.forEach((key) => hiddenCables.add(key.startsWith("cable:") ? key : `cable:${key}`));
  showCables.forEach((key) => hiddenCables.delete(key.startsWith("cable:") ? key : `cable:${key}`));
  return { ...plan, wifiDesignPlan: { ...current, hidden: [...hidden], hiddenCables: [...hiddenCables] } };
}

/** Keep presentation state for duplicated APs, remapping AP and cable keys to their copied IDs. */
export function duplicateWifiDesignPlan(plan, idMap, sourceFloorId, destinationFloorId) {
  const current = currentWifiDesignPlan(plan);
  const nextPos = { ...(current.pos || {}) };
  const hidden = new Set(current.hidden || []);
  const hiddenCables = new Set(current.hiddenCables || []);
  const sourceIds = new Set((plan.sources || []).filter((source) => source.kind === "wifi" && source.floorId === sourceFloorId).map((source) => source.id));
  for (const oldId of sourceIds) {
    const newId = idMap.get(oldId);
    if (!newId) continue;
    const oldApKey = wifiDesignKey("ap", oldId);
    const newApKey = wifiDesignKey("ap", newId);
    const oldCableKey = wifiDesignKey("cable", oldId);
    const newCableKey = wifiDesignKey("cable", newId);
    if (current.pos?.[oldApKey]) nextPos[newApKey] = { ...current.pos[oldApKey], floorId: destinationFloorId };
    if (current.pos?.[oldCableKey]) nextPos[newCableKey] = { ...current.pos[oldCableKey], floorId: destinationFloorId };
    if (hidden.has(oldApKey)) hidden.add(newApKey);
    if (hiddenCables.has(oldCableKey)) hiddenCables.add(newCableKey);
  }
  return { ...plan, wifiDesignPlan: { ...current, pos: nextPos, hidden: [...hidden], hiddenCables: [...hiddenCables] } };
}
