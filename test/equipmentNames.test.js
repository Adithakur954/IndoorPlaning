import assert from "node:assert/strict";
import test from "node:test";
import { BUILDING_EQUIPMENT_NAMES, syncEquipmentNames } from "../src/infra/cellular/equipmentNames.js";

const antenna = (id, floorId, name) => ({ id, floorId, name, kind: "cellular" });
const plan = {
  equipmentNaming: BUILDING_EQUIPMENT_NAMES,
  floors: [{ id: "B", elevation: -3 }, { id: "G", elevation: 0 }, { id: "1", elevation: 3 }],
  sources: [antenna("a", "1", "A8"), antenna("b", "G", "GF-A25"), antenna("c", "B", "A8"),
    antenna("d", "G", "GF-A2"), { id: "cp", kind: "das", dasType: "coupler", floorId: "1", name: "1F-CP79" }],
};

test("initial numbering follows floors and preserves original names by device ID", () => {
  const numbered = syncEquipmentNames(null, plan);
  assert.deepEqual(numbered.sources.map((source) => source.name), ["A3", "A2", "A4", "A1", "CP1"]);
  assert.deepEqual(numbered.sources.map((source) => source.originalName), plan.sources.map((source) => source.name));
  assert.deepEqual(syncEquipmentNames(null, { ...plan, sources: plan.sources.toReversed() }).sources.toReversed(), numbered.sources);
});

test("new and copied equipment append to the sequence after moves, reordering and deletions", () => {
  const numbered = syncEquipmentNames(null, plan);
  const next = syncEquipmentNames(numbered, {
    ...numbered,
    sources: [{ ...numbered.sources[0], floorId: "G", name: "A1" }, numbered.sources[3],
      antenna("new", "G", "A1"), { ...numbered.sources[3], id: "copy" }],
  });
  assert.deepEqual(next.sources.map((source) => source.name), ["A3", "A1", "A6", "A5"]);
  assert.equal(next.equipmentSequence.A, 6);
  assert.equal(next.sources[0].originalName, "A8");
});
