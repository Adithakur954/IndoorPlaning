# Report and export upgrade roadmap

**Updated:** 2026-12-01  
**Base checkout:** `f12ccbd391c7c416c39af62b42a9dfde8e1f1bf9` (`main`). See `REPORT_IMPLEMENTATION_STATUS.md` for the source audit and validation details.

## Existing architecture to preserve

- Wi-Fi engineering analysis and DOCX rendering stay in `utils/reportData.js`, `utils/reportBuilder.js`, `utils/reportImages.js`, `utils/report3d.js` and the related report modules.
- Cellular/DAS report calculations stay in `infra/cellular/reportData.js`, with existing PDF, Excel, PPTX and ZIP writers consuming its shared data object.
- Wi-Fi cable quantities, port power and routes come from `infra/wifi/design.js` and `infra/wifi/route3d.js`; DAS port power and cable losses come from `infra/cellular/das.js` and `infra/cellular/engine/`.
- RF values and metrics must come from actual saved worker outputs. `metrics.js`, `statistics.js`, `visual.js`, capabilities and the prediction contract are the authority for metric presence, definitions, stats, maps and provenance.
- Solver scene/GLB exports are retained; customer architectural GLB and offline HTML viewer will use a separate export model.

## Milestones

| # | Milestone | Status |
|---|---|---|
| 1 | Audit and immutable project/prediction export snapshot | **done** |
| 1b | Engineering report correctness (area-weighted statistics, NR labels, pinned maps, schema, compatibility, scope, readiness, partial export) | **done** |
| 2 | Unified Report Centre configuration, design-plan PDF, frequency-wise prediction reports | **partial** (cellular design PDF now includes selectable connected RF distribution, source allocation and project-geometry 3D sections; visual A4/A3 review and remaining design drawing improvements open) |
| 3 | Consolidated BOQ, detailed link budget and separate Wi-Fi/DAS cable schedules | **partial** (cellular BOQ simplified and verified; Wi-Fi cable schedule still separate) |
| 4 | Network schematics and customer PowerPoint presentations | **partial** (source rooted DAS network layout, port-aware connected PDF section, continuation references and diagnostics added; dense crossing/large-network visual verification remains open) |
| 5 | Customer architectural GLB and standalone offline interactive viewer | **partial update** (typed DAS geometry, feed colors, port/connection metadata and separate RF visibility legend added; run offline regression after this update; clipping, measurement and walkthrough remain open) |
| 6 | Complete ZIP package, manifest, privacy controls and export configuration | **done for cellular** (folders 01â€“07, checksums, customer and internal profiles); Wi-Fi files not yet in the package |
| 7 | Real-project verification, browser testing and performance optimization | **open** |

### Engineering workbook continuation

The detailed horizontal budget, normalized path, antenna schedule, formula-linked BOQ, cable schedule and configurable commercial rules now export from the shared snapshot. Floor plans use equipment pictograms and the schematic shows connected topology. The coverage choices include both individual carriers and a combined frequency-wise PDF. Local project and synthetic browser verification are recorded in `REPORT_IMPLEMENTATION_STATUS.md`. The next engineering milestone is to connect validated bend-radius and installed-route evidence to the schedule, then extend the worker model for independent RF feeds and active equipment.

### Cellular BOQ update

The cellular BOQ now defaults to a building matrix plus one seven-column sheet per selected floor, with shared infrastructure and service quantities separately identified. Detailed engineering worksheets remain optional. See the BOQ presentation update in `REPORT_IMPLEMENTATION_STATUS.md` for the ExcelJS generation/reload checks.
## Milestone 2 plan

1. Define the cross-network `ReportCentreSelection` and report snapshot API; avoid duplicating existing component/report calculations.
2. Add project metadata configuration without hardcoded customer branding. Reuse current cellular report settings and Wi-Fi logo loader, then consolidate fields, revision and title blocks.
3. Define design, carrier/frequency, floor, metric and section selections. Disable metrics not in capabilities/results; show stale/missing prediction warnings.
4. Reuse authoritative `predictionStatistics` for report maps, coverage and room/floor/building summaries where the existing UI path already uses it. Keep legacy Wi-Fi/CAD reports compatible while migrating.
5. Build separately identified carrier/frequency and floor sections. Include only metrics present in each selected worker result. Keep Wi-Fi RSSI/SNR separate from cellular RSRP/SINR; never invent RSRQ, throughput, path loss or interference maps.
6. Add tests for multiple operators/carriers, metrics missing from results, stale runs, floors with no map, grid compatibility, and snapshot identity.

