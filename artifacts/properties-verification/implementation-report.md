# Dynamic Properties Ribbon and Smart Sidebar

The editor now uses one Properties tab for building, floor, room, wall, door, window, furniture, measurement, BTS and radio unit, combiner, standard riser, multi-port riser, physical shaft, splitter, coupler, antenna, RF cable, Wi-Fi access point, Wi-Fi infrastructure, and multiple selections. Explicit selection opens the tab when the editor is idle. Automatic activation pauses during drawing, placement, cable connection, port selection, and prediction. Settings dialogs open from their action buttons.

## Changed files

| Files | Role |
| --- | --- |
| `PropertiesRibbon.jsx`, `propertySelection.js`, `Ribbon.jsx`, `legacy.css`, `tailwind.css` | Resolve the context and render its controls in the existing Ribbon groups. |
| `PlannerPage.jsx`, `Plan2D.jsx`, `DasSchematic.jsx`, `WifiDesignPlan.jsx` | Share selection across the editors and connect actions to existing mutations, navigation, and previews. |
| `DesignPanel.jsx`, `DasInspector.jsx`, `CellularPanel.jsx` | Move quick controls into Properties and keep the detailed inspector workflows. |
| `AddFloorDialog.jsx`, `BtsConfigPanel.jsx`, `ShaftConfigDialog.jsx`, `Field.jsx` | Reuse floor copy, RF output configuration, shaft channel settings, and validated input commits. |
| `test/propertiesRibbon.test.js` | Cover selection mapping, tool protection, field selection, undoable edits, and contextual rendering. |

## Ribbon and sidebar

Properties contains quick floor and architectural fields, positions and rotation, RF model and cable fields, antenna and AP controls, and shortcuts to configuration. It also shows derived floor heights, cable route measurements, port usage, and feedback for mixed values. The sidebar keeps diagnostics, validation, predictions, signal-flow details, ports and connections, and advanced workflows. It restores quick controls when users switch away from Properties.

Floor heights use the existing floor-stack calculation. Floor duplication opens the existing add-floor dialog in copy mode. Advanced rack and Ethernet configuration stays in Cabling, which the Ribbon can open directly. Feeder tracing reuses the Design Plan. Its Properties panel opens below the floor tabs as an overlay so the existing diagram height and floor navigation are preserved.

## Automated verification

| Run | Passed | Failed |
| --- | ---: | ---: |
| Baseline at `4425fce` | 1124 | 6 |
| With Properties | 1130 | 6 |
| New Properties tests | 6 | 0 |

The same six failures occurred in both full runs. They were in `cellularPrediction.test.js:187`, `cellularReportStatistics.test.js:346`, `floorplanApi.test.js:13`, `floorplanBatchApi.test.js:21`, `floorplanDeviceApi.test.js:14`, and `modelDeviceSettings.test.js:6`. The Vite production build passed. RF and prediction implementations and persisted data contracts were unchanged. The full suite exercised existing engineering and Wi-Fi behavior, with the baseline failures listed above.

Tauri interaction could not be verified in this environment. The desktop automation host was unavailable and `worker/models/floorplan_unet_run6.onnx`, which the desktop packager requires, was absent.

## Browser verification

The baseline rendered the Ribbon from `4425fce`. Headless Chrome then ran the edited application against an isolated test project. Chrome measured the floor, BTS, multi-port riser, RF cable, antenna, and Wi-Fi access point panels at each window size. Dimensions below are in CSS pixels.

| Viewport | Device scale | Original Ribbon | Properties Ribbon | Tab row | Panel |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1440 × 920 | 100% | 115 | 115 | 32 | 82 |
| 1100 × 800 | 125% | 115 | 115 | 32 | 82 |

The tab matched the existing font family, 11 px size, and 700 weight. The shared actions matched the original 64 px height and 12 px text. Icons measured 22 px with a 1.7 stroke, and compact inputs matched the previous Network Ribbon at 26 px tall with 12 px text. [Computed measurements](layout-measurements.json)

Browser checks exercised floor selection, input validation, Escape on a draft value, Undo and Redo, saving and reopening, BTS and Radio Unit dialogs, standard and multi-port risers, feeder channel settings, RF cable and antenna selection, Shift-click multiple selection, Cellular Design Plan selection and floor navigation, manual tab changes, drawing-tool protection, and a Wi-Fi access point. The browser script measured the Ribbon and checked inspector redistribution for Floor. Three-dimensional canvas interaction and live RF budget results were outside this browser run. The isolated project API was running, while the separate simulation service was unavailable.

## Browser screenshots

- [Floor](floor.png)
- [BTS](bts.png)
- [Multi-Port Riser](riser.png)
- [RF cable](cable.png)
- [Antenna](antenna.png)
- [Wi-Fi access point](wifi.png)
