# Report and export implementation status

**Updated:** 2026-12-03  
**Current implementation:** includes the active 2026-12-03 trunking, SQLite catalogue, and report fallback changes below.
**Working tree:** includes uncommitted prediction work from the prior continuation and the report snapshot milestone documented here. Preserve these edits.

## RF catalogue and engineering drawings — 2026-12-03

- The source-network traversal now returns antenna records for its terminal
  nodes, matching PDF consumers. Reports count physical reachability separately
  from evaluated RF feeds per configured carrier, show review warnings, and use
  human-readable antenna labels when project names are UUIDs.
- 3D overview exports include a real geometry-based isometric fallback image
  when WebGL is unavailable. The renderer still reports genuinely missing images.
- The RF distribution drawing is a separate feeder layout with orthogonal
  branches, compact equipment symbols, distinct antenna rows and metre-only
  cable callouts. The existing floor/elevation trunking drawing remains separate.
- The DAS part picker and antenna datasheet catalogue support editing project
  copies, saving custom models, updating project models (with DAS port checks),
  resetting built-in overrides, and per-frequency cable loss tables. Edits are stored in `plan.cellular.catalogue`
  (the existing SQLite `project_plans.plan_json` record and portable `.ida`
  plan), carry source/revision timestamps, and clear the current prediction
  marker. Splitter insertion loss is treated as total per-output loss; coupler
  tap and through losses remain independent.
- For the design PDF, feed budgets are requested for every configured carrier
  when no carrier was explicitly selected; service failures become visible
  evaluation warnings instead of suppressing the physical connectivity count.
- Added regression checks for terminal record shape, a 127-antenna topology,
  legacy splitter total-loss values, and `.ida` catalogue metadata round trips.
- The supplied reference PDF is available at `D:\S-tracer\IndoorDocument\Design_Documents_Ravindra_Natya_Mandir_Prabhadevi_5G_SISO.pdf`.
  Its pages 8-22 have not been raster-inspected in this session: Poppler text
  tools are present, but no PDF rasterizer is installed, the computer-use bridge
  is unavailable, and headless Edge/Chrome fail during GPU startup.

### Validation (2026-12-03)

- `npm.cmd test`: **685 tests, 684 passed, 0 failed, 1 skipped**.
- `npm.cmd run build`: passed; standard bundle warnings remain.
- `node --test` focused RF engine, import and topology suite: passed.

## Audit summary

### Existing report systems

- **Wi-Fi engineering report:** `src/utils/reportBuilder.js` assembles a DOCX. `src/utils/reportData.js` contains the tested Wi-Fi coverage, overlap, room, CDF, error and band calculations. `reportImages.js`, `report3d.js`, `reportAppendix.js`, `reportCompare.js` and `docxBuilder.js` render and package it. Predictions are loaded by saved job ID; no RF simulation is run by report generation.
- **Cellular/DAS report centre:** `CellularReports.jsx` already selects design/coverage/comparison PDFs, BOQ/link/compliance/cost workbooks and a feasibility PowerPoint. `reportData.js` computes cable routes, floor areas, feeds and coverage data, then `reportExport.js` passes one data object to the selected document writers. Predictions are loaded by saved carrier job IDs. Current cellular coverage uses the same `cellStats`/`cellularCells` functions as its UI.
- **Wi-Fi cabling exports:** `infra/wifi/exports.js` produces a workbook and editable PPTX from the result of `designWifiCabling`; route and length calculations come from `design.js` and `route3d.js`.
- **DAS:** `das.js` and its link-budget engine are authoritative for the design and cable power trace. Cellular link-budget reports call the service DAS budget endpoint and map its path steps to equipment and cable data. Passive distribution losses and RF propagation are separate.
- **Scene/GLB:** `sceneExport.js` produces solver scene files and a GLB from solver geometry plus transmitter markers. It is not a complete customer architectural model: it does not represent the full furniture/network/cable hierarchy with customer metadata. No portable interactive HTML viewer exists.
- **Existing formats/dependencies:** ExcelJS workbook writers, `pdf-lib` cellular PDFs, `pptxgenjs` presentations, JSZip bundles, DOCX utilities and GLTFExporter are already installed and used. Current UI flows are separate; there is not yet one Report Centre spanning both Wi-Fi and cellular outputs.
- **Prediction contract:** `contracts/prediction/` and `adapters.js` define request/result formats; `metrics.js`, `statistics.js` and `visual.js` define available metrics, statistics, legends and map inspection. Existing workers report only Wi-Fi RSSI/SNR and cellular RSRP/SINR plus categorical server/antenna indices. Unsupported metrics must remain unavailable.

