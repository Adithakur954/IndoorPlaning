# rf-signal-flow contract, version 1

[Repository overview](../../README.md) · [Cellular module](../../src/infra/cellular/README.md) · [Prediction contract](../prediction/README.md)

This contract is the canonical input to the port-aware RF signal propagation engine. Three implementations evaluate it with the same algorithm:

| Engine                                   | File                                                                  |
| ---------------------------------------- | --------------------------------------------------------------------- |
| Rust (WebAssembly in the planner, native in the service) | `rfcore/src/flow.rs` (`evaluate`), `rfcore/src/feeds.rs`; op `signalFlow` / `antennaFeeds` |
| JavaScript (application reference)       | `src/infra/cellular/engine/signalFlow.js` (`evaluateSignalFlow`)      |
| Python (prediction worker)               | `worker/cellular_worker/signal_flow.py` (`evaluate`, `antenna_feeds`) |

The searches of the Rust engine run on this contract, each change they may make being a field-level edit of it: Fix EIRP (EIRP Optimisation, `rfcore/src/eirp.rs`, op `eirpOptimize`), the repair search (`rfcore/src/repair.rs`, op `dasRepair`) and the checks of Automatic DAS Design. The application's own feeds, budgets and checks use the JavaScript engine; the prediction worker uses the Python one.

The application builds the contract from a plan in `src/infra/cellular/rfSignals.js` (`rfSignalContract` and `rfSignalContractFor`). The contract holds only the information the engine needs:

- Every catalogue lookup is already resolved into an explicit loss matrix, so no engine needs the catalogue or the plan.
- It carries ids only. No project, customer or equipment names are included.

Engine identity: `{ name: "port-rf-signal-flow", version: "1.0.0", contract: 1 }`.

Numeric tolerance between the engines and in every fixture: **1e-6 dB**.

## Units

| Quantity  | Unit                                 |
| --------- | ------------------------------------ |
| Power     | dBm (W only for `maxPowerW` ratings) |
| Loss      | dB, positive = attenuation           |
| Gain      | dBi                                  |
| Frequency | MHz                                  |
| Length    | m                                    |

Powers are never added in dB. A composite power is `10·log10(Σ 10^(Pi/10))` over independent signals.

## Input

```jsonc
{
  "carriers": [{ "id", "operator", "technology", "band", "dlFreqMHz", "ulFreqMHz", "bandwidthMHz", "predictionSupported" }],
  "sources": [{
    "signalId",            // unique per signal; the same id on several ports = one signal (legacy BTS)
    "carrierId", "sectorId", "branch",
    "btsId", "radioUnitId", "portId", "origin",   // "radio-unit" | "legacy-bts"
    "configuredPowerDbm", "allocatedPowerDbm",    // allocated may be null → unevaluated, never defaulted
    "status",              // "ok" | "unevaluated" | "inactive" | "invalid"
    "reasons": [],
    "sameCellCombining"    // optional: "incoherent" (explicit user assumption)
  }],
  "components": [{
    "id", "type",          // bts | splitter | coupler | combiner | inline | riser | antenna
    "maxPowerW",
    "ports": [{ "id", "direction": "in|out|bidirectional", "enabled", "fromMHz", "toMHz", "maxPowerW" }],
    "transfer": { "kind": "matrix", "multiInput", "fromMHz", "toMHz", "provenance",
                  "paths": [{ "input", "output", "loss": 3.5 | [{ "freqMHz", "loss" }], "fromMHz", "toMHz", "basis" }] }
              | { "kind": "unsupported", "reason" },
    "gainDbi": { "<carrierId>": 4.0 | null }      // antennas only
  }],
  "cables": [{ "id", "from": { "componentId", "portId" }, "to": { "componentId", "portId" },
               "lengthM", "estimated", "lossDbPer100m": 5 | [{ "freqMHz", "loss" }],
               "connectors", "connectorLossDb", "extraLossDb", "maxPowerW" }]
}
```

## Algorithm

1. **Graph check.** Cables must run from an output port to an input port of a different component; any other cable is reported as `invalid-cable`. The components are then ordered with Kahn's topological sort, with ties broken by id. Components left over form a directed `loop` and are not evaluated.
2. **Injection.** Sources are injected in `(signalId, btsId, portId)` order. A source without an allocated power is reported as `unevaluated` and carries a null power. A disabled source port makes the signal `inactive`.
3. **Ports.** If the same `signalId` reaches one port twice, the engine reports a `coherent-recombination` error and removes the signal from that port. The engine has no phase data, so it never sums two copies of one signal.
4. **Equipment.** Each active input signal follows every matrix path whose input is that port and whose passband contains the carrier frequency. A table loss is interpolated linearly in log(frequency), and frequencies outside the table are refused with `no-loss-data` rather than extrapolated.

   Signals on more than one input of a component whose transfer is not `multiInput` are refused with `unsupported-multi-input`. A carrier outside the passband is `out-of-band`. That blocks only the carrier concerned.

