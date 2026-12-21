// Cable drawing and editing controls. Cable validation and persistence remain
// owned by the planner and physicalPorts.js.
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { dasCatalogue } from "../../infra/cellular/das.js";
import { ROUTING_MODES } from "../../infra/cellular/cableDrawing.js";
import { formatLength } from "../../utils/measurementUnits.jsx";
import { AppIcon, IconButton } from "../ui/AppIcon.jsx";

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

const RIBBON_ROUTES = [
  { mode: "orthogonal", first: "horizontal", icon: "orthogonalHorizontal", label: "Orthogonal: horizontal first" },
  { mode: "orthogonal", first: "vertical", icon: "orthogonal", label: "Orthogonal: vertical first" },
  { mode: "direct", icon: "direct", label: "Direct" },
  { mode: "manual", icon: "manual", label: "Manual" },
];

export function CableRibbonControls({ plan, active, options, onOpenCatalogue, onActivate, onChange }) {
  const { cable = "auto", routeMode = "direct", routeFirst = "horizontal" } = options;
  return (
    <div className="ribbon-cable-controls">
      <div className="ribbon-cable-type">
        <button type="button" className={`ribbon-small${active ? " active" : ""}`} aria-haspopup="dialog" title="Open cable catalogue" onClick={onOpenCatalogue}>
          <AppIcon name="cable" size={15} />
          <span>Cable</span>
        </button>
        <select aria-label="Cable type" value={cable} onChange={(event) => onChange({ cable: event.target.value })}>
          <option value="auto">Auto</option>
          {Object.entries(dasCatalogue(plan).cables).map(([id, item]) => (
            <option key={id} value={id}>{item.name || item.model || id}</option>
          ))}
        </select>
      </div>
      <div className="ribbon-cable-routes" role="group" aria-label="Cable routing mode">
        {RIBBON_ROUTES.map(({ mode, first, icon, label }) => (
          <IconButton
            key={icon}
            icon={icon}
            label={label}
            size={16}
            aria-pressed={routeMode === mode && (!first || routeFirst === first)}
            onClick={() => {
              onChange({ routeMode: mode, ...(first && { routeFirst: first }) });
              onActivate();
            }}
          />
        ))}
      </div>
    </div>
  );
}

function useFixedMenu(anchorRef, open) {
  const [style, setStyle] = useState({ left: 8, top: 8 });
  useEffect(() => {
    if (!open) return undefined;
    const place = () => {
      const r = anchorRef.current?.getBoundingClientRect();
      if (r) setStyle({ left: Math.max(8, Math.min(r.left, innerWidth - 220)), top: Math.max(8, Math.min(r.bottom + 6, innerHeight - 240)) });
    };
    place(); addEventListener("resize", place); addEventListener("scroll", place, true);
    return () => { removeEventListener("resize", place); removeEventListener("scroll", place, true); };
  }, [anchorRef, open]);
  return style;
}

function useDismiss(open, setOpen, selector, anchorRef) {
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => {
      if (e.type === "keydown" && e.key === "Escape") setOpen(false);
      else if (e.type === "pointerdown" && !e.target.closest?.(selector) && !anchorRef.current?.contains(e.target)) setOpen(false);
    };
    addEventListener("keydown", close); addEventListener("pointerdown", close);
    return () => { removeEventListener("keydown", close); removeEventListener("pointerdown", close); };
  }, [open, setOpen, selector, anchorRef]);
}

function CableSettings({ options, onChange, onManage, anchorRef }) {
  const [open, setOpen] = useState(false);
  const style = useFixedMenu(anchorRef, open);
  useDismiss(open, setOpen, "[data-cable-settings]", anchorRef);
  return <>
    <span ref={anchorRef} className="cable-settings-anchor"><IconButton icon="settings2" label="Cable settings" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((v) => !v)} /></span>
    {open && createPortal(<div data-cable-settings className="cable-settings-popover" style={style} role="dialog" aria-label="Cable settings">
      <label className="cable-setting-check"><input type="checkbox" checked={options?.autoAdvance !== false} onChange={(e) => onChange({ autoAdvance: e.target.checked })} /> Suggest next output</label>
      <label className="cable-setting-label">Connectors per cable<input type="number" min="0" step="1" value={options?.cableConnectors ?? 2} onChange={(e) => onChange({ cableConnectors: Math.max(0, Number(e.target.value) || 0) })} /></label>
      <label className="cable-setting-label">Extra length (m)<input type="number" min="0" step="0.5" value={options?.cableExtraM ?? 0} onChange={(e) => onChange({ cableExtraM: Math.max(0, Number(e.target.value) || 0) })} /></label>
      {onManage && <button type="button" className="cable-settings-manage" onClick={onManage}>Manage cable catalogue…</button>}
    </div>, document.body)}
  </>;
}