## Milestone 1 â€” unified export snapshot: done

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

- Targeted report/statistics/scene tests, including `test/cellularReportSnapshot.test.js` â€” **29 passed**.
- Production build â€” **passed**. Existing large-chunk and mixed-import warnings remain; ExcelJS minified bundle reports an `eval` warning.
- `npm.cmd test`: **631 tests, 630 passed, 0 failed, 1 skipped** after the floor/metric report selection changes.
- PDF/XLSX/PPTX/ZIP outputs have not yet been visually opened from representative Wi-Fi/LTE/NR/DAS projects in this milestone.

## Milestone 2 progress â€” partial

- Cellular export selection now carries explicit floor IDs and RF metric IDs through the immutable report snapshot. An empty floor selection means all floors, preserving old callers; a missing metric selection defaults to RSRP for compatibility.
- Carrier/frequency reports remain separate and can produce separate RSRP/SS-RSRP and SINR PDFs. SINR is included only when its saved floor map contains actual SINR samples; missing maps and stale jobs are surfaced as export errors/status text. No other metric is offered as computed.
- Coverage and comparison PDFs include the metric, threshold/unit, run/model/snapshot provenance, and floor coverage plus median/min/max. The compliance workbook carries one row per carrier, metric and floor. The ZIP manifest records selected floors and the metrics present in the generated coverage data.
- Cellular floor coverage summaries now call the shared `predictionStatistics` implementation. These older map reports still select receiver samples by the existing room-center inclusion mask; polygon edge area weighting is not yet applied here.
- Added `test/cellularReportSelection.test.js` for default selections, multi-metric/floor selections, invalid IDs and no-signal statistics. Existing report-manifest compatibility is covered by `test/cellularReportSnapshot.test.js`.

Remaining in milestone 2: a cross-network Report Centre, full document metadata/title-block configuration, explicit stale/missing-result preview for every carrier before export, per-room/building statistics and CDF/histograms, richer design-plan sections, and visual inspection of generated PDFs. This partial milestone does not satisfy the complete customer-ready report objective.

## Priority 1 â€” engineering report correctness: done (2026-12-01, on top of `ca2eeb77`, uncommitted)

- **Area-weighted statistics.** `src/infra/cellular/mapStatistics.js` evaluates saved cellular maps over the project's prediction area (`buildAreas`), so partial boundary cells, room holes, excluded rooms and drawn exclusions count by their inside share. The cellular panel (`useCellularPrediction.statsFor`), coverage PDFs, compliance workbook and manifest all call this one function. Room-centre inclusion (`cellularCells`) is now only used to draw heatmaps.
- **Per-room, per-floor and building statistics.** These include percentiles (min, P5, P10, P50, P90, P95, max), the linear mW mean for dBm, 5 dB histograms and the CDF. Building figures combine every floor's samples with their own area weights; floor percentiles are not averaged.
- **NR labelling.** The worker's RSRP is an equal-spread estimate, so NR maps are labelled "NR RSRP (equal-spread estimate, not SS-RSRP)". SS-RSRP appears only if a result states an `ssbEpre` reference-signal model. This applies to the legend, the report dialog, the PDFs, the workbooks and the manifest definitions.
- **Pinned results and map cache.** `src/infra/export/mapCache.js` fetches each saved job and map once per export and freezes it. All jobs and maps are loaded before any document is written, so a run replaced or deleted mid-export cannot change the output. A deleted map is reported as unavailable, never as an empty result.
- **Snapshot integrity.** The schema lives in `src/infra/export/reportSnapshotSchema.js`, mirrored in `contracts/report/report-snapshot.schema.json`. `validateReportSnapshot` checks the structure, recomputes the canonical content key and requires the snapshot to be frozen; exports reject invalid or tampered snapshots.
- **Comparison compatibility.**
  - `cellularMapsComparable` checks floor, receiver height, metric presence, RSRP combining and reference-signal model, coordinate system, grid size and alignment, prediction-area and worker masks, and optionally carrier and frequency.
  - The contract-level `compatibleMaps` adds carrier, frequency, metric definition, coordinate system and mask.
  - The cross-carrier comparison PDF uses these checks.
