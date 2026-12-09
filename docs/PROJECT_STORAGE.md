# Project storage

Machine-bound activation is described in [Licensing](LICENSING.md). Activation
records are in a separate `licenses.sqlite` database; expiration never deletes projects.

Requires Node.js 24 or later for the current Express backend (`node:sqlite`).
The frontend project API and plan JSON shape are unchanged. The schema uses
ordinary SQLite and is readable from Rust. [Windows installer](WINDOWS_INSTALLER.md)
describes Tauri packaging and the installed application's data directory.

## Tables

| Table                                                  | Contents and relationships                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projects`                                             | Primary key `id`, name, creation/update timestamps, cached floor/room counts. Indexed by update time for project listings.                                                                                                                                                                                                                                                                                                                            |
| `project_plans`                                        | One JSON plan per project, with a plan schema version. `project_id` references `projects.id` with cascading deletion.                                                                                                                                                                                                                                                                                                                                 |
| `simulation_runs`                                      | Current saved job references by project and result slot, including every optimization band. Composite primary key `(project_id, slot, job_id)` and an index on job ID. `project_id` references `projects.id` with cascading deletion. This is a reference registry, not job execution history.                                                                                                                                                        |
| `storage_metadata`                                     | One-time legacy import marker. SQLite `user_version` tracks the database schema.                                                                                                                                                                                                                                                                                                                                                                      |
| `equipment_catalogue`, `equipment_catalogue_revisions` | Global equipment parts and their immutable revisions (version 2).                                                                                                                                                                                                                                                                                                                                                                                     |
| `radio_unit_options`                                   | Values users added to the BTS radio unit drop-downs, shared by every project: `(kind, value)` primary key, `value` compared without case. Kinds: operator, manufacturer, model, technology, band, frequency, bandwidth, connector, mimo (version 4; version 3 had the first four). Projects store their own values, so editing or deleting an option never changes a saved project. See [BTS_RADIO_UNIT_MANAGEMENT.md](BTS_RADIO_UNIT_MANAGEMENT.md). |

Floors, rooms, walls, APs, preferences, images, logs, and other existing plan
fields remain in `plan_json`. Foreign keys protect table relationships, not IDs
inside that JSON. Large simulation outputs remain in the simulation directory.
No unused asset table is introduced: existing assets remain in the plan or in
their existing file storage.

## Migration and saving

The API initializes `data/projects.sqlite` before accepting requests. On first
initialization it imports all records from `data/projects.json` in a single
transaction, preserving IDs, timestamps, complete plans, and saved job references.
The original JSON is left unchanged as a migration backup. Invalid JSON, invalid
plans, or duplicate IDs abort the import; correct the source and restart to retry.
The import marker is committed with the records so restarts cannot duplicate or
resurrect deleted projects. After migration, JSON is no longer updated.

Stop any older API/simulation processes before switching versions, then restart
both services. Older running processes would continue using the stale JSON.
The Rust simulation service reads saved job IDs from SQLite after migration and
uses legacy JSON only when no database exists. If references cannot be read, it
skips orphan cleanup instead of deleting potentially saved results.

Each save updates only its project, plan, and current result references in one
transaction. WAL mode permits concurrent readers; foreign keys, full synchronous
commits, and a five-second busy timeout are enabled. Frontend saves supply
`baseUpdatedAt`; if the stored revision differs, the API returns a `409` conflict
instead of overwriting the newer project. Calls that omit `baseUpdatedAt` do not
receive that protection. Review/reload the newer revision before retrying.
Autosave still requires waiting for **Saved** before closing.

## Paths and backups

Development defaults to the repository's `data` directory. Set `INDOOR_DATA_DIR`
to the same absolute writable directory for both services to relocate project
storage, sessions, floor-plan imports, and the default simulations directory.
`SIM_DATA_DIR` and the existing Rust `PROJECTS_FILE` override remain supported;
the service locates `projects.sqlite` beside `PROJECTS_FILE`.

The installed Tauri app already resolves a per-user application data directory,
`%LOCALAPPDATA%/com.indoorplanner.desktop/`, and passes it to both services.
Development data is not copied there automatically. Use a project archive or the
consistent backup/transfer procedure before switching; selecting an empty
directory creates an empty project library.
The Node API loads `.env` at startup; the Rust service needs environment variables
provided by its launcher/shell.

For a consistent manual backup, stop both services and copy the entire data
directory, including simulation outputs (and any separately configured output
directory). Do not copy only the main SQLite file while the app is running:
committed data may still be in its WAL file. For live backups use SQLite's backup
API. The `.ida` single-project transfer and backup format (with legacy `.stracer`
imports) is documented in
[Portable project format](PORTABLE_PROJECT_FORMAT.md). It packages one plan and,
in complete mode, referenced completed result job folders; it does not copy the
live SQLite database or licensing records. Sharing progress is tracked in
[implementation status](../PROJECT_SHARING_IMPLEMENTATION_STATUS.md) and the
[roadmap](../PROJECT_SHARING_ROADMAP.md). Portability is not yet certified by
the requested two-independent-system integration test.
