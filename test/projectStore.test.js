import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openProjectStore } from "../server/repositories/projectStore.js";

function fixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "planner-db-"));
  const options = {
    databaseFile: path.join(dir, "projects.sqlite"),
    legacyFile: path.join(dir, "projects.json"),
  };
  const handles = [];
  t.after(() => {
    for (const handle of handles.reverse()) handle.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    ...options,
    open() {
      const store = openProjectStore(options);
      handles.push(store);
      return store;
    },
    inspect() {
      const db = new DatabaseSync(options.databaseFile);
      handles.push(db);
      return db;
    },
  };
}
const project = (id = "p1") => ({
  id,
  name: "Office",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  plan: {
    floors: [{ id: "f1" }],
    rooms: [],
    images: { f1: "data:image/png;base64,AA==" },
    savedResults: {
      prediction: { jobId: "a" },
      optimization: {
        jobId: "b",
        runs: { 5: { jobId: "b" }, 2.4: { jobId: "c" } },
      },
    },
  },
});

test("legacy migration preserves complete plans and runs exactly once, even after deletion", (t) => {
  const f = fixture(t);
  const item = project();
  const original = JSON.stringify({ projects: [item] });
  writeFileSync(f.legacyFile, original);
  const store = f.open();
  assert.deepEqual(store.get(item.id), item);
  assert.equal(readFileSync(f.legacyFile, "utf8"), original);
  assert.deepEqual(store.list(), [
    {
      id: item.id,
      name: item.name,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      floorCount: 1,
      roomCount: 0,
      projectType: null,
      wifiCount: 0,
      cellularCount: 0,
    },
  ]);
  const db = f.inspect();
  assert.deepEqual(
    db
      .prepare("SELECT job_id FROM simulation_runs ORDER BY job_id")
      .all()
      .map((r) => r.job_id),
    ["a", "b", "c"],
  );
  assert.equal(store.delete(item.id), true);
  assert.equal(f.open().get(item.id), null);
});

test("malformed or duplicate legacy data rolls back the entire import and can be retried", (t) => {
  const f = fixture(t);
  writeFileSync(
    f.legacyFile,
    JSON.stringify({ projects: [project(), project()] }),
  );
  assert.throws(() => f.open(), /UNIQUE/);
  const db = f.inspect();
  assert.equal(db.prepare("SELECT count(*) AS n FROM projects").get().n, 0);
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM storage_metadata").get().n,
    0,
  );
  writeFileSync(f.legacyFile, "broken json");
  assert.throws(() => f.open(), SyntaxError);
  writeFileSync(f.legacyFile, JSON.stringify({ projects: [project()] }));
  assert.deepEqual(f.open().get("p1"), project());
});

test("global equipment catalogue stores immutable revisions and refuses stale writes", (t) => {
  const f = fixture(t), store = f.open();
  const first = store.saveEquipment({ id: "custom-split", category: "splitters", expectedRevision: 0,
    spec: { id: "custom-split", name: "2-way splitter", ways: 2, datasheetInsertionLossDb: 3.5, excessLossDb: 0.49 } });
  assert.equal(first.revision, 1);
  const second = store.saveEquipment({ id: "custom-split", category: "splitters", expectedRevision: 1,
    spec: { id: "custom-split", name: "2-way splitter Rev B", ways: 2, datasheetInsertionLossDb: 3.6, excessLossDb: 0.59 } });
  assert.equal(second.revision, 2);
  assert.equal(store.getEquipment("custom-split").revisions.length, 2);
  assert.throws(() => store.saveEquipment({ id: "custom-split", category: "splitters", expectedRevision: 1, spec: second.spec }), /changed since it was loaded/);
  assert.throws(() => store.saveEquipment({ id: "bad-split", category: "splitters", expectedRevision: 0,
    spec: { name: "Impossible low loss", ways: 4, datasheetInsertionLossDb: 2, excessLossDb: 0 } }), /theoretical division loss/);
});

