import test from "node:test";
import assert from "node:assert/strict";
import { withLibraryAntennas, saveAntennaToLibrary, librarySpecOf } from "../src/infra/cellular/antennaLibrary.js";
import { withPatterns, withActivePattern, withoutPattern } from "../src/infra/cellular/patternUpload.js";
import { patternFileFor } from "../src/infra/cellular/antennaPattern.js";
import { antennaModels } from "../src/infra/cellular/model.js";

const file = (name, freqMHz, uploadedAt = "2026-01-01") => ({ file: name, freqMHz, gainDbi: 4, horizontal: [], vertical: [], uploadedAt });
const emptyPlan = () => ({ floors: [], sources: [], cellular: {} });

test("a new upload at the same frequency keeps the old file, unused, until it is removed", () => {
  let { entry, keptOlder } = withPatterns({ id: "m", patternFiles: [] }, [file("old.msi", 2140)], "t1");
  ({ entry, keptOlder } = withPatterns(entry, [file("new.msi", 2140)], "t2"));
  assert.deepEqual(keptOlder, ["old.msi"]);
  assert.equal(entry.patternFiles.length, 2);
  assert.equal(patternFileFor(entry, 2140).file, "new.msi");
  entry = withActivePattern(entry, "old.msi");
  assert.equal(patternFileFor(entry, 2140).file, "old.msi");
  entry = withoutPattern(entry, "old.msi"); // removing the used one: the other takes over
  assert.equal(patternFileFor(entry, 2140).file, "new.msi");
  // the same file name uploaded again updates itself
  const again = withPatterns(entry, [file("new.msi", 2140)], "t3");
  assert.deepEqual(again.replaced, ["new.msi"]);
  assert.equal(again.entry.patternFiles.length, 1);
});

test("a pattern saved to the library appears in a new project, on the built-in model too", () => {
  const omni = antennaModels(emptyPlan())["builtin-omni-siso"];
  const spec = librarySpecOf({ ...omni, patternFiles: [file("omni2140.msi", 2140)] });
  const items = [
    { id: spec.id, category: "antennas", revision: 1, spec },
    { id: "vendor-x", category: "antennas", revision: 2, spec: { id: "vendor-x", modelId: "vendor-x", name: "Vendor X", type: "panel", bands: [{ fromMHz: 1700, toMHz: 2700, gainDbi: 8 }], patternFiles: [file("x.msi", 1800)] } },
    { id: "s2", category: "splitters", revision: 1, spec: { name: "2-way" } },
  ];
  const { plan, added } = withLibraryAntennas(emptyPlan(), items);
  assert.equal(added.length, 2);
  const models = antennaModels(plan);
  assert.equal(patternFileFor(models["builtin-omni-siso"], 2140).file, "omni2140.msi");
  assert.equal(models["vendor-x"].name, "Vendor X");
  // opening again adds nothing
  assert.equal(withLibraryAntennas(plan, items).added.length, 0);
});

test("a library file never displaces the file a project already uses", () => {
  const plan = { ...emptyPlan(), cellular: { catalogue: { antennas: { m: { id: "m", name: "M", bands: [{ fromMHz: 2000, toMHz: 2300, gainDbi: 4 }], patternFiles: [file("mine.msi", 2140)] } } } } };
  const items = [{ id: "m", category: "antennas", revision: 1, spec: { id: "m", modelId: "m", name: "M", patternFiles: [file("lib.msi", 2140)] } }];
  const next = withLibraryAntennas(plan, items).plan;
  const m = antennaModels(next).m;
  assert.equal(m.patternFiles.length, 2);
  assert.equal(patternFileFor(m, 2140).file, "mine.msi");
});

test("saving to the library merges files and removes only the file deleted", async () => {
  let stored = { revision: 3, spec: { id: "m", patternFiles: [file("a.msi", 900), file("b.msi", 2140)] } };
  const calls = [];
  const api = async (url, opts) => {
    if (!opts) return stored;
    const body = JSON.parse(opts.body);
    calls.push(body);
    stored = { revision: body.expectedRevision + 1, spec: body.spec };
    return stored;
  };
  await saveAntennaToLibrary(api, { id: "m", name: "M", patternFiles: [file("c.msi", 1800)] }, { removed: ["a.msi"] });
  assert.equal(calls[0].expectedRevision, 3);
  assert.deepEqual(stored.spec.patternFiles.map((p) => p.file).sort(), ["b.msi", "c.msi"]);
  // a 404 creates the record
  const created = [];
  await saveAntennaToLibrary(async (url, opts) => { if (!opts) { const e = new Error("nf"); e.status = 404; throw e; } created.push(JSON.parse(opts.body)); }, { id: "new one", name: "N" });
  assert.equal(created[0].expectedRevision, 0);
  assert.equal(created[0].spec.id, "new-one");
});
