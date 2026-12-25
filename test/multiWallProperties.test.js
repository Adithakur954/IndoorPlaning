// Several walls selected: the Properties tab offers their material, thickness
// and height, shown as "Mixed" while they differ, and passes a change on for all.
import "./helpers/jsx.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { initialPlan } from "../src/models/plan.js";

const { default: PropertiesRibbon } = await import("../src/components/planner/PropertiesRibbon.jsx");
const Group = ({ label, children }) => React.createElement("section", { "data-group": label }, children);
const Action = ({ label }) => React.createElement("button", null, label);

test("a multi-selection of walls shows editable wall material, thickness and height", () => {
  const walls = [
    { id: "a", floorId: "f", x1: 0, z1: 0, x2: 5, z2: 0, material: "brick", height: 3 },
    { id: "b", floorId: "f", x1: 5, z1: 0, x2: 5, z2: 4, material: "concrete", height: 3, thickness: 0.3 },
  ];
  const plan = { ...initialPlan(), floors: [{ id: "f", name: "L1", elevation: 0 }], interiorWalls: walls };
  const actions = { selectedWalls: () => ({ walls, rooms: [] }), editWalls() {}, rotate() {}, duplicate() {}, group() {}, remove() {} };
  const html = renderToStaticMarkup(React.createElement(PropertiesRibbon, {
    context: { kind: "multiple", items: walls.map((w) => ({ type: "wall", id: w.id })) },
    plan, projectName: "x", mutate() {}, edit() {}, Group, Action, actions,
  }));
  assert.match(html, /data-group="Walls \(2\)"/);
  assert.match(html, /<option value="" selected="">Mixed<\/option>/);
  assert.match(html, /Thickness \(mixed\)/);
  assert.match(html, />Height \(m\)</);
  assert.doesNotMatch(html, /ribbon-property-value"><span>Material/);
});
