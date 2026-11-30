// The Wi-Fi cable as one 3D centre-line, shared by the design (lengths,
// schedule, BoQ, PoE), the 3D view and the reports — the Wi-Fi counterpart of
// the DAS cableRoute3D (src/infra/cellular/das.js).
//
// A run is: the patch panel connector in the rack, up (or down) to the tray,
// along the tray on the rack's floor, up or down a riser to the AP's floor,
// along the tray there, and down to the AP. Coordinates are building
// coordinates: x / z of the plan, y = floor elevation + height above the floor.
//
// Heights, first match wins (each one not stated is an ESTIMATE, and so is
// every length that depends on it):
//   tray       pathway.trayHeightsM[floorId] (installed tray height above the
//              floor) -> floor ceiling (tallest room) - rules.trayBelowCeilingM
//   AP         ap.heightM (its mounting height) -> DEFAULT_AP_HEIGHT_M
//   rack port  rack.connectorHeightM (patch panel above the rack's floor)
//              -> tray height - rules.rackDropM (the documented planning drop)
//   floor      floor.elevation (a floor with a missing / invalid elevation is
//              taken as 0 and reported)

export const DEFAULT_AP_HEIGHT_M = 2.7;

const finite = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
const round = (v, d = 3) => Math.round(v * 10 ** d) / 10 ** d;

/**
 * The height sources of a design. floorInput(floorId) is the routing input of
 * a floor (its ceilingM and whether rooms gave it).
 */
export function wifiHeights({ plan, pathway = {}, rules, floorInput }) {
  const floors = new Map((plan.floors || []).map((f) => [f.id, f]));
  const statedTray = pathway.trayHeightsM || {};
  const elevation = (floorId) => {
    const f = floors.get(floorId);
    if (!f) return { value: 0, estimated: true, reason: `floor ${floorId} is not in the plan` };
    if (!finite(f.elevation)) return { value: 0, estimated: true, reason: `${f.name || f.id} has no valid elevation (0 m used)` };
    return { value: Number(f.elevation), estimated: false };
  };
  const tray = (floorId) => {
    const name = floors.get(floorId)?.name || floorId;
    if (finite(statedTray[floorId]) && Number(statedTray[floorId]) >= 0)
      return { value: Number(statedTray[floorId]), estimated: false };
    const input = floorInput(floorId);
    const ceiling = input?.ceilingM;
    const value = (finite(ceiling) ? Number(ceiling) : 3) - rules.trayBelowCeilingM;
    return {
      value: Math.max(0, value),
      estimated: true,
      reason: `${name}: tray height not stated (ceiling ${finite(ceiling) ? round(Number(ceiling), 2) : 3} m - ${rules.trayBelowCeilingM} m)`,
    };
  };
  const ap = (item) =>
    finite(item?.heightM) && Number(item.heightM) >= 0
      ? { value: Number(item.heightM), estimated: false }
      : { value: DEFAULT_AP_HEIGHT_M, estimated: true, reason: `${item?.name || item?.id}: mounting height not stated (${DEFAULT_AP_HEIGHT_M} m used)` };
  const rackPort = (rack, trayValue) =>
    finite(rack?.connectorHeightM) && Number(rack.connectorHeightM) >= 0
      ? { value: Number(rack.connectorHeightM), estimated: false }
      : {
          value: Math.max(0, trayValue - rules.rackDropM),
          estimated: true,
          reason: `${rack?.name || rack?.id}: patch panel height not stated (tray - ${rules.rackDropM} m)`,
        };
  return { elevation, tray, ap, rackPort };
}

// The horizontal polyline of one routed leg on its floor, from `from` to `to`:
// the exact equipment point, Manhattan hops to its grid cell (as the router
// measures them), the cell centres, and the hop out to the far end. Its length
// equals the router's horizontalM. A route through waypoints keeps them.
export function legPolyline(grid, leg) {
  const cellPoint = (c) => ({ x: grid.centerX(c % grid.nx), z: grid.centerZ(Math.floor(c / grid.nx)) });
  const parts = leg.parts?.length ? leg.parts : [leg.route];
  const stops = leg.stops?.length === parts.length + 1 ? leg.stops : [leg.from, leg.to];
  const out = [];
  const push = (p) => {
    const last = out[out.length - 1];
    if (!last || Math.abs(last.x - p.x) > 1e-9 || Math.abs(last.z - p.z) > 1e-9) out.push({ x: p.x, z: p.z });
  };
  parts.forEach((part, i) => {
    const a = { x: +stops[i].x, z: +stops[i].z },
      b = { x: +stops[i + 1].x, z: +stops[i + 1].z };
    const cells = part.cells.map(cellPoint);
    if (!cells.length) return;
    push(a);
    push({ x: cells[0].x, z: a.z }); // hop: along x, then along z
    for (const c of cells) push(c);
    const last = cells[cells.length - 1];
    push({ x: b.x, z: last.z });
    push(b);
  });
  return out;
}

const planLength = (pts) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z) : 0), 0);

// Corners of a polyline (direction changes), for the bend count and checks.
const bendsOf = (pts) => {
  let n = 0;
  for (let i = 1; i + 1 < pts.length; i++) {
    const ax = pts[i].x - pts[i - 1].x,
      az = pts[i].z - pts[i - 1].z,
      bx = pts[i + 1].x - pts[i].x,
      bz = pts[i + 1].z - pts[i].z;
    if (Math.abs(ax * bz - az * bx) > 1e-9 || ax * bx + az * bz < 0) n++;
  }
  return n;
};

