# Indoor Design Archive (IDA) format (`.ida`)

The `.ida` file is a ZIP archive. Existing `.stracer` files remain supported as
legacy imports. The internal format marker `stracer-portable-project` is
unchanged for compatibility. An IDA contains `manifest.json`, the editable
project at `project/plan.json`, and optionally saved simulation job directories
below `predictions/jobs/<job-id>/`. It is a single-project transfer or backup;
it is not a copy of the application database, license database, or the user's
complete data directory.

## Manifest, version 1

The manifest is UTF-8 JSON with `format: "stracer-portable-project"` and
`formatVersion: 1`. It records application version, plan schema version,
project identity/name/creation/modification times, export time, export mode,
included asset and prediction lists, model/contract versions when known, and a
`files` entry for each archive payload. Every file entry includes its archive
path, uncompressed byte size, and lowercase SHA-256 checksum. The manifest does
not list itself. `includedPredictionJobs` records each job ID and its files.

The plan JSON is the current application plan and retains internal geometry,
equipment, and relationship IDs. Prediction job IDs are remapped on import and
recognized `jobId` references are updated. Project IDs are remapped when
imported as a new project. Future incompatible format versions require an
explicit migration before import; a newer format is not silently interpreted.

## Export modes

- **Complete** includes the plan and referenced prediction job folders that
  have a readable completed result manifest. A job whose result files are
  missing is omitted. A saved reference to an omitted result is retained so
  the application can report it unavailable; historical job validation and
  worker compatibility are still being completed.
- **Design only** includes the editable plan and embedded floor images, removes
  saved-result references, and marks other job references unavailable.
- **Customer review** remains the existing report package and offline viewer
  workflow. It is not an editable `.ida` file.

The server validates archive contents and ZIP paths, entry count, declared expanded size, compression
ratio, project JSON, listed files, and SHA-256 checksums. Limits are 20,000
files, 2 GiB expanded content, and a 1 GiB compressed upload/download. Archive
extraction is staged under the simulation data directory; files are installed
before the SQLite project transaction and removed if that transaction fails.
Replacing a project first creates a SQLite backup in `data/backups/`. Project
plans store floor images inline, so they are covered by the plan checksum.

The import preview is derived from the validated manifest and plan. It reports
the required licensed workspaces, counts, older-schema migration, and omitted
prediction results. Project APIs enforce the same module entitlements on list,
read, write, delete, import, and export; changing an archive's extension does
not change its contents or bypass validation.

ZIP entries are currently buffered by JSZip within these limits. Streaming
extraction/generation, cancellation, comprehensive privacy field selection,
and model compatibility comparison are follow-up work. The Tauri build declares
`.ida` and legacy `.stracer` associations and forwards opened files to the
import route; the separate IDA icon is provided at multiple Windows icon sizes.
The Windows installer flow still needs validation. The archive is integrity
checked, not signed or encrypted.