/** Single contextual toolbar for drawing, selected cable editing and tidy confirmation. */
export function CableContextToolbar({ state, snap, onSnap, onUndo, onCancel, length, undoDisabled, options, onOptionsChange, onManageSettings, cable, editMode, onEditMode, onOrthogonal, onFlip, onStraighten, onTidy, onDelete, onApplyTidy, onCancelTidy, hasBends, hasPreview, unit = "m" }) {
  const anchor = useRef(null);
  if (!state) return null;
  return <div className="cable-context-toolbar" role="toolbar" aria-label={`${state} cable controls`} onPointerDown={(e) => e.stopPropagation()}>
    {state === "drawing" && <>
      <IconButton icon="snap" label={`Snapping ${snap ? "on" : "off"}`} title={`Toggle snapping (${snap ? "on" : "off"})`} aria-pressed={snap} className={snap ? "active" : ""} onClick={onSnap} />
      <IconButton icon="undo" label="Undo last point" title="Undo last point (Backspace)" disabled={undoDisabled} onClick={onUndo} />
      <CableSettings options={options} onChange={onOptionsChange} onManage={onManageSettings} anchorRef={anchor} />
      {hasPreview && Number.isFinite(length) && <span className="cable-context-length" aria-live="polite">{formatLength(length, unit)}</span>}
      <IconButton icon="close" label="Cancel cable drawing" title="Cancel drawing (Esc)" className="danger" onClick={onCancel} />
    </>}
    {state === "editing" && <>
      <span className="cable-context-title" title={cable?.id}>{cable?.name || cable?.id || "Cable"}</span>
      {Number.isFinite(cable?.lengthM) && <span className="cable-context-length">{formatLength(cable.lengthM, unit)}</span>}
      <IconButton icon="move" label="Move cable segment" title="Move cable segment" aria-pressed={editMode === "move"} className={editMode === "move" ? "active" : ""} onClick={() => onEditMode(editMode === "move" ? null : "move")} />
      <IconButton icon="add" label="Add bend" title="Add bend: click a cable segment" aria-pressed={editMode === "add"} className={editMode === "add" ? "active" : ""} onClick={() => onEditMode(editMode === "add" ? null : "add")} />
      <IconButton icon="deleteBend" label="Remove bend" title="Remove bend: click a bend handle" aria-pressed={editMode === "remove"} className={editMode === "remove" ? "active" : ""} disabled={!hasBends} onClick={() => onEditMode(editMode === "remove" ? null : "remove")} />
      <IconButton icon="orthogonal" label="Convert to orthogonal" title="Convert to orthogonal" onClick={onOrthogonal} />
      <IconButton icon="flip" label="Flip bend orientation" title="Flip bend orientation" onClick={onFlip} />
      <IconButton icon="straighten" label="Straighten cable" title="Straighten cable" onClick={onStraighten} />
      <IconButton icon="tidy" label="Auto tidy cable" title="Preview auto tidy route" onClick={onTidy} />
      <IconButton icon="delete" label="Delete cable" title="Delete cable" className="danger" onClick={onDelete} />
    </>}
    {state === "preview" && <><span className="cable-context-title">Tidy route preview</span><button type="button" className="cable-context-action" onClick={onApplyTidy}>Apply</button><button type="button" className="cable-context-action" onClick={onCancelTidy}>Cancel</button></>}
  </div>;
}

export function CableDraftStatus({ info, at }) {
  if (!info || !at) return null;
  const error = info.flags?.find((f) => f.level === "error");
  const warning = info.flags?.find((f) => f.level === "warning");
  const message = info.target && !info.target.ok ? `${info.target.name}: ${info.target.reason}` : info.target?.ok ? `Connect to ${info.target.name}` : "Select destination port";
  const text = info.target && !info.target.ok ? message : error?.text || warning?.text || message;
  return <div className="cable-draft-status" style={{ left: at.left + 14, top: at.top + 12 }} role="status" aria-live="polite">{text}</div>;
}

/** Cable tool: the free ports nearest to the cable's start; a click connects, ignoring it is fine. */
export function NearestConnections({ list, onConnect, unit = "m", onPlan = false }) {
  if (!list || !onConnect) return null;
  return (
    <div className={`near-connections${onPlan ? " on-plan" : ""}`} data-near-connections onPointerDown={(e) => e.stopPropagation()}>
      {list.length ? "Nearest:" : "No free port on this floor. Add a splitter or coupler."}
      {list.map((n) => (
        <button key={n.key} type="button" onClick={() => onConnect(n)} className={n.meets ? undefined : "weak"}
          title={`Connect to ${n.name}${Number.isFinite(n.lossDb) ? `, cable loss ${n.lossDb.toFixed(1)} dB` : ""}${n.meets ? "" : ". Below the minimum EIRP"}`}>
          {n.name} · {formatLength(n.lengthM, unit)}{Number.isFinite(n.eirpDbm) ? ` · EIRP ${n.eirpDbm.toFixed(1)} dBm` : ""}
        </button>
      ))}
    </div>
  );
}
