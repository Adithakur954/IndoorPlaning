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

test("riser runs to lower floors leave the bottom, numbered nearest first; other outputs leave the right side", () => {
  const items = new Map([
    ["a", { floorId: "roof" }], ["b", { floorId: "roof" }],
    ["c", { floorId: "ground" }], ["d", { floorId: "second" }], ["e", { floorId: "roof" }], ["u", { floorId: "top" }],
  ]);
  const positions = new Map([
    ["a", { x: 200, y: 100 }], ["b", { x: 200, y: 180 }], ["c", { x: 900, y: 400 }],
    ["d", { x: 200, y: 250 }], ["e", { x: 500, y: 100 }], ["u", { x: 500, y: 10 }],
  ]);
  const lanes = schematicWireLanes([
    wire("same", "a", "e"), wire("far", "a", "c"), wire("straight", "a", "d"), wire("up", "a", "u"), wire("other", "b", "c"),
  ], positions, items);
  assert.equal(lanes.get("straight").down, true);
  assert.equal(lanes.get("straight").downIndex, 0, "the run straight below comes first");
  assert.equal(lanes.get("far").downIndex, 1);
  assert.equal(lanes.get("far").downCount, 2);
  assert.equal(lanes.get("same").cross, false);
  assert.equal(lanes.get("same").down, undefined);
  // a cable to a floor drawn above still runs in a shaft lane beside the column
  assert.equal(lanes.get("up").cross, true);
  assert.ok(lanes.get("up").lane > 0);
  assert.notEqual(lanes.get("same").outputIndex, lanes.get("up").outputIndex);
  assert.equal(lanes.get("other").downIndex, 0);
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