- **Floor scope.** Reports state either "Whole building" or "Selected floors: â€¦".
  - With selected floors, the BOQ is the sum of `dasFloorBoq` for those floors. A cable is counted on the floor it feeds, so floor BOQs add up to the building BOQ.
  - The cable schedule, services, link-budget antenna rows and the "Supply by floor" sheet follow the same scope.
- **Pre-export check and partial export.** `cellularExportReadiness` gives each selected document a status: ready, partial, missing, stale, unsupported or unavailable, with reasons. The dialog shows this as "Export check". An explicit option, "Export the available documents only", exports what can be produced and lists the rest in the README and in the manifest's `skipped` field. Without that option, any problem still stops the export.
- **Manifest.** Adds scope, statistics policy, per-carrier metric definitions with receiver height above floor, skipped items, and SHA-256 checksums of every file (`src/infra/export/checksum.js`).
- **PDF and workbook layout.**
  - Coverage PDFs add a room statistics page and a building summary page with an area-weighted histogram and CDF. Definitions and policy text wrap.
  - The comparison table now fits the page.
  - Workbooks have autofilters, a cable schedule total formula, floor columns, and "Room coverage" and "Definitions" sheets.
- **Fixed in passing:** the optimised Wi-Fi DOCX filename sanitiser used `/[^w.-]/` instead of `/[^\w.-]/`.

### Validation (Priority 1)

- `npm test`: **642 tests, 642 passed, 0 failed, 0 skipped** (new: `test/cellularReportStatistics.test.js` 9 tests, one more compatibility test in `predictionStatistics.test.js`).
- `npm run build`: passed. The existing chunk-size and directive warnings are unchanged.
- `node scripts/e2e-reports.mjs`: **16/16**.
  - Real Sionna GPU predictions ran for LTE B40 2350 MHz and NR n78 3500 MHz on a two-floor DAS-fed and directly fed project, about 2 s each, model `667e48ffcc47e059`.
  - The full pack was then exported in headless Chrome from the app modules.
  - Manifest checksums match; costing without a rate card is listed as not included; NR is not labelled SS-RSRP.
  - Compliance building rows equal the area-weighted floor rows.
  - A selected-floor export contains only that floor's antennas and BOQ.
  - The outputs are in `worker/out/report-e2e/`; PDF pages were rendered with PyMuPDF and inspected visually.
- The SSR render of the report dialog succeeded with the "Export check" section.
- Wi-Fi DOCX output was not regenerated in this milestone. Wi-Fi report statistics already delegate to `predictionStatistics`.

## Priority 2 â€” Report Centre model and document control: partial

- `src/infra/export/reportCentre.js` defines the shared model for every export:
  - document control metadata: project and document references, customer, site, company, revision with date, note and history, and prepared, checked and approved with dates;
  - confidentiality presets or custom text, A4/A3 page size, a PNG/JPEG logo given as a data URL, and section selection;
  - a document registry covering Wi-Fi DOCX, Wi-Fi cabling XLSX and PPTX, and every cellular output;
  - `reportCentreSelection`, the cross-network selection with a customer or internal profile.
- **Storage.** Settings are kept in `plan.reportCentre.metadata`. Empty fields fall back to the legacy `cellularReport` company, designer and address. No branding is built in.
- **Validation.**
  - A checked document needs a preparer, and an approved one needs a checker.
  - Dates must be YYYY-MM-DD.
  - Custom confidentiality needs its text.
  - Logo inputs other than PNG/JPEG data URLs are dropped.
- **Cellular PDFs.**
  - A document control page with the logo and revision history.
  - Document reference, revision and confidentiality in every footer; author and keywords in the PDF metadata.
  - A3 output is the A4 vector layout scaled to A3 landscape.
  - Sections can be switched off (summary, floor plans, schematics, coverage maps, room statistics, building summary). A document with no sections is refused.
- **Other cellular outputs.** Workbooks start with a "Document control" sheet; the feasibility deck has a document control slide and a confidentiality footer; the manifest records the document reference, revision and page size.
- **Wi-Fi DOCX** (both entry points). The cover carries a document control table and revision history; the header carries the document reference and revision; the footer carries the confidentiality text. A3 sets the Word page size. Invalid metadata stops the report.
- **UI.** The cellular dialog has a "Document control, page size and sections" panel (`ReportDocumentControl.jsx`), saved with the report settings.
- **Not yet done:**
  - One dialog that also starts the Wi-Fi DOCX and Wi-Fi cabling exports. Those keep their existing buttons and already read the shared metadata (DOCX).
  - Wi-Fi cabling XLSX/PPTX metadata.
  - A frequency-wise Wi-Fi PDF; Wi-Fi coverage stays in the DOCX.
  - True A3 drawing re-layout at higher image resolution.
  - Collision-tested label placement.

