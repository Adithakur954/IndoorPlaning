# Project sharing implementation status

Status as of 2026-12-02. Development started from `de95d9901d7a0d6021ca1eb60d60f2db09d85432`.

## Implemented in this revision

- Version 1 IDA `.ida` ZIP exports, with legacy `.stracer` imports and the existing manifest/checksum format.
- Server export modes for complete and design-only projects.
- Editable plan import with project identity remapping for import-as-new.
- Saved-result job packaging when a referenced job has a readable result manifest; job IDs are remapped on import.
- Validation for paths, symlinks, duplicate entries, file count, expanded size, compression ratio, JSON, and checksums.
- Staged job installation and cleanup if project storage fails; explicit replacement creates a SQLite backup.
- Dashboard import preview, file picker/drop, default import-as-new, and explicit replace confirmation.
- Dashboard share controls and editor File menu entries for complete/design-only exports.
- Tauri `.ida` and legacy `.stracer` associations/open forwarding, plus a separate multi-resolution IDA file icon; Tauri downloads already use a native save dialog.
- License-aware project list/import/export access, with direct cellular simulation requests checked before the general proxy.
- Import preview includes workspace requirements, equipment and prediction counts, and schema/result compatibility warnings.
- SQLite result reference registry includes retained `jobId` history references.
- Archive round-trip tests cover project identity and geometry IDs, saved
  prediction result files and job ID remapping, path traversal, checksums,
  legacy-compatible manifest parsing, and `.ida` export names.

## Verification and known gaps

This initial implementation does **not** establish complete project portability. The requested genuine two-data-directory test with real Wi-Fi/cellular/DAS prediction maps, editable BOQ/link-budget checks, and post-import edits has not been run. Historical prediction job behavior across worker versions also needs end-to-end verification.

Current verification: `npm.cmd test` passes (673 passed, 1 skipped),
`npm.cmd run build` passes, `cargo check --manifest-path src-tauri/Cargo.toml`
passes, and `git diff --check` passes. Archive tests cover IDA naming,
legacy-compatible parsing, design-only and complete prediction-result round
trips, project/job ID remapping, path traversal, and checksum rejection; they do
not cover the requested two-system integration test. The NSIS build was
attempted but stopped before packaging because the configured publisher public
key is absent; publisher keys were left untouched. Registered file associations
and double-click opening still need validation on an installed Windows build.

Customer review uses the existing editor File menu package action and is not offered on dashboard cards. Confidential data controls, generated report selection, measurement selection, Windows installer verification of file association/open routing, streaming/cancellation/progress, and broad geometry/equipment/privacy/security test coverage remain outstanding. See [the roadmap](PROJECT_SHARING_ROADMAP.md).
