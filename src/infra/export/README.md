# Engineering reports and export

[Repository overview](../../../README.md) · [Wi-Fi module](../wifi/README.md) · [Cellular module](../cellular/README.md)

This directory implements shared report snapshots, output packaging and customer 3D review. Wi-Fi and Cellular choose their own engineering content while using common snapshot and viewer infrastructure.

## Snapshot and data flow

1. The planner captures the project revision, selected prediction references and report settings using [reportSnapshot.js](reportSnapshot.js).
2. The snapshot is cloned and frozen, and a content key identifies its inputs. [reportSnapshotSchema.js](reportSnapshotSchema.js) defines its shape.
3. Builders read maps belonging to the selected job IDs through [mapCache.js](mapCache.js). Missing saved maps must be reported; a missing result must not silently become a fabricated heatmap.
4. [wifiPackage.js](wifiPackage.js) or the [Cellular report exporter](../cellular/reportExport.js) assembles the selected outputs and package metadata.

The snapshot key is a deterministic content identifier, not a signature. [checksum.js](checksum.js) supplies file checksums for package integrity; checksums do not encrypt the output or grant access control.

## Wi-Fi deliverables

[WifiReports](../../components/planner/WifiReports.jsx) lists available outputs and checks prerequisites. Depending on the selection, the application produces a single file or a ZIP containing:

| Output                                       | Implementation                                                                                                                |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Engineering report, DOCX                     | [reportBuilder.js](../../utils/reportBuilder.js), [docxBuilder.js](../../utils/docxBuilder.js)                                |
| 2.4 GHz versus 5 GHz comparison, DOCX        | [reportCompare.js](../../utils/reportCompare.js)                                                                              |
| Prediction and cabling maps, PDF             | [wifiPdf.js](wifiPdf.js)                                                                                                      |
| Bill of quantities / cabling workbook, XLSX  | [Wi-Fi package](wifiPackage.js), [cabling exports](../wifi/exports.js)                                                        |
| Coverage statistics, CSV and JSON            | [Wi-Fi package](wifiPackage.js)                                                                                               |
| Building model, GLB, and offline HTML viewer | [customerModel.js](customerModel.js), [viewerHtml.js](viewerHtml.js), [viewer implementation](../../viewer/customerViewer.js) |

The selected bands and existing/optimised variants must remain consistent across maps, statistics and the viewer. Preserve thresholds, legends and simulated-versus-measured labels. Source geometry, current cabling and saved RF results can have different prerequisites: BOQ/cabling needs a valid rack/design, while RF maps need available prediction results.

## Cellular deliverables

[CellularReports](../../components/planner/CellularReports.jsx) provides a separate report selection flow backed by [Cellular report data](../cellular/reportData.js) and [reportExport.js](../cellular/reportExport.js). Outputs include design/trunking and coverage/comparison PDFs; BoQ, link-budget, cable-schedule and RF-analysis workbooks; engineering statistics; and GLB/HTML offline review. Feasibility PowerPoint and cost estimation require the relevant survey/rate inputs.

Cellular outputs use selected carriers, metrics and floor scope, with current saved predictions where required. Preserve the chosen Best path/Total RSRP interpretation, receiver assumptions, thresholds and feed-power provenance. A physically connected DAS does not by itself establish evaluated per-carrier power or predicted coverage. Wi-Fi report formats and capacity results should not be described as Cellular outputs.

## Editable projects versus customer reports

A report ZIP and GLB/HTML viewer are review deliverables, not editable project backups. The `.ida` archive workflow is implemented in the Node API; see [portable project format](../../../docs/PORTABLE_PROJECT_FORMAT.md). A viewer can be opened offline, but its exported geometry, names and results remain part of that file. Review selected project content before sharing it.

Documentation and tests should use generic project metadata and synthetic geometry. Do not put actual customer reports, drawings, addresses, survey data or activation information in README examples.

## Checks

From the repository root:

```powershell
node --test test/reportSnapshot.test.js test/reportCentre.test.js test/wifiPackage.test.js
node --test test/reportCompare.test.js test/reportSnr.test.js test/customerModel.test.js
node --test test/engineeringCellularReports.test.js test/cellularReportSnapshot.test.js
```

Browser-dependent exports also need visual review in their target viewer. Automated structure/content checks do not prove Word/PDF layout or real-building RF accuracy. See [report implementation details](../../../docs/REPORT.md) and the [client manual](../../../docs/CLIENT_USER_MANUAL.md).
