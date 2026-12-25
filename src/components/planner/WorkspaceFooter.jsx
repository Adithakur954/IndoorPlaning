// The editor's status bar (a thin strip like a word processor's): what the plan
// holds on the left; quick switches, the view and the zoom on the right.
import React, { useEffect, useState } from "react";
import { formatArea } from "../../utils/measurementUnits.jsx";
import { Icon } from "./Ribbon.jsx";
import PlanInfoButton from "./PlanInfoButton.jsx";
import { PlanHint, ShortcutsButton } from "./PlanHelp.jsx";
import { ZOOM_PREVIEW_EVENT, ZOOM_MAX, ZOOM_MIN } from "./viewport/viewportConstants.js";

export { ZOOM_MIN, ZOOM_MAX } from "./viewport/viewportConstants.js";

const clamp = (v) => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, v));
const toPercent = (z) => Math.round(z * 100);
// the slider runs 0 .. 100 with 100% zoom in the middle (like a word
// processor's): the left half zooms out to 25%, the right half in to 400%,
// each evenly in log scale (25% -> 50% -> 100% -> 200% -> 400%)
const toSlider = (z) => 50 + (50 * Math.log2(clamp(z))) / 2;
const fromSlider = (v) => clamp(2 ** (((Number(v) - 50) / 50) * 2));

// a switch shown as a small text button, highlighted while on
function StatusToggle({ label, on, title, onChange }) {
  return (
    <button
      type="button"
      className={`sb-item sb-toggle${on ? " on" : ""}`}
      aria-pressed={on}
      title={title}
      onClick={() => onChange(!on)}
    >
      <span className="sb-tick" aria-hidden="true">{on ? "✓" : ""}</span>
      {label}
    </button>
  );
}

export const CURSOR_TITLE = "Select / Cursor — exit drawing mode (V)";

/**
 * Always-available way out of any drawing tool: switches to Select through the
 * planner's shared tool switch (unfinished drawing is cancelled, completed work,
 * zoom, floor and camera stay). Pressed while Select is the tool.
 */
