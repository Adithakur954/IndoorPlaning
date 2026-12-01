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
| 2 | Unified Report Centre configuration, design-plan PDF, frequency-wise prediction reports | **partial** |
| 3 | Consolidated BOQ, detailed link budget and separate Wi-Fi/DAS cable schedules | **partial** (existing cellular workbook and Wi-Fi cable export) |
| 4 | Network schematics and customer PowerPoint presentations | **partial** (Wi-Fi cabling PPTX and cellular feasibility PPTX exist) |
| 5 | Customer architectural GLB and standalone offline interactive viewer | **open** (only solver scene GLB exists) |
| 6 | Complete ZIP package, manifest, privacy controls and export configuration | **partial** (cellular bundles have README and manifest; no unified privacy controls) |
| 7 | Real-project verification, browser testing and performance optimization | **open** |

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

Complete milestone 2 per-room/building carrier statistics and report availability messaging, then wire Wi-Fi and cellular reports to a shared Report Centre selection/configuration model. Do not start the interactive viewer until customer model data, privacy filtering and a verifiable offline build format are defined.
