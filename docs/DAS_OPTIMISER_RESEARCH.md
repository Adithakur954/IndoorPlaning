# Automatic DAS Design — research and the production plan

Reading list and the agreed plan for making the Automatic DAS Design
(Prediction › Optimise) production grade. Written 2026-12-23.

Scope agreed with the user:
- **Passive DAS only** (coax, splitters, couplers, combiners, shafts). Active and hybrid DAS are not planned.
- **EIRP Optimisation stays separate and unchanged** (`eirpOptimizer.js`, `EirpOptimizer.jsx`, `rfcore/src/eirp.rs`, `optimizerParts.js`).
- The user chooses **what to design: one floor, the floors they tick, or the whole building**.

---

## 1. Reading list

### Commercial tool (what it documents; its internal algorithms are not public)
- iBwave Design: platform and workflow (model building → design network → RF analysis → optimise → validate and deliver):
  https://www.ibwave.com/ibwave-design/
- iBwave Design modules: optimisation, automatic antenna placement, automatic cable and splitter selection, survey calibration:
  https://www.ibwave.com/ibwave-design/modules/

### Research papers
1. **Mathematical modeling for optimal design of in-building distributed antenna systems** (Computer Networks, 2013).
   Passive DAS as a tree (BTS root, antennas leaves, splitters and couplers inside). Mixed-integer models
   (flow DAS-F and multi-tree DAS-MT) choose the topology and the equipment **together**: least cable
   cost with every antenna's power inside a window.
   https://www.sciencedirect.com/science/article/abs/pii/S1389128613002533
2. **Exact and approximation algorithms for optimal equipment selection in deploying in-building distributed antenna systems** (ETH Zürich).
   For a **fixed** tree: which splitter or coupler, how many ports, which branch on which port, keeping
   antenna power deviation and cost low. Exact pseudo-polynomial algorithm plus approximation schemes.
   This is the same family as our step 5 (bottom-up part choice). It is optimal only for the given tree.
   https://www.research-collection.ethz.ch/entities/publication/0d892a1c-6dd3-414b-936c-580269bd75a9
3. **Designing an in-building distributed antenna system with evolutionary algorithms and many objectives** (Khalifa University).
   Three linked problems: antennas per floor, horizontal cabling on each floor, vertical cabling
   (risers) from the BTS. NSGA-II for the building backbone.
   https://www.ku.ac.ae/designing-an-in-building-distributed-antenna-system-with-evolutionary-algorithms-and-many-objectives/
4. **Indoor distributed antenna system planning with optimized antenna power using genetic algorithm** (Atawia et al.).
   Antenna places and antenna powers chosen together: cost, indoor coverage and leakage outside the building.
   https://www.researchgate.net/publication/261383175_Indoor_Distributed_Antenna_System_Planning_with_Optimized_Antenna_Power_Using_Genetic_Algorithm

### Engineering guideline
- **MCF 2025 DAS Design Guidelines** (Australia): all bands at once, capacity, future expansion,
  interference, PIM, traceable propagation models.
  https://www.ausdas.dasworks.com.au/MCF2025%20DAS%20Guidelines%20for%20Distributed%20Antenna%20System.pdf

Note: the four summaries above come from the papers' abstracts and records. Read the papers before
relying on any detail.

---

## 2. What the engine does today (`autoDesign.js` + `rfcore/src/autodesign.rs`)

1. **Need table**: for each candidate place × floor cell, the EIRP needed. It counts free-space loss in 3D,
   the antenna pattern, straight-line wall losses per band, and a fitted correction of −1 to +1 dB per decade.
2. **Placement**: greedy set cover at a test EIRP, then removes antennas it doesn't need and merges neighbours.
3. **EIRP sweep**: from the minimum up in 1.5 dB steps; the **cheapest** design meeting the coverage wins.
4. **Routes**: grid shortest paths, a heuristic Steiner tree. Walls cost +5 m, trays half, 1 m per turn; 4 variants.
5. **Parts**: bottom-up choice over the route. All cable types, 2-way splitters and couplers at every junction.
   N-way splitters only where the route has N branches.
