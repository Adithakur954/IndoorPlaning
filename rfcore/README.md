# rf-core: the cellular RF engine

One Rust crate for every place the cellular RF network is calculated (see [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md)):

- The planner loads it as WebAssembly. It is built with `npm run rf:build` into `src/infra/cellular/rf_core.wasm` and loaded by [rfEngine.js](../src/infra/cellular/rfEngine.js). Long searches run in a Web Worker ([rfWorkerClient.js](../src/infra/cellular/rfWorkerClient.js)).
- The Rust service links it natively: `POST /api/cellular/rf`, which needs the "cellular" licence feature.

The planner and the service send the same JSON requests (`{ op, ... }`):

| op | Request | Result |
| --- | --- | --- |
| `signalFlow` | `{ contract, carrierIds? }` | the [rf-signal-flow](../contracts/rf-signal-flow/README.md) result, equal to the JavaScript and Python engines |
| `antennaFeeds` | `{ contract, carrierId, defaultSectors? }` | `{ feeds: { id: { powerDbm, gainDbi, eirpDbm, sectorId } }, error? }`, with the application's combination rules |
| `eirpOptimize` | the design as a contract, the antennas in scope, each band's EIRP range, and the allowed changes as contract edits | the changes to make, the EIRPs before and after, and what stays out of range ([src/eirp.rs](src/eirp.rs)) |
| `dasAutoDesign` | one floor, its feed, the parts allowed and the requirements the user typed | Automatic DAS Design: antenna places, cable routes, splitters, couplers and cables, or the shortfall when the power is too small ([src/autodesign.rs](src/autodesign.rs)) |
| `rankConnections` | the cable being drawn and the parts it could go to | those parts, best first ([src/autodesign.rs](src/autodesign.rs)) |
| `patternParse` | the uploaded `.msi` files (`{ files: [{ name, text }] }`) | each file read and checked, its cuts resampled for the prediction, a summary (beamwidths, strongest direction, front-to-back) and warnings; refused files with the reason ([src/pattern.rs](src/pattern.rs)) |
| `meta` | | the engine version |

## Files

| File | Contents |
| --- | --- |
| [src/contract.rs](src/contract.rs) | the contract parsed into typed values; field-level edits |
| [src/flow.rs](src/flow.rs) | port-aware signal propagation (step for step the JavaScript and Python algorithm, with the same issue texts) |
| [src/feeds.rs](src/feeds.rs) | each antenna's input power for one carrier |
| [src/eirp.rs](src/eirp.rs) | the Fix EIRP beam search (called **EIRP Optimisation** in the application); it only tunes an existing design |
| [src/autodesign.rs](src/autodesign.rs) | Automatic DAS Design of one floor and the order of cable suggestions; separate from `eirp.rs` |
| [src/pattern.rs](src/pattern.rs) | reading and checking `.msi` antenna patterns |
| [src/lib.rs](src/lib.rs), [src/wasm.rs](src/wasm.rs) | the request dispatcher and the WebAssembly interface |
| [src/js.rs](src/js.rs) | JavaScript number formatting and the dB/mW maths |

## Checks

| Command | What it runs |
| --- | --- |
| `npm run rf:test` | the golden fixtures and unit tests |
| `node --test test/rfRustParity.test.js` | Rust against JavaScript: every result and issue text on the fixtures, the application contracts and 200 seeded random networks |
| `node --test test/eirpRustParity.test.js` | the Rust search against the JavaScript search it replaced ([test/helpers/eirpReference.js](../test/helpers/eirpReference.js)): the same changes, the same number of designs and the same EIRPs |
| `node --test test/patternRustParity.test.js` | antenna-pattern reading against the JavaScript reference |
| `node --test test/autoDesign.test.js` | Automatic DAS Design and cable suggestions through the application code |

After any change to the crate, rebuild the WebAssembly (`npm run rf:build`).