## Priority 3 â€” BOQ and link budget workbooks: partial

- BOQ supply lines now carry the category, manufacturer, model or part number from the project catalogue, design quantity, spare/buffer quantity, total and the quantity basis.
- The "Supply by floor" sheet and the scoped cable schedule are described under Priority 1. The cable schedule shows its length basis (design or estimated) and a SUM total row.
- **Costing.** Missing rates no longer stop the export.
  - Unpriced lines are marked "MISSING PRICE", have a blank amount and are left out of the total.
  - The total row reads "Total of priced items (N without a price)", and a "Price warnings" sheet lists every unpriced ID.
  - Amounts and totals remain Excel formulas.
- Link budgets still come from the service DAS budget endpoint. Port power, EIRP and source-to-antenna path steps are listed per carrier and frequency, with rows limited to the report scope; there is no second cable-loss formula.
- **Not yet done:**
  - Wi-Fi cable schedules in this workbook (they remain in `infra/wifi/exports.js`).
  - A route breakdown of the installed length (horizontal, riser, drop, slack).
  - Connector and bend-radius checks.
  - Cross-network shared-equipment de-duplication.

### BOQ presentation update - implemented (2026-12-01)

- The default cellular BOQ now uses `reportBoq.js` and `reportBoqWorkbook.js`; it preserves authoritative DAS quantities and leaves the engineering workbook available for detailed link and cable reports.
- Workbook order is BOQ Summary, Building BOQ, one worksheet per actual floor, Shared Infrastructure when applicable, Service BOQ, optional Cost Summary and optional detailed engineering sheets. Floor names are sanitized, unique and limited to Excel's 31-character limit.
- Floor schedules use the seven procurement columns. The building matrix generates a column for each actual floor and formula-linked totals. Feeder cables stay on their destination floor, headend sources are shared, and whole-item buffers are rounded once at the selected building scope. Rounding differences are disclosed as shared procurement adjustments.
- Standard mode is the default. Advanced options select detailed mode, floor/building/shared/service sheets, zero-quantity items, full specifications, costing, calculation details, warnings and A4/A3 page size.
- `test/cellularBoqWorkbook.test.js` generates workbooks and reloads them with ExcelJS. It checks multi-floor reconciliation, shared equipment, destination-floor cable allocation, procurement rounding, valid duplicate floor names, selected floors, detailed/zero-item options, formulas and report-data integration. The targeted BOQ tests passed (5/5), the full suite passed (660 passed, 1 skipped), and the production build passed. This is an ExcelJS parse/reload check; no external desktop spreadsheet visual review was available locally.
## Priority 4 â€” customer 3D model and offline viewer: minimum features done

- **Model.** `src/infra/export/customerModel.js` builds a separate customer model, not the solver scene.
  - Y-up metres in building coordinates, with one group per floor.
  - Room slabs, room and interior walls (glass coloured), Wi-Fi APs, cellular antennas and DAS parts with their metadata, and DAS cable routes from `cableRoute3D` (estimated heights shown grey).
  - Saved-map heatmaps per carrier and metric, masked to the prediction area, one texture pixel per cell (not interpolated).
  - Layers and metadata are carried as glTF extras. The test checks that no pricing or licence fields appear.
- **Viewer.** `src/viewer/customerViewer.js` is bundled with Three.js, OrbitControls and GLTFLoader by esbuild through the Vite plugin `scripts/customer-viewer-plugin.mjs` (`virtual:customer-viewer`, 771 kB, loaded lazily).
  - `viewerHtml.js` writes one self-contained page with a strict CSP (`default-src 'none'`, inline script only) and the GLB embedded as base64.
  - Companion-file option: for models over 30 MB, or when chosen, the page opens `Building_Model.glb` from a file picker.
  - Features: orbit, pan, zoom, fit, floor selection, all-floor and exploded views, five layer switches, carrier/metric heatmap choice with legend, equipment and cable selection with a metadata panel, and PNG screenshots.