6. **Several feeds**: each antenna to the feed with the most power left, then rebalanced.
7. **Check**: the plan's own per-band downlink link budget. Coverage stays an **estimate** until the real
   prediction runs ("Show heat map").

Added 2026-12-23: network check (`dasDiagnosis.js`), "Fix the cabling (keep antennas)", shaft routing
(`shaftRouting.js`), and a splitter/coupler/mixed comparison. The comparison is a **workaround** for the
wrong goal, to be replaced by priority 1.

### Priority 1 done (2026-12-23)
- `autodesign.rs`: `evaluate()` measures real coverage (all, per band, per room, EIRP spread) of every candidate; `score()` = [over maximum EIRP, failed requirements, coverage short, spread beyond the balance window, cost]; `better()` compares in that order. Placed/rebuild mode sweeps EIRP min → top in 1.5 dB steps. The placer keeps adding antennas until every room meets its minimum.
- Request: `cellRoom` (room of each coverage cell), `target.roomMinPct`, `target.balanceDb` (both optional). Result: `roomCoveragePct`, `eirpSpreadDb`; JS maps rooms to names (`result.rooms`).
- UI: "Every room at least (%)", "EIRP balance window (dB)"; rooms below the minimum named in the headline. The splitter/coupler/mixed comparison workaround is removed.
- Test: `test/autoDesign.test.js` "every room is held to the per-room minimum…".

### Priority 2 done (2026-12-23): two levels of check
- `src/infra/cellular/dasVerify.js`. **Network verified** (`networkVerification`): the plan's own link budget (`eirpRows`, read only) for every band sent; every antenna of the floor inside the EIRP minimum/maximum; no wiring errors on the floor (`networkIssues`); no part above its power rating (all bands summed). **RF verified** (`rfVerification`, also `predictedResult`): the real prediction map reaches the floor coverage and every room's minimum.
- The engine's coverage is always labelled "estimate". The result shows "✓/✗ Network verified" with reasons, and "RF not verified yet" until the heat map is run (weakest band), then "✓/✗ RF verified" with the failing rooms.
- Test: `test/autoDesign.test.js` "network verified only when…".

### Priority 3 done (2026-12-23): repair an existing network
- Rust `rfcore/src/repair.rs` (op `dasRepair`), JS `src/infra/cellular/dasRepair.js`; Fix EIRP (`eirp.rs`, `eirpOptimizer.js`) is only read, never changed.
- Changes searched: Fix EIRP's part swaps (coupler tap/through and value, splitter/combiner size, cable type, attenuator when a maximum is set) plus topology changes: take out a part with one input and one output in use; 2-way splitter ↔ coupler (either branch on the tap); move a branch to a free output; upsize a splitter and feed a branch from its new output; connect an unfed antenna.
- Beam search (8 wide, up to 8 changes); ranking: rows outside the EIRP window, dB outside, spread beyond the balance window, number of changes, cost. Refused: lost feed, another floor changed, part above its rating. The answer is confirmed with the plan's own link budget (`eirpRows`).
- UI: Network check → "Repair (fewest changes)" (primary) and "Rebuild the cabling" (secondary). The repair lists each change in order, EIRP per antenna now → repaired, Network verified; when it cannot pass, the rebuild is designed and offered with its numbers.
- vineethtest98 Groudfloor (copy): 6 changes lift the worst antenna from −25.9 to 3.2 dBm; 3 antennas stay short (seven 2-way splitters in a chain): the rebuild is offered (all ≥ 10.4 dBm). CB1 (one-input combiner, 3.8 dB) is on Level 1: only a building-wide repair (priority 5) may change it.
- Limit: greedy beam; a change must improve the score on its own. Exact search on small networks is planned with the benchmarks (priority 8).
- Tests: `test/dasRepair.test.js`.