5. **Cables.** The loss is `lengthM/100 · table(f) + connectors · connectorLossDb + extraLossDb`. It is applied per signal at that signal's own frequency.
6. **Antennas.** For each port and signal, the result is the input power, the gain at that carrier, and `EIRP = input + gain`. A missing gain gives a `missing-gain` warning and a null EIRP.
7. **Composites.** Each port, component and cable reports the linear sum of its signals. A composite above a `maxPowerW` rating gives a `power-rating` warning.
8. **Signal status.** The worst state wins: evaluated < inactive < unevaluated < unsupported < invalid. A disabled branch ends as `inactive` only if the signal reaches no antenna through another branch.

Each antenna entry carries the ordered loss chain from source to antenna:

```text
source → cable → connectors → extra → <component type> → …
```

## Output (all engines, same keys)

```jsonc
{
  "engine", "units", "carrierIds",
  "signals": [{ "signalId", "carrierId", "operator", "technology", "band", "dlFreqMHz", "ulFreqMHz",
                "bandwidthMHz", "sectorId", "branch", "btsId", "radioUnitId", "portId", "portIds",
                "origin", "configuredPowerDbm", "allocatedPowerDbm", "status", "reasons", "blocked", "antennaPorts" }],
  "ports":      { "<component>|<port>": { "signals", "compositeDbm", "incomplete" } },
  "components": { "<id>": { "transfers", "blocked", "inactive", "compositeInDbm", "compositeOutDbm", "ratingWarnings" } },
  "cables":     { "<id>": { "signals": { "<signalId>": { "freqMHz", "inputDbm", "cableDb", "connectorsDb",
                                                         "extraDb", "totalDb", "outputDbm" } }, "composites" } },
  "antennas":   { "<id>": { "ports": { "<port>": [{ "signalId", "inputDbm", "gainDbi", "eirpDbm", "pathLossDb",
                                                    "chain", "evaluated", ... }] }, "state", "connected" } },
  "issues":     [{ "level", "code", "text", ... }]
}
```

## Prediction feeds (application rules, mirrored by `antenna_feeds`)

These rules decide the input power that a prediction uses at each antenna. One rule allows the antenna; the rest refuse it.

**Allowed (`incoherent` sum):** several signals of the same cell reach one port. All of them carry `sameCellCombining: "incoherent"`, they come from different radio units, and they are on the same branch. The prediction uses their incoherent sum and records that assumption.

**Refused:** the following cases stop the prediction.

- **`unevaluated`:** a connected signal that is `unsupported`, `invalid` or `unevaluated`.
- **`multi-port`:** one carrier arriving on more than one antenna port. MIMO prediction is not modelled.
- **`multi-sector`:** several sectors of the carrier arriving at one antenna.
- **`same-cell`:** several same-cell signals on one port that do not meet every condition of the allowed case.

## Fixtures

`fixtures/golden.json` holds hand-calculated cases A–R (P: interpolation). The loss values are chosen for testing only; they are not manufacturer data.

The test suites that check them:

| Test                               | What it checks                                                                                            |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `test/rfSignalFlow.test.js`        | JS engine against the fixtures                                                                            |
| `worker/tests/test_signal_flow.py` | Python engine against the fixtures                                                                        |
| `test/rfSignalParity.test.js`      | JS and Python against each other, on the fixtures, the application contracts and 60 seeded random networks |
| `rfcore/tests/golden.rs`           | Rust engine against the fixtures (`npm run rf:test`)                                                      |
| `test/rfRustParity.test.js`        | Rust (WebAssembly) and JS against each other: every result and issue text, on the fixtures, the application contracts and feeds, and 200 seeded random networks (each carrier too) |

The worker CLI `python -m cellular_worker --rf-signal-flow` reads `{cases: [{contract, carrierIds?, feedsFor?}]}` from stdin for those checks.

## Versioning

Any change to the input or output shape, or to a calculation, bumps `RF_ENGINE.version` in every engine (`ENGINE_VERSION` in `rfcore/src/flow.rs`), and the WebAssembly is rebuilt with `npm run rf:build`. The contract carries `engineVersion`, and port-aware prediction requests include the contract, so a version change makes cached predictions stale. An incompatible change to the input bumps `contract`.
