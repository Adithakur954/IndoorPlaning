// The Antenna window, laid out like the "Select part" window of the splitter,
// coupler and cable tools: the antenna models on the left (manufacturer,
// search, list), the chosen model on the right in two separate tabs:
//   Datasheet        the band table (gain, beamwidths, front-to-back);
//   Antenna pattern  upload a measured pattern (.msi or .zip), choose what the
//                    prediction uses (uploaded or default datasheet), the
//                    horizontal and vertical cuts and the uploaded files.
// It opens from the Antenna tool (mode "place": OK is the model new antennas
// get) and from a selected antenna or the antenna lists (mode "view": Done).
// The pattern and its choice belong to the model: every antenna of it uses them.
import React, { useEffect, useState } from "react";
import { antennaModels } from "../../infra/cellular/model.js";
import { AntennaPatternPanel } from "./AntennaPatternView.jsx";
import { AntennaImportFromProject, AntennaUseModel } from "./AntennaImport.jsx";
import { withLibraryAntennas } from "../../infra/cellular/antennaLibrary.js";
import { api } from "../../services/api.js";

const makerOf = (m) => m.manufacturer || m.vendor || "Other";

export default function AntennaPickerDialog({ plan, mutate, value, title, mode = "place", initialTab = "datasheet", locked = false, onPick, onCancel }) {
  const placing = mode === "place";
  const [tab, setTab] = useState(initialTab === "pattern" ? "pattern" : "datasheet");
  const models = Object.values(antennaModels(plan));
  const [maker, setMaker] = useState("all");
  const [query, setQuery] = useState("");
  // the right side shows "copy models from another project" instead of a model
  const [importing, setImporting] = useState(false);
  // antennas and pattern files saved in the app-wide library are brought into
  // this project when the window opens (added only, nothing removed)
  const [libraryNote, setLibraryNote] = useState("");
  useEffect(() => {
    if (locked) return undefined;
    let live = true;
    api("/equipment").then((items) => {
      if (!live) return;
      const { added } = withLibraryAntennas(plan, items);
      if (!added.length) return;
      mutate((p) => withLibraryAntennas(p, items).plan);
      setLibraryNote(`Added from your antenna library: ${added.join("; ")}.`);
    }).catch(() => {});
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const placed = (id) => (plan.sources || []).some((s) => s.kind === "cellular" && s.antennaModelId === id);
  // the model asked for, else the first one on the plan, else the first one
  const [chosen, setChosen] = useState(models.some((m) => m.id === value) ? value : (models.find((m) => placed(m.id)) || models[0])?.id);
  const makers = [...new Set(models.map(makerOf))];
  const shown = models.filter((m) =>
    (maker === "all" || makerOf(m) === maker) && `${m.model || ""} ${m.name}`.toLowerCase().includes(query.trim().toLowerCase()));
  const model = antennaModels(plan)[chosen];
  const inUse = (id) => (plan.sources || []).filter((s) => s.kind === "cellular" && s.antennaModelId === id).length;
  const ok = (e) => {
    e?.preventDefault();
    if (model) onPick(model.id);
  };
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <form className="dialog part-picker" role="dialog" aria-modal="true" aria-labelledby="antenna-picker-title" onSubmit={ok}>
        <header className="part-picker-head">
          <h2 id="antenna-picker-title">{title}</h2>
          <button type="button" className="part-picker-close" aria-label="Close" onClick={onCancel}>×</button>
        </header>
        <div className="part-picker-body">
          <section className="part-picker-left">
            <label className="pp-field">
              <span>Manufacturer</span>
              <select value={maker} onChange={(e) => setMaker(e.target.value)}>
                <option value="all">All manufacturers</option>
                {makers.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
            <label className="pp-field">
              <span>Search</span>
              <input type="search" placeholder="Model or name" value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
            <div className="pp-field">
              <span id="ap-models">Model ({shown.length})</span>
              <div className="pp-list" role="listbox" aria-labelledby="ap-models" tabIndex={0}>
                {shown.map((m) => (
                  <div key={m.id} role="option" aria-selected={m.id === chosen} className={m.id === chosen ? "selected" : ""}
                    onClick={() => { setChosen(m.id); setImporting(false); }} onDoubleClick={() => placing && onPick(m.id)}>
                    <strong>
                      {m.model || m.name}
                      {m.patternFiles?.length > 0 && <em className="pp-tag">Pattern</em>}
                    </strong>
                    <small>{m.name}{inUse(m.id) ? ` · ${inUse(m.id)} on the plan` : ""}</small>
                  </div>
                ))}
                {!shown.length && <p className="hint">No model matches.</p>}
              </div>
            </div>
            <button type="button" className={importing ? "active" : undefined} aria-pressed={importing} onClick={() => setImporting((v) => !v)}
              title="Copy antenna models, with their uploaded pattern files, from another project">
              Import from another project…
            </button>
          </section>
          <section className="part-picker-right" aria-label="Properties">
            {libraryNote && <p className="hint" role="status">{libraryNote}</p>}
            {importing ? (
              <>
                <div className="pp-title"><strong>Import from another project</strong></div>
                <p className="hint">The datasheet and the uploaded pattern files are copied, with the pattern choice that project made.</p>
                <AntennaImportFromProject plan={plan} mutate={mutate} locked={locked}
                  onImported={(ids) => { if (ids[0]) setChosen(ids[0]); setImporting(false); }} />
              </>
            ) : model ? (
              <>
                <div className="pp-title">
                  <strong>{model.model || model.name}</strong>
                  <span>{makerOf(model)} · {model.type}</span>
                </div>
                <div className="segmented antenna-setup-tabs" role="tablist" aria-label="Antenna">
                    {[["datasheet", "Datasheet"], ["pattern", "Antenna pattern"]].map(([id, label]) => (
                      <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "active" : ""} onClick={() => setTab(id)}>
                        {label}
                      </button>
                    ))}
                </div>
                {tab === "datasheet" && (
                  <table className="mini-table" aria-label="Datasheet values">
                    <thead><tr><th>MHz</th><th>dBi</th><th>H°</th><th>V°</th><th>F/B</th></tr></thead>
                    <tbody>
                      {(model.bands || []).map((b) => (
                        <tr key={`${b.fromMHz}-${b.toMHz}`}>
                          <td>{b.fromMHz}-{b.toMHz}</td><td>{b.gainDbi}</td><td>{b.hBeamwidthDeg}</td><td>{b.vBeamwidthDeg}</td><td>{b.frontToBackDb ?? "–"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {tab === "pattern" && (
                  <AntennaPatternPanel key={model.id} plan={plan} mutate={mutate} modelId={model.id} locked={locked} />
                )}
                <AntennaUseModel key={`use-${model.id}`} plan={plan} mutate={mutate} modelId={model.id} locked={locked} />
              </>
            ) : (
              <p className="hint">Choose a model on the left.</p>
            )}
          </section>
        </div>
        <footer className="dialog-actions part-picker-foot">
          <small className="hint">
            {placing
              ? "Choose a model and press OK, then click on the plan to place it. The pattern applies to every antenna of the model."
              : "The datasheet and the pattern apply to every antenna of the model."}
          </small>
          {placing && <button type="button" onClick={onCancel}>Cancel</button>}
          <button type="submit" className="primary" disabled={!model}>{placing ? "OK" : "Done"}</button>
        </footer>
      </form>
    </div>
  );
}
