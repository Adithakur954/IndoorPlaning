# Rust simulation service

[Repository overview](../README.md) · [Node API](../server/README.md) · [RF worker](../worker/sionna_worker/README.md)

This Axum service owns scene uploads, RF/optimisation jobs, worker processes, result files, cache and maintenance endpoints. It also exposes the shared Rust capacity and cellular RF crates natively and calculates the Wi-Fi cabling steps. Project editing/persistence remains in the Node API.

## Entry points and job flow

| File                                     | Responsibility                                         |
| ---------------------------------------- | ------------------------------------------------------ |
| [src/main.rs](src/main.rs)               | Environment, paths, listener and startup maintenance   |
| [src/api.rs](src/api.rs)                 | HTTP routes, request checks and licence/feature guards |
| [src/jobs.rs](src/jobs.rs)               | Job state, queue, execution and worker lifecycle       |
| [src/optimize.rs](src/optimize.rs)       | Optimisation submission                                |
| [src/cellular.rs](src/cellular.rs)       | Checks of Cellular prediction and design requests      |
| [src/wifi.rs](src/wifi.rs)               | Wi-Fi grids, routes, rack assignment, switches and PoE |
| [src/licensing.rs](src/licensing.rs)     | Licence and feature checks                             |
| [src/scene.rs](src/scene.rs), [src/settings.rs](src/settings.rs) | Checks of uploaded scenes and simulation settings |
| [src/bin/floorplan-geometry.rs](src/bin/floorplan-geometry.rs) | Geometry helper of the floor-plan worker |
| [src/maintenance.rs](src/maintenance.rs) | Saved-reference lookup and result/cache maintenance    |
| [Cargo.toml](Cargo.toml)                 | Service dependencies, including the capacity and RF crates |

The interface uploads a scene, submits a prediction or optimisation, polls its job ID and fetches per-floor maps when complete. The service invokes the appropriate Python worker with its job configuration. Cancellation and failure remain explicit job states; do not represent them as successful empty maps.

## API groups

| Routes                                                                  | Purpose                                                   |
| ----------------------------------------------------------------------- | --------------------------------------------------------- |
| `/api/scenes`, `/api/simulations`                                       | Scene upload and Wi-Fi simulation submission              |
| `/api/optimizations`                                                    | AP optimisation submission                                |
| `/api/simulations/{id}`, `/api/optimizations/{id}` and their map routes | Job status, result metadata and saved maps                |
| `/api/jobs/{id}` and `/api/jobs/{id}/cancel`                            | Result deletion and cancellation                          |
| `/api/model-version`, `/api/capabilities`                               | Worker/model identity and supported features              |
| `/api/cache`, `/api/cache/clear`, `/api/maintenance/cleanup`            | Cache and retained-result maintenance                     |
| `/api/capacity`                                                         | Native execution of capacity operations                   |
| `/api/cellular/predictions`, `/designs`, `/budget`                      | Cellular prediction jobs, DAS design jobs and link budget; needs the Cellular licence |
| `/api/cellular/rf`                                                      | One request to the [cellular RF engine](../rfcore/README.md); needs the Cellular licence |
| `/api/wifi/*`                                                           | Wi-Fi cabling steps: grids, routes, lengths, PoE, rack assignment and checks, switches, uplinks |

The [prediction contract](../contracts/prediction/README.md) describes the application-facing schemas. [Frontend adapters](../src/infra/prediction/adapters.js) currently translate to/from worker-specific payloads.

## Start and configuration

Use `npm.cmd run dev` from the repository root for ordinary development. That launcher builds the service in development mode, supplies its environment and passes its actual port to Vite/Node.

For a production-like standalone service, `npm.cmd run sim:service` builds/runs the release service with the configured public verification key. It requires a working Rust toolchain, worker dependencies and the public-key file described in the [licensing guide](../licensing/README.md). The matching Node API must point to the same service port and use the same trust anchor. Do not assume `.env` is loaded by Rust or by the standalone service script; export the needed variables in the shell or launcher.

| Variable                                                 | Meaning / default                                                               |
| -------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `SIM_PORT`                                               | Loopback listener port; default 3002; 0 requests an assigned port               |
| `INDOOR_DATA_DIR`                                        | Shared app data; development defaults to repository `data/`                     |
| `SIM_DATA_DIR`                                           | Optional simulation directory override; otherwise the app data's `simulations/` |
| `WORKER_DIR`                                             | Python package/model directory; defaults to repository `worker/`                |
| `WORKER_PYTHON`                                          | Python executable; otherwise use the worker virtual environment when present    |
| `JOB_TIMEOUT_SECS`, `SIM_CONCURRENCY`, `MAX_QUEUED_JOBS` | Job execution/queue limits                                                      |
| `MAX_UPLOAD_MB`, `CACHE_MAX_MB`                          | Upload and cache limits                                                         |

Use the same data directory for both backends. `PROJECTS_FILE` remains a compatibility override: maintenance looks for SQLite alongside that legacy JSON path. Startup can clean unreferenced old result jobs; the development launcher sets `SIM_SKIP_STARTUP_CLEANUP=1`. Keep backups before deliberately running cleanup against retained project data.

## Checks

From the repository root:

```powershell
cargo test --manifest-path service/Cargo.toml
```

Unit tests do not prove that a machine can load its Sionna/ONNX runtimes. Follow the [RF worker checks](../worker/sionna_worker/README.md#checks) and [floor-plan checks](../worker/floorplan/README.md#checks) for those paths. The [desktop guide](../src-tauri/README.md) covers packaged process startup and port wiring.
