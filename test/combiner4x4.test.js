import { test } from "node:test";
import assert from "node:assert/strict";
import { componentPorts, portIndex } from "../src/infra/cellular/physicalPorts.js";

// The built-in 4x4 combiner feeds four risers (as the terrace POI of a multi-operator DAS).
const plan = (cables) => ({
  floors: [{ id: "t", name: "terrace", elevation: 25.6 }, { id: "f8", name: "Level 8", elevation: 22.4 }],
  sources: [
    { id: "cb", kind: "das", dasType: "combiner", partId: "cm44", name: "CB1", floorId: "t", x: 0, z: 0 },
    { id: "cp1", kind: "das", dasType: "coupler", partId: "c10", name: "CP1", floorId: "f8", x: 0, z: 0 },
    { id: "cp2", kind: "das", dasType: "coupler", partId: "c10", name: "CP2", floorId: "f8", x: 1, z: 0 },
  ],
  cellular: { carriers: [], cables },
});

test("the 4x4 combiner has four inputs and four outputs", () => {
  const ports = componentPorts(plan([]), plan([]).sources[0]);
  assert.deepEqual(ports.map((p) => `${p.name}:${p.direction}`), ["In 1:in", "In 2:in", "In 3:in", "In 4:in", "Out 1:out", "Out 2:out", "Out 3:out", "Out 4:out"]);
});

test("a cable saved on its old single output keeps working on Out 1; a second riser takes Out 2", () => {
  const p = plan([
    { id: "k1", from: "cb", port: "out", to: "cp1", cableId: "7/8" },
    { id: "k2", from: "cb", port: "out2", to: "cp2", cableId: "1/2" },
  ]);
  const ends = portIndex(p).ends;
  assert.equal(ends.get("k1").from.port.name, "Out 1");
  assert.equal(ends.get("k2").from.port.name, "Out 2");
  assert.ok(!["missing-port", "invalid-direction"].includes(ends.get("k1").from.status));
});
