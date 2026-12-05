// Preflight: the checks run on a prediction request before it is submitted.
// Findings are "error" (the run is blocked), "warning" (shown before the run
// and kept in the result's provenance) or "info". Nothing is corrected
// silently: a finding says what the run will assume.

import { validateBuilding } from "../../utils/buildingValidation.js";
import { sanitizeOverrides } from "../../utils/materialModel.js";
import { inside } from "../../utils/geometry.js";
import { ownThickness } from "../../utils/wallSolids.js";
import { metricAvailability } from "./metrics.js";
import { workerFor } from "./capabilities.js";
import { contractToCellularRequest, contractToWifiSettings } from "./adapters.js";

const ringContains = (ring, x, z) => inside(x, z, { shape: "polygon", polygonPoints: ring });

// cells a floor's receiver grid will have (the current workers simulate the
// bounding rectangle of the prediction areas)
export function gridCellEstimate(request) {
  const g = request.receivers.gridSizeM;
  const floors = request.receivers.areas.map((a) => {
    const pts = a.include.flatMap((p) => p.outer);
    if (!pts.length) return { floorId: a.floorId, cells: 0 };
    const xs = pts.map((p) => p.x),
      zs = pts.map((p) => p.z);
    const nx = Math.max(1, Math.ceil((Math.max(...xs) - Math.min(...xs)) / g)),
      nz = Math.max(1, Math.ceil((Math.max(...zs) - Math.min(...zs)) / g));
    return { floorId: a.floorId, nx, nz, cells: nx * nz };
  });
  const heights = request.receivers.heightsM.length;
  const cells = floors.reduce((s, f) => s + f.cells, 0) * heights;
  return { floors, heights, cells, transmitters: request.transmitters.length };
}

/**
 * Check a contract request. Returns { findings: [{ severity, code, message, ref? }],
 * blocking, estimate }. `plan` is the authoritative project, `caps` the worker
 * capabilities, `notes` extra warnings already found by a request builder.
 */
