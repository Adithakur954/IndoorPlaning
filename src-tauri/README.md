# Windows desktop application

[Repository overview](../README.md) · [Installer details](../docs/WINDOWS_INSTALLER.md) · [Licensing](../licensing/README.md)

Tauri provides the native window and manages the application's local backend processes. The NSIS setup bundles the frontend, Node API, Rust service, Python runtime, CPU RF dependencies and the ONNX model named by `MODEL_NAME` in [model.py](../worker/floorplan/model.py). The launcher executable alone is not a portable distribution.

## Entry points

| File                                                  | Responsibility                                                                   |
| ----------------------------------------------------- | -------------------------------------------------------------------------------- |
| [src/main.rs](src/main.rs)                            | Native startup, application paths, backend launch, window and shutdown lifecycle |
| [src/windows_job.rs](src/windows_job.rs)              | Windows child-process lifecycle support                                          |
| [tauri.conf.json](tauri.conf.json)                    | Product/version, frontend build, resources, installer and file associations      |
| [tauri.dev.conf.json](tauri.dev.conf.json)            | Development packaging override                                                   |
| [prepare-desktop.mjs](../scripts/prepare-desktop.mjs) | Frontend and isolated payload preparation                                        |
| [check-desktop.mjs](../scripts/check-desktop.mjs)     | Packaged backend and real WebView startup checks                                 |

The packaged launcher starts hidden Node/Rust processes on assigned loopback ports and opens the UI on the Node origin. A second launch focuses the existing window. Normal shutdown stops owned backends and their workers. The installer registers editable project archive extensions according to `tauri.conf.json`.

## Development and packaging

Run from the repository root:

```powershell
npm.cmd run desktop:dev
```

Development uses the shared local launcher and Vite port 5173. Interface changes appear at once; changes to Node, Rust or Python code need a restart. Close another Vite session using that port before starting the native development window. Follow the [developer prerequisites](../README.md#developer-setup) for Node, Rust/MSVC and worker dependencies.

For a release installer:

```powershell
npm.cmd run desktop:build
npm.cmd run desktop:smoke
```

Release packaging has additional prerequisites: the publisher's public verification key, trained ONNX model, LLVM/native dependencies, worker environment and WebView2/build tooling. Follow [WINDOWS_INSTALLER.md](../docs/WINDOWS_INSTALLER.md) for the exact runtime version and payload checks. The packager uses an isolated Python runtime and an isolated Rust service build target.

`desktop:smoke` expects the built executable and its adjacent payload. It uses temporary application data and checks backend readiness plus the rendered activation screen; it does not perform an installed customer's RF survey or validate all export layouts. Installers are built under `target/release/bundle/nsis/`; use the current product/version naming in `tauri.conf.json` rather than hard-coding an old setup filename.

## Application data and support

Installed data is under `%LOCALAPPDATA%/com.indoorplanner.desktop/`. Projects, licensing records, imports, simulations and logs stay outside the installation directory. Development projects remain in the repository's data directory and are not automatically copied into an installed application.

Use [project archives](../docs/PORTABLE_PROJECT_FORMAT.md) or the [storage backup procedure](../docs/PROJECT_STORAGE.md) to transfer/retain designs. Updates preserve application data; keep a backup before upgrading or manually moving it. Backend diagnostics are written under the installed data's `logs/` directory.

Only the public verification key belongs in the distributable payload. Do not bundle customer data, local `.env` files, activation tokens or private signing keys. Online maps and first-time WebView2 installation may require connectivity even though activation and local design work can operate offline. Signing and update-service limitations are recorded in the installer guide.
