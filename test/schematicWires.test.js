import assert from "node:assert/strict";
import test from "node:test";
import { schematicFeeds, schematicTrace, schematicWireLanes } from "../src/infra/cellular/schematicWires.js";

const wire = (id, from, to) => ({ id, from, to });

test("shaft feeds follow the upstream BTS even when only the lower branches are shown", () => {
  const sources = [
    { id: "s1", dasType: "source" },
    { id: "s2", dasType: "source" },
    { id: "combiner" },
    { id: "shaft" },
    { id: "antenna" },
    { id: "unfed" },
  ];
  const cables = [wire("a", "s1", "combiner"), wire("b", "combiner", "shaft"), wire("c", "s2", "antenna")];
  const { nodeFeeds, cableFeeds, feeds } = schematicFeeds(sources, cables);
  assert.deepEqual([...nodeFeeds.get("shaft")], ["s1"]);
  assert.deepEqual([...cableFeeds.get("c")], ["s2"]);
  assert.equal(nodeFeeds.has("unfed"), false);
  assert.notEqual(feeds[0].color, feeds[1].color);
});

test("feeds that leave the same schematic column get distinct shaft lanes", () => {
  const items = new Map([
    ["a", { floorId: "roof" }], ["b", { floorId: "roof" }],
    ["c", { floorId: "ground" }], ["d", { floorId: "second" }], ["e", { floorId: "roof" }],
  ]);
  const positions = new Map([
    ["a", { x: 200, y: 10 }], ["b", { x: 200, y: 80 }], ["c", { x: 500, y: 400 }],
    ["d", { x: 500, y: 250 }], ["e", { x: 500, y: 10 }],
  ]);
  const lanes = schematicWireLanes([
    wire("same", "a", "e"), wire("cross1", "a", "c"), wire("cross2", "b", "d"),
  ], positions, items);
  assert.notEqual(lanes.get("cross1").lane, lanes.get("cross2").lane);
  assert.equal(lanes.get("same").cross, false);
  assert.notEqual(lanes.get("same").outputIndex, lanes.get("cross1").outputIndex);
});

test("tracing a shaft shows the feed and its branches without highlighting sibling shafts", () => {
  const cables = [
    wire("source", "bts", "combiner"), wire("selected", "combiner", "shaft"),
    wire("branch", "shaft", "antenna"), wire("sibling", "combiner", "other shaft"),
  ];
  for (const selected of [{ type: "part", id: "shaft" }, { type: "cable", id: "selected" }]) {
    const trace = schematicTrace(cables, selected);
    assert.deepEqual(trace.wireIds, new Set(["source", "selected", "branch"]));
    assert.equal(trace.nodeIds.has("other shaft"), false);
  }
});
