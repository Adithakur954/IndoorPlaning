import { api } from "./api.js";

// Floor-plan image -> building geometry, done by the local worker (no cloud).

async function toBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export async function uploadFloorplan(file) {
  return api("/floorplan/uploads", {
    method: "POST",
    body: JSON.stringify({ name: file.name, dataBase64: await toBase64(file) }),
  });
}

/** One page of a multi-page PDF (0-based) or a quarter turn of a sheet, as a drawing with its own id. */
export const openPage = (id, { page = 0, rotate = 0 } = {}) =>
  api(`/floorplan/uploads/${id}/pages`, { method: "POST", body: JSON.stringify({ page, rotate }) });

export const cancelReconstruction = (id) =>
  api(`/floorplan/jobs/${id}/cancel`, { method: "POST" }).catch(() => null);

export const runReconstruction = (id, { scale, options }) =>
  api(`/floorplan/jobs/${id}/run`, {
    method: "POST",
    body: JSON.stringify({ scale, options: { ...options, engine: "model" } }),
  });

export const fileUrl = (id, name) => `/api/floorplan/jobs/${id}/files/${name}`;

export async function waitForReconstruction(id, { onStatus, timeoutMs = 600_000, signal } = {}) {
  const start = Date.now();
  for (;;) {
    if (signal?.aborted) throw Object.assign(new Error("Cancelled"), { cancelled: true });
    const status = await api(`/floorplan/jobs/${id}`);
    onStatus?.(status);
    if (status.status === "done") return status.result;
    if (status.status === "failed")
      throw new Error(status.error || "Reconstruction failed");
    if (status.status === "cancelled") throw Object.assign(new Error("Cancelled"), { cancelled: true });
    if (Date.now() - start > timeoutMs)
      throw new Error("Reconstruction is taking too long; it keeps running in the background.");
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
}

// The deskewed drawing as a data URL, so it can be saved with the plan.
export async function fetchDataUrl(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("Could not load the processed drawing.");
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(Error("Could not read the processed drawing."));
    reader.readAsDataURL(blob);
  });
}

export const removeReconstruction = (id) =>
  api(`/floorplan/jobs/${id}`, { method: "DELETE" }).catch(() => null);

/** The device the floor-plan model runs on (GPU or CPU): chosen once and saved for every run. */
export const getModelDevice = () => api("/floorplan/device");

/** Choose again: "detect" (GPU when a real model run works on it, else CPU), "gpu" or "cpu". */
export const setModelDevice = (device) =>
  api("/floorplan/device", { method: "POST", body: JSON.stringify({ device }) });
