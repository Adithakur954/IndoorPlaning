# Python prediction requirements (handover to the RF developer)

**Contract:** `contracts/prediction` v1.0.0 (read its README first).  
**Status:** reconciled against checkout `f12ccbd391c7c416c39af62b42a9dfde8e1f1bf9` on 2026-12-01. Application-side contract, adapters, capabilities endpoint, metric registry, preflight, measurement schema and capacity bridge exist. Open RF physics requests below remain requests to the Python RF developer; the application does not fit corrections or independently rewrite production propagation physics.

## How to add a capability without breaking the application

1. Accept the current payload unchanged. The application keeps sending it through `src/infra/prediction/adapters.js` until a worker reports the capability.
2. Report the capability through the service's capabilities endpoint (`GET /api/capabilities`, `capabilities.schema.json`, `contractVersion` 1.x). The application enables a metric or option only when it is listed there. Today it uses the built-in description in `src/infra/prediction/capabilities.js`.
3. Return new grids in the radio-map shape (row-major z,x; `null` = no signal; `mask` when only areas were simulated) with a `definitions[metric]` text. Never zero-fill a metric that was not computed.
4. Keep `model.modelVersion` changing with the code (`version.py`), so saved results become outdated, not wrong.

## 1. Capabilities and resources (application integration complete; worker reporting needs acceptance)

- **Current application source:** `GET /api/capabilities` is implemented in `service/src/api.rs` and `service/src/maintenance.rs`; it invokes `worker/prediction_capabilities.py`, which describes the existing Wi-Fi and cellular worker code, model versions, compute probe, and limits. The app consumes it through `src/infra/prediction/capabilities.js` and falls back to `LEGACY_CAPABILITIES` when unavailable. The service test suite passes 27 tests; Python capability tests are in `worker/tests/test_prediction_capabilities.py`.
- **Remaining acceptance:** run the Python module in a provisioned worker environment and validate the live service response against `contracts/prediction/capabilities.schema.json`. The current metadata describes no calibration, multiple heights, volumetric prediction, Wi-Fi interference or throughput. It does not imply these features are implemented.
- The response fields are:
  - workers, technologies and frequency ranges;
  - propagation switches;
  - metrics with definitions;
  - antenna pattern formats;
  - interference, calibration, multiple-height and volumetric support;
  - cancellation mode and progress granularity;
  - compute (CPU/GPU detected, GPU name);
  - limits (resolution, depth, samples, cells per map, transmitters, receiver height).
- **Acceptance:** the live service response validates against the schema. Metrics not computed are absent.
- **Backward compatibility:** if the endpoint is absent or incompatible, the application falls back to the built-in description.

## 2. LTE RSRP (reference-signal modelling)

- **Current:** `kpi.cell_grids`: RSRP = sector carrier power − 10·log10(12·RB) ("equal spread"), plus UE gain, minus body loss.
- **Limitation:** this is not RS-EPRE. There is no RS boost and no PDSCH/RS power ratio (P_A, P_B).
- **Required:** `carriers[].referenceSignal.model = "rsEpre"` with `rsBoostDb` (and optionally P_A/P_B): RSRP = RS EPRE (dBm) at the antenna port + gain − path loss. Keep `equalSpread` as the default for old requests.
- **Numerical test:** 20 MHz LTE (100 RB) at 43 dBm total with equal spread → offset 30.79 dB → RS EPRE 12.21 dBm. With a 3 dB boost → 15.21 dBm at the port.
- **Acceptance:** `rsrp` grids for `equalSpread` are unchanged within 0.01 dB of the current worker.

## 3. NR reference-signal power (SS-RSRP)

- **Current:** NR is treated like LTE: equal spread over 12·RB with the carrier's SCS.
- **Required:** `referenceSignal.model = "ssbEpre"` with the SSB EPRE offset relative to the total power, plus SCS-aware noise (already used for SINR). SS-RSRP is measured on SSS resource elements.
- **Acceptance:**
  - With `ssbEpre` and offset 0 relative to the equal-spread EPRE, the result equals today's grid.
  - A worker without `ssbEpre` rejects the request (`unsupported-capability`) instead of falling back silently.

## 4. RSRQ

