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
| Rust RF engine (signal flow, feeds, Fix EIRP search, .msi pattern reading) | [rfEngine.js](rfEngine.js) loader, [rfWorkerClient.js](rfWorkerClient.js), crate [rfcore/](../../../rfcore/README.md) |
| Uploaded antenna patterns (.msi or .zip per antenna model, Uploaded/Default choice asked at Run, saved with each run) | [patternUpload.js](patternUpload.js), [AntennaPatternView.jsx](../../components/planner/AntennaPatternView.jsx) |
| Antenna patterns and supported bands                         | [antennaPattern.js](antennaPattern.js), [bands.js](bands.js)                                                   |
| Cellular job handling                                        | [Rust service](../../../service/src/cellular.rs), [Python worker](../../../worker/cellular_worker/__main__.py) |
| RF map calculation                                           | [predict.py](../../../worker/cellular_worker/predict.py), [kpi.py](../../../worker/cellular_worker/kpi.py)     |
| Engineering deliverables                                     | [reportExport.js](reportExport.js), [shared export guide](../export/README.md)                                 |

## Data and calculation flow

`plan.cellular` holds carriers, sectors, settings and network configuration. Antennas are plan sources with their floor and positions. Radio-unit output, physical port connections and resolved equipment transfer/loss data produce the RF signal-flow contract. The JavaScript engine evaluates design readiness and powers; Python mirrors the signal-flow calculation for worker-side use.

The prediction request takes the evaluated antenna feed powers and patterns into the propagation worker. Preserve the power reference point: conducted output, antenna-port power and EIRP are different quantities. Adding gain or feeder losses twice produces an incorrect link budget. [Prediction adapters](../prediction/adapters.js) handle payload and coordinate conversion; see the [prediction contract](../../../contracts/prediction/README.md).

The signal-flow contract defines handling of disconnected/invalid paths, loops, unsupported recombination, frequency-dependent losses and missing specifications. Do not substitute invented power values for an unevaluated feed. An explicitly unsupported or uncomputed metric stays unavailable rather than being represented by a zero-filled map.

## Design studies and deliverables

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
```

With the Python worker environment installed:

```powershell
Push-Location worker
./.venv/Scripts/python.exe -m unittest tests.test_signal_flow tests.test_cellular tests.test_das_backend
Pop-Location
```

[rfSignalParity.test.js](../../../test/rfSignalParity.test.js) additionally compares JavaScript/Python calculations; inspect its Python runtime prerequisites before running it. Keep test networks synthetic. Further references: [Cellular workflow](../../../docs/CELLULAR.md), [multi-operator RF engine](../../../docs/MULTI_OPERATOR_RF_ENGINE.md) and [physical port management](../../../docs/PHYSICAL_RF_PORT_MANAGEMENT.md).
