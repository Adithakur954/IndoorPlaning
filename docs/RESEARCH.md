# Research and method log (whole project)

Every outside source (paper, standard, dataset, tool, commercial reference) and every method we took
from research, in one place: **what it is, the link, what logic we took from it, where it is in the
code, and its status**. Add an entry whenever research is used or a method is chosen because of it.

Status words: **Used** (in the code) · **Evaluated, not used** (read, rejected, with the reason) ·
**Planned** (agreed, not built) · **Own method** (our own logic, recorded so it is not lost).

Detailed topic files:
- Cellular DAS optimiser: [DAS_OPTIMISER_RESEARCH.md](DAS_OPTIMISER_RESEARCH.md) (reading list, current engine logic, production plan)
- Floor-plan reconstruction: [FLOORPLAN_RECONSTRUCTION.md](FLOORPLAN_RECONSTRUCTION.md) (models evaluated, measured accuracy), [train/README.md](../train/README.md) (datasets and runs)
- Ray tracing: [RAY_TRACING.md](RAY_TRACING.md); Wi-Fi capacity: [CAPACITY_ENGINE.md](CAPACITY_ENGINE.md)

---

## 1. Floor-plan recognition (drawing → walls, doors, rooms)

| Source / method | Link | What we took | Where | Status |
|---|---|---|---|---|
| ResPlan dataset (Abouagour & Garyfallidis, 2025, arXiv 2508.14006) | https://github.com/m-agour/ResPlan | Vector geometry of 17,000 residential plans, drawn into training pictures | `train/render_plan.py`, [train/LICENSES.md](../train/LICENSES.md) | Used (CC BY 4.0 data, MIT code; credit required) |
| MLSTRUCT-FP dataset | link to add (the download in `train/raw/mlstruct_fp` has no licence file) | 934 real plans; only structural walls marked. Other areas: rule-derived "not wall" (254) or ignored (255). 100 plans kept as a test set only | `train/make_dataset_mlstruct.py`, `train/real_test_mlstruct.py` | Used in run 8r; **commercial use needs the authors' written permission** |
| Modified Swiss Dwellings | 4TU record (confirm the licence on the record) | — | — | Planned |
| CubiCasa5K, FloorPlanCAD, ArchCAD, Raster2Seq | — | Nothing | [FLOORPLAN_RECONSTRUCTION.md](FLOORPLAN_RECONSTRUCTION.md) | Evaluated, not used (non-commercial or unclear licences) |
| RoomFormer | — | Nothing: it reads point-cloud density maps, not drawings | same | Evaluated, not used |
| U-Net segmentation, 18 classes | — | Encoder-decoder segmentation of the drawing, exported to ONNX | `train/train_seg.py`, `worker/floorplan/model.py` | Used (run 6 in the app) |
| Learning without forgetting (keep-close distillation) | Li & Hoiem, 2016, "Learning without Forgetting" | When fine-tuning on new data, a KL term keeps the outputs close to a frozen earlier model on the old data | `train/train_seg.py --keep-close` | Used (run 8r) |
| Partial labels (NOT_WALL = 254) | Own method | A pixel known to be "not wall" without knowing its class; trained with a partial cross-entropy | `train/train_seg.py` | Own method |
| Two-zoom reading | Own method | Read the drawing at two scales and fuse ("near" / "inside") | `worker/floorplan/zoom.py` | Own method, not yet in the app |
| U-Net built with segmentation_models_pytorch, ResNet-34 encoder, no pretrained weights | library (PyTorch) | Encoder-decoder network trained from scratch, so no outside weights and no licence question | `train/train_seg.py` (`make_model`) | Used |
| Cross-entropy + soft Dice loss | standard segmentation losses | Class balance for thin walls; Dice on the classes, background left to cross-entropy | `train/train_seg.py` | Used |
| Skeleton Recall Loss (Kirchhoff et al., 2024) | (paper, cited in the code) | The true wall centre-line must be covered by predicted structure; punishes broken walls | `train/train_seg.py` presets B and C | Used |
| AdamW optimiser, mixed precision, channels-last | PyTorch | Training set-up | `train/train_seg.py` | Used |
| Structure score: rooms that close, walls that connect (Zhang-Suen thinning of the wall mask) | Own method | Picks the best checkpoint by structure, not only pixel scores | `train/metrics_v6.py` | Own method |
| IoU, precision / recall per class and per wall | standard metrics | Measuring runs on synthetic and real test drawings | `train/evaluate_v6.py`, `train/test_samples.py`, `worker/evaluate_floorplan.py` | Used |
| ONNX Runtime with DirectML (Windows) / CUDA (Linux), CPU fallback | library (MIT) | Runs the exported model on any GPU, else the CPU, with no setting to switch on | `worker/floorplan/model.py` | Used |
| RapidOCR (Apache-2.0, PaddleOCR models) | library | Local reading of room names and printed dimensions | `worker/floorplan/ocr.py` | Used |
| pypdfium2 (Apache-2.0 / BSD) | library | PDF pages to pictures; the line-work of CAD PDFs read directly | `worker/floorplan/preprocess.py`, `worker/floorplan/cad_pdf.py` | Used |
| Otsu threshold, Canny edges, probabilistic Hough lines, morphology (OpenCV, Apache-2.0) | classic image processing | Ink from paper, straight wall candidates, closing small gaps | `worker/floorplan/preprocess.py`, `walls.py`, `rebuild.py` | Used |
| Douglas-Peucker simplification | classic algorithm | Wall outlines to polylines, tolerance about a third of the wall thickness | `worker/floorplan/vector.py` | Used |
| Shapely (BSD), scikit-image (BSD) | libraries | Room polygons, unions, overlaps; skeletons and labelling | `worker/floorplan/rooms.py`, `graph.py` | Used |
| Scale from all printed sizes together; printed lengths are the real ones | Own method | Every printed size is matched to its dimension line; contradictions are asked, not guessed; the picture is stretched under the floor | `worker/floorplan/printed_sizes.py`, `true_size.py` | Own method |
| CAD PDF layers that name the walls read without a model | Own method | Walls, doors, glass and columns from the drawing's own lines | `worker/floorplan/cad_pdf.py` | Own method |

