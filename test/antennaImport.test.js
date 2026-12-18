import { test } from "node:test";
import assert from "node:assert/strict";
import { importAntennaModels, projectAntennaModels, reassignAntennas } from "../src/infra/cellular/antennaImport.js";
import { antennaModels } from "../src/infra/cellular/model.js";
import { eirpPlan } from "./helpers/eirpPlans.js";

const withModel = (plan, id, extra = {}) => {
  const base = Object.values(antennaModels(plan)).find((m) => m.type === "omni") || Object.values(antennaModels(plan))[0];
  const entry = { ...structuredClone(base), id, name: `Copy ${id}`, model: `M-${id}`, ...extra };
  return { ...plan, cellular: { ...plan.cellular, catalogue: { ...(plan.cellular.catalogue || {}), antennas: { ...(plan.cellular.catalogue?.antennas || {}), [id]: entry } } } };
};
const pattern = { file: "a.msi", name: "a.msi", freqMHz: 1800, gainDbi: 4, horizontal: [[0, 0]], vertical: [[0, 0]] };

test("models are copied with their pattern files and the pattern choice", () => {
  let other = withModel(eirpPlan(), "frog", { patternFiles: [pattern] });
  other = { ...other, cellular: { ...other.cellular, settings: { ...(other.cellular.settings || {}), patternChoice: { frog: "uploaded" } } } };
  const listed = projectAntennaModels(other);
  assert.deepEqual(listed.map((m) => [m.id, m.patterns, m.choice]), [["frog", 1, "uploaded"]]);
  const out = importAntennaModels(eirpPlan(), other, ["frog"], { projectName: "Other" });
  assert.deepEqual(out.added, ["Copy frog"]);
  const m = antennaModels(out.plan).frog;
  assert.equal(m.patternFiles.length, 1);
  assert.equal(m.patternChoice, "uploaded");
  assert.equal(out.plan.cellular.catalogue.antennas.frog.importedFrom.project, "Other");
  // the copy is independent of the other project
  out.plan.cellular.catalogue.antennas.frog.patternFiles[0].gainDbi = 99;
  assert.equal(other.cellular.catalogue.antennas.frog.patternFiles[0].gainDbi, 4);
  // importing again replaces
  assert.deepEqual(importAntennaModels(out.plan, other, ["frog"]).replaced, ["Copy frog"]);
});

test("antennas switch to a model in one step, by model and floor", () => {
  const plan = withModel(eirpPlan(), "frog");
  const n = plan.sources.filter((s) => s.kind === "cellular").length;
  const out = reassignAntennas(plan, { toModelId: "frog" });
  assert.equal(out.count, n);
  assert.ok(out.plan.sources.filter((s) => s.kind === "cellular").every((s) => s.antennaModelId === "frog"));
  assert.equal(reassignAntennas(plan, { toModelId: "frog", floorId: "nowhere" }).count, 0);
  assert.match(reassignAntennas(plan, { toModelId: "" }).error, /Choose/);
});
