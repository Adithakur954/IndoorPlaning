// Radio units mounted in one BTS, with editable RF and physical properties.
import React, { useState } from "react";
import Field from "../ui/Field.jsx";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  IconButton,
  Textarea,
  Tooltip,
} from "../ui/Controls.jsx";
import { AppIcon } from "../ui/AppIcon.jsx";
import OptionPicker from "./OptionPicker.jsx";
import { useRadioUnitOptions } from "../../services/radioUnitOptions.js";
import { cellularOf } from "../../infra/cellular/model.js";
import {
  DUPLEX_MODES,
  POWER_BASES,
  POWER_UNITS,
  addRadioUnit,
  convertPower,
  duplicateEquipmentIds,
  duplicateRadioUnit,
  moveRadioUnit,
  normalizeRadioUnit,
  optionChoices,
  patchRadioUnit,
  radioUnitIssues,
  radioUnitLabel,
  radioUnitPower,
  radioUnitsOf,
  removeRadioUnit,
  setPortCount,
  setRadioUnitEnabled,
  technologyLabel,
} from "../../infra/cellular/radioUnits.js";
import { bandInfo } from "../../infra/cellular/bands.js";

const newId = () =>
  globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `ru-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const fmt = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : "–");
const fieldLabel = "grid gap-1 text-ui-sm font-semibold text-text-secondary";
const groupStyle =
  "grid min-w-0 gap-2 rounded-card border border-border-soft p-2";

function Issues({ issues }) {
  const missing = issues.filter((i) => i.level === "missing");
  const rest = issues.filter((i) => i.level !== "missing");
  if (!issues.length) return null;
  return (
    <ul className="m-0 grid list-disc gap-0.5 px-6 pb-2 text-ui-sm">
      {missing.length > 0 && (
        <li className="text-warning-strong">
          Draft: {missing.map((i) => i.text).join(", ")}.
        </li>
      )}
      {rest.map((i) => (
        <li
          key={`${i.field}-${i.text}`}
          className={
            i.level === "error" ? "text-error-strong" : "text-warning-strong"
          }
        >
          {i.level === "error" ? "Error" : "Check"}: {i.text}.
        </li>
      ))}
    </ul>
  );
}

function PortsField({ unit, part, onChange }) {
  const [text, setText] = useState(null);
  const [error, setError] = useState("");
  return (
    <label className={fieldLabel}>
      RF output ports
      <input
        type="number"
        min={1}
        step={1}
        value={text ?? unit.ports.length}
        className="h-[30px] w-full rounded-control border border-border bg-panel px-2 text-ui-base font-normal text-text focus-visible:outline-2 focus-visible:outline-focus"
        onChange={(e) => {
          setText(e.target.value);
          try {
            onChange(setPortCount(part, unit.id, e.target.value));
            setError("");
          } catch (err) {
            setError(err.message);
          }
        }}
        onBlur={() => {
          setText(null);
          setError("");
        }}
      />
      {error && <small className="text-ui-xs text-error-strong">{error}</small>}
      <small className="text-ui-xs text-muted">
        {unit.ports.map((p) => p.name).join(", ")}
      </small>
    </label>
  );
}

function UnitBody({ unit, part, onChange, saved, sectors, issues }) {
  const set = (fields) => onChange(patchRadioUnit(part, unit.id, fields));
  const bad = (field) =>
    issues.some((i) => i.field === field && i.level === "error");
  const picker = (kind, label, field, extra = {}) => (
    <OptionPicker
      label={label}
      kind={kind}
      value={unit[field]}
      choices={optionChoices(kind, saved, unit[field], extra.context)}
      onChange={(v) => set({ [field]: v })}
      invalid={bad(field)}
      {...extra}
    />
  );
  const power = radioUnitPower(unit);
  const info = bandInfo(unit.technology, unit.band);
  return (
    <div className="grid gap-2 p-2 pt-1">
      <fieldset className={groupStyle}>
        <legend className="px-1 text-ui-sm font-bold text-text">General</legend>
        <Field
          label="Radio unit name"
          value={unit.name}
          onChange={(v) => set({ name: v })}
          placeholder="RU1"
        />
        <Field
          label="Equipment ID"
          value={unit.equipmentId}
          onChange={(v) => set({ equipmentId: v })}
        />
        {picker("manufacturer", "Manufacturer", "manufacturer")}
        {picker("model", "Model", "model")}
        <Field
          label="Description"
          value={unit.description}
          onChange={(v) => set({ description: v })}
        />
      </fieldset>
      <fieldset className={groupStyle}>
        <legend className="px-1 text-ui-sm font-bold text-text">
          RF configuration
        </legend>
        {picker("operator", "Operator", "operator")}
        {picker("technology", "Technology", "technology", {
          labelOf: technologyLabel,
        })}
        {picker("band", "Frequency band", "band", {
          context: { technology: unit.technology },
        })}
        {picker("frequency", "Downlink frequency (MHz)", "freqMHz", {
          numeric: true,
          labelOf: (f) => `${f} MHz`,
          context: { technology: unit.technology, band: unit.band },
        })}
        {picker("frequency", "Uplink frequency (MHz)", "ulFreqMHz", {
          numeric: true,
          labelOf: (f) => `${f} MHz`,
        })}
        {picker("bandwidth", "Channel bandwidth (MHz)", "bandwidthMHz", {
          numeric: true,
          labelOf: (f) => `${f} MHz`,
        })}
        <Field
          label="Duplex mode"
          value={unit.duplex}
          options={["", ...DUPLEX_MODES]}
          optionLabels={{
            "": info
              ? `Not set (band ${unit.band} is ${info.duplex})`
              : "Not set",
          }}
          onChange={(v) => set({ duplex: v })}
        />
        {picker("mimo", "MIMO", "mimo")}
        <Field
          label="Sector"
          value={unit.sectorId}
          options={[
            "",
            ...sectors.map((s) => s.id),
            ...(unit.sectorId && !sectors.some((s) => s.id === unit.sectorId)
              ? [unit.sectorId]
              : []),
          ]}
          optionLabels={{
            "": "Not assigned",
            ...Object.fromEntries(sectors.map((s) => [s.id, s.name || s.id])),
            ...(unit.sectorId && !sectors.some((s) => s.id === unit.sectorId)
              ? { [unit.sectorId]: `${unit.sectorId} (deleted)` }
              : {}),
          }}
          onChange={(v) => set({ sectorId: v })}
        />
        <div
          className={`grid grid-cols-3 items-end gap-2 ${bad("power") ? "rounded-control border border-error p-2" : ""}`}
        >
          <Field
            label={`Output power (${unit.power.unit})`}
            type="number"
            allowEmpty
            value={unit.power.value}
            onChange={(v) => set({ power: { ...unit.power, value: v } })}
          />
          <Field
            label="Unit"
            value={unit.power.unit}
            options={POWER_UNITS}
            onChange={(v) => set({ power: convertPower(unit.power, v) })}
          />
          <Field
            label="Power is"
            value={unit.power.basis}
            options={Object.keys(POWER_BASES)}
            optionLabels={POWER_BASES}
            onChange={(v) => set({ power: { ...unit.power, basis: v } })}
          />
          {Number.isFinite(power.dbm) && (
            <small className="col-span-full text-ui-xs leading-relaxed text-text-secondary">
              = {fmt(power.dbm, 2)} dBm ={" "}
              {fmt(power.watts, power.watts < 1 ? 4 : 2)} W,{" "}
              {POWER_BASES[power.basis].toLowerCase()}. Total, per-carrier and
              per-port power are not converted into each other.
            </small>
          )}
        </div>
      </fieldset>
      <fieldset className={groupStyle}>
        <legend className="px-1 text-ui-sm font-bold text-text">
          Physical
        </legend>
        <PortsField unit={unit} part={part} onChange={onChange} />
        {picker("connector", "Connector type", "connector")}
        <label className={fieldLabel}>
          Installation notes
          <Textarea
            rows={2}
            value={unit.installNotes || ""}
            onChange={(e) => set({ installNotes: e.target.value })}
          />
        </label>
      </fieldset>
    </div>
  );
}

export default function RadioUnitsEditor({ plan, part, onChange }) {
  const saved = useRadioUnitOptions();
  const units = radioUnitsOf(part).map(normalizeRadioUnit);
  const sectors = plan ? cellularOf(plan).sectors : [];
  const duplicateIds = plan ? duplicateEquipmentIds(plan) : new Set();
  const [open, setOpen] = useState(
    () =>
      new Set(
        units
          .filter((u) =>
            radioUnitIssues(u, { sectors, duplicateIds }).some(
              (i) => i.level === "error",
            ),
          )
          .map((u) => u.id),
      ),
  );
  const toggle = (id, on = !open.has(id)) =>
    setOpen((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const add = () => {
    const id = newId();
    onChange(addRadioUnit(part, id));
    toggle(id, true);
  };
  const duplicate = (unitId) => {
    const id = newId();
    onChange(duplicateRadioUnit(part, unitId, id));
    toggle(id, true);
  };
  const remove = (unit) => {
    if (window.confirm(`Delete radio unit ${unit.name || ""}?`))
      onChange(removeRadioUnit(part, unit.id));
  };

  return (
    <section
      className="grid gap-2 border-y border-border-soft py-2"
      aria-label="Radio units"
    >
      <div className="flex items-center justify-between gap-2 text-text">
        <strong className="text-ui-base">Radio units ({units.length})</strong>
        <Button size="sm" onClick={add}>
          + Add radio unit
        </Button>
      </div>
      <p className="m-0 text-ui-sm leading-relaxed text-muted">
        A record of the radio units in this BTS. The link budget and prediction
        do not use it yet: they use the bands in Network &amp; RF and the BTS
        output power.
      </p>
      {!units.length && (
        <EmptyState
          title="No radio units yet"
          description="Add one for each operator band this BTS carries."
        />
      )}
      {units.map((unit, index) => {
        const issues = radioUnitIssues(unit, { sectors, duplicateIds });
        const errors = issues.filter((x) => x.level === "error").length;
        const draft = issues.some((x) => x.level === "missing");
        const warnings = issues.filter((x) => x.level === "warning").length;
        const expanded = open.has(unit.id);
        return (
          <Card
            key={unit.id}
            className={`overflow-hidden ${unit.enabled ? "bg-panel" : "bg-disabled"}`}
          >
            <div className="flex flex-wrap items-center gap-1 p-1.5">
              <Button
                variant="ghost"
                size="sm"
                className="min-w-0 flex-1 justify-start border-transparent px-1 text-text hover:border-transparent"
                aria-expanded={expanded}
                onClick={() => toggle(unit.id)}
                title={radioUnitLabel(unit)}
              >
                <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
                <span className="min-w-0 truncate">
                  {radioUnitLabel(unit) || `RU${index + 1}`}
                </span>
              </Button>
              {!unit.enabled && <Badge>Off</Badge>}
              {errors > 0 && (
                <Badge variant="error">
                  {errors} error{errors === 1 ? "" : "s"}
                </Badge>
              )}
              {!errors && draft && <Badge variant="warning">Draft</Badge>}
              {!errors && !draft && warnings > 0 && (
                <Badge variant="warning">Check</Badge>
              )}
              <span className="flex shrink-0 gap-0.5">
                <Tooltip label="Move up">
                  <IconButton
                    label="Move up"
                    disabled={index === 0}
                    onClick={() => onChange(moveRadioUnit(part, unit.id, -1))}
                  >
                    <AppIcon name="arrowUp" size={14} />
                  </IconButton>
                </Tooltip>
                <Tooltip label="Move down">
                  <IconButton
                    label="Move down"
                    disabled={index === units.length - 1}
                    onClick={() => onChange(moveRadioUnit(part, unit.id, 1))}
                  >
                    <AppIcon name="arrowDown" size={14} />
                  </IconButton>
                </Tooltip>
                <Button
                  size="sm"
                  title="Duplicate"
                  onClick={() => duplicate(unit.id)}
                >
                  Copy
                </Button>
                <Button
                  size="sm"
                  title={
                    unit.enabled ? "Switch off (kept, not in use)" : "Switch on"
                  }
                  onClick={() =>
                    onChange(setRadioUnitEnabled(part, unit.id, !unit.enabled))
                  }
                >
                  {unit.enabled ? "On" : "Off"}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  title="Delete"
                  onClick={() => remove(unit)}
                >
                  Delete
                </Button>
              </span>
            </div>
            {expanded && (
              <>
                <UnitBody
                  unit={unit}
                  part={part}
                  onChange={onChange}
                  saved={saved}
                  sectors={sectors}
                  issues={issues}
                />
                <Issues issues={issues} />
              </>
            )}
          </Card>
        );
      })}
    </section>
  );
}
