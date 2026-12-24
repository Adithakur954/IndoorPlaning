import React, { useEffect, useId, useRef, useState } from "react";
import { Input, Select } from "./Controls.jsx";
import InfoPopover from "./InfoPopover.jsx";
import {
  areaUnitFor,
  metresToUnit,
  densityPerSquareMetreToUnit,
  densityPerUnitToSquareMetre,
  squareMetresToUnit,
  unitToMetres,
  unitToSquareMetres,
  useMeasurementUnit,
} from "../../utils/measurementUnits.jsx";

export default Field;

// Number box that keeps what is being typed ("-", "0.", "-7") and passes on
// only complete numbers, so negative values can be typed from scratch.
function DraftInput({ id, value, onChange, type = "number", step, min, max, disabled, placeholder, allowEmpty, commit }) {
  const [text, setText] = useState(String(value ?? ""));
  const cancelled = useRef(false);
  const numeric = type === "number";
  useEffect(() => {
    // follow outside changes, but never overwrite a half-typed number
    const next = String(value ?? "");
    if (next === "" || text === "" || (numeric ? Number(text) !== Number(next) : text !== next))
      setText(next);
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Input
      id={id}
      type={type}
      step={step}
      min={min}
      max={max}
      disabled={disabled}
      placeholder={placeholder}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        if (commit) return;
        const n = Number(e.target.value);
        if (e.target.value === "") {
          if (allowEmpty && !e.target.validity.badInput) onChange("");
        } else if (Number.isFinite(n)) onChange(n);
      }}
      onKeyDown={commit ? (event) => {
        if (event.key !== "Enter" && event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        cancelled.current = event.key === "Escape";
        event.currentTarget.blur();
      } : undefined}
      onBlur={(event) => {
        const input = event.currentTarget;
        const draft = input.value;
        if (commit && !cancelled.current && draft !== String(value ?? "") && input.validity.valid) {
          if (!numeric) onChange(draft);
          else if (draft === "" && allowEmpty) onChange("");
          else if (draft && Number.isFinite(input.valueAsNumber)) onChange(input.valueAsNumber);
        }
        cancelled.current = false;
        setText(String(value ?? ""));
      }}
    />
  );
}

function Field({
  label,
  value,
  onChange,
  type = "text",
  step = "any",
  min,
  max,
  disabled,
  options,
  optionLabels, // optional { value: text shown } for the options
  measurement = null,
  allowEmpty = false,
  placeholder,
  description,
  commit = false,
  className = "",
}) {
  const controlId = useId();
  const unit = useMeasurementUnit();
  const isLength =
    type === "number" && (measurement === "length" || /\(m\)$/.test(label));
  const isArea =
    type === "number" && (measurement === "area" || /\(m²\)$/.test(label));
  const isDensity = type === "number" && measurement === "density";
  const displayValue = (value) =>
    value === "" || value == null
      ? value
      : isLength
        ? metresToUnit(value, unit)
        : isArea
          ? squareMetresToUnit(value, unit)
          : isDensity
            ? densityPerSquareMetreToUnit(value, unit)
            : value;
  const displayMin =
    min == null
      ? min
      : isLength
        ? metresToUnit(min, unit)
        : isArea
          ? squareMetresToUnit(min, unit)
          : isDensity
            ? densityPerSquareMetreToUnit(min, unit)
            : min;
  const displayStep =
    step === "any"
      ? step
      : isLength
        ? metresToUnit(step, unit)
        : isArea
          ? squareMetresToUnit(step, unit)
          : isDensity
            ? densityPerSquareMetreToUnit(step, unit)
            : step;
  const displayLabel = isLength
    ? /\(m\)$/.test(label)
      ? label.replace(/\(m\)$/, `(${unit})`)
      : `${label} (${unit})`
    : isArea
      ? /\(m²\)$/.test(label)
        ? label.replace(/\(m²\)$/, `(${areaUnitFor(unit)}²)`)
        : `${label} (${areaUnitFor(unit)}²)`
      : isDensity
        ? label.replace(/m²/g, `${areaUnitFor(unit)}²`)
        : label;
  const handleChange = (value) =>
    onChange(
      allowEmpty && value === ""
        ? ""
        : isLength
          ? unitToMetres(value, unit)
          : isArea
            ? unitToSquareMetres(value, unit)
            : isDensity
              ? densityPerUnitToSquareMetre(value, unit)
              : value,
    );
  return (
    <div
      className={`field grid gap-1 text-ui-sm font-semibold text-text-secondary ${className}`}
    >
      <div className="flex items-center gap-1"><label htmlFor={controlId}>{displayLabel}</label>{description && <InfoPopover title={displayLabel} description={description} maxWidth={240} />}</div>
      {options ? (
        <Select id={controlId} disabled={disabled} value={value ?? ""} onChange={(e) => onChange(e.target.value)}>
          {options.map((o) => (
            <option key={o} value={o}>
              {optionLabels?.[o] ?? o}
            </option>
          ))}
        </Select>
      ) : type === "number" || commit ? (
        <DraftInput
          id={controlId}
          type={type}
          commit={commit}
          value={displayValue(value)}
          onChange={handleChange}
          step={displayStep}
          min={displayMin}
          max={max == null ? undefined : displayValue(max)}
          disabled={disabled}
          placeholder={placeholder}
          allowEmpty={allowEmpty}
        />
      ) : (
        <Input
          id={controlId}
          type={type}
          step={step}
          min={min}
          max={max}
          disabled={disabled}
          placeholder={placeholder}
          value={value ?? ""}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
}
