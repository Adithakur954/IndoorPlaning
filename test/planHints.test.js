import { test } from "node:test";
import assert from "node:assert/strict";
import { planHint, SHORTCUT_SECTIONS } from "../src/utils/planHints.js";
import { DRAWING_SHORTCUTS } from "../src/utils/drawingShortcuts.js";

test("the footer hint follows the tool and the keys held", () => {
  assert.match(planHint({ tool: "select" }), /Click to select/);
  assert.match(planHint({ tool: "select", shift: true }), /Shift held/);
  assert.match(planHint({ tool: "select", shift: true, alt: true }), /walls only/);
  assert.match(planHint({ tool: "select", alt: true, isStatic: true }), /locked/);
  assert.match(planHint({ tool: "select", alt: true, isStatic: false }), /move it/);
  assert.match(planHint({ tool: "select", selectionMode: "walls" }), /whole walls/);
  assert.match(planHint({ tool: "wall" }), /Shift: straight/);
  assert.match(planHint({ tool: "wall", shift: true }), /straight lines/);
  assert.match(planHint({ tool: "wall", alt: true }), /snapping off/);
  assert.match(planHint({ tool: "splitter" }), /place a splitter · click an existing part/);
  assert.doesNotMatch(planHint({ tool: "door" }), /existing part/);
  assert.match(planHint({ tool: "dascable" }), /Backspace/);
  assert.match(planHint({ tool: "mirror" }), /Select the walls first/);
  assert.match(planHint({ tool: "unknown-tool" }), /V: back to Select/);
});

test("the shortcut sheet lists every single-key drawing shortcut", () => {
  const sheet = SHORTCUT_SECTIONS.flatMap(([, rows]) => rows.map(([keys]) => keys)).join(" | ");
  for (const key of ["V", "C", "Esc", "Backspace", "Shift", "Alt", "Ctrl + Z", "Ctrl + G", "?"]) assert.ok(sheet.includes(key), key);
  assert.ok(DRAWING_SHORTCUTS.some((s) => s.key === "V"));
});
