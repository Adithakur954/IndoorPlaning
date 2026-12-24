# Project code guide

[Repository overview](../README.md) · [Wi-Fi module](../src/infra/wifi/README.md) · [Cellular module](../src/infra/cellular/README.md)

This guide describes the shared application shell and the boundaries between modules. Detailed setup, algorithms and checks belong in the linked module READMEs. Source entry points are listed here to help locate changes without maintaining a second file-by-file copy of the entire repository.

## Runtime architecture

```text
React interface (Vite in development; built assets in desktop/local hosting)
  -> Node/Express API -> SQLite projects, imports, sessions and equipment
  -> Rust simulation service -> Python RF workers -> saved maps/results
  -> Rust capacity engine (Wi-Fi) and Rust cellular RF engine (rfcore) as WebAssembly
     in the browser, also linked natively by the Rust service

Windows desktop: Tauri owns the window and local backend process lifecycle.
```

| Workspace            | Interface / calculation path                                                                | Python worker            | Main outputs                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------- | ------------------------ | -------------------------------------------------------------------------------------------- |
| Wi-Fi                | AP profiles, prediction/optimisation hooks, capacity WASM and Ethernet/PoE cabling          | `worker/sionna_worker`   | RSSI/SNR, AP proposals, capacity scenarios and Wi-Fi engineering deliverables                |
| Cellular / IBS / DAS | Radio units/carriers, physical ports, RF signal flow and DAS design in Rust `rfcore`, carrier prediction | `worker/cellular_worker` | RSRP/SINR, evaluated feeds/link budgets, DAS designs and Cellular engineering deliverables |

The floor-plan reconstruction worker, geometry editor, Node project API, SQLite storage and desktop lifecycle support both paths. Wi-Fi capacity and AP optimisation are not the Cellular design engine.

[scripts/dev.mjs](../scripts/dev.mjs) builds and starts the Rust service, starts/reuses the Node API and then starts Vite. It passes the selected service port to the proxies. Vite uses a strict configured port, default 5173; browser development may set `VITE_PORT`. A reused Node API must be restarted when its backend code changes.

`npm run build` produces frontend assets only. `npm start` starts the Node API and serves those assets; RF jobs still require the Rust service and worker environment. In the installed application, [Tauri](../src-tauri/README.md) starts the bundled backends and configures their paths/ports.

## Routes, workspace and shared plan

| Entry point                                        | Responsibility                                                            |
| -------------------------------------------------- | ------------------------------------------------------------------------- |
| [src/main.jsx](../src/main.jsx)                    | React root and global styles                                              |
| [src/App.jsx](../src/App.jsx)                      | Activation boundary and project/planner routes                            |
| [src/workspace.js](../src/workspace.js)            | Licensed workspace selection and legacy project classification            |
| [ProjectsPage.jsx](../src/routes/ProjectsPage.jsx) | Project library and create/open/archive workflows                         |
| [PlannerPage.jsx](../src/routes/PlannerPage.jsx)   | Shared planner state, editing operations, module integration and autosave |
| [src/models/plan.js](../src/models/plan.js)        | Initial plan collections and defaults                                     |
| [planSchema.js](../src/utils/planSchema.js)        | Plan schema handling                                                      |

Routes are `/` for the project library and `/projects/:projectId/:section` for planner sections. Each project belongs to Wi-Fi or Cellular; the licence determines available workspaces. The shared plan includes floors, rooms, walls/openings, furniture, network sources, drawings, logs, preferences and saved-result references. Module-specific configuration extends it, such as `plan.cabling`, `plan.capacity` and `plan.cellular`.

The plan is the shared source for 2D/3D building views. Derived overlays, network calculations and map textures should not be confused with authoritative geometry or newly measured data.

## Editing and saving

The [ribbon](../src/components/planner/Ribbon.jsx) and inspectors select tools/settings. [Plan2D](../src/components/planner/Plan2D.jsx) and [Plan3D](../src/components/planner/Plan3D.jsx) emit editing actions to planner callbacks. Geometry, snapping, topology and undo helpers support these operations. [DesignPanel](../src/components/panels/DesignPanel.jsx) composes the views and editing controls.

Edits update planner state through the application's mutation/history path and are saved after a debounce through [projects.js](../src/services/projects.js). The [Node project service](../server/services/projectService.js) validates the request and [projectStore.js](../server/repositories/projectStore.js) saves metadata, plan JSON and current result references transactionally in SQLite. A caller's `baseUpdatedAt` guards against overwriting a newer revision; the API reports a `409` conflict when it differs. Callers omitting it do not receive that protection. Wait for **Saved** before closing.

View preferences are persisted with the project. When adding a saved setting, define an appropriate default/migration, restore it on load and include it in the existing save path. A local panel state change is not automatically a persisted project setting.