## 2. RF prediction (coverage maps)

| Source / method | Link | What we took | Where | Status |
|---|---|---|---|---|
| NVIDIA Sionna RT (Apache-2.0) | https://github.com/NVlabs/sionna | Ray tracing of the building scene for Wi-Fi and cellular | `worker/sionna_worker/`, [RAY_TRACING.md](RAY_TRACING.md) | Used |
| ITU-R P.2040 (building material properties) | https://www.itu.int/rec/R-REC-P.2040 | Permittivity and conductivity per material and frequency; single-slab wall loss | `worker/sionna_worker/materials.py` | Used |
| 3GPP TR 38.901 antenna element shape | https://www.3gpp.org/ftp/Specs/archive/38_series/38.901/ | Datasheet antenna pattern shape when no measured file exists | [CELLULAR.md](CELLULAR.md), `src/infra/cellular/antennaPattern.js` | Used |
| Planet / .msi antenna pattern format | vendor format (as iBwave and antenna makers publish it) | Measured horizontal and vertical cuts, parsed in Rust | `rfcore` patternParse, `src/infra/cellular/patternUpload.js` | Used |
| Ceiling-omni pattern calibrated against iBwave maps | Own method (ravinder_plan, 2026-12-01) | Without the .msi: strongest 60° below the horizon, 9 dB down at the horizon; fitted on 1F, checked on the other floors (rms error 22 → 3–11 points) | `antennaPattern.js` (`ceilingOmniV`), harness `worker/out/ravindra/exp_floors.py` | Own method; panels not calibrated yet |
| Auto-design coverage correction | Own method | ±1 dB per decade beyond 3 m, fitted to the app's own predictions of 10 designs | `src/infra/cellular/autoDesign.js` (`FILL_DB`) | Own method; refit if the propagation model changes |
| Mitsuba 3 / Dr.Jit (the engines under Sionna RT), LLVM back end for CPU | https://github.com/NVlabs/sionna | Scene loading and tracing on GPU (CUDA) or CPU (LLVM) | `worker/sionna_worker/runtime.py`, [RAY_TRACING.md](RAY_TRACING.md) | Used |
| RSRP per resource element: power − 10·log10(12 × resource blocks); resource blocks from the 3GPP tables (TS 36.101 / TS 38.101-1, links in section 4) | 3GPP | Cellular map values comparable to phone and iBwave readings | `worker/cellular_worker/kpi.py`, `src/infra/cellular/bands.js` | Used |
| SINR: best cell over other cells on the carrier (fully loaded) + thermal noise of one subcarrier + handset noise figure (7 dB default) | textbook link budget; kT = −174 dBm/Hz | Worst-case downlink quality | `worker/cellular_worker/kpi.py` | Used |
| Sector sum vs strongest antenna ("Total" / "Best path") | DAS practice; iBwave shows best path | One cell through many antennas adds in power; both grids saved | `kpi.py`, `src/infra/cellular/mapCells.js` | Used |
| Wi-Fi SNR = strongest AP − noise floor per band (+3 dB per channel-width doubling) | planning assumption, configurable | Co-channel APs cost airtime, not SNR | `worker/sionna_worker/snr.py` | Used (assumption) |
| Free-space path loss (Friis): 20·log10(d) + 20·log10(f) − 27.55 | textbook | Quick estimates outside the ray tracer | `src/infra/cellular/engine/rf.js` | Used |
| Adaptive ray budget for receiver areas | Own method | Ray passes double until every cell in the asked area receives power (within a work ceiling per band and floor), averaged in watts weighted by rays; cells still empty are checked with the point path solver | `worker/sionna_worker/adaptive.py` | Own method |
| Per-antenna maps + superposition | Own method (2026-12-24) | Received power scales with each antenna's EIRP, so a floor's map with antennas at other EIRPs or removed is rebuilt from each antenna's own map without a new trace | `rfcore/src/reduction.rs`, `src/infra/cellular/antennaReduction.js`, `worker/cellular_worker/predict.py` (`perAntennaMaps`) | Own method; checked against a new real prediction (Test_23Dec copy: 16 → 10 antennas, 98.6 % / 95.8 % real) |

