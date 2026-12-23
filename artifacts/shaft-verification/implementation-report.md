# Passive DAS implementation and verification

## Engineering

- Building shafts have independent floor ranges, per-floor geometry and verification, optional physical limits, and channel definitions shared by their entries. The toolbar, existing inspectors and Design Plan expose Standard and Multi-Port Riser workflows.
- Standard Risers keep their existing equipment and port IDs. Migration adds proposed shaft records for explicit legacy identities and preserves existing cable endpoints, RF losses and geometry. Legacy joints can be reviewed as one continuous coaxial feeder through an explicit conversion.
- Multi-Port Risers support up to 64 independently paired channels. Routing checks shaft continuity, selected channels, occupation, locks, cable types and configured capacity. Installation readiness distinguishes proposed routes, physical connectors and known cable-fill limits.
- JavaScript, Rust and Python consume the same port-aware RF contract. Signal paths preserve RU, port, carrier and branch identity. Each physical feeder has ordered logical segments. Attenuation follows the measured cable length at each frequency, with connector losses charged at the physical ends.
- Automatic floor design and repair allocate available channels in verified shafts with complete entries. They preserve continuous feeders when rebuilding a floor. The Design Plan traces active channels, and the existing 2D, 3D and export views show the shaft and feeder information.
- Trunking reports use channel-level connectivity. The workbook lists physical shafts and feeders and distinguishes cable segments from physical quantities. The portable archive includes Cellular predictions that use the worker's floor-list format.

## Verification

| Check | Result |
| --- | --- |
| JavaScript baseline | 1,082 passed, 14 failed. Rebuilding the stale local RF WebAssembly artifact recovered the automatic-design failures. |
| Final JavaScript suite | 1,100 passed, 6 failed. Each remaining failure also occurred in the baseline. |
| Focused shaft, RF, reporting and archive tests | 30 passed. They cover opposing directions, channel isolation, Standard Riser conversion, occupied ports, locks, attenuation, connector quantities, undo and redo, and archive remapping. |
| Rust | 17 unit tests and the golden-fixture test passed. |
| Python | 23 RF and DAS worker tests passed. The JavaScript-to-Python contract parity test also passed. |
| Web production build | Passed. Vite emitted its existing bundle-size and dependency warnings. |
| Live project | Saved and reopened an isolated copy of an existing five-floor project with two shafts and two continuous feeders. The 1,825 MHz prediction completed on the GPU for 90 antennas and returned two floors of finite RSRP and SINR data. The complete archive reimported with two current saved maps and remapped job IDs. |
| Report and model exports | Generated the trunking PDF, cable schedule and BOQ. The GLB contains shaft and feeder metadata. The offline HTML embeds the same model. |
| Browser and screenshots | The browser control host and the native Windows automation pipe were unavailable. Visual and interaction verification remains open. |
| Tauri desktop | Packaging reached the worker payload step and stopped because the approved `worker/models/floorplan_unet_run6.onnx` was missing. Installer and desktop UI verification remain open. |

The six remaining baseline failures are in `cellularPrediction.test.js`, `cellularReportStatistics.test.js`, `floorplanApi.test.js`, `floorplanBatchApi.test.js`, `floorplanDeviceApi.test.js` and `modelDeviceSettings.test.js`.

On an isolated project snapshot with 142 equipment records and 142 cables, the port index took about 9 ms and the first JavaScript RF evaluation about 54 ms. One hundred cached index and RF lookups together took under 1 ms. These are local engineering timings. Interactive viewport performance still needs browser verification.

## Changed source files

- Editor and configuration — `DesignPanel.jsx`, `AutoDasDesign.jsx`, `CellularPanel.jsx`, `DasInspector.jsx`, `DasSchematic.jsx`, `Plan2D.jsx`, `Plan3D.jsx`, `PortControls.jsx`, `Ribbon.jsx`, `ShaftConfigDialog.jsx`, `Field.jsx`, and `PlannerPage.jsx`.
- Data, routing and RF — `physicalShafts.js`, `shaftIdentity.js`, `shaftRouting.js`, `physicalPorts.js`, `model.js`, `planSchema.js`, `das.js`, `equipmentTransfer.js`, `rfSignals.js`, `rfInspection.js`, `schematicWires.js`, `floorReassignment.js`, `insertPart.js`, `clipboard.js`, and `duplicateFloor.js`.
- Automatic design and checks — `autoDesign.js`, `dasDiagnosis.js`, `optimizer.js`, and `eirpOptimizer.js`.
- Reports, viewer and archives — `reportData.js`, `reportEngineeringWorkbook.js`, `reportNetworkLayout.js`, `reportPdf.js`, `reportTopology.js`, `customerModel.js`, and `portableProjectService.js`.
- Automated tests — `multiShaftDas.test.js`, `shaftRouting.test.js`, `dasFixCabling.test.js`, and `portableProject.test.js`.

## Implementation decisions

The data uses the existing project JSON and stores shaft records under `cellular.physicalShafts`. The established Standard Riser input and output stay on the original channel, and each additional channel gets a permanent ID. New coordinates begin as proposals. The test project uses the existing building geometry with a second proposed shaft. Its positions are suitable for demonstrating the workflow and still require field verification.

Automatic floor design preserves the endpoints of existing continuous feeders. Floor duplication makes independent riser ports. Inter-floor feeder replicas require a new route through a shaft. The original project and the four pre-existing local edits were preserved. The implementation and verification files are local.
