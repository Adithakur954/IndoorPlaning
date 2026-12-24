# Cellular (IBS/DAS) module

[Repository overview](../README.md) · [Cellular implementation guide](../src/infra/cellular/README.md) · [Project code guide](PROJECT_GUIDE.md)

A separately licensed module (license feature `cellular`). It shares building geometry,
editing/import infrastructure, project storage and desktop services with Wi-Fi. Its antennas,
carriers, RF network, prediction runs, results, worker and model version are separate.
Cellular operations do not modify the Wi-Fi AP layout or its saved prediction/optimisation results.

## Status

### Trunking drawings and equipment library (2026-12-03)

- The RF distribution PDF uses a feeder layout built from the saved DAS graph and
  cable port assignments. Antennas keep distinct endpoint rows, symbols are
  compact, and cable callouts default to metres. Large component cards and
  graph-rank-only pagination are not used in this drawing. The existing
  floor/elevation trunk overview remains a separate report section.
- The SQLite project store now migrates from schema version 1 to 2 and stores
  custom equipment revisions in a global catalogue. Saves use an expected
  revision; projects keep their own copied specifications and library revision
  references. Applying a library item is a user action, and current DAS port and
  per-carrier feed checks run before the project copy is changed.
- Antenna band rows are edited in a table with add/delete actions and numeric
  validation. Built-in/project/global equipment sources remain separate, and
  IDA snapshots continue to carry project-specific catalogue copies.
- The global passive-equipment editor supports cable loss rows, fixed jumper
  length, connector family, coupler coupling/tap/through values, splitter ways
  and total insertion loss, and physical dimensions. Splitter excess loss is
  derived read-only; physically inconsistent losses and duplicate frequency
  rows are rejected.
- Coverage is only reported when a current saved prediction exists; physical
  DAS reachability and evaluated carrier feed are separate checks.

| Step | What                                                                                                                          | State                                                                                                       |
| ---- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 1    | Wi-Fi and cellular separated (scene export by network, own route, own worker, license gate, Wi-Fi staleness ignores antennas) | done                                                                                                        |
| 2    | Catalogue + carriers + antenna patterns → RSRP / SINR map                                                                     | done                                                                                                        |
| 3    | Several floors: floor heights, alignment and prediction floor selection                                                       | implemented; verify imported scale, registration and elevations                                             |
| 4    | DAS network editor; link-budget power feeds each antenna                                                                      | editor + calculated port powers done; generic splitter, coupler, feeder, adaptor, and combiner profiles     |
| 5    | BoQ, equipment specifications, cable schedule and link-budget workbooks                                                       | implemented in Cellular reports; outputs depend on selected scope and available inputs                      |
| 6    | Trunking/design, coverage and comparison reports; offline 3D review                                                           | implemented; current saved RF maps required for prediction outputs                                          |
| 7    | Several operators and per-carrier radio-unit/feed allocation                                                                  | implemented; do not infer Cellular MCS/throughput simulation from multi-operator support                    |
| 8    | DAS design proposals and manual/proposed RF comparison                                                                        | implemented for supported inputs; requires engineering review, not a guarantee of a globally optimal design |
| 9    | Automatic DAS Design of one floor, ticked floors or the building; network check, repair, real-prediction check, antenna reduction, layout comparison | implemented (2026-12-24); planning tool, review before adopting                                  |
| 10   | Sectors and combiner outputs from the building's users; design scenarios (optimised / as-built / re-optimised)                | implemented (2026-12-24); sector plan is advice only, nothing is wired                                      |

## Using it

1. Open the **Cellular** workspace (asked on start when the license has both Wi-Fi and cellular;
   with a cellular-only license the app opens there directly) and create or open a Cellular project.
   Each project is Wi-Fi or Cellular, never both.
2. Editor → **More tools** → **DAS network**: place a **Source (BTS)** and open its settings. Add radio
   units with operator, 4G/5G, band and power. This is the only place bands are entered: a matching
   carrier is created and linked, and Network & RF lists the bands read-only. Operators are never assumed.
3. Place **Antennas**, **Splitters**, **Couplers**, **Combiners** and **Shafts (risers)** from the same
   menu (models from the catalogue picker), then draw **Cables** from an output port to an input port,
   also to another floor through a riser. Cable length = run on the plan + floor height + extra length;
   loss per frequency from the cable table, plus connectors. Every antenna fed from the BTS gets its
   power from the network; the inspector shows the loss chain per band. Part losses come from the
   catalogue entries (editable in the equipment library).
4. Select an antenna to change its model, sector, height, mounting (wall faces the azimuth, ceiling
   faces down), azimuth and downtilt.
