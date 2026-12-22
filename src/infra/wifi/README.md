# Wi-Fi planning and cabling

[Repository overview](../../../README.md) · [Project code guide](../../../docs/PROJECT_GUIDE.md)

This module supplies Wi-Fi infrastructure design and the browser bridges to capacity calculation. The complete Wi-Fi workflow also uses the shared editor, prediction hooks, Python RF worker and export modules; those responsibilities are linked below rather than duplicated here.

## Workflow and ownership

| Step                                             | Main implementation                                                                                                  |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Select workspace and load a plan                 | [workspace selection](../../workspace.js), [PlannerPage](../../routes/PlannerPage.jsx)                               |
| Configure AP model and radio                     | [AP profiles](../../config/apProfiles.js), [ApProfileEditor](../../components/planner/ApProfileEditor.jsx)           |
| Predict and display coverage                     | [prediction hook](../../hooks/useRayTracedPrediction.js), [RF worker guide](../../../worker/sionna_worker/README.md) |
| Propose AP placements and review before applying | [optimisation hook](../../hooks/useApOptimization.js), [apply operation](../../utils/applyOptimization.js)           |
| Assess demand and simulated load                 | [capacity bridge](capacityEngine.js), [capacity engine guide](../../../capacity/README.md)                           |
| Route AP links and engineer infrastructure       | [design boundary](designClient.js), [Rust engineering client](engineeringService.js), [reference calculation](design.js), [CablingPanel](../../components/panels/CablingPanel.jsx) |
| Export the design                                | [cabling workbook/presentation](exports.js), [engineering export guide](../export/README.md)                         |

APs are Wi-Fi sources in `plan.sources`. Configurable profiles live in `plan.apProfiles`; band-specific radio settings and saved run references let the interface distinguish existing and optimised results. Review a proposal before applying it to the plan. Edits that change simulation inputs can make an earlier result stale.

## Colouring and map display

`plan.thresholds` holds metric ranges and colours. `plan.wifiDisplay.mapStyle` selects smooth gradients or discrete bands; [logOverlay.js](../../utils/logOverlay.js) derives the ranges used by the map. [SmoothHeatmap.jsx](../../components/planner/SmoothHeatmap.jsx), [heatmapImage.js](../../utils/heatmapImage.js) and [wifiHeatmapWorker.js](../../utils/wifiHeatmapWorker.js) render the overlay. The Wi-Fi worker performs interpolation away from the main UI thread; the component retains the last applicable image while the replacement is drawn.

Changing the legend, opacity or smoothing changes presentation. It does not rerun the RF solver or improve its accuracy. Preserve the selected metric, band, thresholds and saved-run identity when comparing maps or producing reports. See [threshold editing](../../components/planner/WifiThresholdBands.jsx) and [prediction probes](predictionProbe.js).

## Cabling inputs and outputs

[designWifiCabling](design.js) consumes the plan, racks, risers, pathway assumptions, catalogue and rules. It produces AP cable runs, network/rack calculations, a bill of quantities and violations. [physicalWifiAps](design.js) groups radio sources belonging to the same physical device so cabling counts physical APs.

| Area                                          | Files                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------ |
| Path search, tray use and permitted crossings | [routing](../core/routing.js), [pathway assumptions](../core/pathway.js) |
| Lengths, mounting heights and 3D routes       | [route3d.js](route3d.js)                                                 |
| Cable electrical calculations                 | [ethernet.js](ethernet.js)                                               |
| Switch ports, PoE and rack engineering        | [network.js](network.js), [racks.js](racks.js)                           |
| Parts and configurable limits                 | [catalogue.js](catalogue.js)                                             |
| Approval level and checks                     | [approval.js](approval.js), [compliance.js](compliance.js)               |
| External cable-test CSV comparison            | [fieldTest.js](fieldTest.js)                                             |

`plan.cabling` stores the design inputs and audit information. Confirm ceiling access, pathway heights and wall-crossing permissions before treating estimated routes as installation plans. Imported certifier results are matched to designed links; the software does not perform physical cable certification. Replace illustrative catalogue specifications with the intended equipment values.

### What runs in Rust

The design request ([designClient.js](designClient.js), [designWorker.js](designWorker.js)) runs in a Web Worker and calls the Rust service through [engineeringService.js](engineeringService.js):

| Rust service calculates                                    | Called from                                      |
| ---------------------------------------------------------- | ------------------------------------------------ |
| Floor grids and cable routes, including shared trays       | [rustFloorGrid.js](rustFloorGrid.js), [rustRouteMetrics.js](rustRouteMetrics.js) |
| Which rack serves each AP                                  | [rustRackAssignment.js](rustRackAssignment.js)   |
| Link lengths, Ethernet/PoE, switch choice and packing, uplinks, rack checks | [rustRouteMetrics.js](rustRouteMetrics.js) |

[design.js](design.js) still assembles the complete design (cable runs, bill of quantities, violations) in JavaScript. It is also the reference and the fallback: if the service is unavailable, the design is calculated there. The [connection assistant](connectionAssistant.js) uses the same path. Check that both give the same result with `npm.cmd run test:wifi-parity` while the application is running. The migration rules are in [ARCHITECTURE.md](../../../docs/ARCHITECTURE.md). Do not mix this code with Cellular RF logic.

The Wi-Fi design plan is a view of the same APs, racks and risers: [wifiDesignPlanView.js](wifiDesignPlanView.js), [buildingSvg.js](buildingSvg.js) and [WifiDesignPlan.jsx](../../components/planner/WifiDesignPlan.jsx).

## Checks

From the repository root:

```powershell
node --test test/wifiEditor.test.js test/heatmapImage.test.js test/thresholdBands.test.js
node --test test/infraWifi.test.js test/infraEthernet.test.js test/wifiRoute3d.test.js
node --test test/infraDeliverables.test.js test/infraExports.test.js
node --test test/wifiDesignPlan.test.js test/wifiConnectionAssistant.test.js
```

These check software behaviour, not measured site accuracy. Broader [cabling details](../../../docs/WIFI_CABLING.md) and [acceptance status](../../../docs/WIFI_CABLING_ACCEPTANCE.md) describe assumptions and outstanding field verification. Use the [client manual](../../../docs/CLIENT_USER_MANUAL.md) for operating steps.