- **Offline verification** (`node scripts/e2e-viewer-offline.mjs`): **14/14**.
  - Headless Chrome with SwiftShader opened the exported HTML from `file://` with all network blocked: closed proxy for every host including loopback, no DNS, and a probe request confirmed it failed.
  - The model loaded (2 floors, 6 equipment items, 4 heatmaps); WebGL drew it; the layer, floor, exploded and heatmap controls worked.
  - A real canvas click on an antenna showed its metadata; the screenshot produced a PNG.
  - The companion variant loaded through its file picker.
  - No network request and no page error. Screenshots are in `worker/out/report-e2e/`.
- **Not yet done:**
  - Clipping, measurement and walkthrough.
  - Wi-Fi heatmaps and Wi-Fi cabling routes in the model; only cellular maps are passed today.
  - Doors and windows, stairs and shafts (Priority 7).
  - A performance check with very large buildings.

## Priority 5 â€” ZIP package: done for the cellular export

- **Folders.** Bundles use `01_Design_Plans`, `02_RF_Predictions` (coverage, comparison, compliance), `03_BOQ` (BOQ, costing), `04_Link_Budget`, `05_3D_Model`, `06_Presentation` and `07_Engineering_Data`.
- **README.** Lists the folders present, the profile, scope, confidentiality, viewer instructions and the items not included.
- **Report_Manifest.json** records:
  - revision and document reference, snapshot key, scope, floors, carriers and metrics;
  - job IDs and model versions;
  - metric definitions, statistics policy, warnings, assumptions and skipped items;
  - the profile, a 3D model summary, and the SHA-256 of every file, keyed by path.
- **Profiles.**
  - Customer (default): documents only. Pricing appears only when the costing workbook is selected. Coverage statistics JSON/CSV can be added and then carry no run IDs or notes.
  - Internal: adds `07_Engineering_Data/Coverage_Statistics.json` and `.csv` with run IDs, model versions, assumptions and warnings.
- **Not yet done:** Wi-Fi DOCX and Wi-Fi cabling files in the same package.

### Validation (Priorities 2â€“5)

- `npm test`: **650 tests, 650 passed** (new: `test/reportCentre.test.js` 5, `test/customerModel.test.js` 2, one more in `reportSnr.test.js`).
- `npm run build`: passed. The viewer is its own lazy chunk.
- `node scripts/e2e-reports.mjs`: **18/18**.
  - Real LTE and NR saved predictions from the running service, then the full internal-profile pack including the 3D model.
  - Folder layout and checksums are correct.
  - The A3 run (`PAGE=A3`) produced a 1190.55 Ã— 841.89 pt document control page, which was rendered and inspected.
- `node scripts/e2e-viewer-offline.mjs`: **14/14**, as listed under Priority 4.

## Wi-Fi report package: done (Priorities 2, 4 and 5 for Wi-Fi projects)

- **Package contents.** The ribbon has a new **Report package** button for Wi-Fi projects (`src/infra/export/wifiPackage.js`). From one frozen snapshot it builds:
  - the Word report, with document control;
  - the customer 3D model, with the saved RSSI and SNR maps per band as heatmaps masked to the prediction area, and the offline viewer;
  - area-weighted statistics per floor, band and metric, as JSON and CSV;
  - a README and a manifest with the job ID, model version, frequencies, metrics, 3D summary and SHA-256 checksums;
  - the same folder layout as the cellular package.
- **Pinning.** The saved maps are fetched once through the export cache. A missing map stops the package with a clear message.
- **Not included.** Wi-Fi cabling workbooks and presentations stay in the Cabling panel (stated in the README). `CablingPanel` holds the cabling design they need.

### Validation (Wi-Fi package and history difference)

- `npm test`: **653/653**. New: `test/wifiPackage.test.js` (2 tests: map fetched once, folders, checksums, area-weighted RSSI on a partial-cell room) and a history-difference test.
- `node scripts/e2e-wifi-package.mjs`: **6/6**.
  - A real Sionna RT Wi-Fi run: 2 floors, 2.4 and 5 GHz, model `79941944b203403d`, GPU, reused from the service cache on reruns.
  - The DOCX, the package and the companion variant were built in headless Chrome.
  - Checksums match; the DOCX carries document control; the statistics show 171 mÂ² evaluated per floor and band.
  - The script reads results in 4 MB chunks over DevTools; a single 3 MB transfer had timed out in the first attempt.
- `EXPECT_EQUIPMENT=3 EXPECT_HEATMAPS=4 node scripts/e2e-viewer-offline.mjs worker/out/wifi-package-e2e`: **14/14** offline.
- Cellular regression after these changes: `e2e-reports` 18/18, viewer 14/14. Build passed.

