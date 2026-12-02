# Project sharing implementation status

Status as of 2026-12-02. Development started from `de95d9901d7a0d6021ca1eb60d60f2db09d85432`.

## Implemented in this revision

- Version 1 `.stracer` ZIP format and manifest with file sizes and SHA-256 hashes.
- Server export modes for complete and design-only projects.
- Editable plan import with project identity remapping for import-as-new.
- Saved-result job packaging when a referenced job has a readable result manifest; job IDs are remapped on import.
- Validation for paths, symlinks, duplicate entries, file count, expanded size, compression ratio, JSON, and checksums.
- Staged job installation and cleanup if project storage fails; explicit replacement creates a SQLite backup.
- Dashboard import preview, file picker/drop, default import-as-new, and explicit replace confirmation.
- Dashboard share controls and editor File menu entries for complete/design-only exports.
- Tauri `.stracer` association and initial/second-instance file-open forwarding to import-as-new; Tauri downloads already use a native save dialog.
- SQLite result reference registry includes retained `jobId` history references.
- Focused archive round-trip and path-validation test coverage.

## Verification and known gaps

This initial implementation does **not** establish complete project portability. The requested genuine two-data-directory test with real Wi-Fi/cellular/DAS prediction maps, editable BOQ/link-budget checks, and post-import edits has not been run. Historical prediction job behavior across worker versions also needs end-to-end verification.

Verification run for this revision: `npm.cmd test` passed (669 passed, 1 skipped),
`npm.cmd run build` passed, and `git diff --check` passed. The new portable
archive tests cover a design-only round trip with project ID remapping, path
traversal rejection, and checksum rejection; they do not cover prediction maps
or the requested two-system integration test. `cargo check --manifest-path
src-tauri/Cargo.toml` passed; the Windows installer itself has not been built
or tested with a registered `.stracer` association.

Customer review uses the existing editor File menu package action and is not offered on dashboard cards. Confidential data controls, generated report selection, measurement selection, Windows installer verification of file association/open routing, streaming/cancellation/progress, and broad geometry/equipment/privacy/security test coverage remain outstanding. See [the roadmap](PROJECT_SHARING_ROADMAP.md).