## Wi-Fi computation and rendering

1. [AP profiles](../src/config/apProfiles.js) and [ApProfileEditor](../src/components/planner/ApProfileEditor.jsx), opened from the Network ribbon, provide Wi-Fi radio configuration.
2. [useRayTracedPrediction](../src/hooks/useRayTracedPrediction.js) exports the scene, submits the job, tracks progress and restores saved runs. [useApOptimization](../src/hooks/useApOptimization.js) manages candidate/layout optimisation and its application to the plan.
3. [Prediction adapters](../src/infra/prediction/adapters.js) bridge the application contract and existing worker payloads. The [Rust service](../service/README.md) orchestrates the [Sionna worker](../worker/sionna_worker/README.md).
4. [Prediction jobs](../src/infra/prediction/jobs.js) and [savedResults](../src/utils/savedResults.js) identify saved results and their relationship to current inputs/model versions.
5. [SmoothHeatmap](../src/components/planner/SmoothHeatmap.jsx), [heatmapImage](../src/utils/heatmapImage.js) and [wifiHeatmapWorker](../src/utils/wifiHeatmapWorker.js) turn saved values and legend settings into display textures. Smoothing is presentation, not a new solver result.

The [capacity crate](../capacity/README.md) performs demand/airtime, Monte Carlo and progressive-load studies through its WebAssembly bridge. [Wi-Fi cabling](../src/infra/wifi/README.md) uses the placed physical APs, racks, pathways and catalogue to derive routes and quantities. Neither operation replaces a field survey.

## Cellular computation and rendering

1. [CellularPanel](../src/components/planner/CellularPanel.jsx), [RadioUnitsEditor](../src/components/planner/RadioUnitsEditor.jsx) and [RadioUnitCarriers](../src/components/planner/RadioUnitCarriers.jsx) configure carriers, sectors, antenna settings and radio-unit carrier/power assignments. [model.js](../src/infra/cellular/model.js) owns Cellular defaults and saved configuration.
2. [physicalPorts.js](../src/infra/cellular/physicalPorts.js), [carrierMapping.js](../src/infra/cellular/carrierMapping.js) and [rfSignals.js](../src/infra/cellular/rfSignals.js) resolve the physical network into per-carrier feeds. The [JavaScript signal-flow engine](../src/infra/cellular/engine/signalFlow.js) evaluates the port-aware contract; [Python signal_flow.py](../worker/cellular_worker/signal_flow.py) mirrors those calculations for the worker. The legacy single-feed path remains supported where applicable.
3. [useCellularPrediction](../src/hooks/useCellularPrediction.js) manages carrier/floor selection, readiness, job submission, saved runs and map selection. [request.js](../src/infra/cellular/request.js) and the shared [prediction adapters](../src/infra/prediction/adapters.js) build the worker payload from the building, patterns and evaluated antenna feeds. The plan's DAS design goes to `POST /api/cellular/designs` (action `predict`); the [Rust service](../service/src/api.rs) checks it ([cellular.rs](../service/src/cellular.rs)) and runs the [Cellular worker](../worker/cellular_worker/__main__.py), whose [DAS job](../worker/cellular_worker/das_job.py) takes the antenna feeds from the contract.
4. [predict.py](../worker/cellular_worker/predict.py) and [kpi.py](../worker/cellular_worker/kpi.py) calculate carrier-specific propagation and KPIs. [mapCells.js](../src/infra/cellular/mapCells.js) selects RSRP or SINR samples and switches Best path/Total RSRP when both grids are saved. [CellularLegend](../src/components/planner/CellularLegend.jsx) exposes metric, carrier, thresholds and presentation choices. These are separate from Wi-Fi RSSI/SNR maps.
5. [DasSchematic](../src/components/planner/DasSchematic.jsx) and [DasInspector](../src/components/planner/DasInspector.jsx) expose the network/design-plan view.
6. The **Optimise** view holds the design tools: [EirpOptimizer](../src/components/planner/EirpOptimizer.jsx) (Fix EIRP), [AutoDasDesign](../src/components/planner/AutoDasDesign.jsx) (Automatic DAS Design with network check, repair, real-prediction check, antenna reduction and layout comparison), [DasOptimizer](../src/components/planner/DasOptimizer.jsx) with [useDasComparison](../src/hooks/useDasComparison.js) (area design worker job), [SectorPlan](../src/components/planner/SectorPlan.jsx) and [DesignScenarios](../src/components/planner/DesignScenarios.jsx). Their searches run in the [Rust RF engine](../rfcore/README.md); JavaScript builds the requests and applies the reviewed answer. A proposed design must be reviewed before adoption.

