# Indoor Planner: Wi-Fi and Cellular / IBS / DAS

Indoor Planner is a local indoor wireless design application with separately licensed **Wi-Fi** and **Cellular / IBS / DAS** workspaces. It combines editable 2D/3D buildings, RF prediction, equipment planning and engineering reports. The Windows desktop distribution bundles the application services and worker runtimes.

## Workspaces

The repository implements both wireless workspaces. Each project belongs to one workspace; they share building geometry/editing infrastructure, imports, project storage and desktop packaging. Their radio configuration, calculations and results remain separate. The licence determines which workspaces are available.

| Capability            | Wi-Fi                                                                                    | Cellular / IBS / DAS                                                                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Radio configuration   | AP profiles, bands, channels, power and mounting                                         | LTE/NR carriers, operators, sectors, radio units and antenna patterns                                                                |
| Infrastructure design | AP-to-rack Ethernet, switches, PoE, pathways and risers                                  | Physical RF ports, feeders, combiners, splitters, couplers, risers and antenna feeds                                                 |
| RF prediction         | Strongest-AP RSSI and assumed-noise SNR                                                  | Carrier-specific RSRP/SINR; Best path and Total RSRP views when available in the saved map                                           |
| Design studies        | AP placement optimisation, demand/airtime, Monte Carlo and simulated load testing        | Automatic DAS Design (floor, ticked floors or building) with repair, real-prediction check and antenna reduction; Fix EIRP of an existing design; sectors and combiner outputs; design scenarios; link budgets and per-carrier signal-flow checks |
| Deliverables          | Engineering/band-comparison DOCX, prediction/cabling PDFs, BoQ, statistics and 3D review | Design/trunking and coverage PDFs, BoQ/link-budget workbooks, statistics and 3D review; additional outputs depend on supplied inputs |

Start with the [Wi-Fi module guide](src/infra/wifi/README.md) or the [Cellular module guide](src/infra/cellular/README.md). The [project code guide](docs/PROJECT_GUIDE.md) explains their shared application shell and separate computation paths.

The permanent frontend/compute ownership and behavior-preserving Rust migration rule is recorded in [Runtime architecture](docs/ARCHITECTURE.md).

For image-to-floor reconstruction, see [runtime ownership and implementation rules](docs/FLOORPLAN_RUNTIME.md): model workers, Rust geometry kernels, calibration/review state and performance validation.

## Shared building preparation

Create a project in the intended workspace, import PNG/JPG/PDF drawings or a building workbook, or draw the building manually. Calibrate scale, review reconstructed geometry/materials and align floors. The linked 2D/3D editor and local reconstruction pipeline support both workspaces; a Wi-Fi AP layout and a Cellular RF network are then designed within their respective projects.

Drawing imports use three steps: **Drawings and destination / Dimensions and review / Confirm import**. One or several drawings can be added above/below existing floors or replace a confirmed floor plan. See the [floor drawing import guide](docs/MULTI_FLOOR_IMAGE_IMPORT.md).

How a drawing becomes a floor (**Advanced reconstruction (beta)**, on by default):

- **A CAD PDF whose layers name the walls** is read directly from its own lines: walls, doors, glass and columns. The trained model is not used.
- **A picture, a scan or any other PDF** is read by the trained local model (currently run 6). The walls, openings and rooms are then rebuilt from its result.
- **The lengths printed on a picture are the real ones.** The floor takes them and the picture is stretched to lie under it. The user is asked only when printed lengths contradict each other or none is usable.
- The model and the text reading use the GPU when there is a working one, otherwise the CPU. There is nothing to switch on.

The result is a draft to compare with the drawing. Details: [floor-plan worker](worker/floorplan/README.md).

## Wi-Fi workflow

1. Create a Wi-Fi project and import floor drawings (PNG/JPG/PDF), a building workbook, or draw the building manually.
2. Calibrate the drawing scale, review reconstructed geometry and materials, and align floors where needed.
3. Place access points and configure their model, band, channel, power, antenna gain and mounting height.
4. Run ray-traced prediction and inspect RSSI/SNR, coverage targets and the configurable smooth or banded colour legend.
5. Review AP optimisation proposals before applying them. Compare the existing and optimised designs and the available band results.
6. Assess demand, radio airtime and internet capacity; run simulated user/traffic scenarios or progressive load studies. Import external survey measurements for comparison.
7. Plan racks, cable routes, risers, switches and PoE; review assumptions, quantities and imported cable-test results.
8. Export the selected engineering reports, prediction maps, quantities, statistics and offline 3D review package.

