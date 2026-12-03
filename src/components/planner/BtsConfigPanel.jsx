// The configuration of one BTS: its equipment details and its radio units.
// Shown when a BTS is selected on the design plan or on a floor plan; both
// inspectors use this one component so the two never differ. The BTS name and
// installation floor stay in the inspector's own fields.
import React from "react";
import Field from "../ui/Field.jsx";
import OptionPicker from "./OptionPicker.jsx";
import RadioUnitsEditor from "./RadioUnitsEditor.jsx";
import { useRadioUnitOptions } from "../../services/radioUnitOptions.js";
import { BTS_STATUSES, btsIssues, btsOf, duplicateEquipmentIds, optionChoices, patchBts } from "../../infra/cellular/radioUnits.js";

export default function BtsConfigPanel({ plan, part, onChange }) {
  const saved = useRadioUnitOptions();
  const bts = btsOf(part);
  const set = (fields) => onChange(patchBts(part, fields));
  const setSize = (field, v) => set({ dimensions: { ...bts.dimensions, [field]: v } });
  const issues = btsIssues(part, { duplicateIds: duplicateEquipmentIds(plan) });
  return (
    <div className="bts-config">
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
  );
}
