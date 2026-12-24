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
| `dasRepair` | the existing design as a contract, the local changes allowed (remove a part, 2-way splitter ↔ coupler, bigger splitter, move a branch, connect an unfed antenna) and the EIRP window | the design with the fewest changes that meets the window, checked on every band ([src/repair.rs](src/repair.rs)); level 1 of a repair is the Fix EIRP search above |
| `sectorPlan` | the floors (users, power needed at the feed, riser length), users per sector, the combiner input power and the combiners in the catalogue | the sectors (groups of neighbouring floors), the combiner outputs (zones of floors on the riser) and the combiner to use ([src/sectors.rs](src/sectors.rs)) |
| `coverageCheck` | one floor's real prediction as each antenna's own map (`antennaRsrpDbm`), each antenna's EIRP change or removal, the coverage and per-room minimum asked | the coverage and each room's coverage of the changed design, pass or fail, and optionally the antennas ranked by how little they add ([src/reduction.rs](src/reduction.rs)) |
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
| [src/repair.rs](src/repair.rs) | the search of repair levels 2 and 3 (local changes, a branch moved); separate from `eirp.rs` |
| [src/sectors.rs](src/sectors.rs) | sectors for the building's users and combiner outputs for the riser |
| [src/reduction.rs](src/reduction.rs) | a floor's coverage rebuilt from each antenna's own predicted map, used to take out antennas the real prediction shows are not needed |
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
| `node --test test/autoDesign.test.js test/buildingDesign.test.js` | Automatic DAS Design (one floor and several floors) and cable suggestions through the application code |
| `node --test test/dasRepair.test.js` | repair levels and their checks |
| `node --test test/sectorPlan.test.js test/antennaReduction.test.js` | sector planning, antenna reduction on per-antenna maps and the layout comparison |

After any change to the crate, rebuild the WebAssembly (`npm run rf:build`).