### Priority 4 done in part (2026-12-23): topology alternatives in a new design
- `autodesign.rs` `Equip::below`: branch points within 8 m (`MERGE_M`) of each other may be joined, in every combination, so one 3- or 4-way splitter can replace two 2-way parts; the existing DP still compares every 2-way splitter/coupler grouping. `below` is cached per tree node. Rust test `nearby_branch_points_become_one_bigger_splitter`.
- Still fixed: the 4 route shapes (alphas) of the Steiner routing.

### Priority 5 done for repair (2026-12-23): scope this floor / ticked floors / whole building
- `repairFloors(plan, floorIds, …)`: the floors are repaired together; a part on one floor (e.g. a combiner before the riser) may change for antennas on another. A floor repair never changes another floor. Repair runs in rounds (up to 4): the first changes give new ones (a part left with one output, a part feeding nothing). Parts left feeding nothing are taken out at the end when no antenna's power changes.
- vineethtest98 (copy), whole building: 7 changes + 1 clean-up, every antenna ≥ 10.2 dBm, Network verified (CB1 taken out, SP7/SP1 to 3-way, SP3 to a 10 dB coupler, 3 cables to 7/8"). Groudfloor only: 8 changes, all ≥ 10.3 dBm.
- UI: "Repair" scope (This floor / Ticked floors / Whole building) above the Repair button; the change table shows each antenna's floor.
- Not yet: a new design (not a repair) of several floors with one power budget for the backbone.

### Completed 2026-12-23: the rest of the plan
- **Uplink, SINR, leakage** (`dasVerify.js`): `uplinkCheck` (phone at the downlink coverage edge must reach the BTS on one resource block; passive loss cancels, so the balance is BTS power vs phone power and the asked signal level; defaults 23 dBm phone (3GPP power class 3), BTS noise figure 5 dB and uplink SINR −3 dB are editable assumptions); `rfVerification` adds "SINR at least" (prediction SINR map, on the asked coverage share) and "Leakage outside at most" (strongest RSRP predicted outside the building outline). Shown as "✓ Uplink balanced", in the RF check, and in the record.
- **Several floors, one power budget** (`designFloors` in `autoDesign.js`): floors nearest the BTS first; floors without a usable output of their own (none, or weaker than the minimum EIRP) get one output each of a backbone splitter placed beside the strongest free output, or cut into the cable leaving the BTS; each floor designed into the plan before the next; then all floors repaired together (`repairFloors`) so backbone and floors are balanced. UI: "Floors" (This floor / Ticked floors / Whole building) for Design and Repair. vineethtest98 (copy), whole building: backbone 3-way cut in, Level 1 1 antenna (99.9 %), Groudfloor 2 more (98 %), 10 balancing changes, every antenna ≥ 12.7 dBm, network and uplink verified.
- **Route shapes**: 7 instead of 4 (alphas 0, 0.2, 0.35, 0.5, 0.7, 0.85, 1).
- **Record** (`dasOptimiserReport.js`): "Download record (CSV)" on every result: what was asked, engine version, time, every change in order, each antenna and band before/after, the checks and their assumptions; states that only the prediction verifies RF.
- **Benchmarks** (`test/dasBenchmarks.test.js`): exact brute force of every single change and pair on a 3-splitter chain; the repair needs no more changes than the exact fewest. Plus left-alone and impossible cases.
- Remaining honest limits: searches are heuristics (beam search, 7 route shapes) checked against exact answers only on small cases; the backbone is a splitter (repair may then change it); RF is verified only by running the prediction.

### Known gaps
| Gap | Effect |
|---|---|
| ~~Cabling placed antennas ignores coverage~~ | Fixed 2026-12-23: EIRP sweep scored by real coverage (vt98 Groudfloor: 97.6 %, was 93.4 %) |
| ~~Cheapest first~~ | Fixed 2026-12-23: hard requirements (coverage, per-room minimum, EIRP min/max) first, then balance window, then cost |
| No repair | Existing networks are rebuilt, not corrected |
| Route fixed before parts | Parts are optimal only for that route; 3/4-way splitters only by chance |
| One floor at a time | No building backbone through the shafts |
| Downlink only | No uplink, interference or leakage |
| Coverage is an estimate | Must be confirmed by the real prediction |

---

## 3. The production plan (agreed order)

**Rule for every stage:** a design is called successful only after an **independent RF check**: the
plan's link budget for every band and the real prediction (heat map) on the designed floors. The
optimiser's own coverage estimate is never shown as verified.

**Scope choice (every stage):** *This floor* · *Floors I tick* · *Whole building*. A floor design runs on
one floor from the feed it gets (BTS, combiner or shaft on that floor). Several floors or the whole building
design the backbone (BTS → shafts → floor feed points) together with each floor (priority 4).

| # | Development | Result | Where |
|---|---|---|---|
| 1 | **Correct goal** | In every mode: requirements first (coverage %, minimum RSRP), then every antenna inside an EIRP window (minimum … minimum + balance dB), then the fewest changes, then cost. A cheaper design never makes up for failed coverage. Coverage counts when cabling placed antennas too: EIRP sweep for them as well. Removes the comparison workaround. | `autodesign.rs` (scoring, placed mode), `autoDesign.js` |
| 2 | **Repair an existing network** | Starts from the network as drawn. Moves: swap a part (2-way → 3/4-way, coupler value), move a branch to another output, remove waste (one-input combiner, needless parts), thicker cable on long runs, route through a shaft. Searches for the fewest moves that pass the requirements, then lists every change with each antenna's EIRP before and after. Falls back to a redesign only when repair cannot pass, and says why. | new `repair` in `autodesign.rs` + change list UI |
| 3 | **Route and parts together** | More route shapes per design (not 4 fixed), and the part choice on each. N-way splitters placed on purpose by merging branch points. Keeps the existing bottom-up part choice. | `autodesign.rs` |
| 4 | **Whole building** | BTS → shafts → floor feed points as one design. Power budget per floor, shaft entries stacked (`shaftRouting.js`), each floor designed from the power its feed gets, backbone parts chosen with the floors. | `autodesign.rs` (backbone), `autoDesign.js` (multi-floor job) |
| 5 | **Uplink, interference, leakage** | Uplink link budget (phone power, passive loss on the way back, BTS noise figure and sensitivity), SINR from the antennas of other cells and outdoor signal where known, signal leaking outside the building. | `rfcore` |
| 6 | **Benchmarks** | Test buildings: small office, multi-floor with shared shaft, existing DAS to repair, multi-band, a case with no possible design. Exact answers on small cases to measure how far the heuristics are from the best. | `test/`, `rfcore` tests |

Solvers: the engine runs in Rust compiled to WebAssembly inside the app. Large external solvers (MILP,
CP-SAT) are hard to ship there, so the plan uses the existing bottom-up part choice, local search with
exact checks, and exact solutions on small benchmark cases to measure quality.

## 2026-12-23: repair in levels (engineering work first, not dB)

Source: the user's production review (levels 1–4). No outside source used.

- Level 1: the existing Fix EIRP optimiser (`optimizeEirp`, eirpOptimizer.js) called unchanged:
  goal "raise" when no maximum EIRP is set, "range" when one is. Stops here when it passes.
- Level 2: Fix EIRP's part swaps plus local changes on one floor (take out a one-output part,
  2-way splitter ↔ coupler, bigger splitter with a nearby branch on the new output, connect an
  unfed antenna to a near free output). Starts again from the design as it is.
