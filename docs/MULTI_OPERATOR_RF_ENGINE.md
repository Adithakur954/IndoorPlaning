# Multi-operator, port-aware RF signal flow engine

The cellular DAS network is calculated as a directed graph of physical RF ports. Every signal keeps its own identity from the radio unit port to every antenna port it reaches. Several operators, carriers, BTSs and radio units can therefore share combiners, splitters, couplers, risers and cables without being merged.

The numerical contract is in [contracts/rf-signal-flow/README.md](../contracts/rf-signal-flow/README.md).

## Architecture

```text
plan (sources, radio units, carriers, cables, catalogue)
  │  rfSignals.js  rfSignalContract(plan)          ids only, no names
  │    ├─ carrierMapping.js   RU → carrier assignments, power allocation (watts)
  │    ├─ equipmentTransfer.js catalogue → explicit loss matrices
  │    └─ physicalPorts.js     ports, endpoints, enabled state, ratings
  ▼
rf-signal-flow contract v1
  ├─ JS   engine/signalFlow.js   evaluateSignalFlow   (application: feeds, budgets, checks)
  ├─ Rs   rfcore/src/flow.rs     evaluate             (WebAssembly: Fix EIRP, Automatic DAS Design and repair searches; service /api/cellular/rf)
  └─ Py   cellular_worker/signal_flow.py  evaluate    (prediction worker)
  ▼
per-signal port / cable / component / antenna results + issues
  ├─ carrierFeeds(plan, carrier)   prediction input per antenna (combination rules)
  ├─ portAwareBudget(plan, carrier) link budget in the legacy shape (+ portAware, signalFlow)
  ├─ rfReadiness / cellularRunProblems
  └─ rfInspection.js  Design Plan RF inspection
```

### Engine selection

`usesPortAwareRf(plan)` is true when any cable starts at a radio unit port, or when any component has more than one incoming cable.

- **Legacy networks:** they keep the previous engines, worker input and prediction stamps. This was verified on a copy of the Ravinder project: the stamps, the requests and every antenna power are identical to the previous commit, across all 7 carriers.
- **Port-aware networks:** they use the new engine everywhere, in the link budget, prediction, reports and the Design Plan. The worker receives the carrier-filtered contract as `dasDesignInput.rfSignalNetwork` and recomputes the antenna feeds with the Python engine.

## Signals

| Field | Meaning |
| --- | --- |
| `signalId` | `<assignmentId>@<portId>` for a radio unit. `legacy:<btsId>:<carrierId>` for a BTS power entered per band; one legacy signal leaves on every legacy output. |
| Carrier fields | Operator, technology, carrier id, band, DL and UL frequency, bandwidth. |
| Origin fields | Sector, branch, BTS, radio unit and port. |
| Power | Configured and allocated power. |
| `status` | `evaluated`, `inactive`, `unevaluated`, `unsupported` or `invalid`, with the reasons and the blocks (where and why). |
| Antenna entries | Each antenna entry carries the ordered loss chain (`source`, `cable`, `connectors`, `extra` and the component steps) and the path loss. |

## RU ↔ carrier mapping (`carrierMapping.js`)

Each radio unit stores `carrierAssignments`. Each assignment holds:

- the Network & RF `carrierId`, or `null` for a documented-only carrier
- the ports that carry it
- an optional sector and branch
- an `enabled` flag
- an optional `sameCellCombining: "incoherent"`

The assignment ids (`<unitId>-a<n>`) are never reused.

- **Suggestions:** `suggestCarriers` scores the carriers on operator, technology, band and frequency. It suggests a carrier only when exactly one matches exactly. When several match, it marks the result ambiguous and the user chooses. Different operators never match.
- **Operator mismatch:** an assignment whose operator differs from the radio unit's operator is an error ("operators are never merged").
- **Technologies without prediction:** GSM, UMTS and documented-only carriers are calculated for passive losses and reported, but never predicted.

## RU power allocation

`allocateRadioUnitPower` does all of its arithmetic in watts. It never applies a default power.

| `power.basis` | Meaning | Policy needed |
| --- | --- | --- |
| `carrier` | The value is each carrier's power on each port carrying it | none (`explicit` may lower individual pairs) |
| `port` | The value is the total power of each port | only when a port carries more than one carrier |
| `total` | The value is the whole radio output | always: `equal`, `percent` or `explicit` (dBm) |

A missing power or policy makes the pair `unevaluated` and gives the reason; it is never filled in. Percentages above 100 %, explicit powers above the budget and exceeded port ratings make the pair `invalid`. A disabled radio unit, port or assignment makes it `inactive`.

## Equipment transfer (`equipmentTransfer.js`)

**Cables**

- The loss per 100 m is interpolated from the cable's table in log(frequency).
- A frequency outside the table is refused (`no-loss-data`) rather than extrapolated.
- Connector losses and an optional `extraLossDb` are added.

**Splitters**

- With a datasheet total insertion loss, that value is used as it stands. The split is not subtracted a second time.
- Otherwise the loss is the ideal split plus the excess loss.
- A model may instead give `portLosses` for an unequal split.

**Couplers:** through and tap losses, or `portLosses`.

**Combiners**

- The catalogue field `transfer` gives an input → output matrix with per-path passbands. Its provenance is either the datasheet or a stated user-defined model.
- With a `transfer` matrix, or with `portLosses` covering every input, the combiner accepts several active inputs.
- A model with only the generic `lossDb` keeps the historical single-feed behaviour. It is never treated as multi-input.

