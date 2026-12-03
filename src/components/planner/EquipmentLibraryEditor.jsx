import React, { useState } from "react";
import { CircleHelp, Plus, Trash2 } from "lucide-react";
import { api } from "../../services/api.js";

const categories = ["cables", "couplers", "splitters", "inline", "risers"];
const numericFields = {
  cables: [["fromMHz", "Low frequency (MHz)"], ["toMHz", "High frequency (MHz)"], ["fixedLengthM", "Fixed jumper length (m)"], ["maxPowerW", "Power rating (W)"], ["widthMm", "Width (mm)"], ["heightMm", "Height (mm)"], ["depthMm", "Depth (mm)"], ["diameterMm", "Diameter (mm)"]],
  couplers: [["fromMHz", "Low frequency (MHz)"], ["toMHz", "High frequency (MHz)"], ["couplingDb", "Coupling value (dB)"], ["tapLossDb", "Tap insertion loss (dB)"], ["throughLossDb", "Through insertion loss (dB)"], ["maxPowerW", "Power rating (W)"], ["widthMm", "Width (mm)"], ["heightMm", "Height (mm)"], ["depthMm", "Depth (mm)"]],
  splitters: [["fromMHz", "Low frequency (MHz)"], ["toMHz", "High frequency (MHz)"], ["ways", "Output ways"], ["datasheetInsertionLossDb", "Total insertion loss per output (dB)"], ["maxPowerW", "Power rating (W)"], ["widthMm", "Width (mm)"], ["heightMm", "Height (mm)"], ["depthMm", "Depth (mm)"]],
  inline: [["lossDb", "Insertion loss (dB)"], ["maxPowerW", "Power rating (W)"], ["widthMm", "Width (mm)"], ["heightMm", "Height (mm)"], ["depthMm", "Depth (mm)"]],
  risers: [["lossDb", "Insertion loss (dB)"], ["maxPowerW", "Power rating (W)"], ["widthMm", "Width (mm)"], ["heightMm", "Height (mm)"], ["depthMm", "Depth (mm)"]],
};
const freshDraft = (category) => ({ category, id: "", revision: 0, spec: { name: "", model: "", vendor: "", connectorFamily: "N", lossDbPer100m: [{ freqMHz: "", lossDb: "" }] } });

function HelpPopover({ label, text }) {
  const [open, setOpen] = useState(false);
  return <span className="catalogue-help"><button type="button" aria-label={label} aria-expanded={open} onClick={() => setOpen((value) => !value)}><CircleHelp size={14} aria-hidden="true" /></button>{open && <span role="tooltip">{text}</span>}</span>;
}

