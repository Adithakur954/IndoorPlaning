// The radio units of one BTS: add, edit, duplicate, reorder, switch on/off and
// delete; each unit opens to its general, RF and physical settings. The rules
// and data live in infra/cellular/radioUnits.js; this file only draws them.
// Used by BtsConfigPanel (design plan and floor plan inspectors).
import React, { useState } from "react";
import Field from "../ui/Field.jsx";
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
  globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `ru-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const fmt = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : "–");

function Issues({ issues }) {
  const missing = issues.filter((i) => i.level === "missing");
  const rest = issues.filter((i) => i.level !== "missing");
  if (!issues.length) return null;
  return (
    <ul className="ru-issues">
      {missing.length > 0 && <li className="draft">Draft: {missing.map((i) => i.text).join(", ")}.</li>}
      {rest.map((i) => (
        <li key={`${i.field}-${i.text}`} className={i.level}>
          {i.level === "error" ? "Error" : "Check"}: {i.text}.
        </li>
      ))}
    </ul>
  );
}

function PortsField({ unit, part, onChange }) {
  const [text, setText] = useState(null);
  const [error, setError] = useState("");
  const count = unit.ports.length;
  return (
    <label className="field">
      <span>RF output ports</span>
      <input
        type="number"
        min={1}
        step={1}
        value={text ?? count}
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
      {error && <small className="warn">{error}</small>}
      <small className="hint">{unit.ports.map((p) => p.name).join(", ")}</small>
    </label>
  );
}

function UnitBody({ unit, part, onChange, saved, sectors, issues }) {
  const set = (fields) => onChange(patchRadioUnit(part, unit.id, fields));
  const bad = (field) => issues.some((i) => i.field === field && i.level === "error");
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
    <div className="radio-unit-fields">
      <fieldset>
        <legend>General</legend>
        <Field label="Radio unit name" value={unit.name} onChange={(v) => set({ name: v })} placeholder="RU1" />
        <Field label="Equipment ID" value={unit.equipmentId} onChange={(v) => set({ equipmentId: v })} />
        {picker("manufacturer", "Manufacturer", "manufacturer")}
        {picker("model", "Model", "model")}
        <Field label="Description" value={unit.description} onChange={(v) => set({ description: v })} />
      </fieldset>
      <fieldset>
        <legend>RF configuration</legend>
        {picker("operator", "Operator", "operator")}
        {picker("technology", "Technology", "technology", { labelOf: technologyLabel })}
        {picker("band", "Frequency band", "band", { context: { technology: unit.technology } })}
        {picker("frequency", "Downlink frequency (MHz)", "freqMHz", {
          numeric: true, labelOf: (f) => `${f} MHz`, context: { technology: unit.technology, band: unit.band },
        })}
        {picker("frequency", "Uplink frequency (MHz)", "ulFreqMHz", { numeric: true, labelOf: (f) => `${f} MHz` })}
        {picker("bandwidth", "Channel bandwidth (MHz)", "bandwidthMHz", { numeric: true, labelOf: (f) => `${f} MHz` })}
        <Field
          label="Duplex mode"
          value={unit.duplex}
          options={["", ...DUPLEX_MODES]}
          optionLabels={{ "": info ? `Not set (band ${unit.band} is ${info.duplex})` : "Not set" }}
          onChange={(v) => set({ duplex: v })}
        />
        {picker("mimo", "MIMO", "mimo")}
        <Field
          label="Sector"
          value={unit.sectorId}
          options={["", ...sectors.map((s) => s.id), ...(unit.sectorId && !sectors.some((s) => s.id === unit.sectorId) ? [unit.sectorId] : [])]}
          optionLabels={{ "": "Not assigned", ...Object.fromEntries(sectors.map((s) => [s.id, s.name || s.id])), ...(unit.sectorId && !sectors.some((s) => s.id === unit.sectorId) ? { [unit.sectorId]: `${unit.sectorId} (deleted)` } : {}) }}
          onChange={(v) => set({ sectorId: v })}
        />
        <div className={`ru-power${bad("power") ? " invalid" : ""}`}>
          <Field
            label={`Output power (${unit.power.unit})`}
            type="number"
            allowEmpty
            value={unit.power.value}
            onChange={(v) => set({ power: { ...unit.power, value: v } })}
          />
          <Field label="Unit" value={unit.power.unit} options={POWER_UNITS} onChange={(v) => set({ power: convertPower(unit.power, v) })} />
          <Field label="Power is" value={unit.power.basis} options={Object.keys(POWER_BASES)} optionLabels={POWER_BASES} onChange={(v) => set({ power: { ...unit.power, basis: v } })} />
          {Number.isFinite(power.dbm) && (
            <small className="hint">
              = {fmt(power.dbm, 2)} dBm = {fmt(power.watts, power.watts < 1 ? 4 : 2)} W, {POWER_BASES[power.basis].toLowerCase()}. Total, per-carrier
              and per-port power are not converted into each other.
            </small>
          )}
        </div>
      </fieldset>
      <fieldset>
        <legend>Physical</legend>
        <PortsField unit={unit} part={part} onChange={onChange} />
        {picker("connector", "Connector type", "connector")}
        <label className="field">
          <span>Installation notes</span>
          <textarea rows={2} value={unit.installNotes || ""} onChange={(e) => set({ installNotes: e.target.value })} />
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
  // units with an error start open, so the problem is in view
  const [open, setOpen] = useState(() =>
    new Set(units.filter((u) => radioUnitIssues(u, { sectors, duplicateIds }).some((i) => i.level === "error")).map((u) => u.id)));
  const toggle = (id, on = !open.has(id)) => {
    const next = new Set(open);
    if (on) next.add(id);
    else next.delete(id);
    setOpen(next);
  };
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
    if (window.confirm(`Delete radio unit ${unit.name || ""}?`)) onChange(removeRadioUnit(part, unit.id));
  };
  return (
    <div className="radio-units">
      <div className="radio-units-head">
        <strong>Radio units ({units.length})</strong>
        <button type="button" onClick={add}>
          + Add radio unit
        </button>
      </div>
      <p className="hint">
        A record of the radio units in this BTS. The link budget and prediction do not use it yet: they use the bands in Network &amp; RF
        and the BTS output power.
      </p>
      {!units.length && <p className="hint">No radio units yet. Add one for each operator band this BTS carries.</p>}
      {units.map((u, i) => {
        const issues = radioUnitIssues(u, { sectors, duplicateIds });
        const errors = issues.filter((x) => x.level === "error").length;
        const draft = issues.some((x) => x.level === "missing");
        const warnings = issues.filter((x) => x.level === "warning").length;
        const expanded = open.has(u.id);
        return (
          <div key={u.id} className={`radio-unit${u.enabled ? "" : " is-off"}`}>
            <div className="radio-unit-head">
              <button type="button" className="ru-toggle" aria-expanded={expanded} onClick={() => toggle(u.id)} title={radioUnitLabel(u)}>
                <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
                <span className="ru-label">{radioUnitLabel(u) || `RU${i + 1}`}</span>
              </button>
              {!u.enabled && <em className="ru-chip off">Off</em>}
              {errors > 0 && <em className="ru-chip error">{errors} error{errors === 1 ? "" : "s"}</em>}
              {!errors && draft && <em className="ru-chip draft">Draft</em>}
              {!errors && !draft && warnings > 0 && <em className="ru-chip warning">Check</em>}
              <span className="ru-actions">
                <button type="button" title="Move up" aria-label="Move up" disabled={i === 0} onClick={() => onChange(moveRadioUnit(part, u.id, -1))}>
                  ↑
                </button>
                <button type="button" title="Move down" aria-label="Move down" disabled={i === units.length - 1} onClick={() => onChange(moveRadioUnit(part, u.id, 1))}>
                  ↓
                </button>
                <button type="button" title="Duplicate" onClick={() => duplicate(u.id)}>
                  Copy
                </button>
                <button type="button" title={u.enabled ? "Switch off (kept, not in use)" : "Switch on"} onClick={() => onChange(setRadioUnitEnabled(part, u.id, !u.enabled))}>
                  {u.enabled ? "On" : "Off"}
                </button>
                <button type="button" className="danger-text" title="Delete" onClick={() => remove(u)}>
                  Delete
                </button>
              </span>
            </div>
            {expanded && (
              <>
                <UnitBody unit={u} part={part} onChange={onChange} saved={saved} sectors={sectors} issues={issues} />
                <Issues issues={issues} />
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
