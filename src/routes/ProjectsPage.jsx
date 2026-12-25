import companySvg from "../assets/company-logo.svg?raw";
import { askConfirm } from "../components/ui/confirmDialog.jsx";
import LicenseBadge from "../components/LicenseBadge.jsx";
import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import packageJson from "../../package.json";
import { initialPlan } from "../models/plan.js";
import { BUILDING_EQUIPMENT_NAMES } from "../infra/cellular/equipmentNames.js";
import idaIcon from "../assets/ida-file-icon.svg";
import {
  createProject,
  deleteProject,
  exportProject,
  getProject,
  importProjectArchive,
  inspectProjectArchive,
  listProjects,
  saveProject,
} from "../services/projects.js";
import { WORKSPACES, useWorkspace, workspaceOf } from "../workspace.js";
import { AppIcon } from "../components/ui/AppIcon.jsx";
import { setTauriWindowTitle } from "../utils/tauriWindow.js";
import { useWindowTitlebar } from "../components/WindowTitlebarContext.jsx";

const companyLogo = `data:image/svg+xml;utf8,${encodeURIComponent(companySvg.replace(/viewBox="[^"]*"/, 'viewBox="70 110 620 300"'))}`;
const Icon = ({ name, size = 18 }) => <AppIcon name={name} size={size} />;
function Brand() {
  return <div className="brand dashboard-brand"><img className="brand-logo" src={companyLogo} alt="Company logo" /><div><strong>Indoor Planner</strong><small>Spatial design and RF analysis</small></div></div>;
}
function NewProjectDialog({ workspace, onCancel, onCreate }) {
  const [name, setName] = useState("New indoor plan");
  useEffect(() => { const onKey = (e) => e.key === "Escape" && onCancel(); window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey); }, [onCancel]);
  return <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}><form className="dialog" role="dialog" aria-modal="true" aria-labelledby="new-project-title" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onCreate(name.trim()); }}><h2 id="new-project-title">New {WORKSPACES[workspace].label} project</h2><label className="dialog-field">Project name<input autoFocus value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} /></label><div className="dialog-actions"><button type="button" onClick={onCancel}>Cancel</button><button type="submit" className="primary" disabled={!name.trim()}>Create project</button></div></form></div>;
}
const idaName = (name) => `${(name || "Project").replace(/[^\p{L}\p{N}._ -]/gu, "_") || "Project"}.ida`;
function ShareDialog({ project, onCancel, onExport, busy, error }) {
  const [mode, setMode] = useState("complete");
  const [history, setHistory] = useState(true);
  useEffect(() => { const onKey = (e) => { if (e.key === "Escape" && !busy) onCancel(); }; window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey); }, [busy, onCancel]);
  return <div className="dialog-backdrop" onMouseDown={(e) => !busy && e.target === e.currentTarget && onCancel()}><section className="dialog ida-dialog" role="dialog" aria-modal="true" aria-labelledby="share-project-title"><h2 id="share-project-title">Share Project</h2><p className="share-project-name">{project.name}</p><p className="share-project-counts">{project.floorCount} floors · {project.roomCount} rooms</p><fieldset className="share-mode-options"><legend>Project content</legend><label><input type="radio" name="share-mode" checked={mode === "complete"} onChange={() => setMode("complete")} />Complete Project</label><label><input type="radio" name="share-mode" checked={mode === "design-only"} onChange={() => setMode("design-only")} />Design Only</label></fieldset>{mode === "complete" && <label className="check"><input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} />Include prediction history</label>}<p className="ida-file-name">{idaName(project.name)}</p>{busy && <p role="status">Exporting project…</p>}{error && <div className="notice" role="alert">{error}</div>}<div className="dialog-actions"><button type="button" disabled={busy} onClick={onCancel}>Cancel</button><button type="button" className="primary" disabled={busy} onClick={() => onExport(mode, history)}>Export Project</button></div></section></div>;
}
function ImportDialog({ projects, licensed, onCancel, onImported }) {
  const [file, setFile] = useState(null), [preview, setPreview] = useState(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const inspect = async (candidate) => {
    setError(""); setPreview(null);
    if (!candidate || !/\.(ida|stracer)$/i.test(candidate.name)) { setFile(null); setError("Choose an .ida project or legacy .stracer file."); return; }
    setFile(candidate); setBusy(true);
    try { setPreview(await inspectProjectArchive(candidate)); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const importAs = async (conflict) => {
    if (!file) return;
    if (conflict === "replace" && !await askConfirm(`Replace “${preview.preview.projectName}”? A recoverable backup will be created first.`)) return;
    setBusy(true); setError("");
    try { const result = await importProjectArchive(file, { conflict, confirmed: conflict === "replace" }); await onImported(result.project); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const same = preview && projects.some((p) => p.id === preview.preview.projectId);
  const entitlementOk = preview && (preview.preview.requiredFeatures || [preview.preview.workspace]).every((f) => licensed.includes(f));
  const requiredFeatures = preview?.preview.requiredFeatures || [preview?.preview.workspace].filter(Boolean);
  const workspaceLabel = requiredFeatures.map((f) => WORKSPACES[f]?.label).filter(Boolean).join(" + ") || "Unknown workspace";
  return <div className="dialog-backdrop" onMouseDown={(e) => !busy && e.target === e.currentTarget && onCancel()}><section className="dialog ida-dialog" role="dialog" aria-modal="true" aria-labelledby="import-project-title"><h2 id="import-project-title">Import Project</h2><label className="ida-dropzone" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); inspect(e.dataTransfer.files?.[0]); }}><img src={idaIcon} alt="" /><strong>Drop an IDA project here</strong><span>or browse for .ida / legacy .stracer</span><input type="file" accept=".ida,.stracer,application/zip" onChange={(e) => inspect(e.target.files?.[0])} /></label>{busy && <p role="status">Validating or importing archive…</p>}{preview && <div className="ida-preview"><strong>{preview.preview.projectName}</strong><span>{workspaceLabel} · {preview.preview.floorCount} floors · {preview.preview.roomCount} rooms</span><span>{preview.preview.equipmentCount} equipment · {preview.preview.predictionCount} saved predictions</span>{preview.preview.compatibilityWarnings?.map((warning) => <p key={warning} role="status">{warning}</p>)}{file?.name.toLowerCase().endsWith(".stracer") && <small>Legacy .stracer archive</small>}</div>}{preview && !entitlementOk && <div className="notice" role="alert">This project needs workspace access that is not included in your active license.</div>}{error && <div className="notice" role="alert">{error}</div>}<div className="dialog-actions"><button type="button" onClick={onCancel} disabled={busy}>Cancel</button>{preview && <button className="primary" type="button" disabled={busy || !entitlementOk} onClick={() => importAs("new")}>Import as New Project</button>}{same && entitlementOk && <button type="button" disabled={busy} onClick={() => importAs("replace")}>Replace Existing…</button>}</div></section></div>;
}
function SettingsDialog({ onClose }) {
  return <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}><section className="dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title"><h2 id="settings-title">Settings</h2><p>Indoor Planner</p><small>Version {packageJson.version}</small><div className="dialog-actions"><button onClick={onClose}>Close</button></div></section></div>;
}
function loadFavorites() { try { return new Set(JSON.parse(localStorage.getItem("indoorPlanner.favorites") || "[]")); } catch { return new Set(); } }

export default function ProjectsPage() {
  const navigate = useNavigate();
  const { setProjectName, setSaveState } = useWindowTitlebar();
  const { ready, licensed, workspace, choose } = useWorkspace();
  const [projects, setProjects] = useState([]), [message, setMessage] = useState(""), [creating, setCreating] = useState(false), [sharing, setSharing] = useState(null), [importing, setImporting] = useState(false), [busyProject, setBusyProject] = useState(false);
  const [view, setView] = useState("list"), [scope, setScope] = useState("projects"), [search, setSearch] = useState(""), [sort, setSort] = useState("updated"), [favorites, setFavorites] = useState(loadFavorites), [settingsOpen, setSettingsOpen] = useState(false);
  const refresh = async () => { try { setProjects(await listProjects()); } catch (e) { setMessage(e.message); } };
  useEffect(() => {
    setProjectName("");
    setSaveState("Saved");
    setTauriWindowTitle("Indoor Planner");
    refresh();
  }, []);
  const activeWorkspace = workspace || licensed[0] || null;
  const create = () => setCreating(true);
  const finishCreate = async (name) => {
    setCreating(false);
    try {
      const p = await createProject(name, {
        ...initialPlan(), projectType: activeWorkspace,
        ...(activeWorkspace === "cellular" && { equipmentNaming: BUILDING_EQUIPMENT_NAMES }),
      });
      navigate(`/projects/${encodeURIComponent(p.id)}/design`);
    } catch (e) {
      setMessage(e.message);
    }
  };
  const remove = async (p) => { if (!await askConfirm(`Delete “${p.name}”?`, { title: "Delete project", confirmLabel: "Delete", danger: true })) return; try { await deleteProject(p.id); await refresh(); } catch (e) { setMessage(e.message); } };
  const rename = async (p) => { const name = window.prompt("Project name", p.name)?.trim(); if (!name || name === p.name) return; try { const current = await getProject(p.id); await saveProject(p.id, name, current.plan, current.updatedAt); await refresh(); } catch (e) { setMessage(e.message); } };
  const duplicate = async (p) => { try { const current = await getProject(p.id); const copy = await createProject(`${p.name} copy`, current.plan); await refresh(); navigate(`/projects/${encodeURIComponent(copy.id)}/design`); } catch (e) { setMessage(e.message); } };
  const toggleFavorite = (p) => setFavorites((old) => { const next = new Set(old); next.has(p.id) ? next.delete(p.id) : next.add(p.id); try { localStorage.setItem("indoorPlanner.favorites", JSON.stringify([...next])); } catch { /* optional */ } return next; });
  const doExport = async (p, mode, history) => { setBusyProject(true); setMessage(""); try { const { blob, name } = await exportProject(p.id, { mode, history }); const url = URL.createObjectURL(blob), a = document.createElement("a"); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); setSharing(null); } catch (e) { setMessage(e.message); } finally { setBusyProject(false); } };
  if (!ready) return <div className="dashboard-loading"><Brand /><span role="status">Loading licensed workspaces…</span></div>;
  if (!activeWorkspace) return <div className="dashboard-loading"><Brand /><p>No licensed workspace is available.</p><LicenseBadge /></div>;
  const label = WORKSPACES[activeWorkspace].label;
  const workspaceProjects = projects.filter((p) => workspaceOf(p) === activeWorkspace);
  const query = search.trim().toLocaleLowerCase();
  let shown = workspaceProjects.filter((p) => !query || p.name.toLocaleLowerCase().includes(query));
  if (scope === "favorites") shown = shown.filter((p) => favorites.has(p.id));
  if (sort === "name") shown.sort((a, b) => a.name.localeCompare(b.name)); else if (sort === "floors") shown.sort((a, b) => b.floorCount - a.floorCount || a.name.localeCompare(b.name)); else shown.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  if (scope === "recent") shown = shown.slice(0, 12);
  const openProject = (p) => navigate(`/projects/${encodeURIComponent(p.id)}/design`);
  const star = (p) => <button className={`icon-button ${favorites.has(p.id) ? "is-favorite" : ""}`} type="button" aria-label={favorites.has(p.id) ? `Remove ${p.name} from favorites` : `Add ${p.name} to favorites`} title={favorites.has(p.id) ? "Remove from favorites" : "Add to favorites"} onClick={() => toggleFavorite(p)}><Icon name="favorite" /></button>;
  const share = (p) => <button className="icon-button" type="button" aria-label={`Share ${p.name}`} title="Share project" onClick={() => { setSharing(p); setMessage(""); }}><Icon name="share" /></button>;
  const actions = (p) => <details className="project-actions-menu"><summary aria-label={`Actions for ${p.name}`} title="Project actions"><Icon name="more" /></summary><div role="menu"><button role="menuitem" onClick={() => { setSharing(p); setMessage(""); }}><Icon name="share" />Share</button><button role="menuitem" onClick={() => rename(p)}><Icon name="rename" />Rename</button><button role="menuitem" onClick={() => duplicate(p)}><Icon name="duplicate" />Duplicate</button><button role="menuitem" className="delete-action" onClick={() => remove(p)}><Icon name="delete" />Delete</button></div></details>;
  return <div className="dashboard-shell">
    <aside className="dashboard-sidebar"><Brand /><div className="dashboard-nav-label">WORKSPACES</div><nav className="dashboard-workspaces" aria-label="Licensed workspaces">{licensed.map((id) => <button key={id} type="button" className={id === activeWorkspace ? "active" : ""} aria-current={id === activeWorkspace ? "page" : undefined} onClick={() => choose(id)}><Icon name={id} /><span>{WORKSPACES[id].label}</span></button>)}</nav><div className="dashboard-nav-label">PROJECTS</div><nav className="dashboard-library-nav" aria-label="Project navigation">{[["projects", "Projects"], ["recent", "Recent projects"], ["favorites", "Favorites"]].map(([id, text]) => <button key={id} type="button" className={scope === id ? "active" : ""} aria-current={scope === id ? "page" : undefined} onClick={() => setScope(id)}><Icon name={id === "projects" ? "projects" : id === "recent" ? "recent" : "favorite"} /><span>{text}</span>{id === "favorites" && <small>{workspaceProjects.filter((p) => favorites.has(p.id)).length}</small>}</button>)}</nav><div className="dashboard-sidebar-bottom"><button type="button" title="Settings" aria-label="Settings" onClick={() => setSettingsOpen(true)}><Icon name="settings" /><span>Settings</span></button><small>Version {packageJson.version}</small></div></aside>
    <main className="dashboard-main"><header className="dashboard-header"><div><p className="dashboard-kicker">{label.toUpperCase()} WORKSPACE</p><h1>Project library</h1></div><LicenseBadge /></header><section className="dashboard-projects" aria-label={`${label} projects`}><div className="dashboard-toolbar"><label className="dashboard-search"><Icon name="search" /><input aria-label="Search projects" placeholder="Search projects" value={search} onChange={(e) => setSearch(e.target.value)} /></label><label className="dashboard-sort"><span>Sort</span><select aria-label="Sort projects" value={sort} onChange={(e) => setSort(e.target.value)}><option value="updated">Last updated</option><option value="name">Name</option><option value="floors">Floor count</option></select></label><div className="dashboard-view-toggle" role="group" aria-label="Project view"><button type="button" className={view === "list" ? "active" : ""} aria-label="List view" title="List view" aria-pressed={view === "list"} onClick={() => setView("list")}><Icon name="list" /></button><button type="button" className={view === "grid" ? "active" : ""} aria-label="Grid view" title="Grid view" aria-pressed={view === "grid"} onClick={() => setView("grid")}><Icon name="grid" /></button></div><button type="button" className="dashboard-import" onClick={() => setImporting(true)}><Icon name="import" /><span>Import Project</span></button><button type="button" className="primary dashboard-new" onClick={create}><Icon name="add" /><span>New Project</span></button></div>
      {message && <div className="notice" role="status">{message}</div>}<div className="dashboard-list-heading"><strong>{scope === "favorites" ? "Favorites" : scope === "recent" ? "Recent projects" : "All projects"}</strong><span>{shown.length} {shown.length === 1 ? "project" : "projects"}</span></div>
      {shown.length ? view === "list" ? <div className="project-list" role="list">{shown.map((p) => <article className="project-row" role="listitem" key={p.id}><span className={`project-row-mark ${activeWorkspace}`}><Icon name={activeWorkspace} /></span><button className="project-row-name" onClick={() => openProject(p)}><strong>{p.name}</strong><small>Updated {new Date(p.updatedAt).toLocaleDateString()}</small></button><span className="project-row-count">{p.floorCount} floors</span><span className="project-row-count">{p.roomCount} rooms</span><div className="project-row-actions">{star(p)}{share(p)}{actions(p)}</div></article>)}</div> : <div className="minimal-project-grid">{shown.map((p) => <article className="minimal-project-card" key={p.id}><div className="minimal-card-top"><span className={`project-row-mark ${activeWorkspace}`}><Icon name={activeWorkspace} /></span><div className="project-row-actions">{star(p)}{share(p)}{actions(p)}</div></div><button className="project-row-name" onClick={() => openProject(p)}><strong>{p.name}</strong><small>{p.floorCount} floors · {p.roomCount} rooms</small></button><small className="project-updated">Updated {new Date(p.updatedAt).toLocaleDateString()}</small></article>)}</div> : <div className="dashboard-empty">{scope === "favorites" ? "No favorite projects in this workspace." : search ? "No projects match your search." : `No ${label} projects yet.`}</div>}
    </section></main>
    {creating && <NewProjectDialog workspace={activeWorkspace} onCancel={() => setCreating(false)} onCreate={finishCreate} />}
    {sharing && <ShareDialog project={sharing} busy={busyProject} error={message} onCancel={() => setSharing(null)} onExport={(mode, history) => doExport(sharing, mode, history)} />}
    {importing && <ImportDialog projects={projects} licensed={licensed} onCancel={() => setImporting(false)} onImported={async (p) => { setImporting(false); await refresh(); openProject(p); }} />}
    {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
  </div>;
}