export default function EquipmentLibraryEditor({ items, onSaved, onApply, onError }) {
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const changeSpec = (key, value) => setDraft((old) => ({ ...old, spec: { ...old.spec, [key]: value } }));
  const field = (key, label, numeric = false) => <label key={key}>{label}<input type={numeric ? "number" : "text"} step="any" value={draft.spec[key] ?? ""} onChange={(event) => changeSpec(key, event.target.value === "" ? "" : numeric ? Number(event.target.value) : event.target.value)} /></label>;
  const edit = (category) => setDraft(freshDraft(category));
  const editExisting = (item) => setDraft({ category: item.category, id: item.id, revision: item.revision, spec: structuredClone(item.spec) });
  const save = async () => {
    const id = draft.id || `custom-${draft.category.slice(0, 3)}-${globalThis.crypto?.randomUUID?.() || Date.now().toString(36)}`;
    const spec = { ...draft.spec, id, vendor: draft.spec.vendor || undefined, model: draft.spec.model || undefined };
    if (draft.category === "splitters") {
      const ways = Number(spec.ways), insertion = Number(spec.datasheetInsertionLossDb);
      spec.excessLossDb = insertion - 10 * Math.log10(ways);
      if (spec.excessLossDb < 0) { setNote("Total insertion loss cannot be below the theoretical power division loss."); return; }
    }
    if (draft.category === "cables") spec.lossDbPer100m = draft.spec.lossDbPer100m.filter((row) => row.freqMHz !== "" || row.lossDb !== "").map((row) => ({ freqMHz: Number(row.freqMHz), lossDb: Number(row.lossDb) }));
    setBusy(true); setNote("");
    try {
      const result = await api(`/equipment/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ category: draft.category, expectedRevision: draft.revision, spec }) });
      onSaved(result); setDraft(null); setNote(`${result.spec.name} saved as revision ${result.revision}.`);
    } catch (error) { setNote(error.message); onError?.(error.message); }
    finally { setBusy(false); }
  };
  return <div className="equipment-library-editor">
    <div className="button-row"><strong>Custom passive equipment</strong>{categories.map((category) => <button key={category} type="button" onClick={() => edit(category)}>New {category.slice(0, -1)}</button>)}<HelpPopover label="About passive equipment values" text="Use manufacturer datasheet values. Saving a new global revision does not change existing project copies." /></div>
    {items.filter((item) => categories.includes(item.category)).map((item) => <div className="button-row" key={item.id}><span>{item.spec.name} · {item.category} · Rev {item.revision}</span><button type="button" onClick={() => onApply?.(item)}>Use in This Project</button><button type="button" onClick={() => editExisting(item)}>Edit revision</button></div>)}
    {draft && <section className="equipment-library-draft" aria-label={`Edit ${draft.category} catalogue item`}>
      <h4>{draft.id ? `Edit ${draft.spec.name}` : `New ${draft.category} item`}</h4>
      <div className="pp-edit-fields">{field("name", "Name")}{field("vendor", "Manufacturer")}{field("model", "Model")}{field("connectorFamily", "Connector family")}{numericFields[draft.category].map(([key, label]) => field(key, label, true))}</div>
      {draft.category === "cables" && <div className="antenna-band-editor"><div className="button-row"><strong>Frequency-specific cable loss</strong><button type="button" onClick={() => changeSpec("lossDbPer100m", [...draft.spec.lossDbPer100m, { freqMHz: "", lossDb: "" }])}><Plus size={14} /> Add Row</button><HelpPopover label="Help for cable loss values" text="Enter manufacturer datasheet loss in dB per 100 m for each supported frequency." /></div><table className="mini-table"><thead><tr><th>Frequency (MHz)</th><th>Loss (dB / 100 m)</th><th /></tr></thead><tbody>{draft.spec.lossDbPer100m.map((row, index) => <tr key={index}>{["freqMHz", "lossDb"].map((key) => <td key={key}><input aria-label={`${key}, loss row ${index + 1}`} type="number" step="any" value={row[key]} onChange={(event) => changeSpec("lossDbPer100m", draft.spec.lossDbPer100m.map((item, i) => i === index ? { ...item, [key]: event.target.value } : item))} /></td>)}<td><button type="button" aria-label={`Delete loss row ${index + 1}`} onClick={() => changeSpec("lossDbPer100m", draft.spec.lossDbPer100m.filter((_, i) => i !== index))}><Trash2 size={14} /></button></td></tr>)}</tbody></table></div>}
      {draft.category === "splitters" && <p className="hint">Excess loss (read-only): {Number.isFinite(Number(draft.spec.datasheetInsertionLossDb)) && Number(draft.spec.ways) > 1 ? (Number(draft.spec.datasheetInsertionLossDb) - 10 * Math.log10(Number(draft.spec.ways))).toFixed(2) : "—"} dB. Total insertion loss = theoretical division loss + excess loss.</p>}
      <div className="button-row"><button type="button" disabled={busy} onClick={save}>{draft.id ? "Save New Revision" : "Save to My Equipment Library"}</button><button type="button" onClick={() => setDraft(null)}>Cancel</button></div>
    </section>}
    {note && <p className="hint" role="status">{note}</p>}
  </div>;
}
