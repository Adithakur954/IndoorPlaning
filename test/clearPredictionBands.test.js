import "./helpers/jsx.js";
import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { clearBandFloors } from "../src/infra/cellular/runFloors.js";

const floors = (...ids) => ids.map((floorId) => ({ floorId, jobId: "j", file: `${floorId}.json` }));
const saved = () => ({
  carrierId: "n78",
  jobId: "job-n78",
  runs: {
    n78: { jobId: "job-n78", finishedAt: "2026-12-25T10:00:00Z", floors: floors("f1", "f2") },
    b41: { jobId: "job-b41", finishedAt: "2026-12-25T09:00:00Z", floors: floors("f1", "f2") },
  },
});

test("clearing one band on one floor keeps that band's other floors and every other band", () => {
  const out = clearBandFloors(saved(), ["f1"], ["n78"]);
  assert.deepEqual(out.runs.n78.floors.map((f) => f.floorId), ["f2"]);
  assert.deepEqual(out.runs.b41.floors.map((f) => f.floorId), ["f1", "f2"]);
  assert.equal(out.carrierId, "n78");
});

test("a band cleared on every floor is dropped; the band shown moves to one that is left", () => {
  const out = clearBandFloors(saved(), ["f1", "f2"], ["n78"]);
  assert.equal(out.runs.n78, undefined);
  assert.deepEqual(Object.keys(out.runs), ["b41"]);
  assert.equal(out.carrierId, "b41");
  assert.equal(out.jobId, "job-b41");
});

test("no band chosen means every band; nothing left gives null", () => {
  const one = clearBandFloors(saved(), ["f1"]);
  assert.deepEqual(Object.values(one.runs).map((r) => r.floors.map((f) => f.floorId)), [["f2"], ["f2"]]);
  assert.equal(clearBandFloors(saved(), ["f1", "f2"]), null);
});

test("runs saved before runs listed their floors use the floor list from the job", () => {
  const old = { carrierId: "n78", runs: { n78: { jobId: "job-n78" } } };
  const out = clearBandFloors(old, ["f1"], ["n78"], { n78: floors("f1", "f2") });
  assert.deepEqual(out.runs.n78.floors.map((f) => f.floorId), ["f2"]);
});

test("the clear prediction dialog offers a tick box for every band, all ticked", async () => {
  const { default: ClearFloorDialog } = await import("../src/components/planner/ClearFloorDialog.jsx");
  const html = renderToStaticMarkup(React.createElement(ClearFloorDialog, {
    kind: "prediction", floor: { id: "f1", name: "Ground" }, floorCount: 2, onClear() {}, onClose() {},
    bands: [{ id: "n78", label: "NR n78 3500 MHz", floorIds: ["f1", "f2"] }, { id: "b41", label: "LTE B41 2500 MHz", floorIds: ["f2"] }],
  }));
  assert.match(html, /data-clear-bands/);
  assert.match(html, /NR n78 3500 MHz/);
  assert.match(html, /LTE B41 2500 MHz/);
  assert.equal((html.match(/data-clear-band="/g) || []).length, 2);
  assert.equal((html.match(/<input type="checkbox" data-clear-band="[^"]+" checked=""/g) || []).length, 2);
  // counts follow the ticked bands: one map on Ground, three in the building
  assert.match(html, /Ground — 1 floor map/);
  assert.match(html, /Whole building \(2 floors\) — 3 floor maps/);
});