## 3. Wi-Fi capacity

| Source / method | Link | What we took | Where | Status |
|---|---|---|---|---|
| Bianchi, "Performance analysis of the IEEE 802.11 distributed coordination function", IEEE JSAC, 2000 | (paper) | Collision probability from the number of contending stations → usable airtime and retries | `capacity/src/loadmodel.rs`, [CAPACITY_ENGINE.md](CAPACITY_ENGINE.md) | Used |
| IEEE 802.11n/ac/ax/be MCS rate tables | IEEE 802.11 standards | Data rate per MCS, channel width and spatial streams | `capacity/src/radio.rs` | Used |
| Monte Carlo simulation over seeded iterations | standard method | Users at sampled positions with their own devices and traffic; results as mean, P5, P50, P95 | `capacity/src/montecarlo.rs` | Used |
| Wilson score interval (95 %) | statistics | Interval of the probability that an AP is overloaded | `capacity/src/montecarlo.rs` (`wilson`) | Used |
| Bisection on the headcount | numerical method | The user count between the last passing and first failing load step | `capacity/src/loadtest.rs` | Used |

## 3b. Wi-Fi AP placement and cabling

| Source / method | Link | What we took | Where | Status |
|---|---|---|---|---|
| Greedy weighted set cover + swap refinement + pruning | classic heuristic | Small AP set that covers the target; stated as a heuristic, not a proven minimum | `worker/sionna_worker/optimize.py` | Used |
| Simulated annealing (relocate / add / remove an AP) | classic heuristic | Improves the greedy layout, accepting some worse steps to leave local optima | `capacity/src/apsearch.rs`, `worker/sionna_worker/apsearch.py` | Used |
| Grid shortest paths (Dijkstra with a binary heap) | classic algorithm | Cable routes along allowed pathways, shared trays | `service/src/wifi.rs` | Used |
| ISO/IEC 11801 and TIA-568 structured cabling | standards (cited, not copied) | 90 m permanent link, 100 m channel | `src/infra/wifi/catalogue.js`, `design.js` | Used |
| IEEE 802.3af / at / bt PoE | standards | Port power 15.4 / 30 / 60 W per PoE type | `src/infra/wifi/catalogue.js`, `ethernet.js` | Used |

## 4. Cellular DAS design

See [DAS_OPTIMISER_RESEARCH.md](DAS_OPTIMISER_RESEARCH.md) for the full list. In short:

| Source / method | What we took | Status |
|---|---|---|
| iBwave Design (documented workflow and modules) | The reference workflow: model → design → analyse → optimise → validate and deliver | Reference |
| Computer Networks 2013, optimal in-building DAS design (MILP) | Topology and equipment must be chosen together; antenna power inside a window | Used in part: EIRP window and requirement-first ranking (`autodesign.rs`), topology changes in repair |
| ETH, exact and approximation algorithms for DAS equipment selection | Bottom-up part choice is optimal only for a fixed tree | Matches our step 5 (used) |
| Khalifa University, many-objective DAS design (NSGA-II) | Three linked problems: antennas per floor, horizontal cabling, vertical backbone | Planned (priority 4) |
| Atawia et al., indoor DAS planning with optimised antenna power (GA) | Antenna places and powers together; leakage outside the building | Used in part: leakage check on the prediction (`rfVerification`) |
| MCF 2025 DAS Design Guidelines | All bands, capacity, interference, PIM, traceable propagation | Reference |
| Greedy set cover, grid shortest paths (Dijkstra), heuristic Steiner tree, bottom-up DP over the tree | Antenna placement, cable routes, part choice in `rfcore/src/autodesign.rs` | Used |
| Beam search over field-level network edits (same method as Fix EIRP, `rfcore/src/eirp.rs`) | Repair with the fewest changes, including topology changes, `rfcore/src/repair.rs` + `src/infra/cellular/dasRepair.js` | Used (2026-12-23) |
| 3GPP TS 36.101 (LTE UE radio) https://www.3gpp.org/DynaReport/36101.htm and TS 38.101-1 (NR UE radio) https://www.3gpp.org/DynaReport/38101-1.htm | Phone power class 3 = 23 dBm, the uplink check's default phone power (`UPLINK_DEFAULTS` in `src/infra/cellular/dasVerify.js`) | Used (2026-12-23) |
| User review 2026-12-23: staged repair (Fix EIRP first, local same-floor topology, branch move, redesign only with approval) | Optimise engineering work, not dB; no cross-floor re-cabling; terminations, cable lengths, max run, physical-work list (`repairFloors` in `src/infra/cellular/dasRepair.js`) | Used (2026-12-23) |
| Thermal noise kT = −174 dBm/Hz at 290 K (textbook physics) | BTS sensitivity = −174 + 10·log10(12·SCS) + noise figure + SINR needed, in `uplinkCheck` | Used (2026-12-23) |
| BTS noise figure 5 dB, uplink SINR −3 dB at the edge | Planning assumptions, not from a document; editable in the form | Assumption |
| Kahn's topological sort (ties by id) | Signal-flow order of the port-aware network; leftover components are a loop | Used (`rfcore/src/flow.rs`, `engine/signalFlow.js`, `signal_flow.py`) |
| Sector plan: floors cut into the fewest groups of neighbouring floors within the users per sector; combiner zones on the riser | Own method; room area per person by room kind, busy-hour share and users per sector are planning defaults, not a standard (editable) | Own method (`rfcore/src/sectors.rs`, `sectorPlan.js`, 2026-12-24) |
| Antenna reduction on the real prediction | Remove one antenna → redesign the floor's cabling → rebuild the map from per-antenna maps → keep only if coverage, each room and every band's EIRP pass | Own method (`antennaReduction.js`, 2026-12-24) |
| Layout comparison: engine mix, coupler chains (2-way splitters only at the end), splitter tree | Common passive DAS layouts; the same engine and checks with only the allowed parts changed | Own method (`layoutOptions.js`, 2026-12-24) |
| Design scenarios (optimised → as-built → re-optimised) | Project stages of a real DAS job, each kept with its own prediction | Own method (`scenarios.js`, 2026-12-24) |

## 5. Commercial reference

| Source | What we took | Where |
|---|---|---|
| iBwave Design | The workflow and feature map the app is modelled on | `docs/` feature docs; DAS plan above |

## 6. Geometry, alignment and data formats

| Source / method | What we took | Where | Status |
|---|---|---|---|
| Union-find (disjoint sets) | Wall loops grouped into components, so a separate loop becomes a hole | `src/utils/geometryTopology.js` | Used |
| Least-squares rigid alignment of point pairs | The rotation and shift that best lay one floor's points onto another's | `src/utils/floorAlignment.js` | Used |
| RFC 4180 CSV | Reading measurement CSV files (quotes, escaped quotes, separators) | `src/infra/prediction/measurements.js` | Used |

---

## How to add an entry

One row in the matching section, or a new section for a new area:
**source and link · what logic we took (one or two lines) · file(s) in the code · status**.
If a source was read and rejected, record it as "Evaluated, not used" with the reason, so it is not
researched again. Long topics get their own file, linked at the top.
