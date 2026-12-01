# Report and export implementation status

**Updated:** 2026-12-01  
**Base checkout:** `f12ccbd391c7c416c39af62b42a9dfde8e1f1bf9` (`main`).  
**Working tree:** includes uncommitted prediction work from the prior continuation and the report snapshot milestone documented here. Preserve these edits.

## Audit summary

### Existing report systems

- **Wi-Fi engineering report:** `src/utils/reportBuilder.js` assembles a DOCX. `src/utils/reportData.js` contains the tested Wi-Fi coverage, overlap, room, CDF, error and band calculations. `reportImages.js`, `report3d.js`, `reportAppendix.js`, `reportCompare.js` and `docxBuilder.js` render and package it. Predictions are loaded by saved job ID; no RF simulation is run by report generation.
- **Cellular/DAS report centre:** `CellularReports.jsx` already selects design/coverage/comparison PDFs, BOQ/link/compliance/cost workbooks and a feasibility PowerPoint. `reportData.js` computes cable routes, floor areas, feeds and coverage data, then `reportExport.js` passes one data object to the selected document writers. Predictions are loaded by saved carrier job IDs. Current cellular coverage uses the same `cellStats`/`cellularCells` functions as its UI.
- **Wi-Fi cabling exports:** `infra/wifi/exports.js` produces a workbook and editable PPTX from the result of `designWifiCabling`; route and length calculations come from `design.js` and `route3d.js`.
- **DAS:** `das.js` and its link-budget engine are authoritative for the design and cable power trace. Cellular link-budget reports call the service DAS budget endpoint and map its path steps to equipment and cable data. Passive distribution losses and RF propagation are separate.
- **Scene/GLB:** `sceneExport.js` produces solver scene files and a GLB from solver geometry plus transmitter markers. It is not a complete customer architectural model: it does not represent the full furniture/network/cable hierarchy with customer metadata. No portable interactive HTML viewer exists.
- **Existing formats/dependencies:** ExcelJS workbook writers, `pdf-lib` cellular PDFs, `pptxgenjs` presentations, JSZip bundles, DOCX utilities and GLTFExporter are already installed and used. Current UI flows are separate; there is not yet one Report Centre spanning both Wi-Fi and cellular outputs.
- **Prediction contract:** `contracts/prediction/` and `adapters.js` define request/result formats; `metrics.js`, `statistics.js` and `visual.js` define available metrics, statistics, legends and map inspection. Existing workers report only Wi-Fi RSSI/SNR and cellular RSRP/SINR plus categorical server/antenna indices. Unsupported metrics must remain unavailable.

## Milestone 1 — unified export snapshot: done

- Added `src/infra/export/reportSnapshot.js`: deep-clones and freezes the project, captures Wi-Fi and per-carrier prediction references, includes the Wi-Fi result metadata when present, freezes report configuration and computes a stable `snapshotKey` from project contents, selected predictions and configuration. Capture timestamp is recorded separately and does not change content identity.
- Cellular project capture now wraps the saved project in this snapshot. `exportCellularReports` combines it with report settings/selections into the final immutable export snapshot, builds one report-data object, and passes that object through the PDF/workbook/PowerPoint writers.
- The normal and optimizer Wi-Fi DOCX report entry points pass the same snapshot envelope. The builder checks that the requested Wi-Fi job matches the captured prediction and records the snapshot key in provenance.
- Cellular PDF/workbook output records the snapshot key. Bundled exports include `README.txt` and `Report_Manifest.json` with revision, snapshot, included file names, floor/carrier selections, metric IDs, job IDs, model versions and known warnings.
- Added `test/reportSnapshot.test.js` for copy isolation, immutability, stable content identity and invalidation when plan/prediction inputs change.

### Remaining after milestone 1

- The snapshot is not yet a single Report Centre data model across every Wi-Fi cabling/design export and cellular output. Wi-Fi design XLSX/PPTX and band-comparison paths still take their existing inputs directly.
- Cellular map arrays are loaded from the captured job IDs during report-data construction; their complete contents are not serialized into the initial snapshot envelope. The single in-memory report-data object is the frozen-revision authority for the generated documents, but it is not itself deep-frozen yet.
- The export manifest currently covers cellular bundles only and has no checksums or privacy selection controls.

## Validation

- Targeted report/statistics/scene tests, including `test/cellularReportSnapshot.test.js` — **29 passed**.
- Production build — **passed**. Existing large-chunk and mixed-import warnings remain; ExcelJS minified bundle reports an `eval` warning.
- `npm.cmd test`: **631 tests, 630 passed, 0 failed, 1 skipped** after the floor/metric report selection changes.
- PDF/XLSX/PPTX/ZIP outputs have not yet been visually opened from representative Wi-Fi/LTE/NR/DAS projects in this milestone.

## Milestone 2 progress — partial

- Cellular export selection now carries explicit floor IDs and RF metric IDs through the immutable report snapshot. An empty floor selection means all floors, preserving old callers; a missing metric selection defaults to RSRP for compatibility.
- Carrier/frequency reports remain separate and can produce separate RSRP/SS-RSRP and SINR PDFs. SINR is included only when its saved floor map contains actual SINR samples; missing maps and stale jobs are surfaced as export errors/status text. No other metric is offered as computed.
- Coverage and comparison PDFs include the metric, threshold/unit, run/model/snapshot provenance, and floor coverage plus median/min/max. The compliance workbook carries one row per carrier, metric and floor. The ZIP manifest records selected floors and the metrics present in the generated coverage data.
- Cellular floor coverage summaries now call the shared `predictionStatistics` implementation. These older map reports still select receiver samples by the existing room-center inclusion mask; polygon edge area weighting is not yet applied here.
- Added `test/cellularReportSelection.test.js` for default selections, multi-metric/floor selections, invalid IDs and no-signal statistics. Existing report-manifest compatibility is covered by `test/cellularReportSnapshot.test.js`.

Remaining in milestone 2: a cross-network Report Centre, full document metadata/title-block configuration, explicit stale/missing-result preview for every carrier before export, per-room/building statistics and CDF/histograms, richer design-plan sections, and visual inspection of generated PDFs. This partial milestone does not satisfy the complete customer-ready report objective.

## Exact next task

Continue milestone 2 by adding per-room/building frequency statistics and explicit export availability for missing/stale carrier results, then consolidate the existing Wi-Fi and cellular entry points into one Report Centre selection model. Preserve legacy exports while migrating.
