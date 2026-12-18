// Controls of the DAS Cable tool (Tailwind): the routing mode, the compact port
// picker beside the equipment, and the chip that follows the pointer while a
// cable is drawn. Presentation only: the cable is validated and saved by the
// planner through physicalPorts.js.
import React from "react";
import { dasCatalogue } from "../../infra/cellular/das.js";
import { ROUTING_MODES } from "../../infra/cellular/cableDrawing.js";
import { formatLength } from "../../utils/measurementUnits.jsx";

const STATUS = {
  compatible: { dot: "bg-[#16a34a]", text: "text-text", note: "text-success" },
  start: { dot: "bg-[#e8790a]", text: "text-text", note: "text-warning-strong" },
  occupied: { dot: "bg-[#9ca3af]", text: "text-muted", note: "text-muted" },
  disabled: { dot: "bg-[#d1d5db]", text: "text-muted", note: "text-muted" },
  incompatible: { dot: "bg-[#dc2626]", text: "text-muted", note: "text-error-strong" },
};

/** The cable type the next cable gets, in words. */
export function cableTypeLabel(plan, cableId) {
  const model = dasCatalogue(plan).cables[cableId];
  return !cableId || cableId === "auto" || !model ? "Auto (1/2″; 7/8″ between floors)" : model.name || cableId;
}

/** Direct / Orthogonal / Manual, and which way an orthogonal route turns first. Kept for the next cables. */
export function CableRoutingControls({ mode, first, onChange }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5" role="group" aria-label="Cable routing">
      <span className="text-ui-xs font-semibold text-text-secondary">Route</span>
      <span className="inline-flex overflow-hidden rounded-control border border-border" role="radiogroup" aria-label="Routing mode">
        {ROUTING_MODES.map(([id, label, title]) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={mode === id}
            title={title}
            onClick={() => onChange({ routeMode: id })}
            className={`border-0 px-2 py-0.5 text-ui-xs font-semibold ${mode === id ? "bg-primary text-white" : "bg-panel text-text-secondary hover:bg-app"}`}
          >
            {label}
          </button>
        ))}
      </span>
      {mode === "orthogonal" && (
        <button
          type="button"
          title="Which way the route turns first (horizontal then vertical, or vertical then horizontal)"
          onClick={() => onChange({ routeFirst: first === "vertical" ? "horizontal" : "vertical" })}
          className="rounded-control border border-border bg-panel px-2 py-0.5 text-ui-xs font-semibold text-text-secondary hover:bg-app"
        >
          {first === "vertical" ? "↕ then ↔" : "↔ then ↕"}
        </button>
      )}
    </span>
  );
}

