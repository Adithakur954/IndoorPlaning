# Cellular / IBS / DAS planning

[Repository overview](../../../README.md) · [Wi-Fi workspace](../wifi/README.md) · [RF signal-flow contract](../../../contracts/rf-signal-flow/README.md)

Cellular is a separately licensed workspace for LTE/NR carriers, sectors, antenna patterns and distributed antenna systems. It shares building geometry, editing and project storage with Wi-Fi, but has its own RF network, predictions and engineering outputs. Cellular RSRP/SINR must not be presented as Wi-Fi RSSI/SNR.

## Main implementation

| Area                                                         | Entry points                                                                                                   |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Saved Cellular plan, carriers and settings                   | [model.js](model.js)                                                                                           |
| Radio units and carrier allocation                           | [radioUnits.js](radioUnits.js), [carrierMapping.js](carrierMapping.js)                                         |
| Physical equipment ports and connections                     | [physicalPorts.js](physicalPorts.js)                                                                           |
| Canonical signal-flow input, evaluation and prediction feeds | [rfSignals.js](rfSignals.js), [engine/signalFlow.js](engine/signalFlow.js)                                     |
| Rust RF engine (signal flow, feeds, EIRP Optimisation search, Automatic DAS Design, .msi pattern reading) | [rfEngine.js](rfEngine.js) loader, [rfWorkerClient.js](rfWorkerClient.js), crate [rfcore/](../../../rfcore/README.md) |
| Uploaded antenna patterns (.msi or .zip per antenna model, Uploaded/Default choice asked at Run, saved with each run) | [patternUpload.js](patternUpload.js), [AntennaPatternView.jsx](../../components/planner/AntennaPatternView.jsx) |
| Automatic DAS Design of a floor                              | [autoDesign.js](autoDesign.js), [AutoDasDesign.jsx](../../components/planner/AutoDasDesign.jsx)                |
| EIRP Optimisation of an existing design                      | [eirpOptimizer.js](eirpOptimizer.js), [EirpOptimizer.jsx](../../components/planner/EirpOptimizer.jsx)          |
| Cable drawing: suggestions for the next connection, tidy routes along corridors | [nearestConnection.js](nearestConnection.js), [cableDrawing.js](cableDrawing.js), [cableTidy.js](cableTidy.js) |
| Design plan (a view of the physical network) and its export  | [designPlanView.js](designPlanView.js), [designPlanExport.js](designPlanExport.js), [insertPart.js](insertPart.js) |
| Equipment symbols shared by editor, design plan, PDF and images | [editorSymbols.js](editorSymbols.js)                                                                        |
| Carriers from radio units                                    | [radioUnitCarrierLink.js](radioUnitCarrierLink.js)                                                             |
| Importing parts and antenna models                           | [partImport.js](partImport.js) (CSV/Excel), [antennaImport.js](antennaImport.js) (from another project)       |
| Floors covered by a saved run; bands to run again            | [runFloors.js](runFloors.js), [autoPrediction.js](autoPrediction.js)                                           |
| Antenna patterns and supported bands                         | [antennaPattern.js](antennaPattern.js), [bands.js](bands.js)                                                   |
| Cellular job handling                                        | [Rust service](../../../service/src/cellular.rs), [Python worker](../../../worker/cellular_worker/__main__.py) |
| RF map calculation                                           | [predict.py](../../../worker/cellular_worker/predict.py), [kpi.py](../../../worker/cellular_worker/kpi.py)     |
| Engineering deliverables                                     | [reportExport.js](reportExport.js), [shared export guide](../export/README.md)                                 |

## Data and calculation flow

`plan.cellular` holds carriers, sectors, settings and network configuration. A radio unit that states its operator, technology and band is linked to its carrier automatically; the carrier is created when the project has none. A link the user chose is kept. Operators are never assumed. Antennas are plan sources with their floor and positions. Radio-unit output, physical port connections and resolved equipment transfer/loss data produce the RF signal-flow contract. Three engines evaluate that contract with the same results: Rust ([rfcore/](../../../rfcore/README.md)), JavaScript (the reference in the application) and Python (the prediction worker).

The prediction request takes the evaluated antenna feed powers and patterns into the propagation worker. Preserve the power reference point: conducted output, antenna-port power and EIRP are different quantities. Adding gain or feeder losses twice produces an incorrect link budget. [Prediction adapters](../prediction/adapters.js) handle payload and coordinate conversion; see the [prediction contract](../../../contracts/prediction/README.md).

The signal-flow contract defines handling of disconnected/invalid paths, loops, unsupported recombination, frequency-dependent losses and missing specifications. Do not substitute invented power values for an unevaluated feed. An explicitly unsupported or uncomputed metric stays unavailable rather than being represented by a zero-filled map.

