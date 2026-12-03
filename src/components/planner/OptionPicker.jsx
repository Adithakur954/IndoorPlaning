// A searchable drop-down for the radio unit form. Lists the built-in choices
// and the ones users added (saved for every project); type to search, add the
// typed value, or rename / delete a value users added. Built-in values cannot
// be edited. Renaming or deleting a saved value never changes a unit that
// already uses it: that unit keeps its own value.
import React, { useEffect, useRef, useState } from "react";
import { addRadioUnitOption, deleteRadioUnitOption, renameRadioUnitOption } from "../../services/radioUnitOptions.js";
import { cleanOptionValue } from "../../infra/cellular/radioUnits.js";

export default function OptionPicker({ label, kind, value, choices, onChange, labelOf = (x) => x, numeric = false, invalid = false }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState(null); // { from, to }
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => {
      if (!box.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  useEffect(() => {
    if (!open) {
      setQuery("");
      setEditing(null);
      setError("");
    }
  }, [open]);

  const shown = filled(value) ? String(value) : "";
  const q = query.trim().toLowerCase();
  const list = choices.filter((c) => !q || c.value.toLowerCase().includes(q) || String(labelOf(c.value)).toLowerCase().includes(q));
  const exact = choices.find((c) => c.value.toLowerCase() === q);
  const pick = (v) => {
    onChange(numeric ? Number(v) : v);
    setOpen(false);
  };
  const run = async (action) => {
    setBusy(true);
    setError("");
    try {
      await action();
      return true;
    } catch (e) {
      setError(e.status === 404 && e.body?.error === "API route not found"
        ? "The running planner API is out of date. Restart the planner, then try again."
        : e.message || "Could not save it.");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = () =>
    run(async () => {
      const clean = cleanOptionValue(kind, query);
      await addRadioUnitOption(kind, clean);
      pick(clean);
    });
  const rename = () =>
    run(async () => {
      const clean = cleanOptionValue(kind, editing.to);
      await renameRadioUnitOption(kind, editing.from, clean);
      setEditing(null);
    });
  const remove = (v) => {
    if (!window.confirm(`Delete "${labelOf(v)}" from the saved ${label.toLowerCase()} list? Radio units that use it keep it.`)) return;
    run(() => deleteRadioUnitOption(kind, v));
  };

  return (
    <div className={`option-picker${invalid ? " invalid" : ""}`} ref={box}>
      <span className="option-picker-label">{label}</span>
      <button type="button" className="option-picker-value" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={shown ? "" : "placeholder"}>{shown ? labelOf(shown) : "Choose…"}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="option-picker-menu" role="dialog" aria-label={`${label} choices`}>
          <input
            autoFocus
            type={numeric ? "number" : "text"}
            step="any"
            placeholder={numeric ? "Search or type MHz" : `Search or add ${label.toLowerCase()}`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setOpen(false);
              if (e.key === "Enter") {
                e.preventDefault();
                if (exact) pick(exact.value);
                else if (q) add();
              }
            }}
          />
          <ul role="listbox">
            {shown && (
              <li>
                <button type="button" className="option-clear" onClick={() => pick("")}>
                  Clear
                </button>
              </li>
            )}
            {list.map((c) => (
              <li key={c.value} className={c.value === shown ? "selected" : ""}>
                {editing?.from === c.value ? (
                  <span className="option-edit">
                    <input
                      autoFocus
                      value={editing.to}
                      type={numeric ? "number" : "text"}
                      step="any"
                      onChange={(e) => setEditing({ ...editing, to: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          rename();
                        }
                        if (e.key === "Escape") setEditing(null);
                      }}
                    />
                    <button type="button" disabled={busy} onClick={rename}>
                      Save
                    </button>
                    <button type="button" onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                  </span>
                ) : (
                  <>
                    <button type="button" role="option" aria-selected={c.value === shown} className="option-choice" onClick={() => pick(c.value)}>
                      {labelOf(c.value)}
                      {c.custom && <small> · added</small>}
                    </button>
                    {c.custom && (
                      <>
                        <button type="button" className="option-tool" title="Rename this saved value" onClick={() => setEditing({ from: c.value, to: c.value })}>
                          Edit
                        </button>
                        <button type="button" className="option-tool danger-text" title="Delete this saved value" onClick={() => remove(c.value)}>
                          Delete
                        </button>
                      </>
                    )}
                  </>
                )}
              </li>
            ))}
            {q && !exact && (
              <li>
                <button type="button" className="option-add" disabled={busy} onClick={add}>
                  + Add “{query.trim()}”{numeric ? " MHz" : ""}
                </button>
              </li>
            )}
            {!list.length && !q && <li className="option-empty">Nothing saved yet. Type to add a value.</li>}
          </ul>
          {error && <small className="warn">{error}</small>}
        </div>
      )}
    </div>
  );
}

const filled = (v) => v !== "" && v != null && String(v).trim() !== "";