See the [Wi-Fi module guide](src/infra/wifi/README.md) for implementation entry points and the [client user manual](docs/CLIENT_USER_MANUAL.md) for Wi-Fi operating instructions.

## Cellular / IBS / DAS workflow

1. Create a Cellular project and prepare its floors, geometry, materials and alignment.
2. Place the BTS and give each radio unit its operator, 4G/5G, band and power; this is the only place bands are entered (the carriers are created from it, never assumed). Select antenna models or import compatible patterns/catalogue specifications.
3. Place antennas, splitters, couplers, combiners and risers, and choose sectors where needed.
4. Connect feeders, combiners, splitters, couplers and risers through physical ports. Review cable lengths, frequency-dependent losses, antenna-port power and the signal path for each carrier.
5. Resolve connectivity, equipment/passband and power-allocation issues before running prediction for the selected carrier and floors.
6. Review RSRP/SINR maps, floor/room coverage, receiver assumptions and smooth/banded legends. Where a saved map contains both grids, compare Best path (strongest antenna) and Total (cell-combined) RSRP without a new run.
7. Use the design tools under **Optimise** and review what they propose before applying it:
   - **Automatic DAS Design** places the antennas, cables, splitters and couplers of one floor, the ticked floors or the whole building from requirements the user types (signal level, coverage, room minimum, EIRP range, spacing, uplink). A network check and a **Repair** (simplest changes first) come before a redesign. After a design the real prediction runs once and is shown next to the estimate; **Remove extra antennas** takes out antennas that this prediction shows are not needed, and **Compare layouts** shows coupler chains and a splitter tree side by side.
   - **Fix EIRP** (EIRP Optimisation) brings the antennas of an existing design into an EIRP range with few part changes.
   - **Sectors & combiner** advises how many sectors the building's users need and which combiner output feeds which floors.
   - **Design scenarios** save the optimised, as-built and re-optimised networks and compare their predictions. **Remove DAS design…** clears the antennas and their cabling but keeps the BTS, combiners and risers.

   These studies are separate from Wi-Fi AP optimisation and capacity testing.
8. Export selected design/trunking, coverage and comparison reports, BoQ/link-budget outputs, engineering statistics and the offline 3D review package. Survey/rate-card-dependent outputs require those inputs.

See the [Cellular module guide](src/infra/cellular/README.md) for code ownership and checks, [multi-operator RF engine](docs/MULTI_OPERATOR_RF_ENGINE.md) for carrier/feed rules and [physical port management](docs/PHYSICAL_RF_PORT_MANAGEMENT.md) for connection behaviour.

## Architecture