## Design studies and deliverables

There are three separate design tools. Each shows its proposal for review before the plan changes.

| Tool                     | Starting point                          | What it does                                                                                              |
| ------------------------ | --------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **Automatic DAS Design** | One floor and the requirements typed by the user | Places omni and panel antennas and chooses cable routes, splitters, couplers and cables. Requirements include signal level, coverage, minimum EIRP, spacing and equipment to leave out. It can start new, add to a design or cable antennas already placed. If the power is too small it says what is missing |
| **EIRP Optimisation**    | An existing design                      | Brings every antenna's EIRP inside a range with few equipment changes. It never moves antennas, changes the BTS power or touches locked parts |
| **Optimized DAS**        | A floor's existing antennas, or verified mounting points | Previews cable and equipment changes within an EIRP range, using approved parts; the worker job described below |

Automatic DAS Design estimates coverage to choose places. Its powers are confirmed with the plan's own link budget; run the prediction to confirm coverage.

[DasOptimizer](../../components/planner/DasOptimizer.jsx) and [useDasComparison](../../hooks/useDasComparison.js) provide DAS proposal generation and manual/proposed prediction comparison. The worker's [DAS job pipeline](../../../worker/cellular_worker/das_job.py) handles design jobs. Review antenna/equipment placement, component choices, evaluated feeds, EIRP and coverage changes before adopting a proposal; this is separate from Wi-Fi AP search and capacity simulation.

[mapCells.js](mapCells.js) switches between Best path (the strongest single antenna) and Total (cell-combined) RSRP when the saved map contains both grids. Metric/carrier selection, per-carrier thresholds and smooth/banded presentation must stay consistent with report selection. Presentation changes do not constitute a new RF calculation.

[CellularReports](../../components/planner/CellularReports.jsx) exposes design/trunking, frequency-specific and combined coverage, and comparison PDFs; BoQ, link-budget, cable-schedule and RF-analysis workbooks; plus GLB/HTML offline review. Feasibility presentations and cost workbooks require their survey/rate inputs. [reportData.js](reportData.js) checks readiness for the selected carriers, floors, metrics and current saved results. Inspect the report profile and selected content before customer sharing.

## Workflow and configuration

Start the application using the [main developer setup](../../../README.md#developer-setup), or use the installed desktop app with Cellular entitlement. Create/select a Cellular project, prepare building geometry, configure carriers/sectors, place equipment and connect the network. Resolve readiness issues before running prediction. Review each carrier's thresholds, receiver assumptions and saved run before exporting.

The worker reports model/capability information through the Rust service. Only claim metrics supported by the current capability response. Cellular SINR uses its defined interference/loading/noise assumptions; it is not a physical survey measurement. Equipment catalogue defaults and imported patterns require engineering review against the intended components.

## Physical shaft identity

A riser node is a floor entry, not an additional physical shaft. The riser inspector can create/name a shaft, assign an entry to an existing shaft, or confirm a suggested group. Entries store `shaftId`/`shaftName` as ordinary project data; assignment preserves positions, ports, cables and RF calculations. Renaming updates every entry sharing that identity.

Legacy projects can show unconfirmed spatial suggestions using separated groups of riser nodes on different floors. No fixed count or project name is used. Ambiguous locations remain unassigned; nearby entries on the same floor cannot be automatically combined. Suggestions need review against drawings, especially where floor alignment is uncertain. Explicit identities take precedence over spatial suggestions. Estimated cross-floor cable geometry is never evidence of a new physical shaft. Route warnings remain available in the offline viewer.

## Checks

From the repository root:

```powershell
node --test test/rfSignalFlow.test.js test/rfSignalIntegration.test.js test/physicalPorts.test.js
node --test test/cellularPrediction.test.js test/cellularDas.test.js test/cellularMapStyle.test.js
node --test test/autoDesign.test.js test/eirpOptimizer.test.js test/cableTidy.test.js test/insertPart.test.js
npm.cmd run rf:test
```

With the Python worker environment installed:

```powershell
Push-Location worker
./.venv/Scripts/python.exe -m unittest tests.test_cellular
# These are pytest files; unittest finds no tests in them (python -m pip install pytest):
./.venv/Scripts/python.exe -m pytest tests/test_signal_flow.py tests/test_das_backend.py
Pop-Location
```

[rfSignalParity.test.js](../../../test/rfSignalParity.test.js) additionally compares JavaScript/Python calculations; inspect its Python runtime prerequisites before running it. Keep test networks synthetic. Further references: [Cellular workflow](../../../docs/CELLULAR.md), [multi-operator RF engine](../../../docs/MULTI_OPERATOR_RF_ENGINE.md) and [physical port management](../../../docs/PHYSICAL_RF_PORT_MANAGEMENT.md).
