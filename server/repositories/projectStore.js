import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

export const validPlan = (plan) =>
  Boolean(
    plan &&
    typeof plan === "object" &&
    !Array.isArray(plan) &&
    Array.isArray(plan.floors) &&
    Array.isArray(plan.rooms),
  );

// the drop-down lists of the BTS radio unit form whose values users add
// (src/infra/cellular/radioUnits.js RU_OPTION_KINDS)
export const RADIO_UNIT_OPTION_KINDS = ["operator", "manufacturer", "model", "technology", "band", "frequency", "bandwidth", "connector", "mimo"];
const NUMERIC_OPTION_KINDS = ["frequency", "bandwidth"];

function cleanOption(kind, value) {
  const text = String(value ?? "").trim();
  if (!RADIO_UNIT_OPTION_KINDS.includes(kind)) throw new Error("Unknown radio unit option list.");
  if (!text || text.length > 80) throw new Error("Enter a value of 1 to 80 characters.");
  if (!NUMERIC_OPTION_KINDS.includes(kind)) return text;
  const number = Number(text);
  if (!Number.isFinite(number) || number <= 0 || number > 100000)
    throw new Error(kind === "frequency" ? "A frequency is a number of MHz above 0." : "A bandwidth is a number of MHz above 0.");
  return String(number);
}

