# Prediction upgrade roadmap

**Current checkout reconciliation:** 2026-12-01, `f12ccbd391c7c416c39af62b42a9dfde8e1f1bf9`. The milestone table is updated to reflect the verified source rather than the earlier progress notes; see the current reconciliation at the end of `PREDICTION_IMPLEMENTATION_STATUS.md`.

This plan covers turning the prediction feature into an engineering workspace for Wi-Fi, LTE, NR, IBS and DAS. It is separate from the CAD documents. Physics changes belong to the RF developer (`PYTHON_PREDICTION_REQUIREMENTS.md`). The application prepares inputs, contracts, configuration, job management, results, visualisation and reports.

Status per milestone: **done**, **in progress** or **open**. Done means implemented and covered by tests.

## Audit summary (milestone 1)

- **Wi-Fi path:**
  - `useRayTracedPrediction` → `sceneExport.buildSceneFiles` (scene + AP list) → `POST /api/scenes` → `POST /api/simulations` `{sceneId, settings, fresh}`.
  - The settings are `service/src/settings.rs`: camelCase with `deny_unknown_fields`. Resolution 0.1–10 m, depth 0–20, samples 10k–100M, noise floors per band, receiver gain.
  - The worker (`sionna_worker/simulate.py`) writes `result.json` plus per-floor/frequency maps: `bestDbm`, `bestSnrDb`, `bestApIndex`, `totalDbm`, `perApDbm`, with `null` = no power.
  - Power is isotropic EIRP (conducted + gain). There is no SINR.
- **Cellular path:**
  - `useCellularPrediction` → `buildCellularRequest` → `POST /api/cellular/predictions`.
  - Request: one carrier, antennas with scene positions, `(yaw, pitch, roll)`, port power (DAS-derived where fed) and `cuts` patterns.
  - Maps carry `bestDbm` (RSRP per RE, equal spread), `bestSinrDb`, `perSectorRsrpDbm`, `bestApIndex` (sector) and `bestAntennaIndex`.
- **Jobs:**
  - The service queues jobs, kills the worker process on cancel, and caches results by fingerprint.
  - `model-version` is a hash of the worker code and engine versions.
  - Saved results are keyed by `planStamp` / `buildingStamp` / `cellularStamp` (`savedResults.js`).
- **Gaps:**
  - No capabilities endpoint.
  - No shared request/result contract.
  - Metric definitions are scattered.
  - One receiver height only.
  - No Wi-Fi SINR, RSRQ, throughput or calibration.

## Milestones

| # | Milestone | Status |
| --- | --- | --- |
| 1 | Audit, repository verification, prediction contract, backward-compatible adapters | **done** |
| 2 | Worker capabilities (service endpoint + application use), metric registry, preflight validation | **done** |
| 3 | Prediction settings workspace (Basic/Advanced), quality profiles, receiver-grid and area configuration | **done** |
| 4 | Generic heatmaps, inspection tools, coverage statistics (area-weighted, missing-data aware) | **done** |
| 5 | Job lifecycle (stages, cancel, retry, refresh recovery), history, cache keys, comparison | **partial** |
| 6 | Measurement import, predicted-vs-measured, calibration requests, capacity interface | **partial** |
| 7 | Reports, performance, integration tests | **partial** |
| 8 | Python handover and integration acceptance | **partial** |

## Milestone 2 plan

1. `src/infra/prediction/metrics.js`: the metric registry, with these fields per metric:
   - id, name, unit;
   - technologies and the capability it requires;
   - range, default legend and threshold behaviour;
   - continuous or categorical;
   - missing-value and statistics policy;
   - tooltip and report formats.

   The registry covers the cellular and Wi-Fi metrics in the specification. `available(metric, caps, technology)` returns availability with a reason.
2. Service endpoint `GET /api/capabilities` (Rust). It merges the built-in worker descriptions with run-time facts: model version, and GPU presence once the worker reports it. The change is additive. `service/src/api.rs` currently has uncommitted work from another developer; coordinate before editing it.
3. `src/infra/prediction/preflight.js`: an Error / Warning / Information report built from the plan, the contract request and the capabilities. It reuses `sceneExport` validation, `wallConflicts`, `das.js` route issues and the material sanitiser. Errors block a run. Warnings travel in the result provenance.
4. Tests for the registry, availability, preflight categories and blocking.
