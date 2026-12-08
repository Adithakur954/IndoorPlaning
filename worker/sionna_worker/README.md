# RF prediction and AP optimisation worker

[Repository overview](../../README.md) · [Rust job service](../../service/README.md) · [Prediction contract](../../contracts/prediction/README.md)

This Python package runs Wi-Fi Sionna ray tracing and AP placement optimisation. The Rust service starts the worker with a job file, monitors progress and serves the resulting maps. Cellular prediction has its own [worker and module](../../src/infra/cellular/README.md).

## Entry points and data flow

1. The interface exports the building and radio scene through [sceneExport.js](../../src/utils/sceneExport.js).
2. The [prediction hook](../../src/hooks/useRayTracedPrediction.js) or [optimisation hook](../../src/hooks/useApOptimization.js) submits a job through the Rust service.
3. [**main**.py](__main__.py) parses the job and dispatches ordinary prediction or `mode: "optimize"`.
4. [simulate.py](simulate.py) or [optimize.py](optimize.py) writes results and maps; the service exposes these by job ID.
5. The application restores saved job references, checks their input/model identity and displays maps using the shared prediction adapters.

The application contract and current worker payload are not identical. [adapters.js](../../src/infra/prediction/adapters.js) bridges them; follow the contract's units and coordinate conversion when changing the payload.

## Runtime and configuration

Install [worker requirements](../requirements.txt) in `worker/.venv` as described in the [main setup](../../README.md#developer-setup). Run module commands from `worker/`, so Python can import the package. On Windows, the Sionna CPU backend needs an available LLVM runtime; the desktop build expects it under `worker/.llvm/Library/bin`. Device availability depends on the Sionna/Mitsuba runtime and installed drivers, independently of the ONNX reconstruction device.

From the repository root, inspect the CLI without starting a simulation:

```powershell
Push-Location worker
./.venv/Scripts/python.exe -m sionna_worker --help
./.venv/Scripts/python.exe -m sionna_worker --model-version
Pop-Location
```

For a prepared scene, `python -m sionna_worker --scene <scene-directory> --out <output-directory>` runs prediction. The angle-bracket paths are placeholders, not a command to paste unchanged. A JSON job supports settings defined in [job.py](job.py), including device, resolution, ray depth and sampling. [runtime.py](runtime.py) selects the compute backend; [version.py](version.py) identifies the simulation model.

## Prediction and optimisation

| Implementation                                           | Responsibility                                                               |
| -------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [simulate.py](simulate.py), [adaptive.py](adaptive.py)   | Scene loading, material assignment, ray-traced grids and adaptive sampling   |
| [materials.py](materials.py)                             | Material definitions used by propagation                                     |
| [snr.py](snr.py)                                         | Noise-floor/channel-width assumptions and SNR calculation                    |
| [grid.py](grid.py)                                       | Floor receiver grids and target classification                               |
| [optimize.py](optimize.py)                               | Candidate screening, detailed candidate coverage and final layout evaluation |
| [optimizer.py](optimizer.py), [apsearch.py](apsearch.py) | Coverage-selection search and its execution bridge                           |

Optimisation first screens candidates with coarse ray tracing for ranking, then evaluates shortlisted candidates and selects a constrained AP set. Coarse screening is not the final coverage map. The optimiser is heuristic: it does not prove the smallest possible AP count, and its RSSI coverage objective does not replace the separate capacity study.

The AP search bridge prefers the Rust `apsearch` executable, using greedy selection, simulated-annealing refinement and pruning over cached coverage. Build it from the repository root with `cargo build --release --manifest-path capacity/Cargo.toml --bin apsearch`. `APSEARCH_BIN` can select an explicit executable; otherwise the bridge checks packaged/development locations. If the binary is missing or fails, it uses the Python greedy fallback and records the search engine in the result. Installing npm dependencies or rebuilding the capacity WASM alone does not build this native search binary.

Results include model/backend information and per-floor/per-frequency map references. RSSI is the strongest AP's predicted received power. SNR subtracts an assumed noise floor with channel-width adjustment; it is not measured noise or Wi-Fi SINR. Geometry, materials, sampling and the receiver grid affect the answer. Smooth colouring is applied later by the interface.

## Checks

From the repository root:

```powershell
Push-Location worker
./.venv/Scripts/python.exe -m unittest tests.test_job tests.test_snr tests.test_optimizer tests.test_version
./.venv/Scripts/python.exe -m unittest tests.test_simulation tests.test_optimize tests.test_adaptive_sampling
Pop-Location
```

Simulation checks need the sample scene and a working Sionna backend; some tests skip when dependencies are absent. Review skips separately from passes. See [ray tracing](../../docs/RAY_TRACING.md) for broader architecture and the [service guide](../../service/README.md) for queues, output retention and cache management.
