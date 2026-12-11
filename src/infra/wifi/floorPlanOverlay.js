export function defaultWifiCablingVisible(workspace, racks = []) {
  return workspace === "wifi" && racks.length > 0;
}

export function resolveWifiCablingVisible(choice, workspace, racks = []) {
  return choice ?? defaultWifiCablingVisible(workspace, racks);
}

export function wifiRiserServedFloors(riser, floors = []) {
  const served = Array.isArray(riser?.floorIds) ? new Set(riser.floorIds) : null;
  return floors.filter((floor) => !served || served.has(floor.id));
}

export function wifiRiserCableCount(riser, cables) {
  return new Set((cables?.runs || [])
    .filter((run) => run.riserId === riser?.id)
    .map((run) => run.apId)
    .filter(Boolean)).size;
}

export function wifiFloorCableTransitions(run, floors = []) {
  const floorNames = new Map(floors.map((floor) => [floor.id, floor.name || floor.id]));
  const paths = run?.paths || [];
  const transitions = [];
  for (let index = 0; index < paths.length; index++) {
    const path = paths[index];
    if (path.to === "riser") {
      const next = paths.slice(index + 1).find((item) => item.floorId !== path.floorId);
      const point = path.points?.at(-1);
      if (next && point) transitions.push({
        floorId: path.floorId,
        x: point.x,
        z: point.z,
        riserId: run.riserId,
        direction: "to",
        otherFloorId: next.floorId,
        label: `to ${floorNames.get(next.floorId) || next.floorId}`,
      });
    }
    if (path.from === "riser") {
      const previous = paths.slice(0, index).reverse().find((item) => item.floorId !== path.floorId);
      const point = path.points?.[0];
      if (previous && point) transitions.push({
        floorId: path.floorId,
        x: point.x,
        z: point.z,
        riserId: run.riserId,
        direction: "from",
        otherFloorId: previous.floorId,
        label: `from ${floorNames.get(previous.floorId) || previous.floorId}`,
      });
    }
  }
  return transitions;
}
