// The Design plan's notes: "estimated cable route height" (no mounting height
// set) is one information line, not a list of warnings; real problems stay.
import "./helpers/jsx.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";
import { designPlanNotices } from "../src/infra/cellular/designPlanView.js";

const budget = {
  antennas: {},
  nodeInputDbm: {},
  cables: {},
  errors: [],
  warnings: ["A1: estimated cable route height", "A2: estimated cable route height", "A6: estimated cable route height", "SP8: estimated cable route height"],
};

test("estimated route heights become one information line", () => {
  const n = designPlanNotices(budget);
  assert.deepEqual(n.problems, []);
  assert.match(n.info, /^4 cable lengths use the default mounting height/);
  assert.equal(designPlanNotices({ errors: [], warnings: ["SP8: estimated cable route height"] }).info.startsWith("1 cable length uses"), true);
});

test("errors and other warnings are still listed", () => {
  const n = designPlanNotices({ errors: ["CP1: no input"], warnings: ["A1: estimated cable route height", "SP6: Out 2 is not connected"] });
  assert.deepEqual(n.problems, ["CP1: no input", "SP6: Out 2 is not connected"]);
  assert.equal(designPlanNotices(null).info, "");
});

test("the Design plan shows no warning box for estimated heights, only the note", async () => {
  const DasSchematic = (await import("../src/components/planner/DasSchematic.jsx")).default;
  const plan = {
    floors: [{ id: "f1", name: "Level 1", elevation: 0 }],
    rooms: [], sources: [
      { id: "sp", name: "SP8", kind: "das", dasType: "splitter", partId: "s3", floorId: "f1", x: 1, z: 1 },
      { id: "a1", name: "A1", kind: "cellular", floorId: "f1", x: 4, z: 1 },
    ],
    cellular: { cables: [{ id: "c1", from: "sp", port: "out1", to: "a1", toPort: "ant", cableId: "1/2" }] },
  };
  const render = (b) => renderToString(React.createElement(DasSchematic, { plan, mutate() {}, uid: () => "x", carrier: null, budget: b, onOpenFloor() {}, setMessage() {} }));
  const html = render(budget);
  assert.doesNotMatch(html, /das-schematic-warnings/);
  assert.doesNotMatch(html, /estimated cable route height/);
  assert.match(html, /das-schematic-info[^>]*>4 cable lengths use the default mounting height/);
  assert.match(render({ antennas: {}, nodeInputDbm: {}, cables: {}, errors: ["CP1: no input"], warnings: [] }), /das-schematic-warnings.*CP1: no input/s);
});
