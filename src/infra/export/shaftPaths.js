import { cellularShaftGroups } from "../core/shaftIdentity.js";
import { expandRouteFloors } from "./verticalRoutes.js";

// Symbols for declared Wi-Fi risers and confirmed/suggested Cellular groups.
// A fallback vertical feeder segment is NEVER promoted to a physical shaft.
export function physicalShaftPaths(plan, routes, floors) {
  const paths = [];
  const cellular = cellularShaftGroups(plan);
  const groups = [
    ...cellular.groups.map((g) => ({ ...g, network: "cellular" })),
    ...(plan.cabling?.risers || []).map((r) => ({
      id: r.id,
      name: r.name || r.id,
      network: "wifi",
      inferred: false,
      position: r,
      entries: [],
    })),
  ];
  const entryGroups = new Map(
    groups
      .filter((g) => g.network === "cellular")
      .flatMap((g) => g.entries.map((e) => [e.id, g.id])),
  );
  for (const group of groups) {
    const ids = new Set(group.entries.map((e) => e.id));
    const runs = routes.filter(
      (r) =>
        r.network === group.network &&
        !(
          entryGroups.has(r.fromId) &&
          entryGroups.has(r.toId) &&
          entryGroups.get(r.fromId) !== entryGroups.get(r.toId)
        ) &&
        (r.shaftId === group.id || ids.has(r.fromId) || ids.has(r.toId)),
    );
    const anchors = new Map();
    for (const e of group.entries) {
      const f = floors.find((f) => f.id === e.floorId);
      if (!f || !Number.isFinite(f.elevation)) continue;
      const peers = group.entries.filter((p) => p.floorId === e.floorId);
      // Several entries on one floor cannot define a unique centre-line.
      // Their equipment symbols remain visible without guessing an average.
      if (peers.length !== 1) continue;
      anchors.set(f.id, {
        x: e.x,
        z: e.z,
        y: f.elevation + (Number.isFinite(e.heightM) ? e.heightM : 2.7),
        floorId: f.id,
      });
    }
    for (const run of runs)
      for (let i = 1; i < run.points.length; i++) {
        const a = run.points[i - 1],
          b = run.points[i];
        if (a.floorId === b.floorId) continue;
        for (const p of [a, b])
          if (floors.some((f) => f.id === p.floorId) && !anchors.has(p.floorId))
            anchors.set(p.floorId, {
              ...p,
              ...(group.position &&
              Number.isFinite(group.position.x) &&
              Number.isFinite(group.position.z)
                ? { x: group.position.x, z: group.position.z }
                : {}),
            });
      }
    const points = [...anchors.values()].sort((a, b) => a.y - b.y);
    if (points.length < 2) continue;
    const routePoints = expandRouteFloors(points, floors);
    const served = floors
      .filter((f) => routePoints.some((p) => p.floorId === f.id))
      .sort((a, b) => a.elevation - b.elevation);
    paths.push({
      id: group.id,
      name: group.name,
      network: group.network,
      inferred: group.inferred,
      estimated:
        group.inferred ||
        runs.some((r) => r.estimated) ||
        group.entries.some((e) => !Number.isFinite(e.heightM)),
      routePoints,
      floors: served,
      cables: [...new Set(runs.map((r) => r.name))],
      entries: group.entries.filter((e) =>
        floors.some((f) => f.id === e.floorId),
      ),
      x: points[0].x,
      z: points[0].z,
    });
  }
  return { paths, unassigned: cellular.unassigned.length };
}