- Level 3: adds moving a branch to a nearby part on the same floor.
- Level 4 (full redesign) is only offered, labelled "needs your approval", when level 3 fails.
- Every re-run or new cable: same floor at both ends, no longer than the old run + 10 m
  (a new antenna cable at most 30 m), never longer than "Longest cable run" when set.
- Every change lists its physical work (cable laid with type, length and ports; cables taken
  out with length; a cable type change lists the length replaced). Outputs left open get a
  50 Ω termination change. Each change carries its level; the record CSV lists the levels.
- Code: src/infra/cellular/dasRepair.js (repairFloors, levelOne, localLevel, changeWork,
  terminations, withCableWork). UI: AutoDasDesign.jsx RepairResult (changes grouped by level).
- Tests: test/dasRepair.test.js (swap wins when enough, no new floor-crossing cable, local
  length/max-run rule, terminations), dasOptimiserReport.test.js (levels in the record).
- vt98 copy (min 10 dBm): level 1 leaves 2 antennas short; level 2 passes with 9 changes,
  all on Groudfloor, no cross-floor re-cabling (before, the building repair moved a branch
  across floors).

## 2026-12-23 (later): route check, compatibility, undo, record, benchmarks, real plan

Source: the user's second production review. No outside source used.

- Route: every cable a repair lays gets the installer's route (`installerRoute` in
  cableTidy.js: along the corridor, through doors, the same engine as Tidy cables). Its length
  and loss come from that route. Refused: a route outside the rooms, more than MAX_WALLS (2)
  walls away from a door, more than MAX_BENDS (6) bends. A drilled wall is listed as work
  ("core-drill 1 wall") and costs more, so a route through doors wins. A part taken out is a
  join of the two existing cables with a barrel connector (3 connectors), no cable laid.
