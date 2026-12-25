// Footer help: the live hint (what a click or drag does now, following Shift /
// Alt) and the "?" button with every shortcut (also opened with the ? key).
// The texts live in utils/planHints.js.
import React, { useEffect, useState } from "react";
import { Button, Dialog } from "../ui/Controls.jsx";
import { isTypingTarget } from "../../utils/drawingShortcuts.js";
import { planHint, SHORTCUT_SECTIONS } from "../../utils/planHints.js";
import UserManual from "./UserManual.jsx";

export function PlanHint({ tool, selectionMode, isStatic }) {
  const [mods, setMods] = useState({ shift: false, alt: false });
  useEffect(() => {
    const read = (e) => setMods((m) => (m.shift === e.shiftKey && m.alt === e.altKey ? m : { shift: e.shiftKey, alt: e.altKey }));
    const clear = () => setMods({ shift: false, alt: false });
    window.addEventListener("keydown", read);
    window.addEventListener("keyup", read);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("keydown", read);
      window.removeEventListener("keyup", read);
      window.removeEventListener("blur", clear);
    };
  }, []);
  const text = planHint({ tool, selectionMode, isStatic, ...mods });
  return <span className="sb-item sb-hint" title={text} data-plan-hint>{text}</span>;
}

export function ShortcutsButton({ cellular = false }) {
  const [open, setOpen] = useState(false);
  const [manual, setManual] = useState(false);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "?" || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const sections = SHORTCUT_SECTIONS.filter(([title]) => cellular || !title.startsWith("DAS"));
  return (
    <>
      <button type="button" className="sb-help-button" aria-label="Keyboard and mouse shortcuts" title="Keyboard and mouse shortcuts (?)"
        onClick={() => setOpen(true)} data-shortcuts-open>
        ?
      </button>
      {open && (
        <Dialog open title="Keyboard and mouse shortcuts" onClose={() => setOpen(false)} className="max-w-2xl!"
          footer={<>
            <Button className="mr-auto" onClick={() => { setOpen(false); setManual(true); }}>Open the user manual</Button>
            <Button onClick={() => setOpen(false)}>Close</Button>
          </>}>
          <div className="shortcut-sheet" data-shortcut-sheet>
            {sections.map(([title, rows]) => (
              <section key={title}>
                <h3>{title}</h3>
                <dl>
                  {rows.map(([keys, what]) => (
                    <React.Fragment key={keys}>
                      <dt>{keys.split(" / ").map((combo, a) => (
                        <React.Fragment key={a}>
                          {a > 0 && <span className="shortcut-or"> or </span>}
                          {combo.split(" + ").map((k, i) => <React.Fragment key={i}>{i > 0 && " + "}<kbd>{k}</kbd></React.Fragment>)}
                        </React.Fragment>
                      ))}</dt>
                      <dd>{what}</dd>
                    </React.Fragment>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </Dialog>
      )}
      {manual && <UserManual workspace={cellular ? "cellular" : "wifi"} onClose={() => setManual(false)} />}
    </>
  );
}
