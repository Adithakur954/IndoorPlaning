import { api } from "./api.js";
import { cleanupResults } from "./maintenance.js";

export const listProjects = () => api("/projects");
export const getProject = (id) => api(`/projects/${id}`);
const portableProjectFilename = (name) => {
  const value = String(name || "project.ida").trim().replace(/\.zip$/i, "");
  return /\.ida$/i.test(value) ? value : `${value || "project"}.ida`;
};
export async function exportProject(id, { mode = "complete", history = true } = {}) {
  const response = await fetch(`/api/projects/${encodeURIComponent(id)}/portable?mode=${encodeURIComponent(mode)}&history=${history}`);
  if (!response.ok) throw Error((await response.json().catch(() => null))?.error || "Project export failed");
  const blob = await response.blob();
  const name = response.headers.get("content-disposition")?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  let suggestedName = "project.ida";
  if (name) {
    try { suggestedName = decodeURIComponent(name); } catch { suggestedName = name; }
  }
  return { blob, name: portableProjectFilename(suggestedName) };
}
export async function inspectProjectArchive(file) {
  const response = await fetch("/api/projects/portable/inspect", { method: "POST", headers: { "content-type": "application/octet-stream" }, body: file });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw Error(body?.error || "Project archive validation failed");
  return body;
}
export async function importProjectArchive(file, { conflict = "new", confirmed = false } = {}) {
  const response = await fetch(`/api/projects/portable/import?conflict=${conflict}&confirmed=${confirmed}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: file });
  const body = await response.json().catch(() => null);
  if (!response.ok && response.status !== 409) throw Error(body?.error || "Project import failed");
  return body;
}
export const createProject = (name, plan) =>
  api("/projects", { method: "POST", body: JSON.stringify({ name, plan }) });
// baseUpdatedAt: the version this window loaded or last saved; a newer stored
// version (another window, an import) makes the save fail with status 409.
export const saveProject = (id, name, plan, baseUpdatedAt) =>
  api(`/projects/${id}`, {
    method: "PUT",
    body: JSON.stringify({ name, plan, ...(baseUpdatedAt ? { baseUpdatedAt } : {}) }),
  });
export const deleteProject = async (id) => {
  const result = await api(`/projects/${id}`, { method: "DELETE" });
  // its saved simulation results are no longer referenced; ignore if the
  // simulation service is not running (it also cleans up when it starts)
  cleanupResults().catch(() => {});
  return result;
};