### Milestone 2 implementation so far

- Cellular Report UI selects floors and RSRP/SINR metrics; report builders preserve a separate carrier/metric document and use saved map fields only.
- Design PDF uses the selected floor scope. Coverage/comparison PDFs and compliance workbook include separate metric rows, thresholds/units and prediction provenance.
- Shared `predictionStatistics` now supplies cellular report coverage/percentile calculations from the saved receiver cells.
- Selection and no-signal behavior have unit coverage. Missing SINR data is rejected with a precise export error. Stale jobs remain visible as unavailable in carrier status and cannot be exported.
- Cross-network selection, rich document configuration, per-room/building summaries, and visual PDF inspection remain open; see status file.

## Remaining design constraints

- A4/A3 and larger drawing sheets, vector floor plans and collision-tested readable labels are not available in the current PDF template.
- Existing cellular reports have editable company/designer/site fields and rate-card data, but lack the full project/customer/report references, revision approvals, logo/privacy configuration and document controls in the request.
- Existing workbook sheets are focused on supply/service, cables, link steps, floor coverage and cost. Consolidated equipment categories, actual cost completeness, explicit missing-price warnings and cross-network shared-equipment de-duplication need audit before extension.
- Cable schedules need route components (horizontal/vertical/riser/drop/slack/installed basis), both network types, connector counts and bend-radius warnings tied to their authoritative route implementations.
- Existing PPTX outputs are Wi-Fi cabling design and cellular feasibility; they are not a complete customer design presentation.
- The interactive offline viewer must be self-contained with no runtime fetch, external CDN, licensing secret or auth dependency. Do not claim offline support until browser tests run with the app server and internet unavailable.

## Exact next task

Bring the Wi-Fi DOCX and cabling exports into the Report Centre dialog and the package, and add Wi-Fi layers to the 3D model. Then start the prediction-integration items (history difference views, Wi-Fi retained snapshots). See `REPORT_IMPLEMENTATION_STATUS.md`.

## Design drawing continuation (2026-12-02)

The implementation status file records the new source rooted DAS distribution report, floor sector allocation, actual project-geometry 3D report views, typed customer model and offline RF visibility legend. Next, visually inspect A4/A3 PDFs from an authorized representative DAS project, verify continuation placement and cable-length labels on a large network, improve terrace/floor drawing context and collision-aware labels, and finish the Lucide migration across editor, report and settings controls. The supplied Ravindra PDFs/project fixture were not available in the provided attachment directory for this continuation.

## RF drawing and label correction follow-up (2026-12-02)

- Implemented tighter five-row RF schematic pagination, human-readable cable references and continuation destinations, catalogue-backed RF metadata, individual labeled devices in the main and exported 3D views, and a labeled geometry fallback for report rendering failures. See `REPORT_IMPLEMENTATION_STATUS.md` for verification results and the synthetic fixture PDF.
- Remaining acceptance work is project-specific: obtain the Ravinder report ZIP, inspect the actual 35-page report and every RF sheet, reconcile all 261 GLB devices and 127 antenna IDs to project data, and capture whole-building and isolated-floor views with the application server stopped.
- Add browser-level checks for WebGL failure/fallback rendering, screenshot capture, projected label collision and visibility after floor isolation/explosion. The local environment has no usable browser automation session, and the viewer E2E prerequisite package is absent.
- Revisit dense crossover routing and A4/A3 bounds using the actual customer graph; source-level pagination changes have not been visually accepted against that graph.

## Package recovery update (2026-12-02)

The Ravinder archive was later found in `C:\Users\HP\Downloads`, so the earlier “not available” items above are superseded for package-level regeneration and model reconciliation. The updated package is `artifacts/ravinder_plan-cellular-reports-fixed.zip`: 40-page report, 13 new RF sheets, refreshed index, ten actual-GLB floor views, enriched self-contained offline viewer, and matching manifest checksums. All 261 exported equipment objects, 259 cables and 127 antenna schedule IDs were reconciled. Whole-building and isolated-floor offline viewer checks were captured. Schematic text and page structure were validated, but all-page raster visual acceptance remains open because the local PDF rasterizer was unavailable and Edge's vector contact-sheet render crashed. The package does not include the original editable project snapshot.