export function CursorButton({ active, onClick }) {
  return (
    <button
      type="button"
      aria-label="Select / Cursor"
      aria-pressed={active}
      title={CURSOR_TITLE}
      onClick={onClick}
      className={`my-0.5 inline-flex items-center gap-1 rounded-control border px-2 text-ui-xs font-semibold ${
        active ? "border-primary bg-success-soft text-primary" : "border-transparent text-text-secondary hover:border-border-soft hover:bg-app"
      }`}
    >
      <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
        <path d="M5 3l14 8-6 1.6L10 19z" fill={active ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      </svg>
      Cursor
    </button>
  );
}

export default function WorkspaceFooter({
  tool,
  onCursor,
  zoom,
  onZoom,
  rooms,
  area,
  unit = "m",
  sources,
  view,
  onViewChange,
  outputBand,
  outputBands = [],
  onBandChange,
  bandBusy = false,
  showMeasurements = false,
  onShowMeasurementsChange,
  isStatic = true,
  onStaticChange,
  sourcesLabel = "Sources",
  designPlan,
  hiddenLayers,
  onHiddenLayersChange,
  workspace,
  selectionMode,
}) {
  const [displayZoom, setDisplayZoom] = useState(zoom);
  useEffect(() => setDisplayZoom(zoom), [zoom]);
  useEffect(() => {
    const preview = (event) => {
      const next = Number(event.detail?.zoom);
      if (Number.isFinite(next)) setDisplayZoom(clamp(next));
    };
    window.addEventListener(ZOOM_PREVIEW_EVENT, preview);
    return () => window.removeEventListener(ZOOM_PREVIEW_EVENT, preview);
  }, []);
  const changeZoom = (value) => {
    const next = clamp(value);
    setDisplayZoom(next);
    onZoom(next);
  };
  if (designPlan) {
    return (
      <footer className="statusbar" aria-label="Design Plan status">
        <div className="sb-side">
          <span className="sb-item sb-stat">{designPlan.components} {designPlan.componentLabel || "components"}</span>
          <span className="sb-item sb-stat">{designPlan.connections} {designPlan.connectionLabel || "connections"}</span>
          <span className="sb-item sb-stat">{designPlan.floors} floors</span>
        </div>
        <div className="sb-side sb-right">
          <span className="sb-item sb-stat">Design plan · all floors</span>
        </div>
      </footer>
    );
  }
  return (
    <footer className="statusbar">
      <div className="sb-side">
        <span className="sb-item sb-stat">{rooms} rooms</span>
        <span className="sb-item sb-stat">{formatArea(area, unit)}</span>
        <span className="sb-item sb-stat">
          {sources} {sourcesLabel.toLowerCase()}
        </span>
        {outputBand && outputBands.length > 0 && (
          <span className="sb-item sb-band" role="group" aria-label="Wi-Fi output frequency">
            Wi-Fi
            {outputBands.map((band) => (
              <button
                key={band}
                type="button"
                className={band === outputBand ? "on" : ""}
                aria-pressed={band === outputBand}
                disabled={bandBusy}
                onClick={() => onBandChange(band)}
              >
                {band} GHz
              </button>
            ))}
          </span>
        )}
        {onCursor && <PlanHint tool={tool} selectionMode={selectionMode} isStatic={isStatic} />}
      </div>
      <div className="sb-side sb-right">
        {onCursor && <ShortcutsButton cellular={workspace === "cellular"} />}
        {onHiddenLayersChange && <PlanInfoButton hiddenLayers={hiddenLayers} setHiddenLayers={onHiddenLayersChange} workspace={workspace} />}
        {onCursor && <CursorButton active={tool === "select"} onClick={onCursor} />}
        {onStaticChange && (
          <StatusToggle
            label="Static"
            on={isStatic}
            onChange={onStaticChange}
            title="Locks dragging whole rooms and the boundary. Edges and corners can still be reshaped."
          />
        )}
        {onShowMeasurementsChange && (
          <StatusToggle
            label="Measurements"
            on={showMeasurements}
            onChange={onShowMeasurementsChange}
            title="Show the length of every room, boundary and wall edge"
          />
        )}
        <span className="sb-views" role="group" aria-label="Plan view">
          {[
            ["2d", "view2d", "2D plan"],
            ["3d", "view3d", "3D view"],
            ["split", "split", "2D and 3D side by side"],
          ].map(([id, icon, title]) => (
            <button
              key={id}
              type="button"
              className={view === id ? "on" : ""}
              aria-pressed={view === id}
              aria-label={title}
              title={title}
              onClick={() => onViewChange(id)}
            >
              <Icon name={icon} size={15} />
            </button>
          ))}
        </span>
        <span className="sb-zoom" title="Zoom (the mouse wheel on the plan does the same)">
          <button type="button" aria-label="Zoom out" disabled={displayZoom <= ZOOM_MIN} onClick={() => changeZoom(displayZoom / 1.1)}>
            −
          </button>
          <span className="sb-zoom-track">
            <input
              type="range"
              min="0"
              max="100"
              step="0.5"
              value={toSlider(displayZoom)}
              aria-label="Zoom"
              aria-valuetext={`${toPercent(displayZoom)}%`}
              onChange={(e) => {
                // a small pull towards the middle mark makes 100% easy to hit
                const v = Number(e.target.value);
                changeZoom(Math.abs(v - 50) < 2 ? 1 : fromSlider(v));
              }}
            />
          </span>
          <button type="button" aria-label="Zoom in" disabled={displayZoom >= ZOOM_MAX} onClick={() => changeZoom(displayZoom * 1.1)}>
            +
          </button>
          <button type="button" className="sb-percent" title="Back to 100%" onClick={() => changeZoom(1)}>
            {toPercent(displayZoom)}%
          </button>
        </span>
      </div>
    </footer>
  );
}
