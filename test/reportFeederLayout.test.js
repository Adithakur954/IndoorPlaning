import test from "node:test";
import assert from "node:assert/strict";
import { layoutFeederNetwork } from "../src/infra/cellular/reportFeederLayout.js";

test("feeder layout reserves endpoint rows, paginates by required height, and keeps authoritative edges", () => {
  const nodes = [{ id: "bts", kind: "das", dasType: "source", floorId: "roof" },
    { id: "c1", kind: "das", dasType: "coupler", floorId: "roof" },
    ...Array.from({ length: 25 }, (_, i) => ({ id: `a${i}`, kind: "cellular", floorId: "f1", name: `A${i + 1}` }))];
  const edges = [{ id: "e0", from: "bts", to: "c1", port: "out" },
    ...nodes.slice(2).map((node, i) => ({ id: `e${i + 1}`, from: "c1", to: node.id, port: `out${i + 1}` }))];
  const network = { index: 2, nodes, edges, terminals: nodes.slice(2), columns: [[nodes[0]], [nodes[1]], nodes.slice(2)] };
  const result = layoutFeederNetwork(network, [{ id: "roof", elevation: 30 }, { id: "f1", elevation: 0 }], { antennaRowsPerPage: 10 });
  assert.equal(result.pages.length, 3);
  assert.deepEqual(result.pages.flatMap((page) => page.endpoints.map((node) => node.id)), nodes.slice(2).map((node) => node.id));
  for (const page of result.pages) {
    assert.equal(page.validation.valid, true, page.validation.errors.join("; "));
    assert.ok(page.routes.every(({ edge }) => edges.includes(edge)));
    assert.ok(page.nodes.filter(({ node }) => node.kind === "cellular").length <= 10);
  }
});