export function preflight({ plan, request, caps, notes = [] }) {
  const findings = [];
  const add = (severity, code, message, ref = null) => findings.push({ severity, code, message, ...(ref ? { ref } : {}) });
  const tech = request.network === "wifi" ? "wifi" : request.carriers[0]?.technology;
  const worker = workerFor(caps, tech);

  // ---- floors and geometry ----------------------------------------------------------
  if (!request.scene.floors.length) add("error", "no-floors", "No floor is selected for the prediction.");
  for (const f of request.scene.floors) {
    const planFloor = (plan.floors || []).find((x) => x.id === f.id);
    if (!planFloor) add("error", "missing-floor", `Floor ${f.id} is not in the project.`, { floorId: f.id });
    else if (!Number.isFinite(Number(planFloor.elevation))) add("error", "floor-elevation", `${planFloor.name || f.id} has no valid elevation.`, { floorId: f.id });
    const v = validateBuilding(plan, f.id);
    v.errors.forEach((e, i) => {
      add("error", "geometry", `${f.name || f.id}: ${e}`, { floorId: f.id });
      if (v.errorFixes?.[i]) findings[findings.length - 1].fix = v.errorFixes[i];
    });
    for (const w of v.warnings) add("warning", "geometry", `${f.name || f.id}: ${w}`, { floorId: f.id });
    const rooms = (plan.rooms || []).filter((r) => r.floorId === f.id);
    if (!rooms.length && !(plan.boundaries || []).some((b) => b.floorId === f.id)) {
      // every floor: an empty one is skipped (no map); a floor chosen on purpose must have geometry
      if (request.scene.floorScope === "all")
        add("warning", "no-geometry", `${f.name || f.id} has no rooms or building outline: it gets no map.`, { floorId: f.id });
      else add("error", "no-geometry", `${f.name || f.id} has no rooms or building outline to predict in.`, { floorId: f.id });
    }
  }
  const withGeometry = request.scene.floors.filter(
    (f) => (plan.rooms || []).some((r) => r.floorId === f.id) || (plan.boundaries || []).some((b) => b.floorId === f.id),
  );
  if (request.scene.floors.length && !withGeometry.length)
    add("error", "no-geometry", "None of the floors has rooms or a building outline to predict in.");
  const conflicts = (plan.wallConflicts || []).filter((c) => request.scene.floors.some((f) => f.id === c.floorId));
  if (conflicts.length)
    add("warning", "wall-conflicts", `${conflicts.length} wall(s) were drawn twice with different properties; the kept material is simulated. Settle them in the room panel.`);
  const walls = (plan.interiorWalls || []).filter((w) => request.scene.floors.some((f) => f.id === w.floorId));
  const defaulted = walls.filter((w) => ownThickness(w) == null).length;
  if (defaulted) add("info", "wall-thickness", `${defaulted} wall(s) use their material's or the project's default thickness.`);
  const bad = walls.filter((w) => w.thickness != null && w.thickness !== "" && ownThickness(w) == null);
  if (bad.length) add("warning", "wall-thickness-invalid", `${bad.length} wall(s) have an invalid thickness; the default thickness is used.`);

  // ---- materials ---------------------------------------------------------------------
  const { errors: materialErrors } = sanitizeOverrides(plan.materialOverrides, Number(plan.wallThickness) || 0.2);
  for (const e of materialErrors) add("error", "material", e);

  // ---- transmitters --------------------------------------------------------------------
  if (!request.transmitters.length) add("error", "no-transmitters", "No transmitter sends on the selected floors.");
  const areaOf = new Map(request.receivers.areas.map((a) => [a.floorId, a]));
  for (const t of request.transmitters) {
    const ref = { transmitterId: t.id };
    const name = t.name || t.id;
    const carrier = request.carriers.find((c) => c.id === t.carrierId);
    if (!carrier) add("error", "carrier", `${name}: its carrier is not in the request.`, ref);
    const area = areaOf.get(t.floorId);
    if (area && !area.include.some((p) => ringContains(p.outer, t.positionM.x, t.positionM.z)))
      add("warning", "tx-outside", `${name} is outside the prediction area of its floor.`, ref);
    const h = t.mountingHeightM;
    if (!Number.isFinite(h) || h < 0) add("error", "tx-height", `${name}: invalid mounting height.`, ref);
    else {
      const room = (plan.rooms || []).find((r) => r.floorId === t.floorId && inside(t.positionM.x, t.positionM.z, r));
      if (room && Number(room.height) > 0 && h > Number(room.height) + 1e-6)
        add("warning", "tx-height", `${name} is mounted at ${h} m, above the ${room.height} m ceiling of ${room.name || "its room"}.`, ref);
    }
    if (t.mountingHeightEstimated) add("warning", "tx-height-estimated", `${name}: mounting height not stated; ${h} m is assumed.`, ref);
    const p = t.power;
    const [lo, hi] = t.power.reference === "conducted" ? [-10, 36] : [-30, 60];
    if (!(p.dBm >= lo && p.dBm <= hi)) add("error", "tx-power", `${name}: ${p.dBm} dBm ${p.reference} power is outside ${lo} to ${hi} dBm.`, ref);
    if (p.estimated) add("warning", "das-estimated", `${name}: its port power uses an estimated DAS cable route.`, ref);
    if (request.network === "cellular") {
      const pat = request.antennaPatterns?.[t.antenna.patternId];
      if (!pat) add("error", "pattern-missing", `${name}: no antenna pattern for its model at this frequency.`, ref);
      else if (pat.h?.length !== 360 || pat.v?.length !== 181 || ![...pat.h, ...pat.v].every(Number.isFinite))
        add("error", "pattern-invalid", `${name}: its antenna pattern is incomplete (needs 360 horizontal and 181 vertical values).`, ref);
    }
  }
  for (const n of notes) add("warning", "builder", n);

  // ---- frequencies against the worker --------------------------------------------------
  if (!worker) add("error", "no-worker", `No connected prediction worker computes ${tech}.`);
  else
    for (const c of request.carriers)
      if (!(worker.frequencyRangesMHz || []).some(([a, b]) => c.frequencyMHz >= a && c.frequencyMHz <= b))
        add("error", "frequency", `${c.label || c.id}: ${c.frequencyMHz} MHz is outside the worker's supported ranges.`);

  // ---- receivers, solver, metrics ------------------------------------------------------
  const L = caps?.limits || {};
  const [hLo, hHi] = L.receiverHeightM || [0, 20];
  for (const h of request.receivers.heightsM)
    if (!(h >= hLo && h <= hHi)) add("error", "rx-height", `Receiver height ${h} m is outside ${hLo}–${hHi} m.`);
  const lowest = Math.min(...(plan.rooms || []).filter((r) => request.scene.floors.some((f) => f.id === r.floorId) && Number(r.height) > 0).map((r) => Number(r.height)));
  for (const h of request.receivers.heightsM)
    if (Number.isFinite(lowest) && h > lowest) add("warning", "rx-height", `Receiver height ${h} m is above the lowest ceiling (${lowest} m).`);
  const [gLo, gHi] = L.resolutionM || [0.1, 10];
  if (!(request.receivers.gridSizeM >= gLo && request.receivers.gridSizeM <= gHi)) add("error", "grid", `Grid size ${request.receivers.gridSizeM} m is outside ${gLo}–${gHi} m.`);
  const [dLo, dHi] = L.maxDepth || [0, 20];
  if (!(request.solver.maxDepth >= dLo && request.solver.maxDepth <= dHi)) add("error", "solver", `Ray depth ${request.solver.maxDepth} is outside ${dLo}–${dHi}.`);
  const [sLo, sHi] = L.samplesPerTx || [1e4, 1e8];
  if (!(request.solver.samplesPerTx >= sLo && request.solver.samplesPerTx <= sHi))
    add("error", "solver", `Samples per transmitter ${request.solver.samplesPerTx} is outside ${sLo}–${sHi}.`);
  if (Number.isFinite(L.maxTransmitters) && request.transmitters.length > L.maxTransmitters)
    add("error", "transmitters", `${request.transmitters.length} transmitters exceed the worker's ${L.maxTransmitters}.`);
  for (const m of request.metrics) {
    const a = metricAvailability(m, caps, tech);
    if (!a.available) add("error", "metric", a.reason);
  }
  const unsupported =
    request.network === "wifi" ? contractToWifiSettings(request).unsupported : contractToCellularRequest(request).unsupported;
  for (const u of unsupported) if (!u.startsWith("metric ")) add("error", "unsupported", `The connected worker cannot run: ${u}.`);

  // ---- size and memory --------------------------------------------------------------
  const estimate = gridCellEstimate(request);
  for (const f of estimate.floors)
    if (Number.isFinite(L.maxCellsPerMap) && f.cells > L.maxCellsPerMap)
      add("error", "grid-size", `Floor ${f.floorId}: ${f.cells.toLocaleString("en")} receiver cells exceed the worker's ${L.maxCellsPerMap.toLocaleString("en")} per map. Use a coarser grid.`);
  // per-transmitter float32 grids held during the solve (rough upper bound)
  const bytes = estimate.cells * Math.max(1, estimate.transmitters) * 4;
  estimate.memoryMb = Math.round(bytes / 1048576);
  if (bytes > 4 * 1024 ** 3) add("warning", "memory", `About ${estimate.memoryMb.toLocaleString("en")} MB of per-transmitter grids: the run may exceed the worker's memory.`);
  add("info", "estimate", `${estimate.cells.toLocaleString("en")} receiver cells × ${estimate.transmitters} transmitter(s).`);

  const order = { error: 0, warning: 1, info: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  return { findings, blocking: findings.some((f) => f.severity === "error"), estimate };
}
