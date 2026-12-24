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
| Rust RF engine (signal flow, feeds, EIRP Optimisation search, Automatic DAS Design, repair search, sector plan, coverage check, .msi pattern reading) | [rfEngine.js](rfEngine.js) loader, [rfWorkerClient.js](rfWorkerClient.js), crate [rfcore/](../../../rfcore/README.md) |
| Uploaded antenna patterns (.msi or .zip per antenna model, Uploaded/Default choice asked at Run, saved with each run) | [patternUpload.js](patternUpload.js), [AntennaPatternView.jsx](../../components/planner/AntennaPatternView.jsx) |
| Automatic DAS Design of one floor, ticked floors or the building | [autoDesign.js](autoDesign.js), [AutoDasDesign.jsx](../../components/planner/AutoDasDesign.jsx)            |
| Network check, cause of each problem and the fixes offered   | [dasVerify.js](dasVerify.js), [dasDiagnosis.js](dasDiagnosis.js), [designAudit.js](designAudit.js), [issueFixes.js](issueFixes.js), [IssueFixes.jsx](../../components/planner/IssueFixes.jsx) |
| Repair of an existing design (simplest changes first)        | [dasRepair.js](dasRepair.js)                                                                                   |
| Fewer antennas checked on the real prediction; layouts compared | [antennaReduction.js](antennaReduction.js), [layoutOptions.js](layoutOptions.js)                            |
| Sectors and combiner outputs for the building's users        | [sectorPlan.js](sectorPlan.js), [SectorPlan.jsx](../../components/planner/SectorPlan.jsx)                      |
| Design scenarios (saved copies of the DAS network); removing a DAS design | [scenarios.js](scenarios.js), [DesignScenarios.jsx](../../components/planner/DesignScenarios.jsx), [ClearDasDesign.jsx](../../components/planner/ClearDasDesign.jsx) |
| Equipment names (A1, SP1, CP1, AT1 … numbered across the building) | [equipmentNames.js](equipmentNames.js)                                                                    |
| Risers, physical shafts and routes through a shaft           | [physicalShafts.js](physicalShafts.js), [shaftRouting.js](shaftRouting.js)                                    |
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

Editor → Cellular → **Optimise** offers one tool at a time ("What to optimise"). Each shows its proposal for review; the plan changes only when the user adds it, and every change is one undoable edit. Design scenarios are shown under every tool.

| Tool | Starting point | What it does |
| --- | --- | --- |
| **Fix EIRP** (EIRP Optimisation) | An existing design | Raises antennas below the minimum EIRP, or keeps every antenna inside a min–max range, with the fewest part changes, on every band the BTS sends. It never moves antennas, changes BTS power or touches locked parts ([eirpOptimizer.js](eirpOptimizer.js), search in `rfcore/src/eirp.rs`). |
| **Automatic DAS Design** | This floor, the ticked floors or the whole building, and the requirements the user types | Places omni and panel antennas and chooses cable routes, splitters, couplers and cables. Requirements: signal level, coverage (95 % by default), every room's minimum, SINR, minimum/maximum EIRP, spacing, mounting height, panel rooms, equipment to use, leakage outside and the uplink. Starts: keep and add, cable the antennas already placed, fix the cabling (keep the antennas) or new design. Several floors share one power budget through the riser. If the power is too small it says what is missing. |
| **Design DAS for an area** | A floor's antennas or verified mounting points | The older worker design job ([das_job.py](../../../worker/cellular_worker/das_job.py), [DasOptimizer.jsx](../../components/planner/DasOptimizer.jsx)). Only for a single-feed BTS; for a BTS fed from radio unit ports it says to use Fix EIRP. |
| **Sectors & combiner (capacity)** | The building's rooms (users from area per person and room kind) or a chosen figure, and the BTS | How many sectors the users need, which floors each serves and which combiner output feeds which floors. Advice only: nothing is wired. |

Automatic DAS Design in steps:

1. **Network check** before designing: every antenna's EIRP on every band from the plan's own link budget, the cause of each problem ([dasDiagnosis.js](dasDiagnosis.js)) and fixes offered as options ([issueFixes.js](issueFixes.js)). **Repair** ([dasRepair.js](dasRepair.js)) tries the simplest changes first and stops at the first level that meets the requirements: part swaps (the Fix EIRP search, unchanged), local changes on one floor, a branch moved on one floor; a full redesign is only offered when these fail.
2. **Design**: the engine estimates coverage to choose places, then the result is checked with the plan's link budget ("Network verified": every antenna fed and inside the EIRP range on every band, installation rules of [designAudit.js](designAudit.js)).
3. **Real prediction**: after a design the heat map runs once by itself (with each antenna's own map kept, `perAntennaMaps`) and the result shows **Coverage (real)** next to the estimate ("RF verified", [dasVerify.js](dasVerify.js)). Preview parts and antennas are drawn green until added.
4. **Remove extra antennas (checked on this prediction)** ([antennaReduction.js](antennaReduction.js)): takes out one antenna at a time, designs that floor's cabling again without it, rebuilds the floor's map from the antennas' own maps at their new EIRPs (Rust op `coverageCheck`) and keeps the removal only when coverage, every room's minimum and every band's EIRP still pass. **Undo** restores the design. Confirm the result with a new prediction.
5. **Compare layouts** ([layoutOptions.js](layoutOptions.js)): the same requirements designed as the engine's mix, coupler chains and a splitter tree, side by side (antennas, splitters, couplers, new cable, lowest EIRP, coverage, longest coupler chain); **Use** shows the chosen one.

Each design run keeps its typed requirements for the next time. A new design restarts equipment numbers from the highest name still in the building ([equipmentNames.js](equipmentNames.js)). **Remove DAS design…** (Design panel, outside the optimiser) takes the antennas, splitters, couplers and cables of the chosen floors out, keeps the BTS, combiners and risers, and first saves the network as the scenario "Before removing the DAS design".

**Design scenarios** ([scenarios.js](scenarios.js)) save named copies of the DAS network (optimised, as-built, re-optimised, other) with their figures and the prediction runs made for exactly that network. **Make live** puts one back into the plan; the difference map compares a scenario's prediction with the live one. Walls, rooms, settings and BTS bands are shared by every scenario.

Automatic DAS Design and the antenna reduction are planning tools: review the antennas, parts, EIRPs and the real prediction before adopting a design. [useDasComparison](../../hooks/useDasComparison.js) compares manual and proposed predictions of the area design job.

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
node --test test/autoDesign.test.js test/buildingDesign.test.js test/eirpOptimizer.test.js test/cableTidy.test.js test/insertPart.test.js
node --test test/dasRepair.test.js test/issueFixes.test.js test/scenarios.test.js test/sectorPlan.test.js test/antennaReduction.test.js test/equipmentNames.test.js
npm.cmd run rf:test
```

With the Python worker environment installed:

```powershell
Push-Location worker
./.venv/Scripts/python.exe -m pytest tests/test_cellular.py tests/test_signal_flow.py tests/test_das_backend.py
Pop-Location
```

[rfSignalParity.test.js](../../../test/rfSignalParity.test.js) additionally compares JavaScript/Python calculations; inspect its Python runtime prerequisites before running it. Keep test networks synthetic. Further references: [Cellular workflow](../../../docs/CELLULAR.md), [multi-operator RF engine](../../../docs/MULTI_OPERATOR_RF_ENGINE.md) and [physical port management](../../../docs/PHYSICAL_RF_PORT_MANAGEMENT.md).