/**
 * The 3D route of one run. legs: [{ floorId, from, to, route, parts?, stops? }]
 * in the design's order (AP leg first for a riser run). Returns
 * { points: [{ x, y, z, floorId, heightAboveFloorM, kind, estimated }],
 *   horizontalM, apDropM, rackDropM, riserM, centrelineM, bends, estimated,
 *   reasons, heights }.
 */
export function wifiRoute3D({ legs, ap, rack, riser, heights, gridOf }) {
  const reasons = [];
  const note = (h) => {
    if (h.estimated && h.reason && !reasons.includes(h.reason)) reasons.push(h.reason);
    return h;
  };
  // rack side first: the rack leg (rack -> riser), then the AP leg (riser -> AP)
  const ordered =
    legs.length > 1 ? [legs.find((l) => l.from === rack), ...legs.filter((l) => l.from !== rack)].filter(Boolean) : legs;
  const rackFloor = rack.floorId,
    apFloor = ap.floorId;
  const elevRack = note(heights.elevation(rackFloor)),
    elevAp = note(heights.elevation(apFloor));
  const trayRack = note(heights.tray(rackFloor)),
    trayAp = rackFloor === apFloor ? trayRack : note(heights.tray(apFloor));
  const port = note(heights.rackPort(rack, trayRack.value));
  const apMount = note(heights.ap(ap));
  const points = [];
  const add = (p, floorId, elev, h, kind, estimated) =>
    points.push({ x: p.x, z: p.z, floorId, heightAboveFloorM: h, y: elev + h, kind, estimated: Boolean(estimated) });
  let horizontalM = 0;
  let bends = 0;
  ordered.forEach((leg, i) => {
    const grid = gridOf(leg.floorId);
    // the router's cells run from the leg's `from` to its `to`: rack -> AP,
    // rack -> riser, riser -> AP
    const pts = legPolyline(grid, leg);
    horizontalM += planLength(pts);
    bends += bendsOf(pts);
    const elev = leg.floorId === rackFloor ? elevRack.value : elevAp.value;
    const tray = leg.floorId === rackFloor ? trayRack : trayAp;
    pts.forEach((p, k) => {
      if (i === 0 && k === 0) add(p, leg.floorId, elev, port.value, "rack", port.estimated);
      if (i > 0 && k === 0) {
        // the riser: straight up / down at the riser position, tray to tray
        const prev = points[points.length - 1];
        if (prev && Math.abs(prev.x - p.x) + Math.abs(prev.z - p.z) > 1e-6)
          reasons.push("the riser legs do not meet at one point (route joined across)");
      }
      add(p, leg.floorId, elev, tray.value, i > 0 && k === 0 ? "riser" : "tray", tray.estimated);
    });
  });
  const last = points[points.length - 1];
  if (last) add(last, apFloor, elevAp.value, apMount.value, "ap", apMount.estimated);
  // drop points in the middle of a straight stretch (one per routing cell):
  // the geometry and every length stay the same
  for (let i = points.length - 2; i > 0; i--) {
    const a = points[i - 1],
      b = points[i],
      c = points[i + 1];
    const u = [b.x - a.x, b.y - a.y, b.z - a.z],
      v = [c.x - b.x, c.y - b.y, c.z - b.z];
    const cross = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
    const sameWay = u[0] * v[0] + u[1] * v[1] + u[2] * v[2] > 0;
    if (cross < 1e-9 && sameWay && b.kind === "tray" && a.estimated === b.estimated) points.splice(i, 1);
  }
  let centrelineM = 0;
  for (let i = 1; i < points.length; i++)
    centrelineM += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y, points[i].z - points[i - 1].z);
  const rackDropM = Math.abs(trayRack.value - port.value);
  const apDropM = Math.abs(trayAp.value - apMount.value);
  // a riser may state extra vertical cable inside the shaft (offsets, loops)
  const riserExtraM =
    legs.length > 1 && finite(riser?.extraVerticalM) && Number(riser.extraVerticalM) > 0 ? Number(riser.extraVerticalM) : 0;
  centrelineM += riserExtraM;
  const riserM = legs.length > 1 ? Math.abs(elevAp.value + trayAp.value - (elevRack.value + trayRack.value)) + riserExtraM : 0;
  return {
    points,
    horizontalM,
    apDropM,
    rackDropM,
    riserM,
    centrelineM,
    bends,
    estimated: reasons.length > 0,
    reasons,
    heights: {
      rackPortM: port.value,
      rackTrayM: trayRack.value,
      apTrayM: trayAp.value,
      apMountM: apMount.value,
    },
  };
}

/**
 * Lengths of a run from its route. edit (pathway.routeEdits[apId]) may give
 * extraM (cable added on top of the route, e.g. a wall drop not on the plan)
 * and installedLengthM (a measured permanent link: replaces the calculation).
 * basis: "installed" | "route" (every height stated) | "estimated".
 */
export function wifiLinkLengths(route, rules, edit = {}) {
  const extraM = finite(edit?.extraM) ? Math.max(0, Number(edit.extraM)) : 0;
  const fixedM = rules.apLoopM + rules.rackLoopM;
  const calculatedM = (route.centrelineM + fixedM + extraM) * (1 + rules.slackFraction);
  const installed = finite(edit?.installedLengthM) && Number(edit.installedLengthM) > 0;
  const permanentLinkM = installed ? Number(edit.installedLengthM) : calculatedM;
  return {
    permanentLinkM,
    calculatedM,
    channelM: permanentLinkM + 2 * rules.patchCordM,
    extraM,
    fixedM,
    slackM: installed ? 0 : calculatedM - (route.centrelineM + fixedM + extraM),
    basis: installed ? "installed" : route.estimated ? "estimated" : "route",
  };
}