## Exact next task

1. Priority 6:
   - move the Wi-Fi history onto retained snapshots, with the same Compare/difference view as cellular;
   - cellular measurement comparison and error maps;
   - lazy map loading;
   - a browser check of the cellular Compare button.
2. Priority 3: a Wi-Fi cable schedule in the package (needs the cabling design outside `CablingPanel`), and an installed-length route breakdown.
3. Priority 7 (CAD: stairs, shafts, openings, section/clipping, view modes) has not been started in this continuation. Its results must feed the customer model in `customerModel.js`.

## Design drawings, connected DAS schematic, 3D RF model and icons (2026-12-02)

- Added a source rooted, port aware DAS layout model in `src/infra/cellular/reportNetworkLayout.js`. It walks the configured project nodes and cables, retains source/port relationships, merges source traces where they share a physical stage, identifies cycles and unresolved endpoints, and reports disconnected equipment. It uses the existing project network; it does not add modeled RF stages.
- The design PDF now has selectable **BTS to antenna RF distribution schematic** and **3D building and RF distribution views** sections in Report Centre. RF drawing sheets use cable IDs, catalogue cable labels, authoritative route lengths and estimated status, component/port labels, sector/feed coloring, unique continuation references, a drawing index, cycle/multi-input diagnostics and unfed antenna schedules. The floor-wise sector allocation table counts antenna reachability from each actual source and handles a floor served by several sources.
- The design summary distinguishes intended design area from available saved prediction area and uses recorded project metadata. 3D floor views render actual floor geometry, configured RF parts, antennas and physical DAS cable routes. The exported GLB now gives BTS, splitter, coupler, combiner, riser, omni and panel antenna devices distinct lightweight shapes, preserves feed color separately, and exports connected-equipment/port metadata subject to the existing engineering privacy option.
- Floor-plan PDFs now use catalogue-sized splitter and panel/omni symbols, legends derived from the equipment actually present, an on-drawing scale bar, and collision-aware antenna labels with leaders.
- The offline viewer retains its prediction heatmap selector/legend and adds an independent RF equipment legend with toggles for supported device and cable categories. Equipment selection shows model, floor, height, connected nodes, ports and already-exported antenna power/EIRP.
- Added `lucide-react`, `AppIcon` and `IconButton`; the project library, drawing quick tools and 3D navigation now use named Lucide imports. This is the first migration slice; the remaining workspace controls still need conversion.
- Added `test/reportNetworkLayout.test.js` for branching, shared nodes, coupler through/tap, disconnected antennas, cycles and unresolved endpoints. The existing legacy schematic PDF test now asserts that the expanded selected design report includes additional RF distribution pages.
- Validation: production build passed. Full `npm test` passed (677 passed, 1 skipped). Focused report, model and topology tests passed (22/22). Offline viewer E2E could not start because its prerequisite `worker/out/report-e2e` package is absent. The report PDF could be assembled to 11 pages from the synthetic DAS fixture only by substituting mock floor images; no renderable PDF viewer is available in this environment for inspecting those pages. The supplied Ravindra project and both referenced PDFs were absent from the attachment directory, so page-by-page visual inspection and project-specific reconciliation remain unverified.
- Known limitations: the current PDF schematic paginates in vertical branch bands and uses matched cable references, but orthogonal crossover clearance and dense-sheet readability still need rendered A4/A3 review against a representative large customer network. Terrace and architectural backgrounds are used only when present in project geometry. The RF catalogue currently supports the existing BTS/source, splitter, coupler, combiner, riser and antenna model types; no unsupported filter, amplifier, capacitor, connector or terminator is fabricated into the project graph.

## RF schematic and individual 3D label stabilization (2026-12-02)