test("CRUD persists across connections, updates only its project, and cascades child rows", (t) => {
  const f = fixture(t);
  const store = f.open();
  const second = f.open();
  store.create(project());
  second.create(project("p2"));
  const plan = {
    floors: [],
    rooms: [{ id: "r" }],
    savedResults: { prediction: "new-job" },
  };
  const saved = second.save("p1", {
    name: "Updated",
    plan,
    updatedAt: "2026-02-01",
  });
  assert.equal(saved.createdAt, project().createdAt);
  assert.deepEqual(store.get("p1").plan, plan);
  assert.deepEqual(store.get("p2"), project("p2"));
  assert.equal(store.list()[0].id, "p1");
  assert.equal(store.list()[0].roomCount, 1);
  assert.equal(
    store.save("missing", { name: "Missing", plan, updatedAt: "2026-02-01" }),
    null,
  );
  const db = f.inspect();
  assert.deepEqual(
    db
      .prepare("SELECT job_id FROM simulation_runs WHERE project_id = 'p1'")
      .all()
      .map((r) => r.job_id),
    ["new-job"],
  );
  assert.throws(
    () =>
      db.prepare("INSERT INTO project_plans VALUES ('missing', 1, '{}')").run(),
    /FOREIGN KEY/,
  );
  assert.equal(store.delete("p1"), true);
  assert.equal(store.delete("p1"), false);
  assert.equal(
    db
      .prepare(
        "SELECT count(*) AS n FROM project_plans WHERE project_id = 'p1'",
      )
      .get().n,
    0,
  );
  assert.equal(
    db
      .prepare(
        "SELECT count(*) AS n FROM simulation_runs WHERE project_id = 'p1'",
      )
      .get().n,
    0,
  );
  assert.equal(
    db.prepare("PRAGMA integrity_check").get().integrity_check,
    "ok",
  );
});

test("a failed plan write rolls back metadata and saved-result references", (t) => {
  const f = fixture(t);
  const store = f.open();
  store.create(project());
  const cyclicPlan = { floors: [], rooms: [] };
  cyclicPlan.self = cyclicPlan;
  assert.throws(
    () =>
      store.save("p1", {
        name: "Broken",
        plan: cyclicPlan,
        updatedAt: "later",
      }),
    /circular/i,
  );
  assert.deepEqual(store.get("p1"), project());
  assert.equal(
    f.inspect().prepare("SELECT count(*) AS n FROM simulation_runs").get().n,
    3,
  );
});

test("newer database schemas are rejected without being modified", (t) => {
  const f = fixture(t);
  const db = f.inspect();
  db.exec("PRAGMA user_version = 99");
  assert.throws(() => f.open(), /Unsupported project database version/);
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 99);
});

test("a save based on an older version is refused, so a stale window cannot overwrite newer work", (t) => {
  const store = fixture(t).open();
  const plan = { floors: [{ id: "f1", name: "F1", elevation: 0 }], rooms: [] };
  store.create({ id: "p", name: "P", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "v1", plan });
  // window A saves on top of v1: fine
  const a = store.save("p", { name: "P", plan, updatedAt: "v2", baseUpdatedAt: "v1" });
  assert.equal(a.updatedAt, "v2");
  // an import (no base) writes v3
  const newer = { ...plan, floors: [...plan.floors, { id: "f2", name: "F2", elevation: 3 }] };
  assert.equal(store.save("p", { name: "P", plan: newer, updatedAt: "v3" }).updatedAt, "v3");
  // window B still holds v1: refused, and told the stored version
  const stale = store.save("p", { name: "P", plan, updatedAt: "v4", baseUpdatedAt: "v1" });
  assert.equal(stale.conflict.updatedAt, "v3");
  assert.equal(store.get("p").plan.floors.length, 2);
});

test("radio unit choices added by users are saved for every project and survive a restart", (t) => {
  const f = fixture(t);
  const store = openProjectStore({ databaseFile: f.databaseFile, legacyFile: f.legacyFile });
  const empty = { operator: [], manufacturer: [], model: [], technology: [], band: [], frequency: [], bandwidth: [], connector: [], mimo: [] };
  assert.deepEqual(store.listRadioUnitOptions(), empty);
  store.addRadioUnitOption("operator", "  BSNL ");
  store.addRadioUnitOption("operator", "BSNL");
  store.addRadioUnitOption("frequency", "2350.0");
  store.addRadioUnitOption("band", "n258");
  assert.throws(() => store.addRadioUnitOption("frequency", "abc"), /MHz/);
  assert.throws(() => store.addRadioUnitOption("vendor", "X"), /Unknown/);
  assert.throws(() => store.addRadioUnitOption("operator", " "), /1 to 80/);
  store.close();
  const again = f.open();
  assert.deepEqual(again.listRadioUnitOptions(), { ...empty, operator: ["BSNL"], band: ["n258"], frequency: ["2350"] });
  assert.equal(again.deleteRadioUnitOption("band", "n258"), true);
  assert.deepEqual(again.listRadioUnitOptions().band, []);
});

test("a version 2 database gains the radio unit choices table and keeps its projects", (t) => {
  const f = fixture(t);
  const first = openProjectStore({ databaseFile: f.databaseFile, legacyFile: f.legacyFile });
  first.create({ id: "p", name: "P", createdAt: "a", updatedAt: "b", plan: { floors: [], rooms: [] } });
  const raw = new DatabaseSync(f.databaseFile);
  raw.exec("DROP TABLE radio_unit_options; PRAGMA user_version = 2;");
  raw.close();
  first.close();
  const store = f.open();
  assert.equal(f.inspect().prepare("PRAGMA user_version").get().user_version, 4);
  assert.equal(store.get("p").name, "P");
  store.addRadioUnitOption("technology", "5G NSA");
  assert.deepEqual(store.listRadioUnitOptions().technology, ["5G NSA"]);
});