// Portable schema: the future Tauri backend can open this same database.
export function openProjectStore({ databaseFile, legacyFile }) {
  mkdirSync(path.dirname(databaseFile), { recursive: true });
  const db = new DatabaseSync(databaseFile, { timeout: 5000 });
  const transaction = (action) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  try {
    db.exec(
      "PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;",
    );
    transaction(() => {
      const version = db.prepare("PRAGMA user_version").get().user_version;
      if (version > 4)
        throw new Error(`Unsupported project database version: ${version}`);
      if (version === 0)
        db.exec(`
        CREATE TABLE storage_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL CHECK(length(trim(name)) > 0),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          floor_count INTEGER NOT NULL CHECK(floor_count >= 0),
          room_count INTEGER NOT NULL CHECK(room_count >= 0)
        ) STRICT;
        CREATE INDEX projects_updated_at ON projects(updated_at DESC, id);
        CREATE TABLE project_plans (
          project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
          schema_version INTEGER NOT NULL DEFAULT 1 CHECK(schema_version > 0),
          plan_json TEXT NOT NULL CHECK(json_valid(plan_json))
        ) STRICT;
        CREATE TABLE simulation_runs (
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          slot TEXT NOT NULL,
          job_id TEXT NOT NULL,
          PRIMARY KEY(project_id, slot, job_id)
        ) STRICT;
        CREATE INDEX simulation_runs_job_id ON simulation_runs(job_id);
        PRAGMA user_version = 1;
      `);
      if ((db.prepare("PRAGMA user_version").get().user_version) === 1) {
        db.exec(`
          CREATE TABLE equipment_catalogue (
            id TEXT PRIMARY KEY,
            category TEXT NOT NULL CHECK(category IN ('antennas','cables','couplers','splitters','inline','risers')),
            name TEXT NOT NULL CHECK(length(trim(name)) > 0),
            revision INTEGER NOT NULL CHECK(revision > 0),
            spec_json TEXT NOT NULL CHECK(json_valid(spec_json)),
            updated_at TEXT NOT NULL
          ) STRICT;
          CREATE TABLE equipment_catalogue_revisions (
            equipment_id TEXT NOT NULL REFERENCES equipment_catalogue(id) ON DELETE CASCADE,
            revision INTEGER NOT NULL,
            spec_json TEXT NOT NULL CHECK(json_valid(spec_json)),
            saved_at TEXT NOT NULL,
            PRIMARY KEY(equipment_id, revision)
          ) STRICT;
          PRAGMA user_version = 2;
        `);
      }
      // the choices of the radio unit form (operator, technology, band,
      // frequency) that users added; shared by every project
      if ((db.prepare("PRAGMA user_version").get().user_version) === 2) {
        db.exec(`
          CREATE TABLE radio_unit_options (
            kind TEXT NOT NULL CHECK(kind IN ('operator','technology','band','frequency')),
            value TEXT NOT NULL CHECK(length(trim(value)) > 0 AND length(value) <= 80),
            created_at TEXT NOT NULL,
            PRIMARY KEY(kind, value)
          ) STRICT;
          PRAGMA user_version = 3;
        `);
      }
      // more option lists (manufacturer, model, bandwidth, connector, MIMO) and
      // case-insensitive values, so "jio" and "JIO" are one choice. SQLite
      // cannot change a CHECK, so the table is copied; this runs inside the
      // migration transaction, so a failure leaves version 3 untouched.
      if ((db.prepare("PRAGMA user_version").get().user_version) === 3) {
        db.exec(`
          CREATE TABLE radio_unit_options_v4 (
            kind TEXT NOT NULL CHECK(kind IN (${RADIO_UNIT_OPTION_KINDS.map((k) => `'${k}'`).join(",")})),
            value TEXT NOT NULL COLLATE NOCASE CHECK(length(trim(value)) > 0 AND length(value) <= 80),
            created_at TEXT NOT NULL,
            PRIMARY KEY(kind, value)
          ) STRICT;
          INSERT OR IGNORE INTO radio_unit_options_v4(kind, value, created_at)
            SELECT kind, value, created_at FROM radio_unit_options ORDER BY created_at;
          DROP TABLE radio_unit_options;
          ALTER TABLE radio_unit_options_v4 RENAME TO radio_unit_options;
          PRAGMA user_version = 4;
        `);
      }
    });

    const insertProject = db.prepare(`INSERT INTO projects
      (id, name, created_at, updated_at, floor_count, room_count) VALUES (?, ?, ?, ?, ?, ?)`);
    const putPlan =
      db.prepare(`INSERT INTO project_plans(project_id, plan_json) VALUES (?, ?)
      ON CONFLICT(project_id) DO UPDATE SET plan_json = excluded.plan_json`);
    const insertRun = db.prepare(
      "INSERT INTO simulation_runs(project_id, slot, job_id) VALUES (?, ?, ?)",
    );
    const deleteRuns = db.prepare(
      "DELETE FROM simulation_runs WHERE project_id = ?",
    );
    const listEquipment = db.prepare("SELECT id, category, name, revision, spec_json AS specJson, updated_at AS updatedAt FROM equipment_catalogue ORDER BY category, name, id");
    const getEquipment = db.prepare("SELECT id, category, name, revision, spec_json AS specJson, updated_at AS updatedAt FROM equipment_catalogue WHERE id = ?");
    const saveEquipment = db.prepare(`INSERT INTO equipment_catalogue(id,category,name,revision,spec_json,updated_at)
      VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET category=excluded.category,name=excluded.name,revision=excluded.revision,spec_json=excluded.spec_json,updated_at=excluded.updated_at`);
    const addEquipmentRevision = db.prepare("INSERT INTO equipment_catalogue_revisions(equipment_id,revision,spec_json,saved_at) VALUES(?,?,?,?)");
    const equipmentRevisions = db.prepare("SELECT revision, spec_json AS specJson, saved_at AS savedAt FROM equipment_catalogue_revisions WHERE equipment_id = ? ORDER BY revision");
    function writePlan(id, plan) {
      if (!validPlan(plan)) throw new Error("Invalid project plan");
      putPlan.run(id, JSON.stringify(plan));
      deleteRuns.run(id);
      const references = new Map();
      const visit = (value, slot = "history") => {
        if (!value || typeof value !== "object") return;
        if (!Array.isArray(value) && typeof value.jobId === "string") {
          const jobs = references.get(slot) || new Set(); jobs.add(value.jobId); references.set(slot, jobs);
        }
        if (Array.isArray(value)) value.forEach((item) => visit(item, slot));
        else for (const [key, item] of Object.entries(value)) {
          if (key === "savedResults" && item && typeof item === "object") {
            for (const [savedSlot, ref] of Object.entries(item)) {
              if (typeof ref === "string") { const jobs = references.get(savedSlot) || new Set(); jobs.add(ref); references.set(savedSlot, jobs); }
              else visit(ref, savedSlot);
            }
          } else if (key === "jobId" && typeof item === "string") {
            const jobs = references.get(slot) || new Set(); jobs.add(item); references.set(slot, jobs);
          } else visit(item, slot);
        }
      };
      visit(plan);
      for (const [slot, ids] of references) for (const jobId of ids)
        if (jobId) insertRun.run(id, slot, jobId);
    }
    function insert(item) {
      if (!validPlan(item.plan)) throw new Error("Invalid project plan");
      insertProject.run(
        item.id,
        item.name,
        item.createdAt,
        item.updatedAt,
        item.plan.floors.length,
        item.plan.rooms.length,
      );
      writePlan(item.id, item.plan);
      return item;
    }

    // Import once, all or nothing. The original JSON is deliberately untouched.
    transaction(() => {
      if (
        db
          .prepare(
            "SELECT 1 FROM storage_metadata WHERE key = 'legacy_json_import'",
          )
          .get()
      )
        return;
      let text;
      try {
        if (legacyFile) text = readFileSync(legacyFile, "utf8");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      if (text !== undefined) {
        const legacy = JSON.parse(text);
        if (!Array.isArray(legacy.projects))
          throw new Error(
            "Invalid legacy projects file: expected projects array",
          );
        for (const item of legacy.projects) insert(item);
      }
      db.prepare(
        "INSERT INTO storage_metadata(key, value) VALUES ('legacy_json_import', ?)",
      ).run(
        JSON.stringify({
          completedAt: new Date().toISOString(),
          source: legacyFile || null,
        }),
      );
    });

    const find = db.prepare(`SELECT p.id, p.name, p.created_at AS createdAt,
      p.updated_at AS updatedAt, d.plan_json AS planJson
      FROM projects p JOIN project_plans d ON d.project_id = p.id WHERE p.id = ?`);
    // wifiCount / cellularCount: placed sources by kind, so the project list
    // can tag each project Wi-Fi, Cellular or both without loading plans.
    const list =
      db.prepare(`SELECT p.id, p.name, p.created_at AS createdAt, p.updated_at AS updatedAt,
      p.floor_count AS floorCount, p.room_count AS roomCount,
      json_extract(d.plan_json, '$.projectType') AS projectType,
      (SELECT count(*) FROM json_each(d.plan_json, '$.sources')
        WHERE json_extract(value, '$.kind') NOT IN ('cellular', 'das')
          OR json_extract(value, '$.kind') IS NULL) AS wifiCount,
      (SELECT count(*) FROM json_each(d.plan_json, '$.sources')
        WHERE json_extract(value, '$.kind') = 'cellular') AS cellularCount
      FROM projects p JOIN project_plans d ON d.project_id = p.id
      ORDER BY p.updated_at DESC, p.id`);
    const update =
      db.prepare(`UPDATE projects SET name = ?, updated_at = ?, floor_count = ?,
      room_count = ? WHERE id = ?`);
    return {
      list: () => list.all().map((row) => ({ ...row })),
      get(id) {
        const row = find.get(id);
        if (!row) return null;
        const { planJson, ...details } = row;
        return { ...details, plan: JSON.parse(planJson) };
      },
      create: (item) => transaction(() => insert(item)),
      importProject(item, { replace = false, expectedUpdatedAt } = {}) {
        if (!validPlan(item?.plan) || !String(item?.name || "").trim()) throw new Error("Invalid imported project");
        const current = this.get(item.id);
        if (current && !replace) throw new Error("A project with this identity already exists");
        if (current && expectedUpdatedAt && current.updatedAt !== expectedUpdatedAt) throw new Error("Project changed while the import was being staged. Review the current project and retry.");
        if (current) {
          const backupDir = path.join(path.dirname(databaseFile), "backups");
          mkdirSync(backupDir, { recursive: true });
          const backupFile = path.join(backupDir, `project-${item.id}-${Date.now()}.sqlite`);
          db.exec(`VACUUM INTO '${backupFile.replaceAll("'", "''")}'`);
          return transaction(() => {
            db.prepare("UPDATE projects SET name = ?, created_at = ?, updated_at = ?, floor_count = ?, room_count = ? WHERE id = ?")
              .run(item.name, item.createdAt, item.updatedAt, item.plan.floors.length, item.plan.rooms.length, item.id);
            writePlan(item.id, item.plan);
            return this.get(item.id);
          });
        }
        return transaction(() => insert(item));
      },
      // baseUpdatedAt: the version the caller loaded or last saved. When the
      // stored project is newer (saved from another window, or an import), the
      // save is refused: { conflict: the stored project }.
      save(id, { name, plan, updatedAt, baseUpdatedAt }) {
        return transaction(() => {
          if (!validPlan(plan)) throw new Error("Invalid project plan");
          if (baseUpdatedAt) {
            const current = this.get(id);
            if (current && current.updatedAt !== baseUpdatedAt) return { conflict: current };
          }
          const result = update.run(
            name,
            updatedAt,
            plan.floors.length,
            plan.rooms.length,
            id,
          );
          if (!result.changes) return null;
          writePlan(id, plan);
          return this.get(id);
        });
      },
      delete: (id) =>
        transaction(() =>
          Boolean(
            db.prepare("DELETE FROM projects WHERE id = ?").run(id).changes,
          ),
        ),
      listEquipment: () => listEquipment.all().map((row) => ({ ...row, spec: JSON.parse(row.specJson), specJson: undefined })),
      getEquipment(id) {
        const row = getEquipment.get(id);
        return row ? { ...row, spec: JSON.parse(row.specJson), specJson: undefined, revisions: equipmentRevisions.all(id).map((item) => ({ ...item, spec: JSON.parse(item.specJson), specJson: undefined })) } : null;
      },
      saveEquipment({ id, category, spec, expectedRevision }) {
        const hasNumber = (value) => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
        if (!/^[A-Za-z0-9._-]{1,100}$/.test(String(id || "")) || !["antennas", "cables", "couplers", "splitters", "inline", "risers"].includes(category) || !spec || typeof spec !== "object" || Array.isArray(spec) || !String(spec.name || "").trim()) throw new Error("Invalid equipment catalogue record");
        if (spec.id && String(spec.id) !== String(id)) throw new Error("Equipment record identity does not match its library identity.");
        if (category === "antennas" && (!Array.isArray(spec.bands) || !spec.bands.length || spec.bands.some((band) => !(Number(band.fromMHz) > 0 && Number(band.toMHz) > Number(band.fromMHz) && Number.isFinite(Number(band.gainDbi)) && Number(band.gainDbi) >= -10 && Number(band.gainDbi) <= 30)))) throw new Error("Antenna bands need valid frequency ranges and gain values.");
        if (category === "cables" && !(spec.lossDbPer100m || []).length) throw new Error("Cable records need at least one frequency-specific loss row.");
        if (category === "couplers" && ![spec.couplingDb, spec.tapLossDb, spec.throughLossDb].every(hasNumber)) throw new Error("Couplers need coupling, tap insertion loss, and through insertion loss values.");
        if (["inline", "risers"].includes(category) && !hasNumber(spec.lossDb)) throw new Error(`${category} records need an insertion loss value.`);
        if (category === "splitters") {
          const minimum = 10 * Math.log10(Number(spec.ways));
          const insertion = Number(spec.datasheetInsertionLossDb);
          if (!(Number.isInteger(Number(spec.ways)) && Number(spec.ways) >= 2) || (Number.isFinite(insertion) && insertion < minimum - 0.05) || (Number(spec.excessLossDb) < 0)) throw new Error("Splitter insertion loss cannot be below its theoretical division loss; excess loss must be non-negative.");
          if (Number.isFinite(insertion) && Number.isFinite(Number(spec.excessLossDb)) && Math.abs(Number(spec.excessLossDb) - (insertion - minimum)) > 0.05) throw new Error("Splitter total insertion loss must equal theoretical division loss plus excess loss.");
        }
        if (category === "couplers" && Number(spec.tapLossDb) + 0.05 < Number(spec.couplingDb)) throw new Error("Coupler tap loss cannot be less than its coupling value.");
        for (const key of ["lossDb", "throughLossDb", "tapLossDb", "excessLossDb", "datasheetInsertionLossDb", "maxPowerW"])
          if (spec[key] != null && (!Number.isFinite(Number(spec[key])) || Number(spec[key]) < 0)) throw new Error(`${key} must be a non-negative number.`);
        for (const row of [...(spec.lossDbPer100m || []), ...(spec.losses || [])]) if (!(Number(row.freqMHz) > 0 && Number(row.lossDb ?? row.loss) >= 0)) throw new Error("Frequency-specific losses require a positive frequency and non-negative loss.");
        if (spec.fromMHz != null || spec.toMHz != null) if (!(Number(spec.fromMHz) > 0 && Number(spec.toMHz) > Number(spec.fromMHz))) throw new Error("Equipment frequency range must have a positive low and a higher high frequency.");
        if (spec.fixedLengthM != null && !(Number(spec.fixedLengthM) > 0)) throw new Error("Fixed jumper length must be greater than zero.");
        for (const key of ["widthMm", "heightMm", "depthMm", "diameterMm"]) if (spec[key] != null && !(Number(spec[key]) > 0)) throw new Error(`${key} must be a positive millimetre value.`);
        const losses = [...(spec.lossDbPer100m || []), ...(spec.losses || [])].sort((a, b) => Number(a.freqMHz) - Number(b.freqMHz));
        for (let i = 1; i < losses.length; i++) if (Number(losses[i].freqMHz) === Number(losses[i - 1].freqMHz)) throw new Error("Frequency-specific loss rows must use unique frequencies.");
        return transaction(() => {
          const current = getEquipment.get(id);
          if ((current?.revision || 0) !== Number(expectedRevision || 0)) throw new Error("Equipment changed since it was loaded. Reload it before saving.");
          const revision = (current?.revision || 0) + 1, updatedAt = new Date().toISOString(), specJson = JSON.stringify(spec);
          saveEquipment.run(id, category, String(spec.name).trim(), revision, specJson, updatedAt);
          addEquipmentRevision.run(id, revision, specJson, updatedAt);
          return this.getEquipment(id);
        });
      },
      deleteEquipment(id, expectedRevision) {
        return transaction(() => {
          const current = getEquipment.get(id);
          if (!current) return false;
          if (current.revision !== Number(expectedRevision)) throw new Error("Equipment changed since it was loaded. Reload it before deleting.");
          return Boolean(db.prepare("DELETE FROM equipment_catalogue WHERE id = ?").run(id).changes);
        });
      },
      // Values users added to the radio unit drop-downs, shared by every project.
      // Projects store the value itself, so renaming or deleting an option here
      // never changes a saved project.
      listRadioUnitOptions() {
        const out = Object.fromEntries(RADIO_UNIT_OPTION_KINDS.map((kind) => [kind, []]));
        for (const row of db.prepare("SELECT kind, value FROM radio_unit_options ORDER BY kind, created_at, value").all()) out[row.kind]?.push(row.value);
        return out;
      },
      addRadioUnitOption(kind, value) {
        const clean = cleanOption(kind, value);
        db.prepare("INSERT INTO radio_unit_options(kind, value, created_at) VALUES (?, ?, ?) ON CONFLICT(kind, value) DO NOTHING")
          .run(kind, clean, new Date().toISOString());
        return this.listRadioUnitOptions();
      },
      renameRadioUnitOption(kind, from, to) {
        const clean = cleanOption(kind, to);
        return transaction(() => {
          const old = String(from ?? "");
          if (!db.prepare("SELECT 1 FROM radio_unit_options WHERE kind = ? AND value = ?").get(kind, old))
            throw new Error("That option is not in the saved list.");
          const clash = db.prepare("SELECT value FROM radio_unit_options WHERE kind = ? AND value = ?").get(kind, clean);
          if (clash && clash.value.toLowerCase() !== old.toLowerCase()) throw new Error(`${clean} is already in the list.`);
          db.prepare("UPDATE radio_unit_options SET value = ? WHERE kind = ? AND value = ?").run(clean, kind, old);
          return this.listRadioUnitOptions();
        });
      },
      deleteRadioUnitOption(kind, value) {
        if (!RADIO_UNIT_OPTION_KINDS.includes(kind)) return false;
        return Boolean(db.prepare("DELETE FROM radio_unit_options WHERE kind = ? AND value = ?").run(kind, String(value ?? "")).changes);
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
