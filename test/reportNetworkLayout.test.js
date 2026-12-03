import test from "node:test";
import assert from "node:assert/strict";
import { sourceNetworkLayouts } from "../src/infra/cellular/reportNetworkLayout.js";

const node = (id, dasType = undefined, kind = "das") => ({ id, kind, dasType, floorId: "f1", name: id });
const cable = (id, from, to, port = "out1") => ({ id, from, to, port, length: 12.5, estimated: false });

test("source graph retains configured branches, ports and shared physical nodes", () => {
  const nodes = [node("bts", "source"), node("comb", "combiner"), node("split", "splitter"), node("a1", null, "cellular"), node("a2", null, "cellular")];
  const result = sourceNetworkLayouts(nodes, [cable("c1", "bts", "comb"), cable("c2", "comb", "split"), cable("c3", "split", "a1", "out1"), cable("c4", "split", "a2", "out2")]);
  assert.equal(result.layouts.length, 1);
  assert.deepEqual(result.layouts[0].nodes.map((n) => n.id), ["bts", "comb", "split", "a1", "a2"]);
  assert.equal(result.layouts[0].edges.find((e) => e.id === "c4").outputLabel, "Out 2");
  assert.equal(result.layouts[0].terminals.length, 2);
  assert.deepEqual(result.layouts[0].terminals.map((antenna) => antenna.id), ["a1", "a2"]);
  assert.equal(result.layouts[0].terminals.every((antenna) => typeof antenna === "object"), true);
  assert.deepEqual(result.networks[0].terminals.map((antenna) => antenna.id), ["a1", "a2"]);
  assert.deepEqual(result.disconnected, []);
});

test("coupler through and tap are preserved and disconnected antennas are reported", () => {
  const nodes = [node("bts", "source"), node("coupler", "coupler"), node("a1", null, "cellular"), node("a2", null, "cellular"), node("a3", null, "cellular")];
  const result = sourceNetworkLayouts(nodes, [cable("through", "bts", "coupler"), cable("tap", "coupler", "a1", "tap"), cable("pass", "coupler", "a2", "through")]);
  const edges = result.layouts[0].edges;
  assert.equal(edges.find((e) => e.id === "tap").outputLabel, "Tap");
  assert.equal(edges.find((e) => e.id === "pass").outputLabel, "Through");
  assert.equal(result.disconnected.some((n) => n.id === "a3"), true);
});

test("multiple BTS inputs to one shared combiner stay in one physical network layout", () => {
  const nodes = [node("bts-1", "source"), node("bts-2", "source"), node("comb", "combiner"), node("a1", null, "cellular")];
  const result = sourceNetworkLayouts(nodes, [cable("c1", "bts-1", "comb"), cable("c2", "bts-2", "comb"), cable("c3", "comb", "a1")]);
  assert.equal(result.layouts.length, 2, "source-specific traversal remains available for sector allocation");
  assert.equal(result.networks.length, 1, "the drawing merges traces sharing a physical component");
  assert.deepEqual(result.networks[0].sources.map((source) => source.id), ["bts-1", "bts-2"]);
  assert.deepEqual(result.networks[0].multiInput, ["comb"]);
  assert.equal(result.networks[0].edges.length, 3);
  assert.equal(result.networks[0].nodes.filter((part) => part.id === "comb").length, 1);
});

test("cycle nodes and unresolved endpoint cables remain visible to report diagnostics", () => {
  const nodes = [node("bts", "source"), node("p1", "splitter"), node("p2", "coupler")];
  const result = sourceNetworkLayouts(nodes, [cable("a", "bts", "p1"), cable("b", "p1", "p2"), cable("c", "p2", "p1"), cable("bad", "ghost", "p2")]);
  assert.deepEqual(result.layouts[0].cyclic, ["p1", "p2"]);
  assert.deepEqual(result.invalidEdges.map((e) => e.id), ["bad"]);
});

test("large antenna inventories count reached antenna records instead of terminal IDs", () => {
  const antennas = Array.from({ length: 127 }, (_, i) => node(`antenna-${i + 1}`, null, "cellular"));
  const parts = [node("bts", "source"), node("splitter", "splitter"), ...antennas];
  const cables = [cable("head", "bts", "splitter"), ...antennas.map((antenna, i) => cable(`branch-${i + 1}`, "splitter", antenna.id, `out${i + 1}`))];
  const graph = sourceNetworkLayouts(parts, cables);
  assert.equal(graph.layouts[0].terminals.length, 127);
  assert.equal(graph.layouts[0].terminals.every((antenna) => antenna.kind === "cellular"), true);
});