test("a version 3 database keeps its radio unit choices when it gains the new lists, in one step", (t) => {
  const f = fixture(t);
  const first = openProjectStore({ databaseFile: f.databaseFile, legacyFile: f.legacyFile });
  first.create({ id: "p", name: "P", createdAt: "a", updatedAt: "b", plan: { floors: [], rooms: [] } });
  first.close();
  // rebuild the version 3 table as it was shipped, with values in two cases
  const raw = new DatabaseSync(f.databaseFile);
  raw.exec(`DROP TABLE radio_unit_options;
    CREATE TABLE radio_unit_options (
      kind TEXT NOT NULL CHECK(kind IN ('operator','technology','band','frequency')),
      value TEXT NOT NULL CHECK(length(trim(value)) > 0 AND length(value) <= 80),
      created_at TEXT NOT NULL, PRIMARY KEY(kind, value)) STRICT;
    INSERT INTO radio_unit_options VALUES ('operator','BSNL','2026-01-01'), ('operator','bsnl','2026-01-02'), ('frequency','2350','2026-01-01');
    PRAGMA user_version = 3;`);
  raw.close();
  const store = f.open();
  assert.equal(f.inspect().prepare("PRAGMA user_version").get().user_version, 4);
  assert.deepEqual(store.listRadioUnitOptions().operator, ["BSNL"]);
  assert.deepEqual(store.listRadioUnitOptions().frequency, ["2350"]);
  assert.equal(store.get("p").name, "P");
  store.addRadioUnitOption("manufacturer", "Acme Radio");
  store.addRadioUnitOption("bandwidth", "20.0");
  assert.deepEqual(store.listRadioUnitOptions().bandwidth, ["20"]);
  assert.throws(() => store.addRadioUnitOption("bandwidth", "-5"), /bandwidth/);
});

test("saved radio unit choices can be renamed and deleted without changing saved projects", (t) => {
  const store = fixture(t).open();
  const plan = { floors: [{ id: "f" }], rooms: [], sources: [{ id: "bts", kind: "das", dasType: "source", floorId: "f",
    radioUnits: [{ id: "ru-1", name: "RU1", operator: "BSNL", manufacturer: "Acme" }] }] };
  store.create({ id: "p", name: "P", createdAt: "a", updatedAt: "b", plan });
  store.addRadioUnitOption("operator", "BSNL");
  store.addRadioUnitOption("operator", "bsnl"); // the same value in another case is not added twice
  store.addRadioUnitOption("operator", "Other Op");
  store.addRadioUnitOption("manufacturer", "Acme");
  assert.deepEqual(store.listRadioUnitOptions().operator, ["BSNL", "Other Op"]);
  assert.deepEqual(store.renameRadioUnitOption("operator", "BSNL", "BSNL Mobile").operator, ["BSNL Mobile", "Other Op"]);
  assert.throws(() => store.renameRadioUnitOption("operator", "Other Op", "bsnl mobile"), /already/);
  assert.throws(() => store.renameRadioUnitOption("operator", "Missing", "X"), /not in the saved list/);
  assert.throws(() => store.renameRadioUnitOption("operator", "Other Op", " "), /1 to 80/);
  assert.equal(store.deleteRadioUnitOption("manufacturer", "Acme"), true);
  assert.equal(store.deleteRadioUnitOption("manufacturer", "Acme"), false);
  assert.equal(store.deleteRadioUnitOption("nonsense", "Acme"), false);
  // the project still holds the values it was saved with
  assert.deepEqual(store.get("p").plan.sources[0].radioUnits[0], plan.sources[0].radioUnits[0]);
});

test("a failed version 4 migration rolls back and leaves the version 3 database untouched", (t) => {
  const f = fixture(t);
  openProjectStore({ databaseFile: f.databaseFile, legacyFile: f.legacyFile }).close();
  const raw = new DatabaseSync(f.databaseFile);
  raw.exec(`DROP TABLE radio_unit_options;
    CREATE TABLE radio_unit_options (kind TEXT NOT NULL, value TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(kind, value)) STRICT;
    INSERT INTO radio_unit_options VALUES ('operator','BSNL','2026-01-01');
    CREATE TABLE radio_unit_options_v4 (blocked INTEGER) STRICT;
    PRAGMA user_version = 3;`);
  raw.close();
  assert.throws(() => openProjectStore({ databaseFile: f.databaseFile, legacyFile: f.legacyFile }), /already exists/);
  const db = f.inspect();
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 3);
  assert.deepEqual(db.prepare("SELECT value FROM radio_unit_options").all().map((r) => r.value), ["BSNL"]);
});