**Risers:** a floor transition adds no loss. A riser model's own `lossDb` is applied.

**Antennas:** the gain at each carrier's frequency comes from the datasheet row, and `EIRP = input + gain`. Without a matching row, the gain is unknown and EIRP is not calculated.

## Combination and refusals

- **Composite power:** composite power is always the linear sum. It is reported per port, component and cable, and checked against `maxPowerW` ratings (warnings).
- **One signal on two paths:** if the same signal reaches one port through two paths, the result is `coherent-recombination` and the signal is refused. No phase data exists.
- **Several active inputs without matrix data:** a component with several active inputs and no multi-input transfer data gives `unsupported-multi-input`.
- **Prediction feeds** (`carrierFeeds` in JS, `antenna_feeds` in Python):
  - A carrier on more than one port of one antenna is refused, because MIMO is not modelled.
  - Several sectors of the carrier at one antenna are refused.
  - Several same-cell signals on one port are refused, unless every one of them is marked incoherent, comes from a different radio unit and uses the same branch. Then they are summed as incoherent power, and the assumption is listed.
- **Prediction never falls back:** a cabled antenna that the engine cannot evaluate is never given its typed power.

## Prediction, cache and reports

- **Stamps:** the contract includes the topology and RF fields: port enable state, ratings, passbands, allocations and transfer matrices. Changing any of these makes the affected carrier's prediction stale.
- **What does not invalidate a stamp:** names, descriptions and colours are not in the contract. A change to another carrier does not change this carrier's filtered contract.
- **Optimiser:** port-aware networks are refused with a reason. The optimiser models single-feed trees only.
- **Reports:** the link budget uses `portAwareBudget`. If the network has errors, the section is withheld with the reasons.

## User interface

- **Radio unit editor (BTS settings → radio unit → Carriers and power):** add a carrier, with the suggestion shown but never preselected when ambiguous. Choose ports, sector, branch and the incoherent-combining assumption, then the allocation policy with per-pair percentages or dBm. A table shows every pair's allocated dBm and W and its state, and the total in watts.
- **Design Plan → RF signals:** the toolbar toggle highlights the signals of all carriers, one operator, one carrier, one BTS or one radio unit. Unrelated parts are dimmed.
  - **Power labels on cables:** optional labels show the carrier power on each cable.
  - **Selected cable:** the inspector lists each carrier's input and output power and loss.
  - **Selected part:** the inspector shows its composite in and out power, its per-port signals and the blocked reasons.
  - **Selected antenna:** the inspector shows its per-port input, path loss, gain and EIRP.
- **Antenna panel:** the loss chain now starts from the radio unit port's allocated power.

## Verification

| Check | Result |
| --- | --- |
| `test/rfSignalFlow.test.js` | 24 pass: golden fixtures A–R, conversions, no extrapolation, determinism, power conservation |
| `worker/tests/test_signal_flow.py` | 20 pass: the same fixtures in Python |
| `test/rfSignalParity.test.js` | 3 pass: JS against Python on the fixtures, the application contracts with antenna feeds, and 60 seeded random networks (every refusal path exercised) |
| `test/rfSignalIntegration.test.js` | 16 pass: bases and policies, ratings, suggestions, multi-operator chains, prediction requests, carrier isolation, refusals, stamps, legacy parity, copy/duplicate, RF inspection |
| `test/portableProject.test.js` | IDA round trip of assignments, allocation and combiner transfer matrices |
| `service` (`cargo test`) | contract size and shape checks on `rfSignalNetwork` |
| Ravinder copy (`worker/out/rf-signal-flow/ravinder_check.mjs`) | 38/38 checks against the previous commit; JS and Python agree |

Benchmark (`node --expose-gc scripts/bench-rf-signal-flow.mjs`). The network has 2 BTSs, 2 operators, a combiner, a coupler chain and a splitter tree over several floors. Times are the median of 7 runs, in ms, on Node 24:

| Antennas | Components | Contract | Readiness | Propagate all | One carrier (feeds) | Edit + recalculate | Heap |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 100 | 202 | 3.4 | 1.2 | 2.9 | 4.8 | 3.7 | 10 MB |
| 500 | 1002 | 15.5 | 4.3 | 10.8 | 24.5 | 24.0 | 30 MB |
| 1000 | 2002 | 82.2 | 17.6 | 54.4 | 128.8 | 122.3 | 61 MB |

Propagation alone is close to linear: 12.5, 26.8 and 59 ms for 500, 1000 and 2000 antennas. Two quadratic lookups found by profiling were removed: the part lookup per cable route and the cable lookup per port.

## Known limitations

- **MIMO:** MIMO branches on several antenna ports are refused for prediction rather than modelled.
- **Downlink only:** the engine evaluates the downlink. Uplink frequencies are recorded but not propagated.
- **Active equipment:** active DAS, amplifiers and repeaters are not modelled.
- **Combiner data:** no built-in combiner has multi-input transfer data. A multi-operator combiner needs a datasheet or user-defined matrix in the catalogue.
- **Catalogue editor:** it has no form for transfer matrices yet. Matrices come from an imported catalogue or the IDA file.
- **Browser testing:** no browser was available for an interactive click-through. The UI was checked by server rendering with a realistic multi-operator plan.
