// Single-key drawing shortcuts of the plan editor, in one table so conflicts
// are visible (and tested). Ctrl / Cmd combinations stay with the edit
// shortcuts (Ctrl+C copy, Ctrl+V paste, Ctrl+Z undo ...): a letter with Ctrl,
// Cmd or Alt is never a drawing shortcut.
//
//   V          Select / Cursor: leave any drawing tool (cancels what is unfinished)
//   C          DAS Cable tool (cellular projects)
//   Escape     cancel what is being drawn (the tool stays)
//   Backspace  remove the last bend of the cable being drawn
//   Delete / Backspace (nothing being drawn)  delete the selection
//   Shift (held)  draw straight: 0 / 45 / 90° from the last point
//   Alt (held)    no snapping for this point
//   Right-click   cancel the unfinished cable route

export const DRAWING_SHORTCUTS = [
  { key: "V", action: "select", text: "Select / Cursor: exit drawing mode" },
  { key: "C", action: "dascable", text: "DAS Cable tool", cellular: true },
  { key: "Escape", action: "cancel", text: "Cancel the unfinished drawing" },
  { key: "Backspace", action: "undoBend", text: "Remove the last bend of the cable being drawn" },
  { key: "Shift", action: null, text: "Hold to draw straight (0 / 45 / 90°)" },
  { key: "Alt", action: null, text: "Hold to turn snapping off" },
  { key: "Right-click", action: "cancel", text: "Cancel the unfinished cable route" },
  { key: "Ctrl+Z / Ctrl+Y", action: null, text: "Undo / redo completed operations" },
];

/** True when the key goes to a text field, a drop-down or an open dialog, not to the plan. */
export function isTypingTarget(target) {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = String(target.tagName || "").toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = String(target.type || "text").toLowerCase();
    // a checkbox, radio or button keeps no text: drawing keys still work over it
    return !["checkbox", "radio", "button", "submit", "reset", "range", "color"].includes(type);
  }
  return Boolean(target.closest?.('[role="dialog"], dialog, [aria-modal="true"]'));
}

/**
 * The drawing action of a key press, or null:
 *   ctx.cellular       the project has the DAS Cable tool
 *   ctx.cableBends     bends of the cable being drawn (Backspace removes the last)
 *   ctx.drafting       something unfinished is being drawn
 */
export function drawingShortcut(e, ctx = {}) {
  if (!e || isTypingTarget(e.target)) return null;
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  const k = String(e.key || "");
  if (k === "Escape") return "cancel";
  if (k === "Backspace") return ctx.cableBends > 0 ? "undoBend" : null;
  if (e.repeat) return null;
  const letter = k.length === 1 ? k.toLowerCase() : "";
  if (letter === "v" && !e.shiftKey) return "select";
  if (letter === "c" && !e.shiftKey && ctx.cellular) return "dascable";
  return null;
}