The network includes source/radio-unit ports, feeders, combiners, splitters, couplers, risers and antenna ports. Connectivity is not the same as an evaluated carrier feed, and neither alone establishes RF coverage. Resolve graph, passband, power and pattern issues before reporting a current prediction. Source output, antenna-port power and EIRP have different reference points; applying antenna gain or feeder losses twice changes the result incorrectly.

See the [Cellular module guide](../src/infra/cellular/README.md), [multi-operator RF engine](MULTI_OPERATOR_RF_ENGINE.md) and [physical RF port guide](PHYSICAL_RF_PORT_MANAGEMENT.md) for implementation rules and focused checks.

## Drawings, logs and alignment

| Workflow                             | Entry points                                                                                                                                                                     |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drawing reconstruction               | [FloorplanImport](../src/components/planner/FloorplanImport.jsx), [floorplan service client](../src/services/floorplan.js), [worker guide](../worker/floorplan/README.md)        |
| Multi-floor review and alignment     | [MultiFloorImport](../src/components/planner/multiFloor/MultiFloorImport.jsx), [drawingFiles](../src/services/drawingFiles.js), [multi-floor guide](MULTI_FLOOR_IMAGE_IMPORT.md) |
| Reconstruction runtime and performance | [Rust/Python responsibilities and validation](FLOORPLAN_RUNTIME.md), [persistent worker pool](../server/services/floorplanWorkerPool.js), [native geometry bridge](../worker/floorplan/native_geometry.py) |
| Excel building and CSV/XLSX/ZIP logs | [imports.js](../src/services/imports.js), [excelPlan.js](../src/utils/excelPlan.js), [indoorZip.js](../src/utils/indoorZip.js)                                                   |
| Log KPI and overlays                 | [indoorLogKpis.js](../src/utils/indoorLogKpis.js), [logOverlay.js](../src/utils/logOverlay.js)                                                                                   |
| Prediction versus measurements       | [measurements.js](../src/infra/prediction/measurements.js), [PredictionPanel](../src/components/planner/PredictionPanel.jsx)                                                     |
| Geographic alignment                 | [AlignmentPanel](../src/components/panels/AlignmentPanel.jsx), [geographicAlignment.js](../src/utils/geographicAlignment.js)                                                     |

Reconstruction now uses local learned/hybrid/classical paths. Its model and runtime are described in [floor-plan reconstruction](../worker/floorplan/README.md); the removed `floorTrace.js`/OpenAI tracing route is not the current implementation. All imported geometry and scale proposals require review.

## Exports and module boundaries

[Report snapshots](../src/infra/export/reportSnapshot.js) freeze the selected project revision, prediction references and report settings. The [export guide](../src/infra/export/README.md) describes report generation, missing-map handling and offline review. Editable `.ida` archives are a separate Node API workflow described in the [portable format](PORTABLE_PROJECT_FORMAT.md).

| Workspace | Selection UI                                                     | Export implementation                                                                                                                                      |
| --------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wi-Fi     | [WifiReports](../src/components/planner/WifiReports.jsx)         | [wifiPackage.js](../src/infra/export/wifiPackage.js), [reportBuilder.js](../src/utils/reportBuilder.js), [reportCompare.js](../src/utils/reportCompare.js) |
| Cellular  | [CellularReports](../src/components/planner/CellularReports.jsx) | [reportExport.js](../src/infra/cellular/reportExport.js), [reportData.js](../src/infra/cellular/reportData.js)                                             |

Cellular export readiness depends on the selected carriers, metrics, floors and available current runs. BoQ/link-budget outputs use the physical network; feasibility/costing outputs also require their survey/rate inputs. Neither workspace should substitute stale/unavailable maps for the selected prediction.

Use the [Cellular guide](../src/infra/cellular/README.md) for carriers, physical ports, signal-flow evaluation and Cellular predictions; avoid mixing those calculations or KPIs with Wi-Fi. [Licensing](../licensing/README.md) is enforced in both backend paths, not only by workspace visibility.

For a new behaviour, update the responsible module and its tests/README together. Shared geometry changes should be checked in both 2D and 3D. Calculation changes should preserve input/output units, model identity and contract compatibility. New exports should use the same snapshot and saved result selection as their related maps/statistics.

## Validation and data handling

Use the root [build/check table](../README.md#build-and-checks) and each module's focused checks. Browser/desktop smoke scripts have additional runtime prerequisites and can create temporary data; inspect their headers first. Roadmaps describe proposed work and are not evidence that a capability is implemented.

Keep documentation examples synthetic and generic. Do not embed local credentials, actual activation tokens, machine identifiers or customer project/survey content. Storage locations, migration and consistent backups are covered by [PROJECT_STORAGE.md](PROJECT_STORAGE.md).
