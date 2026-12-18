// Antenna models from another project (datasheet + uploaded pattern files), and
// one model given to many antennas at once. Logic: infra/cellular/antennaImport.js.
import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { getProject, listProjects } from "../../services/projects.js";
import { importAntennaModels, projectAntennaModels, reassignAntennas } from "../../infra/cellular/antennaImport.js";
import { antennaModels, cellularOf } from "../../infra/cellular/model.js";

const choiceText = (m) => (!m.patterns ? "datasheet only"
  : `${m.patterns} pattern file${m.patterns === 1 ? "" : "s"}${m.choice === "default" ? " (that project uses the datasheet)" : m.choice === "uploaded" ? " (uploaded pattern used)" : ""}`);

/** Pick a project, tick its antenna models, copy them (with their pattern files) into this project. */
export function AntennaImportFromProject({ plan, mutate, locked = false, onImported = null }) {
  const { projectId } = useParams();
  const [projects, setProjects] = useState(null);
  const [from, setFrom] = useState("");
  const [other, setOther] = useState(null); // { name, plan, models }
  const [ticked, setTicked] = useState(() => new Set());
  const [note, setNote] = useState(null);
  useEffect(() => {
    let off = false;
    listProjects()
      .then((list) => !off && setProjects(list.filter((p) => p.id !== projectId && p.projectType !== "wifi")))
      .catch((e) => !off && setNote({ error: `Could not list projects: ${e.message}` }));
    return () => { off = true; };
  }, [projectId]);
  const choose = async (id) => {
    setFrom(id);
    setOther(null);
    setTicked(new Set());
    setNote(null);
    if (!id) return;
    try {
      const p = await getProject(id);
      const models = projectAntennaModels(p.plan);
      setOther({ name: p.name, plan: p.plan, models });
      // models with uploaded patterns ticked to start with
      setTicked(new Set(models.filter((m) => m.patterns).map((m) => m.id)));
    } catch (e) {
      setNote({ error: `Could not open the project: ${e.message}` });
    }
  };
  const here = cellularOf(plan).catalogue?.antennas || {};
  const doImport = () => {
    const ids = [...ticked];
    const out = importAntennaModels(plan, other.plan, ids, { projectName: other.name });
    mutate((p) => importAntennaModels(p, other.plan, ids, { projectName: other.name }).plan);
    setNote({ ok: `Copied from ${other.name}: ${[...out.added, ...out.replaced].join(", ")}${out.replaced.length ? ` (replaced: ${out.replaced.join(", ")})` : ""}. Use "Use this model for antennas" to switch antennas to it.` });
    onImported?.(ids);
  };
  return (
    <div className="antenna-import" data-antenna-import>
      <label className="pp-field">
        <span>Copy antenna models from project</span>
        <select value={from} onChange={(e) => choose(e.target.value)} disabled={locked || !projects}>
          <option value="">{projects ? (projects.length ? "Choose a project…" : "No other cellular project") : "Loading…"}</option>
          {(projects || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      {other && (other.models.length ? (
        <>
          <ul className="antenna-import-list">
            {other.models.map((m) => (
              <li key={m.id}>
                <label className="check">
                  <input type="checkbox" checked={ticked.has(m.id)} disabled={locked}
                    onChange={(e) => setTicked((t) => { const n = new Set(t); e.target.checked ? n.add(m.id) : n.delete(m.id); return n; })} />
                  <span>
                    <strong>{m.model || m.name}</strong> · {m.name}{m.vendor ? ` · ${m.vendor}` : ""} · {m.type}
                    <small className="hint"> — {choiceText(m)}{m.inUse ? ` · ${m.inUse} antennas there` : ""}{here[m.id] ? " · already here: will be replaced" : ""}</small>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <button type="button" className="primary" disabled={locked || !ticked.size} onClick={doImport}>
            Copy {ticked.size} model{ticked.size === 1 ? "" : "s"} into this project
          </button>
        </>
      ) : <p className="hint">{other.name} has no antenna models of its own (only the built-in ones).</p>)}
      {note?.error && <p className="error">{note.error}</p>}
      {note?.ok && <p className="hint" role="status">{note.ok}</p>}
    </div>
  );
}

/** Give the chosen model to many antennas: those of one model (or all), on one floor (or all). */
export function AntennaUseModel({ plan, mutate, modelId, locked = false }) {
  const models = antennaModels(plan);
  const antennas = (plan.sources || []).filter((s) => s.kind === "cellular");
  const used = [...new Set(antennas.map((a) => a.antennaModelId))].filter((id) => id !== modelId);
  const [fromId, setFromId] = useState("");
  const [floorId, setFloorId] = useState("");
  const [note, setNote] = useState(null);
  const count = antennas.filter((a) => a.antennaModelId !== modelId && (!fromId || a.antennaModelId === fromId) && (!floorId || a.floorId === floorId)).length;
  const label = (id) => models[id] ? (models[id].model || models[id].name) : id || "no model";
  const apply = () => {
    const out = reassignAntennas(plan, { fromModelId: fromId || null, toModelId: modelId, floorId: floorId || null });
    if (out.error) return setNote({ error: out.error });
    mutate((p) => reassignAntennas(p, { fromModelId: fromId || null, toModelId: modelId, floorId: floorId || null }).plan || p);
    setNote({ ok: `${out.count} antenna${out.count === 1 ? "" : "s"} now use ${label(modelId)}. Undo goes back.` });
  };
  return (
    <div className="antenna-use-model" data-antenna-use-model>
      <strong>Use this model for antennas</strong>
      <div className="antenna-use-model-row">
        <label className="pp-field">
          <span>Antennas now using</span>
          <select value={fromId} onChange={(e) => { setFromId(e.target.value); setNote(null); }} disabled={locked}>
            <option value="">Any model</option>
            {used.map((id) => <option key={id} value={id}>{label(id)} ({antennas.filter((a) => a.antennaModelId === id).length})</option>)}
          </select>
        </label>
        <label className="pp-field">
          <span>On</span>
          <select value={floorId} onChange={(e) => { setFloorId(e.target.value); setNote(null); }} disabled={locked}>
            <option value="">All floors</option>
            {plan.floors.map((f) => <option key={f.id} value={f.id}>{f.name || f.id}</option>)}
          </select>
        </label>
      </div>
      <button type="button" disabled={locked || !count} onClick={apply}>
        Change {count} antenna{count === 1 ? "" : "s"} to {label(modelId)}
      </button>
      {note?.error && <p className="error">{note.error}</p>}
      {note?.ok && <p className="hint" role="status">{note.ok}</p>}
    </div>
  );
}
