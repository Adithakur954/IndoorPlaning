# Node API and project storage

[Repository overview](../README.md) · [Rust service](../service/README.md) · [Storage details](../docs/PROJECT_STORAGE.md)

The local Express API persists projects, manages equipment and session imports, enforces licensing and connects the application to floor-plan reconstruction. It serves a built frontend when `dist/` exists. It is a local application backend without a multi-user account system.

## Entry points

| File / directory                                                                                     | Responsibility                                                              |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| [index.js](index.js)                                                                                 | Load `.env`, initialise the project store and bind the loopback listener    |
| [app.js](app.js)                                                                                     | Routes, licence guards, simulation proxy, static hosting and error handling |
| [config/paths.js](config/paths.js)                                                                   | Resolve development/overridden data and frontend paths                      |
| [routes/projects.js](routes/projects.js)                                                             | CRUD and portable project inspect/import/export                             |
| [services/projectService.js](services/projectService.js)                                             | Project validation and persistence operations                               |
| [repositories/projectStore.js](repositories/projectStore.js)                                         | SQLite schema, migration and transactional storage                          |
| [routes/floorplan.js](routes/floorplan.js)                                                           | Reconstruction, batch/preview and model-device endpoints                    |
| [services/floorplanService.js](services/floorplanService.js), [services/floorplanWorkerPool.js](services/floorplanWorkerPool.js) | Reconstruction jobs and queue; Python worker processes that stay loaded between drawings |
| [services/portableProjectService.js](services/portableProjectService.js)                             | `.ida` project archives                                                     |
| [routes/sessions.js](routes/sessions.js)                                                             | Local CSV/JSON session loading                                              |
| [routes/equipment.js](routes/equipment.js), [routes/radioUnitOptions.js](routes/radioUnitOptions.js) | Shared equipment and radio option management                                |
| [desktopProxy.js](desktopProxy.js)                                                                   | Forward configured RF-service routes                                        |
| [licensing/](licensing/)                                                                             | Node-side activation and feature enforcement                                |

## Start and configuration

Node.js 24+ is required for `node:sqlite`. From the repository root, `npm.cmd run dev` is the normal full development launcher. It builds/starts the Rust service and starts/reuses this API before Vite.

For a separately configured production-like local run:

```powershell
npm.cmd run build
npm.cmd start
```

These commands serve the interface and API only. Start/configure the [Rust service](../service/README.md) separately for RF operations and configure the [licensing trust anchor](../licensing/README.md). The API reads `.env`; standalone Rust processes do not read it automatically.

| Variable                  | Meaning                                                |
| ------------------------- | ------------------------------------------------------ |
| `PORT`                    | Node listener port; default 3001, bound to `127.0.0.1` |
| `INDOOR_DATA_DIR`         | Shared absolute writable application data directory    |
| `SIM_PORT`                | Rust service port used by the simulation proxy         |
| `LICENSE_PUBLIC_KEY_FILE` | Public verification key for production-like activation |

Restart this API after changing the Python floor-plan code: its worker processes keep the earlier code loaded.

The health endpoint identifies this API at `/api/health`. Protected endpoints require an active licence outside the explicit development mode. Loopback binding and licence activation are not substitutes for network-user authentication; do not treat this API as a ready-made shared internet service.

## Persistence and concurrency

The current store is `projects.sqlite`. On first initialisation, the API can migrate the legacy `projects.json` atomically and leaves that file unchanged. The database stores project metadata, complete plan JSON, saved simulation references, equipment and radio options. Large result files remain outside SQLite.

Frontend saves send `baseUpdatedAt`. A differing stored revision produces a conflict (`409`) rather than overwriting it. Calls omitting that field do not receive the same optimistic concurrency protection. Review/reload the newer project before retrying a conflict.

Wait for **Saved** before closing. For a manual backup, stop both backends and copy the full data directory, including WAL/result/import files and any separately configured simulation location. See [storage](../docs/PROJECT_STORAGE.md) and [portable project format](../docs/PORTABLE_PROJECT_FORMAT.md) for backup and transfer details.

## Checks

From the repository root:

```powershell
node --test test/projectStore.test.js test/projectsApi.test.js test/portableProject.test.js
node --test test/floorplanApi.test.js test/floorplanBatchApi.test.js test/desktopProxy.test.js
node --test test/licenseGateApi.test.js test/workspaceEntitlements.test.js
```

These use test fixtures/temporary storage. Live smoke scripts may modify temporary projects on a running API; read their headers and target configuration first. Keep production project data, `.env` values and activation records out of documentation examples.
