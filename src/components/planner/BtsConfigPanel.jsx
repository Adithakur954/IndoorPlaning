// The configuration of one BTS: its equipment details and its radio units.
// Shows a compact BTS summary in either inspector and opens the shared
// equipment and radio-unit editor in a modal dialog.
import React, { useEffect, useRef, useState } from "react";
import Field from "../ui/Field.jsx";
import OptionPicker from "./OptionPicker.jsx";
import RadioUnitsEditor from "./RadioUnitsEditor.jsx";
import { useRadioUnitOptions } from "../../services/radioUnitOptions.js";
import { BTS_STATUSES, btsIssues, btsOf, duplicateEquipmentIds, optionChoices, patchBts, radioUnitsOf } from "../../infra/cellular/radioUnits.js";

export default function BtsConfigPanel({ plan, part, onChange, settingsContent = null }) {
  const [open, setOpen] = useState(false);
  const dialog = useRef(null);
  const saved = useRadioUnitOptions();
  const bts = btsOf(part);
  const units = radioUnitsOf(part);
  const set = (fields) => onChange(patchBts(part, fields));
  const setSize = (field, v) => set({ dimensions: { ...bts.dimensions, [field]: v } });
  const issues = btsIssues(part, { duplicateIds: duplicateEquipmentIds(plan) });
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
  }, [open]);
  return (
    <div className="bts-config">
      <div className="bts-summary">
        <div className="bts-summary-copy">
          <strong>{part.name || "BTS"}</strong>
          <span>{[bts.model || bts.manufacturer, bts.location, `${units.length} radio unit${units.length === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}</span>
          {bts.status && <span className="bts-status">{bts.status}</span>}
        </div>
        <button type="button" className="bts-settings-button" onClick={() => setOpen(true)}>
          Settings
        </button>
      </div>
      <dialog ref={dialog} className="bts-settings-dialog" aria-labelledby={`bts-settings-${part.id}`}
        onClose={() => setOpen(false)} onCancel={() => setOpen(false)}>
        <header className="bts-settings-head">
          <div>
            <h2 id={`bts-settings-${part.id}`}>{part.name || "BTS"} settings</h2>
            <p>Equipment details and radio units for this BTS.</p>
          </div>
          <button type="button" className="bts-settings-close" aria-label="Close settings" onClick={() => dialog.current?.close()}>
            ×
          </button>
        </header>
        <div className="bts-settings-body">
          {settingsContent}
          <details className="bts-details" open>
            <summary>
              <strong>Equipment details</strong>
              {issues.length > 0 && <em className="ru-chip error">{issues.length} error{issues.length === 1 ? "" : "s"}</em>}
            </summary>
            <div className="radio-unit-fields">
              <Field label="Equipment ID" value={bts.equipmentId} onChange={(v) => set({ equipmentId: v })} />
              <OptionPicker label="Manufacturer" kind="manufacturer" value={bts.manufacturer}
                choices={optionChoices("manufacturer", saved, bts.manufacturer)} onChange={(v) => set({ manufacturer: v })} />
              <OptionPicker label="Model" kind="model" value={bts.model}
                choices={optionChoices("model", saved, bts.model)} onChange={(v) => set({ model: v })} />
              <Field label="Description" value={bts.description} onChange={(v) => set({ description: v })} />
              <Field label="Installation location" value={bts.location} onChange={(v) => set({ location: v })} placeholder="e.g. Terrace equipment room" />
              <div className="bts-dimensions">
                <Field label="Width (mm)" type="number" allowEmpty value={bts.dimensions.widthMm} onChange={(v) => setSize("widthMm", v)} />
                <Field label="Height (mm)" type="number" allowEmpty value={bts.dimensions.heightMm} onChange={(v) => setSize("heightMm", v)} />
                <Field label="Depth (mm)" type="number" allowEmpty value={bts.dimensions.depthMm} onChange={(v) => setSize("depthMm", v)} />
              </div>
              <Field label="Operational status" value={bts.status} options={["", ...BTS_STATUSES, ...(bts.status && !BTS_STATUSES.includes(bts.status) ? [bts.status] : [])]}
                optionLabels={{ "": "Not set" }} onChange={(v) => set({ status: v })} />
              <label className="field">
                <span>Notes</span>
                <textarea rows={2} value={bts.notes || ""} onChange={(e) => set({ notes: e.target.value })} />
              </label>
              {issues.map((i) => (
                <p key={i.field} className="hint warn">
                  {i.text}
                </p>
              ))}
            </div>
          </details>
          <RadioUnitsEditor plan={plan} part={part} onChange={onChange} />
        </div>
        <footer className="bts-settings-foot">
          <button type="button" onClick={() => dialog.current?.close()}>Done</button>
        </footer>
      </dialog>
    </div>
  );
}
