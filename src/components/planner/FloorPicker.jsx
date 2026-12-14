// The one floor choice of the planner: a drop-down with tick boxes, "All
// floors" first. Used wherever a task runs on some floors (the cellular
// prediction, Fix EIRP, the prediction area), so they all look and work alike.
//   value: null = all floors, or the ids of the floors ticked (may be empty:
//          the caller says what to do then)
//   onChange(next): null when every floor is ticked or "All floors" is chosen
//   startWith: the floor ticked when "All floors" is unticked
import React from "react";

export default function FloorPicker({ label = "Floors", floors = [], value, onChange, startWith, hint }) {
  const ids = floors.map((f) => f.id);
  const ticked = Array.isArray(value) ? ids.filter((id) => value.includes(id)) : null;
  const summary = !ticked
    ? "All floors"
    : ticked.length === 0
      ? "None"
      : ticked.length === 1
        ? floors.find((f) => f.id === ticked[0])?.name || "1 floor"
        : `${ticked.length} floors`;
  const toggle = (id) => {
    const now = ticked || ids;
    const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
    onChange(next.length === ids.length ? null : ids.filter((x) => next.includes(x)));
  };
  return (
    <details className="prediction-floors floor-dropdown" data-floor-picker>
      <summary>
        <span>{label}</span>
        <strong>{summary}</strong>
      </summary>
      <label className="check">
        <input type="checkbox" checked={!ticked} aria-label={`${label}: all floors`}
          onChange={(e) => onChange(e.target.checked ? null : [startWith && ids.includes(startWith) ? startWith : ids[0]].filter(Boolean))} />
        All floors
      </label>
      {floors.map((f) => (
        <label className="check" key={f.id}>
          <input type="checkbox" checked={!ticked || ticked.includes(f.id)} aria-label={`${label}: ${f.name}`} onChange={() => toggle(f.id)} />
          {f.name}
        </label>
      ))}
      {hint && <small className="hint">{hint}</small>}
    </details>
  );
}
