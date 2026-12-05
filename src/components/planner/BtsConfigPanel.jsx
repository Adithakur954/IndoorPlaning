// Compact BTS summary with a shared dialog for equipment and radio-unit settings.
import React, { useState } from "react";
import Field from "../ui/Field.jsx";
import { Badge, Button, Card, Dialog, Textarea } from "../ui/Controls.jsx";
import OptionPicker from "./OptionPicker.jsx";
import RadioUnitsEditor from "./RadioUnitsEditor.jsx";
import { linkRadioUnitCarriers } from "../../infra/cellular/radioUnitCarrierLink.js";
import { componentPorts } from "../../infra/cellular/physicalPorts.js";
import { useRadioUnitOptions } from "../../services/radioUnitOptions.js";
import {
  BTS_STATUSES,
  btsIssues,
  btsOf,
  duplicateEquipmentIds,
  optionChoices,
  patchBts,
  radioUnitsOf,
} from "../../infra/cellular/radioUnits.js";

export default function BtsConfigPanel({
  plan,
  part,
  onChange: replacePart,
  mutate,
  settingsContent = null,
}) {
  // every change of the BTS or a radio unit also links each radio unit that states its
  // operator, technology and band to its Network & RF carrier (made if missing): one step, one undo
  const onChange = (next) =>
    mutate
      ? mutate((p) => linkRadioUnitCarriers({ ...p, sources: p.sources.map((s) => (s.id === next.id ? next : s)) }))
      : replacePart(next);
  const [open, setOpen] = useState(false);
  const saved = useRadioUnitOptions();
  const bts = btsOf(part);
  const units = radioUnitsOf(part);
  const set = (fields) => onChange(patchBts(part, fields));
  const setSize = (field, v) =>
    set({ dimensions: { ...bts.dimensions, [field]: v } });
  const issues = btsIssues(part, { duplicateIds: duplicateEquipmentIds(plan) });

  return (
    <div className="grid gap-2">
      <Card className="flex items-center justify-between gap-2 bg-app p-2">
        <div className="grid min-w-0 gap-0.5 text-ui-sm text-text">
          <strong className="truncate">{part.name || "BTS"}</strong>
          <span className="truncate text-muted">
            {[
              bts.model || bts.manufacturer,
              bts.location,
              `${units.length} radio unit${units.length === 1 ? "" : "s"}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          {bts.status && (
            <Badge variant="success" className="w-fit">
              {bts.status}
            </Badge>
          )}
        </div>
        <Button size="sm" onClick={() => setOpen(true)}>
          Settings
        </Button>
      </Card>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={`${part.name || "BTS"} settings`}
        description="Equipment details and radio units for this BTS."
        footer={
          <Button variant="primary" onClick={() => setOpen(false)}>
            Done
          </Button>
        }
      >
        <div className="grid gap-4">
          {/* the BTS-wide power per carrier only drives outputs that are not a radio unit's
              (older designs); with radio units the power is set on each radio unit below */}
          {(!units.length || componentPorts(plan, part).some((p) => !p.radioUnitId && p.direction !== "in" && p.cableIds.length)) && settingsContent}
          <details
            className="rounded-card border border-border-soft bg-panel"
            open
          >
            <summary className="flex cursor-pointer items-center gap-2 px-2 py-2 text-ui-base font-semibold text-text">
              Equipment details
              {issues.length > 0 && (
                <Badge variant="error">
                  {issues.length} error{issues.length === 1 ? "" : "s"}
                </Badge>
              )}
            </summary>
            <div className="grid gap-2 p-2 pt-1">
              <Field
                label="Equipment ID"
                value={bts.equipmentId}
                onChange={(v) => set({ equipmentId: v })}
              />
              <OptionPicker
                label="Manufacturer"
                kind="manufacturer"
                value={bts.manufacturer}
                choices={optionChoices("manufacturer", saved, bts.manufacturer)}
                onChange={(v) => set({ manufacturer: v })}
              />
              <OptionPicker
                label="Model"
                kind="model"
                value={bts.model}
                choices={optionChoices("model", saved, bts.model)}
                onChange={(v) => set({ model: v })}
              />
              <Field
                label="Description"
                value={bts.description}
                onChange={(v) => set({ description: v })}
              />
              <Field
                label="Installation location"
                value={bts.location}
                onChange={(v) => set({ location: v })}
                placeholder="e.g. Terrace equipment room"
              />
              <div className="grid grid-cols-3 items-end gap-2">
                <Field
                  label="Width (mm)"
                  type="number"
                  allowEmpty
                  value={bts.dimensions.widthMm}
                  onChange={(v) => setSize("widthMm", v)}
                />
                <Field
                  label="Height (mm)"
                  type="number"
                  allowEmpty
                  value={bts.dimensions.heightMm}
                  onChange={(v) => setSize("heightMm", v)}
                />
                <Field
                  label="Depth (mm)"
                  type="number"
                  allowEmpty
                  value={bts.dimensions.depthMm}
                  onChange={(v) => setSize("depthMm", v)}
                />
              </div>
              <Field
                label="Operational status"
                value={bts.status}
                options={[
                  "",
                  ...BTS_STATUSES,
                  ...(bts.status && !BTS_STATUSES.includes(bts.status)
                    ? [bts.status]
                    : []),
                ]}
                optionLabels={{ "": "Not set" }}
                onChange={(v) => set({ status: v })}
              />
              <label className="grid gap-1 text-ui-sm font-semibold text-text-secondary">
                Notes
                <Textarea
                  rows={2}
                  value={bts.notes || ""}
                  onChange={(e) => set({ notes: e.target.value })}
                />
              </label>
              {issues.map((i) => (
                <p
                  key={i.field}
                  className="m-0 rounded-control border border-warning/30 bg-warning-soft p-2 text-ui-sm text-warning-strong"
                >
                  {i.text}
                </p>
              ))}
            </div>
          </details>
          <RadioUnitsEditor plan={plan} part={part} onChange={onChange} mutate={mutate} />
        </div>
      </Dialog>
    </div>
  );
}
