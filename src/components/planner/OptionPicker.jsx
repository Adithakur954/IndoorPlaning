// Searchable editor for built-in and project-wide saved radio-unit values.
import { askConfirm } from "../ui/confirmDialog.jsx";
import React, { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Badge, Button, Input } from "../ui/Controls.jsx";
import {
  addRadioUnitOption,
  deleteRadioUnitOption,
  renameRadioUnitOption,
} from "../../services/radioUnitOptions.js";
import { cleanOptionValue } from "../../infra/cellular/radioUnits.js";

export default function OptionPicker({
  label,
  kind,
  value,
  choices,
  onChange,
  labelOf = (x) => x,
  numeric = false,
  invalid = false,
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [position, setPosition] = useState({
    top: 0,
    left: 8,
    width: 280,
    maxHeight: 300,
  });
  const menuId = useId();
  const box = useRef(null);
  const trigger = useRef(null);
  const menu = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const updatePosition = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const maxHeight = Math.min(340, window.innerHeight - 16);
      const width = Math.min(Math.max(rect.width, 280), window.innerWidth - 16);
      const left = Math.max(
        8,
        Math.min(rect.left, window.innerWidth - width - 8),
      );
      const estimatedHeight = Math.min(
        menu.current?.scrollHeight || 280,
        maxHeight,
      );
      const spaceBelow = window.innerHeight - rect.bottom - 8;
      const top =
        spaceBelow >= Math.min(estimatedHeight, 220) || spaceBelow >= rect.top
          ? Math.min(rect.bottom + 4, window.innerHeight - maxHeight - 8)
          : Math.max(8, rect.top - estimatedHeight - 4);
      setPosition({ top, left, width, maxHeight });
    };
    const closeOutside = (event) => {
      if (
        !box.current?.contains(event.target) &&
        !menu.current?.contains(event.target)
      )
        setOpen(false);
    };
    const frame = requestAnimationFrame(() => {
      updatePosition();
      if (menu.current?.matches(":popover-open")) return;
      try {
        menu.current?.showPopover();
      } catch {
        /* already shown */
      }
    });
    document.addEventListener("pointerdown", closeOutside, true);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", closeOutside, true);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      if (menu.current?.matches(":popover-open")) menu.current.hidePopover();
    };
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
  const list = choices.filter(
    (choice) =>
      !q ||
      choice.value.toLowerCase().includes(q) ||
      String(labelOf(choice.value)).toLowerCase().includes(q),
  );
  const exact = choices.find((choice) => choice.value.toLowerCase() === q);
  const pick = (selected) => {
    onChange(numeric ? Number(selected) : selected);
    setOpen(false);
  };
  const run = async (action) => {
    setBusy(true);
    setError("");
    try {
      await action();
      return true;
    } catch (e) {
      setError(
        e.status === 404 && e.body?.error === "API route not found"
          ? "The running planner API is out of date. Restart the planner, then try again."
          : e.message || "Could not save it.",
      );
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
  const remove = async (option) => {
    if (
      await askConfirm(
        `Delete "${labelOf(option)}" from the saved ${label.toLowerCase()} list? Radio units that use it keep it.`,
      )
    )
      run(() => deleteRadioUnitOption(kind, option));
  };

  return (
    <div
      className="relative grid w-full min-w-0 gap-1 text-ui-sm text-text-secondary"
      ref={box}
    >
      <span className="font-semibold">{label}</span>
      <Button
        ref={trigger}
        variant="secondary"
        size="sm"
        aria-label={`${label}: ${shown || "choose value"}`}
        aria-haspopup="dialog"
        aria-controls={menuId}
        aria-expanded={open}
        aria-invalid={invalid || undefined}
        className={`h-auto min-h-9 w-full min-w-0 justify-between gap-2 px-2 py-1.5 text-left font-normal leading-tight text-text ${invalid ? "border-error" : ""}`}
        onClick={() => setOpen((current) => !current)}
      >
        <span className={`min-w-0 whitespace-normal break-words text-left ${shown ? "" : "text-muted"}`}>
          {shown ? labelOf(shown) : "Choose…"}
        </span>
        <span className="shrink-0" aria-hidden="true">▾</span>
      </Button>
      {open &&
        createPortal(
          <div
            id={menuId}
            ref={menu}
            popover="manual"
            role="dialog"
            aria-label={`${label} choices`}
            onToggle={(event) => {
              if (event.newState === "closed") setOpen(false);
            }}
            style={{
              "--picker-top": `${position.top}px`,
              "--picker-left": `${position.left}px`,
              "--picker-width": `${position.width}px`,
              "--picker-max-height": `${position.maxHeight}px`,
            }}
            className="fixed inset-auto left-[var(--picker-left)] top-[var(--picker-top)] z-[1000] m-0 grid max-h-[var(--picker-max-height)] w-[var(--picker-width)] gap-1 overflow-y-auto rounded-control border border-border bg-panel p-1.5 text-text shadow-popover"
          >
            <Input
              autoFocus
              type={numeric ? "number" : "text"}
              step="any"
              placeholder={
                numeric
                  ? "Search or type MHz"
                  : `Search or add ${label.toLowerCase()}`
              }
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  setOpen(false);
                }
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (exact) pick(exact.value);
                  else if (q) add();
                }
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  menu.current?.querySelector('[role="option"]')?.focus();
                }
              }}
            />
            <ul
              role="listbox"
              className="m-0 grid max-h-56 list-none gap-0.5 overflow-y-auto p-0"
            >
              {shown && (
                <li>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="w-full justify-start text-text-secondary"
                    onClick={() => pick("")}
                  >
                    Clear
                  </Button>
                </li>
              )}
              {list.map((choice) => (
                <li key={choice.value} className="flex items-center gap-0.5">
                  {editing?.from === choice.value ? (
                    <span className="flex min-w-0 flex-1 gap-1">
                      <Input
                        autoFocus
                        value={editing.to}
                        type={numeric ? "number" : "text"}
                        step="any"
                        onChange={(event) =>
                          setEditing({ ...editing, to: event.target.value })
                        }
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            rename();
                          }
                          if (event.key === "Escape") setEditing(null);
                        }}
                      />
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={busy}
                        onClick={rename}
                      >
                        Save
                      </Button>
                      <Button size="sm" onClick={() => setEditing(null)}>
                        Cancel
                      </Button>
                    </span>
                  ) : (
                    <>
                      <Button
                        role="option"
                        aria-selected={choice.value === shown}
                        variant="ghost"
                        className={`min-w-0 flex-1 justify-start truncate text-left font-normal ${choice.value === shown ? "bg-success-soft font-semibold" : "text-text"}`}
                        onKeyDown={(event) => {
                          if (
                            event.key !== "ArrowDown" &&
                            event.key !== "ArrowUp"
                          )
                            return;
                          event.preventDefault();
                          const options = Array.from(
                            menu.current?.querySelectorAll('[role="option"]') ||
                              [],
                          );
                          const index = options.indexOf(event.currentTarget);
                          if (event.key === "ArrowDown")
                            options[
                              Math.min(index + 1, options.length - 1)
                            ]?.focus();
                          else if (index > 0) options[index - 1].focus();
                          else menu.current?.querySelector("input")?.focus();
                        }}
                        onClick={() => pick(choice.value)}
                      >
                        {labelOf(choice.value)}{" "}
                        {choice.custom && <Badge className="ml-1">added</Badge>}
                      </Button>
                      {choice.custom && (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            title="Rename this saved value"
                            onClick={() =>
                              setEditing({
                                from: choice.value,
                                to: choice.value,
                              })
                            }
                          >
                            Edit
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            title="Delete this saved value"
                            onClick={() => remove(choice.value)}
                          >
                            Delete
                          </Button>
                        </>
                      )}
                    </>
                  )}
                </li>
              ))}
              {q && !exact && (
                <li>
                  <Button
                    variant="ghost"
                    className="w-full justify-start text-primary"
                    disabled={busy}
                    loading={busy}
                    onClick={add}
                  >
                    + Add “{query.trim()}”{numeric ? " MHz" : ""}
                  </Button>
                </li>
              )}
              {!list.length && !q && (
                <li className="px-2 py-1 text-ui-sm text-muted">
                  Nothing saved yet. Type to add a value.
                </li>
              )}
            </ul>
            {error && (
              <p
                role="alert"
                className="m-0 rounded-control border border-error/30 bg-error-soft p-2 text-ui-sm text-error-strong"
              >
                {error}
              </p>
            )}
          </div>,
          box.current?.closest("dialog") || document.body,
        )}
    </div>
  );
}

const filled = (value) =>
  value !== "" && value != null && String(value).trim() !== "";