- Changed RF distribution sheets to five branch rows per page, increasing vertical clearance for symbols and captions. Default cable annotations now use stable report references (`RF-Cnnn`), catalogue cable names when available, and recorded route lengths; equipment with UUID names receives a readable category label. Continuation annotations point to the drawing reference for the matching endpoint.
- Added catalogue display names, splitter output counts, coupler ratings and combiner configuration to customer-model extras. Couplers remain typed as couplers; labels and the inspector use the recorded catalogue rating.
- Added individual billboards to the offline viewer. They follow their equipment or cable object, including floor explosion, and support Off / ID / ID plus type or rating / ID plus model, size, category switches, selected-object priority and projected collision/distance filtering. Cable labels are off by default and show the exported cable ID and route length when enabled.
- Added label mode and size controls to the main 3D view. Its labels use catalogue splitter/coupler values and the actual antenna model; existing per-layer name toggles still apply.
- The report image renderer now logs structured WebGL and fallback failures and draws an explicitly identified isometric fallback from saved floor outlines, wall segments, RF routes and devices. Floors with no usable geometry/image output are consolidated onto a warning page instead of getting individual failed-image sheets.
- Added customer-model regression checks for catalogue-derived splitter/coupler metadata and standalone viewer label controls. `npm.cmd test`: 680 passed, 0 failed, 1 skipped. Production build passed. `git diff --check` passed.
- Generated [a synthetic four-page regression PDF](artifacts/rf-design-regression-synthetic.pdf) from the repository DAS fixture. It is not the requested Ravinder report; Node has no browser canvas, so this run exercised consolidated missing-render warnings rather than the WebGL/fallback image path.
- The named `ravinder_plan-cellular-reports.zip` was not found in the workspace or attachment directory. Its 35 PDF pages, GLB's 261 equipment objects, manifest, actual offline viewer, browser screenshots and rendered-page collision/bounds checks therefore remain unverified. The offline viewer E2E prerequisite package is still absent. Visual acceptance must wait until the named package and browser runtime are available.

### Recovery and package-specific validation

The earlier search above was scoped to the workspace and attachment directory. A broader local search found the customer package at `C:\Users\HP\Downloads\ravinder_plan-cellular-reports.zip`; this supersedes the earlier missing-package statement. The source archive contains the 35-page report, a 261-device/259-cable GLB, the interactive offline viewer, manifest and authoritative link-budget workbook. The original exported project snapshot itself is not included, so the package was regenerated from the archived GLB, workbook and original report pages.

- Rebuilt `artifacts/ravinder_plan-cellular-reports-fixed.zip`. The updated report has 40 pages: 13 paginated RF sheets, a distribution index, and ten per-floor isometric views rendered from the actual GLB. Original non-target report pages and the workbook are retained.
- Reconciled all 261 equipment objects and 259 cables. The GLB carries 60 catalogue-rated couplers, splitter output counts, readable port names with UUID endpoint traceability, and stable `RF-C001`… cable references. The workbook antenna schedule contains 127 unique IDs.
- Checked the PDF page count and text layer: the RF pages contain no UUID labels and include 392 readable cable-reference occurrences. The failed-render message is absent. All four manifest checksums match the rebuilt deliverables. The HTML viewer is self-contained, and the offline viewer opened from `file://` with networking disabled. Whole-building and isolated-ground-floor screenshots were captured; individual labels were visually checked after correcting their screen-space size.
- The ten floor-view images were rendered from the actual GLB and checked on representative floors. A local PDF rasterizer was unavailable, and Edge's headless PDF/vector contact-sheet attempt crashed, so the 13 schematic pages have not had raster page-by-page visual acceptance. The existing browser E2E prerequisite package is also still absent.
- Final code checks for this correction: `npm.cmd test` passed (680 passed, 1 skipped), `npm.cmd run build` passed, and `git diff --check` passed.

## Engineering exports against the supplied workbooks

