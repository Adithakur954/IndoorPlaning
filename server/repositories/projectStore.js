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
      if (version > 1)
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
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
