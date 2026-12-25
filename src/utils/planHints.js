// What a click or drag on the plan does right now (the footer hint), and the
// shortcut sheet behind the footer's "?" button. One table, so the hint and the
// sheet say the same thing; the keys themselves are handled in
// drawingShortcuts.js, PlannerPage.jsx (Ctrl shortcuts) and Plan2D.jsx.

const POLY = ["polygon", "boundary", "predarea", "predexclude"];
const PLACE = {
  door: "a door on a wall",
  window: "a window on a wall",
  furniture: "furniture",
  cellular: "an antenna",
  dassource: "a BTS / source",
  splitter: "a splitter",
  coupler: "a coupler",
  combiner: "a combiner",
  riser: "a riser",
  wifi: "a Wi-Fi AP",
  circle: "a circle room (centre)",
};
// with these, a click on existing equipment selects it instead of placing (Plan2D.jsx)
const DAS_PARTS = ["dassource", "splitter", "coupler", "combiner", "riser", "cellular", "wifi"];
const CAD = {
  arcwall: "Click the start, the end, then a point on the arc",
  trim: "Click the part of a wall to cut away",
  extend: "Click near the end of a wall to extend it",
  offset: "Click a wall, then where its copy goes",
  mirror: "Select the walls first, then click two points of the mirror line",
  align: "Click the reference wall, then each wall to line up with it (Esc ends)",
  measure: "Click two points to measure",
  measureangle: "Click a point on one side, the corner, then a point on the other side",
  measurearea: "Click each corner · click the first corner again to close",
};

/**
 * The hint for the tool in use and the modifier keys held:
 *   { tool, selectionMode, shift, alt, isStatic, cellular }
 */
export function planHint({ tool = "select", selectionMode = "default", shift = false, alt = false, isStatic = true } = {}) {
  if (tool === "select") {
    if (selectionMode === "walls") return "Drag a box to select whole walls (one box, then back to normal selecting)";
    if (selectionMode === "area") return "Drag a box to select plan items inside it (one box, then back to normal selecting)";
    if (shift && alt) return "Shift+Alt held: drag a box to select walls only";
    if (shift) return "Shift held: click adds to / removes from the selection · drag a box to select plan items";
    if (alt) return isStatic ? "Alt held: room movement is locked (Static is on in the footer)" : "Alt held: drag the selected room to move it";
    return "Click to select · drag to select RF equipment · Shift+drag: area · Shift+Alt+drag: walls · Ctrl+drag: pan · ? for all shortcuts";
  }
  const keys = alt ? "snapping off" : shift ? "straight lines (0 / 45 / 90°)" : "Shift: straight · Alt: no snap";
  if (tool === "wall") return `Click each corner · double-click, Esc or right-click to finish · type a length then Enter · ${keys}`;
  if (tool === "rectangle") return `Drag to draw the room · ${keys} · V: back to Select`;
  if (POLY.includes(tool)) return `Click each corner · double-click to finish · ${keys} · V: back to Select`;
  if (tool === "dascable") return "Click a port to start, click to bend, click a port to end · D / M / O: routing · Backspace: undo bend · Esc: cancel";
  if (DAS_PARTS.includes(tool) && shift) return "Shift held: drag an existing part or antenna to move it";
  if (PLACE[tool]) return `Click to place ${PLACE[tool]}${DAS_PARTS.includes(tool) ? " · click an existing part to select it · Shift+drag it to move" : ""} · V: back to Select`;
  if (CAD[tool]) return `${CAD[tool]} · ${keys} · Esc to cancel`;
  return "Esc to cancel · V: back to Select · ? for all shortcuts";
}

// The "?" sheet: [section, [[keys, what], ...]]
export const SHORTCUT_SECTIONS = [
  ["Selecting", [
    ["Click", "Select a room, wall, part or cable"],
    ["Drag on the plan", "Select RF equipment inside the box"],
    ["Shift + click", "Add to / remove from the selection"],
    ["Shift + drag", "Select plan items inside the box"],
    ["Shift + Alt + drag", "Select whole walls inside the box"],
    ["Right-click a part or antenna", "Its menu: Properties… opens all its settings in a popup"],
    ["Alt + drag a selected room", "Move the room (when Static is off)"],
    ["Delete / Backspace", "Delete the selection"],
  ]],
  ["Editing", [
    ["Ctrl + Z", "Undo"],
    ["Ctrl + Y / Ctrl + Shift + Z", "Redo"],
    ["Ctrl + C / Ctrl + X / Ctrl + V", "Copy / cut / paste"],
    ["Ctrl + D", "Duplicate"],
    ["Ctrl + G / Ctrl + Shift + G", "Group / ungroup"],
  ]],
  ["Drawing", [
    ["V", "Select / Cursor: leave the drawing tool"],
    ["Esc", "Cancel what is being drawn"],
    ["Shift (held)", "Draw straight: 0 / 45 / 90°"],
    ["Alt (held)", "Turn snapping off for this point"],
    ["Shift + drag a part", "Move an antenna or part while a placing tool is on"],
    ["Double-click", "Finish a wall chain, polygon or area"],
    ["Type 4.5 · 4.5<30 · @dx,dz then Enter", "Exact wall length / angle / offset"],
  ]],
  ["DAS cables (cellular)", [
    ["C", "Start the Cable tool"],
    ["D / M / O", "Routing: direct / manual / orthogonal"],
    ["Tab", "Orthogonal: switch horizontal / vertical first"],
    ["Backspace", "Remove the last bend"],
    ["Enter", "Connect to the suggested port"],
    ["Right-click / Esc", "Cancel the unfinished cable"],
  ]],
  ["View", [
    ["Mouse wheel", "Zoom"],
    ["Ctrl + drag / middle-button drag", "Pan the plan"],
    ["?", "Open this list"],
  ]],
];
