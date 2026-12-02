# Project sharing roadmap

## Milestone 1 — Audit and format specification

- [x] Audit SQLite project storage, plan schema, and separate simulation job storage.
- [x] Specify versioned ZIP manifest, project metadata, checksums, and migration version.
- [ ] Audit every plan asset/reference and report snapshot input; confirm privacy allowlist/exclusions.

## Milestone 2 — Design-only export/import

- [x] Export/import plan JSON with relationships preserved and project identity remapped for new imports.
- [x] Validate archive structure/checksums; stage imports and back up explicit replacements.
- [ ] Add schema migration handlers, adversarial archive tests, and multi-floor/entity preservation tests.
- [ ] Enforce optimistic revision checks against autosaves in other editor windows during replacement.

## Milestone 3 — Saved results

- [x] Package referenced completed result job directories and remap job IDs on import.
- [x] Find prediction history references and retain them in SQLite's cleanup registry.
- [ ] Verify Wi-Fi, cellular, DAS, optimization, multiple-frequency, and comparison maps with real jobs.
- [ ] Pin jobs while archiving; validate terminal state/full map inventories and model/contract provenance.
- [ ] Test missing files, job ID collisions, and cleanup/rollback.

## Milestone 4 — User interface and conflicts

- [x] Add dashboard share/import, preview, import-as-new default, and confirmed replacement.
- [x] Add editor File menu entries for complete and design-only exports.
- [ ] Add customer review through the existing report package and controls for reports, measurements, pricing, and customer data.
- [ ] Add progress, cancellation, size estimates, and import recovery UX.

## Milestone 5 — Security, privacy, scale, desktop

- [x] Add bounded archive checks, path checks, checksums, and staged installation.
- [ ] Add field-level privacy filtering and prove license/secrets/unrelated projects are excluded.
- [ ] Add streaming, disk capacity checks, cancellation, and large-file performance tests.
- [x] Add `.ida` and legacy `.stracer` associations, file-open forwarding, and the IDA icon; use the native save dialog already provided by the desktop shell.
- [ ] Validate the Windows installer registration and double-click/second-instance paths on an installed build.

## Milestone 6 — Independent-system verification

- [ ] Run the two-independent-data-directory round trip with real saved prediction results.
- [ ] Verify maps open without rerunning, engineering data stays editable, BOQ/link-budget generation works, and the source is unchanged.
- [ ] Update compatibility/completion status only after the integration test passes.
