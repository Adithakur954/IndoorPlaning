# Research and method log (whole project)

Every outside source (paper, standard, dataset, tool, commercial reference) and every method we took
from research, in one place: **what it is, the link, what logic we took from it, where it is in the
code, and its status**. Add an entry whenever research is used or a method is chosen because of it.

Status words: **Used** (in the code) · **Evaluated, not used** (read, rejected, with the reason) ·
**Planned** (agreed, not built) · **Own method** (our own logic, recorded so it is not lost).

Detailed topic files:
- Cellular DAS optimiser: [DAS_OPTIMISER_RESEARCH.md](DAS_OPTIMISER_RESEARCH.md) (reading list, current engine logic, production plan)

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

## 2. RF prediction (coverage maps)

| Source / method | Link | What we took | Where | Status |
|---|---|---|---|---|
| NVIDIA Sionna RT (Apache-2.0) | https://github.com/NVlabs/sionna | Ray tracing of the building scene for Wi-Fi and cellular | `worker/sionna_worker/`, [RAY_TRACING.md](RAY_TRACING.md) | Used |
| ITU-R P.2040 (building material properties) | https://www.itu.int/rec/R-REC-P.2040 | Permittivity and conductivity per material and frequency; single-slab wall loss | `worker/sionna_worker/materials.py` | Used |
| 3GPP TR 38.901 antenna element shape | https://www.3gpp.org/ftp/Specs/archive/38_series/38.901/ | Datasheet antenna pattern shape when no measured file exists | [CELLULAR.md](CELLULAR.md), `src/infra/cellular/antennaPattern.js` | Used |
| Planet / .msi antenna pattern format | vendor format (as iBwave and antenna makers publish it) | Measured horizontal and vertical cuts, parsed in Rust | `rfcore` patternParse, `src/infra/cellular/patternUpload.js` | Used |
| Ceiling-omni pattern calibrated against iBwave maps | Own method (ravinder_plan, 2026-12-01) | Without the .msi: strongest 60° below the horizon, 9 dB down at the horizon; fitted on 1F, checked on the other floors (rms error 22 → 3–11 points) | `antennaPattern.js` (`ceilingOmniV`), harness `worker/out/ravindra/exp_floors.py` | Own method; panels not calibrated yet |
| Auto-design coverage correction | Own method | ±1 dB per decade beyond 3 m, fitted to the app's own predictions of 10 designs | `src/infra/cellular/autoDesign.js` (`FILL_DB`) | Own method; refit if the propagation model changes |

## 3. Wi-Fi capacity

| Source / method | Link | What we took | Where | Status |
|---|---|---|---|---|
| Bianchi, "Performance analysis of the IEEE 802.11 distributed coordination function", IEEE JSAC, 2000 | (paper) | Collision probability from the number of contending stations → usable airtime and retries | `capacity/src/loadmodel.rs`, [CAPACITY_ENGINE.md](CAPACITY_ENGINE.md) | Used |
| IEEE 802.11n/ac/ax/be MCS rate tables | IEEE 802.11 standards | Data rate per MCS, channel width and spatial streams | `capacity/src/radio.rs` | Used |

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

## 5. Commercial reference

| Source | What we took | Where |
|---|---|---|
| iBwave Design | The workflow and feature map the app is modelled on | `docs/` feature docs; DAS plan above |

---

## How to add an entry

One row in the matching section, or a new section for a new area:
**source and link · what logic we took (one or two lines) · file(s) in the code · status**.
If a source was read and rejected, record it as "Evaluated, not used" with the reason, so it is not
researched again. Long topics get their own file, linked at the top.