- Reviewed the local three-sheet BOQ (summary, supply and service) and the 189-row, 45-column horizontal link-budget workbook. The horizontal reference separates through and tap losses, splitter stages, feeder length by type, other passive losses and source-to-EIRP totals. The BOQ uses quantity and buffer formulas, with separate site survey, design and installation services. Generated reports use the project snapshot and catalogue. The customer samples are local fixtures.
- The horizontal workbook now groups losses by actual component model and port, lists BTS output and antenna input separately, and includes a normalized ordered path, antenna schedule, cable loss by carrier, printable power summary and EIRP target checks. The worker supplies the path and selected output. Cables, connector losses and gains each have one accounting contribution.
- The BOQ adds a formula-linked summary and detailed supply sheet, catalogue provenance, purchase rounding and service basis. Physical feeders are counted once and assigned to their destination floor. Shared commercial accessories appear separately in the floor allocation. Detailed and standalone cable schedules expose centre-line, rise, drops, slack, specified length and estimation basis. Optional costing totals and cost per area use the entered rates.
- Enter commercial rules in the export dialog under **Report settings, survey and rates**. The optional JSON object accepts `accessories` and `services` arrays. Each rule uses `id`, `name`, `unit` and `basis`. Supported bases are `site`, `floors`, `areaM2`, `feederMetres`, `cableMetres`, `antennas`, `connectors`, `components`, `mountingPoints` and `outdoorPoints`. Optional `cableType` filters cable bases by catalogue ID. Quantity is the applicable measure minus `included`, floored at zero, capped by `cap` when supplied, divided by `per` and multiplied by `factor`. A manual `quantity` requires an override `reason`. Accessory `bufferPct` can override the supply buffer. Use separate rate IDs for each service tier. A missing service array preserves the standard service lines.
- The design PDF uses connected, paginated topology and distinct equipment symbols. Standalone DAS schematic, cable schedule and combined frequency-wise prediction PDF join the individual coverage and XLSX choices. RSRP and SINR use independent rendered images. The scoped offline HTML/GLB offers an option to include antenna input and peak EIRP by selected carrier.
- Existing saved predictions affected only by the generic catalogue migration can export again. Connector attenuation, antenna gain and pattern, feed configuration, geometry and propagation settings remain part of the freshness check. The worker currently uses a fixed polarization for these built-in patterns. The catalogue label never reached that solver.
- Validated the saved local project in the browser with a 36-page design PDF, 254 evaluated antenna/carrier rows across two frequencies and 259 unique physical cables. The 3.5 GHz 1F-A1 row gives 43 dBm source, 36.08768 dB loss, 6.91232 dBm antenna input, 4 dBi gain and 10.91232 dBm peak EIRP. A coverage-only export reopened as a 17-page PDF with nine maps from the actual saved 3.5 GHz run. The 2.35 GHz carrier had no saved prediction.
- A separate synthetic two-band browser export produced sixteen checksummed deliverables plus the manifest and README. Opened PDF and XLSX outputs, compared embedded RSRP and SINR images, verified the model's GLB header and per-carrier equipment data, and exercised the offline HTML from a network-disabled browser context.
- Production build passed. The repository test suite passed 654/654 with normal filesystem access. The three existing Python DAS backend checks also passed.
- Further engineering scope includes bend-radius assessment, independently driven feeds on one antenna, active DAS modelling, and validation of sector and operator allocation where infrastructure is shared. These require supported inputs and backend calculations. Commercial tiers currently use configured quantity rules and rate IDs. A dedicated tier editor remains open.
## Trunking and equipment catalogue follow-up (2026-12-03)

- Replaced the RF distribution card/rank drawing with a feeder-oriented vector
  layout. It uses the saved port-aware graph, reserves antenna rows, paginates
  vertically, draws orthogonal branches, emits metre-only cable labels, and
  checks symbol, label, route, and page bounds. The original floor/elevation
  overview remains separate.
- Added SQLite schema v2 global equipment storage, revision history, optimistic
  update checks, and `/api/equipment`. Projects continue to store their own
  specifications; applying a library revision is explicit and is checked
  against current per-carrier DAS evaluation before the local copy changes.
- Replaced antenna band JSON input with a numeric table and add/delete controls;
  added antenna power/connector/VSWR/PIM fields and frequency-overlap checks.
- Restored the actual geometry-based 3D fallback image in the report when the
  WebGL renderer reports a fallback. A missing image still produces a warning.
- Saved-project verification (`data/projects.sqlite`, `ravinder_plan`, updated
  2026-12-03): 127/127 antennas are graph-reachable; all 259 cable edges resolve;
  all 7 configured carrier feeds evaluate for 127 antennas with zero engine
  errors. The report builder calculated all 7 carrier budgets (1,813 route-height
  warnings total; 259 per carrier). Prediction runs are missing,
  so this verification does not claim coverage-map validity.
- A fresh 14-page RF drawing PDF generated from that SQLite project is at
  `artifacts/ravinder_plan-trunking-fresh.pdf` (13 feeder sheets plus index),
  built through `buildCellularReportData` using the saved project and local DAS
  budget engine. The connectivity details are at
  `artifacts/ravinder_plan-connectivity-check.json`. Poppler text extraction
  and generated layout collision checks pass. Visual raster acceptance remains
  incomplete: no Poppler/PyMuPDF rasterizer is installed, the computer-use bridge
  is unavailable, and installed headless browsers fail during GPU startup.
- Added project-store revision/loss-validation coverage and feeder pagination/
  topology tests. Final `npm.cmd test`: **685 tests, 684 passed, 1 skipped**.
- Final `npm.cmd run build` passes. The existing dependency directive, eval,
  mixed-import and large-chunk warnings remain.

