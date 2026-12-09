# Wi-Fi capacity engine

[Repository overview](../README.md) · [Wi-Fi module](../src/infra/wifi/README.md) · [Detailed capacity guide](../docs/CAPACITY_ENGINE.md)

`capacity-core` is the Rust implementation of Wi-Fi capacity calculations. The interface runs it as WebAssembly; the Rust simulation service links the same crate natively. Python/Sionna supplies RF predictions, not this capacity engine.

## Calculation modes

| Mode             | Purpose                                                                                                                    |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Deterministic    | Expected occupancy, device demand, association and airtime; suitable for interactive recalculation                         |
| Monte Carlo      | Seeded user positions, whole devices and traffic profiles over repeated runs; reports variability and overload probability |
| Progressive load | A fixed AP layout under rising user counts; estimates the capacity limit and which configured target fails first           |

The engine checks internet bandwidth separately from Wi-Fi radio capacity. Adding APs cannot raise the internet service limit. Signal input can come from ray-traced maps or the engine's planning model; inspect the result's source before comparing scenarios.

## Code and interfaces

| File                                                                     | Responsibility                                            |
| ------------------------------------------------------------------------ | --------------------------------------------------------- |
| [src/model.rs](src/model.rs)                                             | Deterministic demand, association and radio model         |
| [src/montecarlo.rs](src/montecarlo.rs)                                   | Seeded user/device/traffic simulation and statistics      |
| [src/loadtest.rs](src/loadtest.rs), [src/loadmodel.rs](src/loadmodel.rs) | Progressive load studies and load modelling               |
| [src/radio.rs](src/radio.rs)                                             | PHY rate/channel calculations                             |
| [src/wasm.rs](src/wasm.rs)                                               | WebAssembly request/result interface                      |
| [src/apsearch.rs](src/apsearch.rs)                                       | AP-search support used by optimisation                    |
| [JavaScript loader](../src/infra/wifi/capacityEngine.js)                 | WASM loading and JSON request bridge                      |
| [capacity worker client](../src/infra/wifi/capacityWorkerClient.js)      | Background execution and progress for longer browser jobs |

Inputs are the engine-relevant plan, settings and optional prediction cells. Outputs include demand, per-AP/channel loading, speeds, scenario verdicts and mode-specific statistics. [CapacityPanel](../src/components/panels/CapacityPanel.jsx), [CapacitySimulation](../src/components/panels/CapacitySimulation.jsx) and [LoadTest](../src/components/panels/LoadTest.jsx) display these results.

## Build and checks

Run from the repository root with Rust, Cargo and Node available:

```powershell
rustup target add wasm32-unknown-unknown
npm.cmd run capacity:build
npm.cmd run capacity:test
node --test test/capacityEngine.test.js test/infraCapacity.test.js test/infraCapacityModel.test.js
```

The build script compiles this crate and copies `capacity_core.wasm` to `src/infra/wifi/`, beside the loader. After changing Rust calculations, rebuild that artifact before checking the browser path. A native-only test does not verify that the committed browser artifact matches the new source.

## Interpretation

These modes simulate demand; they do not generate live network traffic or measure client performance. Occupancy, traffic mix, client capabilities, channels and signal assumptions affect the result. Latency/retry outputs are estimates with configurable use in verdicts, not packet-level measurements. Treat the reported limit as conditional on the scenario rather than a universal AP/device rating. See [CAPACITY_ENGINE.md](../docs/CAPACITY_ENGINE.md) for the model assumptions and parameter details.
