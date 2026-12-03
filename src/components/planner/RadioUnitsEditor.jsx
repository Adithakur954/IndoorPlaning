// The radio units of a BTS: name, operator, technology, band and frequency.
// Operator, technology, band and frequency are drop-downs; "+ Add…" at the end
// of each saves a new choice in the project database for every project.
// Used in the design plan's inspector and in the floor plan's part inspector.
import React, { useState } from "react";
import { addRadioUnitOption, useRadioUnitOptions } from "../../services/radioUnitOptions.js";
import {
  bandChoices,
  frequencyChoices,
  newRadioUnit,
  operatorChoices,
  patchRadioUnit,
  radioUnitLabel,
  radioUnitProblems,
  radioUnitsOf,
  technologyChoices,
  technologyLabel,
} from "../../infra/cellular/radioUnits.js";

const ADD = "__add__";
const newId = () =>
  globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `ru-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

// A drop-down whose last entry adds a new choice (saved, then chosen).
function SelectWithAdd({ label, kind, value, choices, labelOf = (x) => x, onChange, placeholder = "Choose…", numeric = false }) {
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const v = text.trim();
    if (!v) return setError("Enter a value.");
    if (numeric && !(Number(v) > 0)) return setError("Enter the frequency in MHz.");
    setBusy(true);
    setError("");
    try {
      await addRadioUnitOption(kind, v);
      onChange(numeric ? Number(v) : v);
      setAdding(false);
      setText("");
    } catch (e) {
      setError(e.message || "Could not save it.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <label>
      {label}
      {adding ? (
        <span className="ru-add">
          <input
            autoFocus
            type={numeric ? "number" : "text"}
            step="any"
            value={text}
            placeholder={numeric ? "MHz" : `New ${label.toLowerCase()}`}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                save();
              }
              if (e.key === "Escape") setAdding(false);
            }}
          />
          <button type="button" disabled={busy} onClick={save}>
            Save
          </button>
          <button type="button" onClick={() => { setAdding(false); setError(""); }}>
            ✕
          </button>
        </span>
      ) : (
        <select
          value={value ?? ""}
          onChange={(e) => {
            if (e.target.value === ADD) setAdding(true);
            else onChange(numeric && e.target.value !== "" ? Number(e.target.value) : e.target.value);
          }}
        >
          <option value="">{placeholder}</option>
          {choices.map((c) => (
            <option key={c} value={c}>
              {labelOf(c)}
            </option>
          ))}
          <option value={ADD}>+ Add {label.toLowerCase()}…</option>
        </select>
      )}
      {error && <small className="warn">{error}</small>}
    </label>
  );
}

export default function RadioUnitsEditor({ part, onChange }) {
  const saved = useRadioUnitOptions();
  const units = radioUnitsOf(part);
  const setUnit = (id, fields) => onChange(patchRadioUnit(part, id, fields));
  const add = () => onChange({ ...part, radioUnits: [...units, newRadioUnit(part, newId())] });
  const remove = (id) => onChange({ ...part, radioUnits: units.filter((u) => u.id !== id) });
  return (
    <div className="radio-units">
      <div className="radio-units-head">
        <strong>Radio units ({units.length})</strong>
        <button type="button" onClick={add}>
          + Add radio unit
        </button>
      </div>
      {!units.length && <p className="hint">No radio units yet. Add one for each operator band this BTS carries.</p>}
      {units.map((u, i) => {
        const problems = radioUnitProblems(u);
        return (
          <details key={u.id} className="radio-unit" open={i === units.length - 1 && problems.length > 0}>
            <summary>
              <span>{radioUnitLabel(u) || `RU${i + 1}`}</span>
              {problems.length > 0 && <em title={problems.join("; ")}>incomplete</em>}
            </summary>
            <div className="radio-unit-fields">
              <label>
                Name
                <input value={u.name || ""} onChange={(e) => setUnit(u.id, { name: e.target.value })} placeholder="RU1" />
              </label>
              <SelectWithAdd
                label="Operator"
                kind="operator"
                value={u.operator}
                choices={operatorChoices(saved, u.operator)}
                onChange={(v) => setUnit(u.id, { operator: v })}
              />
              <SelectWithAdd
                label="Technology"
                kind="technology"
                value={u.technology}
                choices={technologyChoices(saved, u.technology)}
                labelOf={technologyLabel}
                onChange={(v) => setUnit(u.id, { technology: v, band: "" })}
              />
              <SelectWithAdd
                label="Band"
                kind="band"
                value={u.band}
                choices={bandChoices(u.technology, saved, u.band)}
                onChange={(v) => setUnit(u.id, { band: v })}
              />
              <SelectWithAdd
                label="Frequency"
                kind="frequency"
                numeric
                value={u.freqMHz}
                choices={frequencyChoices(saved, u.freqMHz)}
                labelOf={(f) => `${f} MHz`}
                onChange={(v) => setUnit(u.id, { freqMHz: v })}
              />
              {problems.map((p) => (
                <p key={p} className="hint warn">
                  {p}
                </p>
              ))}
              <button type="button" className="danger-text" onClick={() => remove(u.id)}>
                Remove radio unit
              </button>
            </div>
          </details>
        );
      })}
    </div>
  );
}
