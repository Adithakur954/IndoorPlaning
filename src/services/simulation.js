// Client for the Rust simulation service (service/), proxied under /api/scenes
// and /api/simulations. Heavy work runs in the Sionna RT worker, not here.
import { inside } from "../utils/geometry.js";

// A dev-proxy 500/502/504 with no JSON body means the service itself is down.
export const SERVICE_DOWN = "Cannot reach the simulation service. Restart the planner and try again.";
const call = (url, init) =>
  fetch(url, init).catch(() => {
    throw Error(SERVICE_DOWN);
  });
const json = async (response) => {
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 402) window.dispatchEvent(new Event("license-required"));
    if (body?.error) throw Error(body.error);
    throw Error(
      response.status >= 500
        ? SERVICE_DOWN
        : `Request failed (${response.status})`,
    );
  }
  return body ?? {};
};

export const uploadScene = async (blob) =>
  json(
    await call("/api/scenes", {
      method: "POST",
      headers: { "content-type": "application/zip" },
      body: blob,
    }),
  );

export const submitSimulation = async (sceneId, settings, fresh = false) =>
  json(
    await call("/api/simulations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sceneId, settings, fresh }),
    }),
  );

export const getSimulation = async (id) =>
  json(await call(`/api/simulations/${id}`));

export const getMap = async (id, file) =>
  json(await call(`/api/simulations/${id}/maps/${encodeURIComponent(file)}`));

// Polls until the job is done or failed. `onStatus` receives each phase.
export async function waitForSimulation(
  id,
  { onStatus, intervalMs = 1500, signal } = {},
) {
  for (;;) {
    if (signal?.aborted) throw Error("Cancelled");
    const status = await getSimulation(id);
    onStatus?.(status.status, status.progress);
    if (status.status === "done") return status;
    if (status.status === "failed" || status.status === "cancelled")
      throw Error(status.error || "Simulation failed");
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

// The worker writes one map per channel (frequency) and floor. Merges a floor's
// channel maps into one: each cell takes the channel whose AP is strongest
// there, with that AP's SNR. All maps of a floor share one receiver grid.
export function mergeChannelMaps(maps) {
  if (maps.length < 2) return maps[0];
  const base = maps[0];
  if (maps.some((m) => m.zCentersM.length !== base.zCentersM.length || m.xCentersM.length !== base.xCentersM.length))
    throw Error("The channel maps of this floor have different grids. Run the prediction again.");
  const offsets = [];
  maps.reduce((n, m) => (offsets.push(n), n + m.accessPoints.length), 0);
  const withSnr = maps.every((m) => m.bestSnrDb);
  const bestDbm = [], bestApIndex = [], bestSnrDb = [];
  base.zCentersM.forEach((_, iy) => {
    const power = [], index = [], snr = [];
    base.xCentersM.forEach((__, ix) => {
      let k = -1;
      maps.forEach((m, i) => {
        const v = m.bestDbm[iy][ix];
        if (Number.isFinite(v) && (k < 0 || v > maps[k].bestDbm[iy][ix])) k = i;
      });
      power.push(k < 0 ? null : maps[k].bestDbm[iy][ix]);
      index.push(k < 0 ? -1 : offsets[k] + maps[k].bestApIndex[iy][ix]);
      snr.push(k < 0 || !withSnr ? null : maps[k].bestSnrDb[iy][ix]);
    });
    bestDbm.push(power);
    bestApIndex.push(index);
    bestSnrDb.push(snr);
  });
  return { ...base, accessPoints: maps.flatMap((m) => m.accessPoints), bestDbm, bestApIndex, bestSnrDb: withSnr ? bestSnrDb : undefined };
}

// Converts a worker radio map into heatmap cells for the floor's rooms. Cells
// outside every room are dropped, so statistics describe the building only.
// `skip` lists rooms that are not receiver areas (storage, plant rooms): their
// cells are left out of the map and the statistics.
export function mapToCells(map, rooms, thresholdDbm, skip = []) {
  const cells = [];
  map.zCentersM.forEach((z, iy) =>
    map.xCentersM.forEach((x, ix) => {
      if (map.receiverMask) {
        if (!map.receiverMask[iy]?.[ix]) return;
      } else {
        if (!rooms.some((room) => inside(x, z, room))) return;
        if (skip.some((room) => inside(x, z, room))) return;
      }
      const value = map.bestDbm[iy][ix];
      const dbm = value === null ? -150 : value;
      // SNR (dB) of the same cell; null when the run predates the SNR map or
      // no signal reaches the cell
      const snr = map.bestSnrDb?.[iy]?.[ix];
      cells.push({
        x,
        z,
        step: map.cellSizeM,
        dbm,
        // no path reached the cell: dbm above is a display floor, not a sample
        noSignal: value === null,
        snr: Number.isFinite(snr) ? snr : null,
        hasSnrMap: Boolean(map.bestSnrDb),
        thresholdDbm,
        covered: dbm >= thresholdDbm,
        sourceId: map.accessPoints[map.bestApIndex[iy][ix]]?.id,
        sourceName: map.accessPoints[map.bestApIndex[iy][ix]]?.name,
      });
    }),
  );
  return cells;
}