- **Current:** not computed.
- **Required:** metric `rsrq` (dB) = N·RSRP / RSSI over the carrier bandwidth (N = number of RBs). RSSI includes the serving cell and interferers at the stated loading, plus noise.
- **Test:** single cell, no noise, full load → RSRQ = −10·log10(12) ≈ −10.8 dB (equal spread, all REs loaded).
- **Acceptance:** `rsrq` appears in capabilities and in the radio map. It is absent from maps when not requested.

## 5. Cellular RSSI

- **Required:** metric `rssiCarrier` (dBm): total received power over the carrier bandwidth from all cells at the stated loading, plus noise. It is distinct from Wi-Fi `rssi`.

## 6. Cellular SINR and sector loading

- **Current:** SINR uses other cells of the same carrier taken as fully loaded (`sinr`).
- **Required:** `carriers[].loadingFraction` (0..1) scales interfering cells' data-RE power. The SINR definition is stated in `definitions.sinr`. Without loading, the current full-load behaviour must stay.
- **Test:** two equal cells at a midpoint, loading 1.0 → SINR ≈ 0 dB (noise-limited aside). Loading 0.5 → +3 dB.

## 7. External interference

- **Required:** a request list of interferers (position, EIRP, frequency, bandwidth, pattern) added to the interference sum of SINR, RSRQ and RSSI. They need a capability flag. Until then the application keeps the option disabled.

## 8. Wi-Fi SINR and channel interference

- **Current:** `rssi` and `snr` only. The worker itself states "Interference (SINR) is not reported".
- **Required:** metric `sinr` for Wi-Fi: strongest AP over (co-channel APs + adjacent-channel leakage + noise), using each AP's channel and width. Leakage follows the IEEE 802.11 spectral mask (state the mask used). Each AP's channel utilisation (`carriers[].loadingFraction`, or per-AP when added) scales interference. Also provide `cci` (co-channel interference power, dBm) and `aci` (adjacent-channel interference, dBm).
- **Test:**
  - Two APs on the same 20 MHz channel, equal power at the midpoint → SINR ≈ 0 dB.
  - On non-overlapping channels → SINR ≈ SNR.
- **Acceptance:** the application keeps Wi-Fi SINR disabled until the capability is reported.

## 9. Measured antenna patterns

- **Current:** `cuts` format (360 + 181 attenuation values) from datasheet parameters or MSI/Planet files, converted in JavaScript (`antennaPattern.js`).
- **Required:** accept the `cuts` format unchanged. Optional: full 3D patterns (`format: "grid3d"`, a reserved addition) with the interpolation stated. Report the supported formats in capabilities.

## 10. Material calibration

- **Current:** ITU-R P.2040 materials at the exported thickness, with manual overrides (permittivity/conductivity or loss at a reference thickness). The JavaScript side never fits corrections.
- **Required:** a calibration job that takes `calibration.schema.json` measurements with `purpose: "calibration"` only. It returns fitted corrections (material loss per plan material, global offset) with their uncertainty, and the error statistics before and after on the held-out `validation` set. Corrections are applied only by explicit request (`calibrationProfileId`).
- **Acceptance:** the validation-set RMSE is reported. Results are reproducible with the same seed.

## 11. Multiple receiver heights and vertical sections

- **Current:** one receiver plane per run (`receiverHeightM`).
- **Required:** `receivers.heightsM[]` gives one radio map per height (`receiverHeightM` set on each map). `receivers.verticalSections[]` gives maps on vertical planes, with a section grid (u along a→b, y up) as a reserved radio-map extension.
- **Acceptance:** a single height gives exactly the current map.

## 12. Volumetric prediction

- **Required (later):** a 3D receiver grid (x, y, z) with array order stated (z, y, x), its own capability flag, and memory limits in capabilities.

## 13. Throughput and capacity

- **Current:** the Rust capacity engine (`capacity/`) uses its own inputs. The workers produce no throughput.
- **Required:** throughput must come from SINR (or CQI/MCS tables) plus bandwidth, MIMO layers and load, not from RSSI. Metrics: `throughputDl`, `throughputUl` (Mbps) and `cqi`, each with the table used. The application shows them only when they are reported.

## 14. Progress reporting

- **Current:** workers write `progress.json` `{done, total, stage}`; the service reports its phase.
- **Required:** add `floorId` and `transmitterIndex` when known (`progress.schema.json`). Keep `done/total` monotonic.

