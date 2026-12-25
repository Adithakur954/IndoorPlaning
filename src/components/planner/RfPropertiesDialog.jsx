import React, { useEffect, useRef } from "react";
import { Settings2 } from "lucide-react";
import { Button, Dialog } from "../ui/Controls.jsx";
import { Icon } from "./Ribbon.jsx";
import PropertiesRibbon from "./PropertiesRibbon.jsx";

// Right-click on an antenna or DAS part on the plan: a small menu at the
// pointer, and its "Properties..." popup. The popup shows the same fields as
// the Properties tab (PropertiesRibbon), so both always agree.

export function RfContextMenu({ at, name, onProperties, onClose }) {
  const ref = useRef(null);
  useEffect(() => {
    const outside = (e) => { if (!ref.current?.contains(e.target)) onClose(); };
    const key = (e) => { if (e.key === "Escape") onClose(); };
    // a later tick, so the right-click that opened the menu does not close it
    const id = setTimeout(() => {
      window.addEventListener("pointerdown", outside, true);
      window.addEventListener("keydown", key, true);
      window.addEventListener("blur", onClose);
    });
    ref.current?.querySelector("button")?.focus();
    return () => {
      clearTimeout(id);
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);
  // keep it on screen
  const left = Math.min(at.x, (typeof window !== "undefined" ? window.innerWidth : 1e4) - 200);
  const top = Math.min(at.y, (typeof window !== "undefined" ? window.innerHeight : 1e4) - 80);
  return (
    <div ref={ref} className="rf-context-menu" role="menu" aria-label={name ? `${name} menu` : "Equipment menu"}
      style={{ left, top }} onContextMenu={(e) => e.preventDefault()} data-rf-context-menu>
      {name && <div className="rf-context-menu-title">{name}</div>}
      <button type="button" role="menuitem" onClick={onProperties} data-rf-properties-open>
        <Settings2 size={15} aria-hidden="true" /> Properties…
      </button>
    </div>
  );
}

function Section({ label, children }) {
  return (
    <section className="rf-properties-section" aria-label={label}>
      <h3>{label}</h3>
      <div className="rf-properties-fields">{children}</div>
    </section>
  );
}

function SectionAction({ icon, label, active, disabled, title, onClick }) {
  return (
    <button type="button" className={`rf-properties-action${active ? " active" : ""}`} disabled={disabled}
      title={title || label} aria-pressed={active === undefined ? undefined : Boolean(active)} onClick={onClick}>
      {icon && <Icon name={icon} size={15} />}
      <span>{label}</span>
    </button>
  );
}

export default function RfPropertiesDialog({ properties, title, onClose }) {
  if (!properties) return null;
  return (
    <Dialog open onClose={onClose} title={title} className="rf-properties-dialog max-w-3xl! w-[92vw]!"
      footer={<Button onClick={onClose}>Close</Button>}>
      <div className="rf-properties-body" data-rf-properties>
        <PropertiesRibbon {...properties} Group={Section} Action={SectionAction} />
      </div>
    </Dialog>
  );
}
