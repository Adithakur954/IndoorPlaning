// Footer ⓘ button: what the plan is not showing right now. Layers switched off
// (View › Plan layers; the choice is saved with the project) are listed, each
// with a way to show it again, so hidden rooms or walls are never a mystery.
// A dot on the button says something is hidden.
import React, { useEffect, useRef, useState } from "react";
import { LAYERS } from "../../config/layers.js";

export function layerLabel(layer, workspace) {
  if (layer.id === "sources") return workspace === "cellular" ? "Antennas and DAS" : "Wi-Fi APs";
  return layer.label.replace(" (not detected)", "");
}

export default function PlanInfoButton({ hiddenLayers = [], setHiddenLayers, workspace }) {
  // the footer clips what overflows it: the box is placed over the page, above the button
  const [open, setOpen] = useState(null); // { right, bottom } in window pixels while open
  const box = useRef(null);
  const hidden = LAYERS.filter((layer) => hiddenLayers.includes(layer.id));
  useEffect(() => {
    if (!open) return undefined;
    const outside = (e) => { if (!box.current?.contains(e.target)) setOpen(null); };
    const key = (e) => { if (e.key === "Escape") setOpen(null); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", key); };
  }, [open]);
  const show = (id) => setHiddenLayers?.(hiddenLayers.filter((x) => x !== id));
  return (
    <span className="sb-info" ref={box}>
      <button
        type="button"
        className={`sb-info-button${open ? " on" : ""}`}
        aria-label={hidden.length ? `Plan info: ${hidden.length} layer${hidden.length === 1 ? "" : "s"} hidden` : "Plan info"}
        aria-expanded={Boolean(open)}
        title={hidden.length ? `${hidden.length} layer${hidden.length === 1 ? "" : "s"} hidden — click for details` : "Plan info"}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setOpen((o) => o ? null : { right: Math.max(8, window.innerWidth - r.right - 8), bottom: window.innerHeight - r.top + 8 });
        }}
        data-plan-info={hidden.length ? "hidden" : "all-shown"}
      >
        i
        {hidden.length > 0 && <span className="sb-info-dot" aria-hidden="true" />}
      </button>
      {open && (
        <div className="sb-info-pop" role="dialog" aria-label="Plan info" style={{ right: open.right, bottom: open.bottom }}>
          <strong>Plan layers</strong>
          {hidden.length ? (
            <>
              <p>These are switched off and not shown on the plan (they cannot be clicked while hidden):</p>
              <ul>
                {hidden.map((layer) => (
                  <li key={layer.id}>
                    <span>{layerLabel(layer, workspace)}</span>
                    <button type="button" onClick={() => show(layer.id)}>Show</button>
                  </li>
                ))}
              </ul>
              <button type="button" className="sb-info-all" onClick={() => setHiddenLayers?.([])}>Show all</button>
            </>
          ) : (
            <p>Every layer is shown. Layers can be switched off in View › Plan layers.</p>
          )}
        </div>
      )}
    </span>
  );
}