## 15. Cancellation

- **Current:** the service kills the worker process on cancel (`kill_on_drop`). This is reliable, but partial results are lost.
- **Required (optional):** cooperative cancellation (check a cancel file between transmitters and floors) that writes a `cancelled` result with the floors already finished. Report it as `cancellation: "cooperative"`.

## 16. CPU / GPU execution and resources

- **Current:** `runtime.select_backend` with `device` auto/gpu/cpu. Results carry `backend` and `resources` (wall seconds, peak RSS, GPU memory).
- **Required:** report in capabilities whether a GPU is usable before a run, and an estimate per run (cells × transmitters × samples) for the application's resource preview.

## 17. Python DAS modules and the JavaScript DAS calculations

- **Python** (`das_network.py`, `das_routes.py`, `das_design.py`, `das_job.py`): backend DAS design and optimisation. They hold their own passive power trace (`source_power`, `port_loss`, `power_trace`) and route geometry, and score designs with Sionna.
- **JavaScript** (`src/infra/cellular/das.js`): `dasPowers` and `cableRoute3D` compute each antenna's port power for the user's DAS. Prediction requests carry that port power (`power.reference = "antennaPort"`, `source = "das"`).
- **Rule (to prevent double counting):**
  - For a prediction of the user's network, the cellular worker uses the request's `powerDbm` as is and applies no DAS losses itself.
  - For a backend design job, the Python trace is used for the candidate designs. Its per-antenna port powers must be returned in the job result, so the application can compare them with `dasPowers` for the adopted design.
- **Required test:** one shared network fixture (source 43 dBm → 10 m 1/2" → 2-way splitter → two antennas) whose port powers agree between `dasPowers` and `das_network` within 0.05 dB at the same frequency. The JavaScript fixture is `dasPlan()` in `test/fixtures/predictionPlans.js`.

## Performance expectations

The current limits must hold:

| Limit | Value |
| --- | --- |
| Cells per map | 1,000,000 |
| Antennas | 2,000 |
| Samples per transmitter | 10k–100M |
| Depth | 0–20 |

New capabilities must report their own limits. Memory use per run should be predictable from cells × transmitters, because the application shows that estimate before submitting.

## Application integration status at the 2026-12-01 reconciliation

Implemented in the application/service source: v1 contract and compatibility adapters; capabilities discovery and fallback; metric registry and preflight; prediction-area setup; Wi-Fi statistics and job lifecycle; CSV and `.xlsx` measurement parsing; calibration/validation-purpose assignment and calibration-request export; predicted-versus-measured error summaries; a capacity bridge that refuses RSSI-only throughput; and shared cellular report data/export modules. Cellular job lifecycle/history integration is in progress in the current workspace changes.

Since the report work of 2026-12-01 the cellular panel and every cellular report use the shared area-weighted statistics (`src/infra/cellular/mapStatistics.js`). NR maps are labelled "NR RSRP (equal-spread estimate, not SS-RSRP)" until a worker reports an `ssbEpre` reference-signal model (section 3); a worker that adds it should put `referenceSignal: { model }` in the result so the label follows. Still open in application integration: cellular measurement comparison/error maps; Wi-Fi replaced map jobs are still deleted instead of retained as snapshots; full history comparison/difference views and lazy map loading are incomplete; and report parity has not been visually checked with representative real worker results. No live Python RF worker run was available for this reconciliation.

The JavaScript DAS fixture is `test/fixtures/predictionPlans.js` (`dasPlan()`), and the Python fixture is currently an independently declared equivalent in `worker/tests/test_das_backend.py`. There is not yet one shared data file consumed by both test suites, nor a cross-language assertion that both implementations produce the same antenna port power without double-counting. This remains a required integration acceptance test.

Validation on this machine: full JS suite 624 total / 623 pass / 1 skip; Rust service 27 pass; full Python discovery 66 pass / 23 skip / 2 import errors due to missing `shapely`; capacity Cargo tests blocked on unavailable crates.io download (`itoa 1.0.19`); browser driver blocked before navigation because Chrome closed the DevTools WebSocket. See `PREDICTION_IMPLEMENTATION_STATUS.md` for command details and the continuation task.