- Downstream recalculation: unchanged rule, every candidate and combination is evaluated on
  the whole network, every antenna and band (Rust), then confirmed with the plan's own link
  budget.
- Only paths to antennas out of range get options; a far cable option is dropped before routing
  (plan-view distance is a lower bound of the route). At most MAX_REPAIR_CHANGES (16) per search.
  A later round never makes another structural change to a part an earlier round re-shaped
  (no coupler → splitter → coupler); a value may be tuned again, and two value changes of one
  part are shown as one (10 dB → 7 dB).
- Antennas with no signal: counted as unmet (Fix EIRP does not see them); the Rust ranking
  counts each as 100 dB short per band (`UNFED_DB`, repair.rs), so connecting one always ranks
  better. More than half the antennas in scope without signal: status "needs-design" (level 4
  offered). No antennas: status "empty". No band: blocked.
- Undo: a repair never writes into the plan it is given (deep-frozen test); undo puts back the
  exact sources and cables.
- Record: CSV adds catalogue, input and result network hashes; "Download full record (JSON)"
  holds the input network, catalogue, engine, asked values, assumptions (REPAIR_ASSUMPTIONS),
  every edit and the checks; replaying the edits on the input gives the result hash (tested).
- Benchmarks (test/fixtures/dasBenchNetworks.js, worker/out/das_bench.mjs, result in
  worker/out/das_bench_result.txt): branched/nested and coupler-chain networks on two bands,
  18 targets. Every case whose exact answer needs ≤ 3 changes: the repair used exactly the
  fewest (gap 0). Cases needing 4+: brute force confirmed no ≤ 3 answer exists. Impossible
  targets are reported short on every level.
- Ravinder plan copy (10 floors, 127 antennas, 7 bands): min 8 dBm, whole building → level 1,
  3 changes (two couplers 10→7 dB, one cable), network and uplink verified, 1 s. Min 10 dBm →
  2 antennas on 3500 MHz stay 2.8/4.4 dB short after all levels (about 96 s for the whole
  building); the panel offers source
  power, a lower minimum, or a redesign. A 1st-floor-only repair cannot change the riser
  coupler on another floor (correct), and says to use Whole building.
- Compatibility: a local change that adds a connector mismatch (the existing port check, e.g.
  4.3-10 to N) is never offered; frequency range and power rating were already checked.
- Not done: cable trays (not in the model), impedance beyond the existing
  connector warnings, per-antenna EIRP windows.