/** The ports of one item to choose from, beside it on the plan: green = free and compatible. */
export function CablePortPicker({ item, choices, starting, at, onPick, onClose }) {
  if (!item) return null;
  // to the right of the item (clear of a splitter's opened bar), its top level with it
  const style = at ? { left: Math.max(4, at.left + 64), top: Math.max(4, at.top - 40) } : { left: 12, top: 56 };
  const free = choices.filter((c) => c.status === "compatible").length;
  return (
    <div
      className="absolute z-20 grid max-h-80 w-60 gap-1 overflow-y-auto rounded-card border border-border bg-panel p-2 shadow-popover"
      style={style}
      role="dialog"
      aria-label={`Choose a port of ${item.name}`}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-2">
        <strong className="truncate text-ui-sm text-text">{item.name}</strong>
        <button type="button" aria-label="Close the port picker" title="Close (Esc cancels the cable)" onClick={onClose} className="rounded-control px-1 text-ui-sm text-muted hover:bg-app">
          ×
        </button>
      </div>
      <span className="text-ui-xs text-text-secondary">
        {starting ? "Start the cable at which port?" : "Connect to which port?"} {free ? `${free} free` : "None free"}
      </span>
      <ul className="m-0 grid list-none gap-0.5 p-0">
        {choices.map((c) => {
          const look = STATUS[c.status] || STATUS.occupied;
          const ok = c.status === "compatible";
          return (
            <li key={c.id}>
              <button
                type="button"
                disabled={!ok}
                title={c.reason}
                onClick={() => onPick(c)}
                data-port-status={c.status}
                className={`flex w-full items-start gap-1.5 rounded-control border border-transparent px-1.5 py-1 text-left ${ok ? "hover:border-border-soft hover:bg-success-soft" : "cursor-not-allowed"}`}
              >
                <span className={`mt-1 size-2.5 shrink-0 rounded-sm ${look.dot}`} aria-hidden="true" />
                <span className="grid min-w-0">
                  <span className={`text-ui-sm font-semibold ${look.text}`}>
                    {c.label} <span className="font-normal text-muted">{c.dir === "in" ? "input" : "output"}</span>
                  </span>
                  <span className={`truncate text-ui-xs ${look.note}`}>{c.reason}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const MODE_NAMES = Object.fromEntries(ROUTING_MODES.map(([id, label]) => [id, label]));

/** Compact viewport controls for the active draft; placed outside the SVG so pan and zoom are unaffected. */
export function CableDrawingToolbar({ mode, first, onChange, snap, onSnap, onUndo, onCancel, length }) {
  return <div className="cable-drawing-toolbar absolute left-3 top-3 z-30 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-1 rounded-card border border-border bg-panel/95 p-1.5 shadow-popover" role="toolbar" aria-label="Cable drawing controls" onPointerDown={(e) => e.stopPropagation()}>
    {ROUTING_MODES.map(([id, label]) => <button key={id} type="button" title={`${label} routing`} aria-pressed={mode === id} onClick={() => onChange({ routeMode: id })} className={`rounded-control px-2 py-1 text-ui-xs font-semibold ${mode === id ? "bg-primary text-white" : "text-text-secondary hover:bg-app"}`}>{label}</button>)}
    {mode === "orthogonal" && <button type="button" title="Flip first bend orientation (Tab)" aria-label="Flip orthogonal bend orientation" onClick={() => onChange({ routeFirst: first === "vertical" ? "horizontal" : "vertical" })} className="rounded-control px-2 py-1 text-ui-xs hover:bg-app">↔</button>}
    <button type="button" title="Toggle snapping" aria-pressed={snap} onClick={onSnap} className="rounded-control px-2 py-1 text-ui-xs hover:bg-app">Snap {snap ? "On" : "Off"}</button>
    <button type="button" title="Remove last point (Backspace)" onClick={onUndo} className="rounded-control px-2 py-1 text-ui-xs hover:bg-app">Undo point</button>
    <span className="px-1 text-ui-xs text-text-secondary" aria-live="polite">{Number.isFinite(length) ? formatLength(length) : "—"}</span>
    <button type="button" title="Cancel cable (Esc)" onClick={onCancel} className="rounded-control px-2 py-1 text-ui-xs text-error-strong hover:bg-app">Cancel</button>
  </div>;
}

/** Beside the pointer while drawing: start, target or why not, length, cable type, mode, checks. */
export function CableDraftChip({ info, at, unit = "m" }) {
  if (!info || !at) return null;
  return (
    <div
      className="pointer-events-none absolute z-10 grid max-w-72 gap-0.5 rounded-control border border-border bg-panel/95 px-2 py-1 text-ui-xs text-text shadow-popover"
      style={{ left: at.left + 16, top: at.top + 14 }}
      role="status"
      aria-live="polite"
      data-cable-chip="true"
    >
      <span className="text-text-secondary">
        From <strong className="text-text">{info.from}</strong>
        {info.fromFloor ? ` (${info.fromFloor})` : ""}
      </span>
      {info.target && (
        <span className={info.target.ok ? "font-semibold text-success" : "text-error-strong"}>
          {info.target.ok ? `→ ${info.target.name}: click to connect` : `${info.target.name}: ${info.target.reason}`}
        </span>
      )}
      <span>
        {Number.isFinite(info.lengthM) ? `≈ ${formatLength(info.lengthM, unit)}` : "Length unknown"} · {info.cable} · {MODE_NAMES[info.mode] || info.mode}
        {info.bends ? ` · ${info.bends} bend${info.bends === 1 ? "" : "s"}` : ""}
      </span>
      {info.flags.slice(0, 2).map((f) => (
        <span key={f.text} className={f.level === "warning" ? "text-warning-strong" : "text-muted"}>
          {f.level === "warning" ? "⚠ " : ""}
          {f.text}
        </span>
      ))}
    </div>
  );
}