5. Cellular panel → **Prediction**: tick the floors and **Run**. Every band the BTS sends is run. The
   map shows RSRP or SINR; the panel gives the share of the floor at or above the target, median and
   range. Each band keeps its latest run, so switching bands needs no new run. Problems that block a
   run are listed with fixes.
6. Cellular panel → **Optimise**: Fix EIRP, Automatic DAS Design, Design DAS for an area, or Sectors &
   combiner, plus design scenarios. See the [Cellular module guide](../src/infra/cellular/README.md#design-studies-and-deliverables).
7. **Reports**: design/trunking, coverage and comparison PDFs, BoQ and link-budget workbooks, 3D review.

## Multi-operator DAS (radio units)

Cables can start at a radio unit port. Each radio unit then sends the carriers
assigned to it (BTS settings → radio unit → **Carriers and power**) with its
allocated power, through combiners with transfer data, splitters, couplers and
risers, to every antenna port. Operators and carriers stay separate signals;
the Design Plan's **RF signals** mode shows each one. Details, rules and
limitations: [MULTI_OPERATOR_RF_ENGINE.md](MULTI_OPERATOR_RF_ENGINE.md).

## Where it runs

- Planner: `src/infra/cellular`, `src/hooks/useCellularPrediction.js`, `CellularPanel` (Editor → Cellular).
- Scene: the building only (`buildSceneZip(plan, { sources: "none" })`); Wi-Fi scenes leave antennas out.
- Prediction: the planner sends the plan's DAS design (`dasDesignInput`) to `POST /api/cellular/designs`
  with action `predict` (`service/src/api.rs`); the worker (`worker/cellular_worker/das_job.py`) takes
  the antenna feeds from the rf-signal-flow contract (Python twin `signal_flow.py`) and runs
  `predict.py`. Identical designs reuse the cached result unless a fresh run is asked. Status and maps
  as for `/api/simulations/{id}`. `POST /api/cellular/predictions` (a ready-made antenna list) is
  still accepted by the service.
- With `profile.settings.perAntennaMaps` the worker also returns each antenna's own RSRP grid on its
  floor (`antennaRsrpDbm`), used to check designs without new runs (antenna reduction).
- License feature `cellular` is checked by the service and, in the desktop app, by the Node proxy.
- Engineering calculations (signal flow, feeds, Fix EIRP, Automatic DAS Design, repair, sectors,
  coverage check) run in the Rust crate `rfcore/` as WebAssembly in the planner; see
  [rfcore/README.md](../rfcore/README.md).

## How it is calculated

- Sionna RT traces every antenna with its own pattern, direction and port power, on all
  floors of the scene (slabs between floors), with the same materials as Wi-Fi.
- Pattern: the `.msi` file, else TR 38.901-shaped from the datasheet row of the carrier's band
  (gain, horizontal and vertical beamwidth, front-to-back ratio; omni when horizontal is 360°).
  A frequency no datasheet row covers is refused, not guessed.
- Antennas of one sector add up as one cell (**Total**, the default). **Best path** shows the
  strongest single antenna instead (as iBwave); both grids are saved, so switching needs no new run.
  RSRP = power − 10·log10(12 × resource blocks) (3GPP tables TS 36.101 / 38.101-1).
- SINR = best cell's RSRP over the other cells of the carrier (fully loaded) + thermal noise of
  one subcarrier + handset noise figure (default 7 dB). Outdoor interference is not included.

## Catalogue file

```json
{
  "antennas": [
    {
      "id": "vendor-model",
      "name": "Shown name",
      "vendor": "…",
      "model": "…",
      "type": "omni|panel|other",
      "maxPowerW": 50,
      "source": "which datasheet",
      "bands": [
        {
          "fromMHz": 1710,
          "toMHz": 2700,
          "gainDbi": 8,
          "hBeamwidthDeg": 65,
          "vBeamwidthDeg": 60,
          "frontToBackDb": 15
        }
      ]
    }
  ]
}
```

A file with any wrong entry imports nothing and lists what is wrong.

## Code

- `src/infra/cellular/`: see the table in the [Cellular module guide](../src/infra/cellular/README.md#main-implementation).
- `src/hooks/useCellularPrediction.js`, `src/components/planner/CellularPanel.jsx`,
  `CellularLegend.jsx`, `AutoDasDesign.jsx`, `EirpOptimizer.jsx`, `SectorPlan.jsx`,
  `DesignScenarios.jsx`, `src/services/cellular.js`.
- Rust: `rfcore/` (engine), `service/src/cellular.rs` and `service/src/api.rs` (requests and jobs).
- Worker: `worker/cellular_worker/` (job checks, patterns in Sionna, RSRP/SINR maths, DAS design jobs).
- Tests: `test/cellularPrediction.test.js`, `test/autoDesign.test.js`, `test/antennaReduction.test.js`,
  `worker/tests/test_cellular.py`, `npm run rf:test`, service unit tests.