| Component                                      | Responsibility                                                                                    |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| React / Vite / Three.js interface (`src/`)     | Project library, shared building editor, workspaces, maps and report controls                     |
| Node / Express API (`server/`)                 | Project persistence, imports, sessions, equipment and licensing; SQLite project storage           |
| Rust service (`service/`)                      | RF job orchestration, scene uploads, cache, saved maps, worker execution and Wi-Fi cabling calculations |
| Wi-Fi RF worker (`worker/sionna_worker/`)      | Sionna coverage prediction, adaptive sampling and AP placement optimisation                       |
| Cellular worker (`worker/cellular_worker/`)    | Carrier-specific propagation (each antenna's own map on request), Python twin of the signal flow, area DAS design job |
| Rust cellular RF engine (`rfcore/`)            | Signal flow, antenna feeds, Fix EIRP search, Automatic DAS Design, repair search, sector plan, coverage check on per-antenna maps and antenna-pattern reading; WebAssembly in the interface and native in the service |
| Shared floor-plan worker (`worker/floorplan/`) | Local reading of CAD PDF lines, pictures and scans; text, printed lengths, scale and geometry for review |
| Rust capacity engine (`capacity/`)             | Wi-Fi demand and load modelling; WebAssembly in the interface and native execution in the service |
| Tauri desktop launcher (`src-tauri/`)          | Native window, local backend lifecycle and Windows installer                                      |

The shared plan supplies both 2D and 3D views. RF jobs store large results separately; the project retains their references. See the [project code guide](docs/PROJECT_GUIDE.md) for the application and data flow.

## Installed application

Install the supplied Windows setup, open Indoor Planner and activate the licensed workspace(s). End users do not need to install Node, Rust or Python separately. WebView2 installation may require internet access on a machine where it is missing; online map features also require connectivity.

Use the [client manual](docs/CLIENT_USER_MANUAL.md) for installation and operation. Installed application data lives under `%LOCALAPPDATA%/com.indoorplanner.desktop/`, separately from this repository's development data.

## Developer setup

Run these commands from the repository root in PowerShell. Prerequisites for the full local workflow are:

- Node.js **24 or later** and npm, as required by `package.json` and the SQLite backend.
- Rust and Cargo; on Windows, the MSVC build tools required by Rust/Tauri.
- A Python environment compatible with [worker requirements](worker/requirements.txt). The Windows packager uses Python 3.13; see the [installer guide](docs/WINDOWS_INSTALLER.md) for its pinned runtime and native dependencies.
- The ONNX model for learned floor-plan reconstruction and a working Sionna CPU/GPU backend for RF jobs. These are separate prerequisites, not installed by npm. Follow the [floor-plan](worker/floorplan/README.md), [model](worker/models/README.md), [Wi-Fi RF worker](worker/sionna_worker/README.md) and [Cellular worker/module](src/infra/cellular/README.md) guides.

```powershell
npm.cmd ci
python -m venv worker/.venv
./worker/.venv/Scripts/python.exe -m pip install -r worker/requirements.txt
npm.cmd run dev
```

`npm run dev` builds and starts the Rust service, starts or reuses the Node API, and starts Vite. Open the local URL printed by the launcher. Vite defaults to port 5173 and requires that port to be free; set `VITE_PORT` for another browser-development port. The API starts at 3001 when available and the simulation service reports its selected port to the launcher. Restart a reused API to pick up backend changes.

The development launcher sets the local development licence mode. It does not require a publisher signing key. Production-like runs and distributable builds use the [licensing configuration](licensing/README.md).

[`.env.example`](.env.example) documents optional settings. `VITE_GOOGLE_MAPS_API_KEY` enables optional map interaction; never put secrets into `VITE_` variables because they are exposed to the browser. Use the same `INDOOR_DATA_DIR` for both backends when relocating development data.

## Build and checks

| Command                                         | Purpose                                                                                  |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `npm.cmd run build`                             | Build the frontend into `dist/`; does not package or launch the other services           |
| `npm.cmd start`                                 | Start the Node API and serve an existing frontend build; does not start the Rust service |
| `npm.cmd test`                                  | Run the JavaScript test suite                                                            |
| `npm.cmd run capacity:test`                     | Run the Rust capacity tests                                                              |
| `npm.cmd run capacity:build`                    | Rebuild the capacity WebAssembly artifact; requires the WASM Rust target                 |
| `npm.cmd run rf:test`                           | Run the Rust cellular RF engine tests                                                    |
| `npm.cmd run rf:build`                          | Rebuild the cellular RF WebAssembly artifact; requires the WASM Rust target              |
| `npm.cmd run test:wifi-parity`                  | Compare JavaScript and Rust Wi-Fi cabling results; the application must be running       |
| `npm.cmd run sim:service`                       | Build and run the Rust service on its own                                                |
| `cargo test --manifest-path service/Cargo.toml` | Run Rust service tests                                                                   |
| `npm.cmd run desktop:dev`                       | Run the Tauri development application                                                    |
| `npm.cmd run desktop:build`                     | Prepare and package the Windows installer; additional prerequisites apply                |
| `npm.cmd run desktop:smoke`                     | Check the built desktop executable, adjacent payload and activation-screen startup       |

For production-like local hosting, run the Rust service separately with `npm.cmd run sim:service` and configure the same service port and licensing trust anchor for the Node API. Follow the [service guide](service/README.md); `npm start` alone is not the full RF application.

The [Wi-Fi RF worker](worker/sionna_worker/README.md), [Cellular module](src/infra/cellular/README.md) and [floor-plan](worker/floorplan/README.md) guides include their focused JavaScript/Python checks. `npm test` covers both workspaces; the capacity commands apply to Wi-Fi and the `rf:` commands to Cellular. Live API/browser smoke scripts require running services and may create temporary projects; consult each script's header before running it.

## Storage and project transfer

Development defaults to `data/`. Current projects are stored in `projects.sqlite`, not maintained in `projects.json`; the latter is a preserved one-time migration source. Simulation results, imports and session files are stored alongside the database in their respective directories.

For a consistent manual backup, stop the application and both services, then copy the entire data directory and any separately configured simulation directory. Copying only the main SQLite file while it is open can miss committed WAL data. An editable `.ida` archive transfers one project; a customer report ZIP/offline viewer is a separate review deliverable. See [project storage](docs/PROJECT_STORAGE.md) and [portable project format](docs/PORTABLE_PROJECT_FORMAT.md).

## Module documentation

| Module                                                            | Guide                                            |
| ----------------------------------------------------------------- | ------------------------------------------------ |
| Wi-Fi workflow, APs, colouring and cabling                        | [Wi-Fi](src/infra/wifi/README.md)                |
| Cellular / IBS / DAS, physical RF network and carrier predictions | [Cellular](src/infra/cellular/README.md)         |
| Wi-Fi RF prediction and AP optimisation                           | [Sionna worker](worker/sionna_worker/README.md)  |
| Drawing reconstruction and calibration                            | [Floor-plan worker](worker/floorplan/README.md)  |
| Wi-Fi demand, Monte Carlo and load testing                        | [Capacity engine](capacity/README.md)            |
| Cellular RF calculation, Fix EIRP, Automatic DAS Design, repair, sectors | [Cellular RF engine](rfcore/README.md)         |
| Engineering exports and offline review                            | [Reports and export](src/infra/export/README.md) |
| Node API and SQLite persistence                                   | [Server](server/README.md)                       |
| Rust job service and cache                                        | [Simulation service](service/README.md)          |
| Windows application and packaging                                 | [Desktop](src-tauri/README.md)                   |
| Activation and workspace entitlements                             | [Licensing](licensing/README.md)                 |

Specialist references: [floor-plan model](worker/models/README.md), [model training](train/README.md), [prediction contract](contracts/prediction/README.md) and [RF signal-flow contract](contracts/rf-signal-flow/README.md).

Further guides: [project code guide](docs/PROJECT_GUIDE.md), [user manual](docs/USER_MANUAL.md), [Wi-Fi client manual](docs/CLIENT_USER_MANUAL.md), [Wi-Fi cabling](docs/WIFI_CABLING.md), [Wi-Fi capacity](docs/CAPACITY_ENGINE.md), [Cellular details](docs/CELLULAR.md), [multi-operator RF engine](docs/MULTI_OPERATOR_RF_ENGINE.md), [physical RF ports](docs/PHYSICAL_RF_PORT_MANAGEMENT.md), [ray tracing](docs/RAY_TRACING.md) and [Windows installer](docs/WINDOWS_INSTALLER.md).

## Interpretation and documentation scope

Both workspaces produce planning estimates. Wi-Fi SNR uses an assumed noise floor; Wi-Fi capacity/load studies simulate demand rather than sending live traffic. Cellular RSRP/SINR depend on evaluated antenna feeds, pattern/receiver settings and the worker's interference/noise assumptions; they are not field measurements or Wi-Fi KPIs. Optimisation/design proposals require engineering review. In either workspace, smooth colouring changes map presentation, not solver accuracy. Verify imported geometry and component specifications, and confirm the design with external field measurements. Cabling calculations and imported tester results do not certify an installation.

Documentation examples use generic values. Do not commit credentials, activation tokens, signing keys, customer drawings, survey logs or project databases to documentation. Module guides own implementation details; the main README links to them so setup instructions and model limitations do not have to be copied into every guide.
