# Training data for the floor-plan segmentation model

[Repository overview](../README.md) · [Current inference model](../worker/models/README.md) · [Reconstruction worker](../worker/floorplan/README.md)

Everything for training lives in this folder; nothing here is used by the app. The app uses an exported model in
`worker/models/`, and that is still **run 6**.

## Runs

| Run | Data (share of the training pictures) | Classes | Status |
| --- | --- | --- | --- |
| 6 | v4 40 %, v6 60 % (`mix_v6.json`) | 16 | **Used by the app** |
| 7 | v4 28 %, v6 42 %, v7 30 % (`mix_v7.json`) | 18 | Trained to step 83,000 and exported. Not used: it was not better than run 6 on the real test drawings |
| 8 | v4 19.6 %, v6 29.4 %, v7 21 %, v8 30 % (`mix_v8.json`) | 18 | In training since 2026-12-21, started from the run 7 weights |

Rules:

- The real drawings in `Sample images/` are for testing only and are never used for training.
- Finished datasets are read in place and never changed. A new set of cases gets its own dataset folder.
- No outside pretrained weights are used.
- A new run goes into the app only when it is better than the current model on the real test drawings. A better score
  on generated pictures is not enough.

## Folder

    train/raw/resplan/           ResPlan.zip as downloaded (untrusted data)
    train/raw/resplan_data/      ResPlan.pkl (loaded only through safe_pickle.py, which allow-lists classes)
    train/raw/mlstruct_fp/       MLSTRUCT-FP, real plans (untrusted data); not used for training yet, see below
    train/render_plan.py         draws a plan as a random-style image + exact mask, then damages it
    train/make_dataset.py        builds many images with a progress bar and time estimate
    train/preview.py             image | label-overlay previews and contact sheets

The original renderer's mask values are 0 background, 1 wall, 2 door opening,
3 window opening and 4 room floor. Later datasets add classes; the current
run-6 inference model has 16 classes, including stairs and void. Runs 7 and 8 have 18:
16 is an RF device (splitter, coupler, combiner, riser, radio box) and 17 is equipment or a fixture.

Commands for the first renderer (use the worker venv python for all dataset scripts):

    python -I train/make_dataset.py --count 3 --out train/samples --pick 5,2003,9007 --workers 3
    python -I train/preview.py train/samples
    python -I train/make_dataset.py --count 25000 --out train/dataset_v3 --workers 12   # resumable
    python -I train/preview.py train/dataset_v3 --n 24

## Training

Separate environment (Python 3.10, PyTorch CUDA 12.8): `train/.venv` (git-ignore it).

Run 7 is stopped. It can be resumed in the background with `powershell -ExecutionPolicy Bypass -File train/resume_run7.ps1`.
This uses the existing checkpoint, batch 4, four data workers, four CPU math threads, and below-normal process
priority. It refuses a duplicate run and writes its process ID and timestamped log paths to
`train/runs/run7/active-run.json`. Check progress and the latest evaluated metrics with
`train/.venv/Scripts/python.exe train/status_run7.py`; the current step in the progress log can be newer than
the last evaluated and saved step. Validation and checkpoint saving happen every 1,000 steps.

The resource control file `train/runs/run7/resource-control.json` contains `{"duty": 0.75}` by default.
Changing this value (0.05 to 1) adjusts pauses during training and validation within five seconds without
restarting. Duty is a share of execution time, not a hard GPU-utilization or VRAM percentage cap; measure
average GPU use after startup to tune it. Brief utilization peaks can still reach 100%.
On the RTX 5070 Ti, a 30-sample check at this setting averaged 74% GPU utilization with about 9 GB VRAM used.

    train/.venv/Scripts/python.exe train/train_seg.py --smoke                      # ~2 min speed / sanity check
    train/.venv/Scripts/python.exe train/train_seg.py --out train/runs/run1        # full run, resumable with --resume
    train/.venv/Scripts/python.exe train/evaluate.py --ckpt train/runs/run1/best.pt --split test
    train/.venv/Scripts/python.exe train/evaluate.py --ckpt train/runs/run1/best.pt --real <real plans folder>

U-Net (resnet34 encoder, no pretrained weights). By default it stops when the validation score gains less than 1e-4 for
5 evaluations in a row (after 6,000 steps); the options change this. `best.pt` holds the best score, `last.pt` the
latest step.

Main options of `train_seg.py`:

| Option | Meaning |
| --- | --- |
| `--data` / `--mix` | one dataset / a mix file with the share of each dataset |
| `--preset` | A: cross-entropy + Dice. B: A + Skeleton Recall loss. C: B + wall centre-line head. D: C + junction head. E: C + boundary head (runs 7 and 8) |
| `--resume` | continue from `last.pt` in the output folder |
| `--init` | start from the weights of another checkpoint with a fresh optimiser (fine-tuning) |
| `--select key` / `topo` | choose `best.pt` by the IoU of wall, door, window and column / by the structure score (default with `--mix`) |
| `--dry-run` | build everything and check one pass, no training |

The structure score is the mean of: rooms that close, wall centre-lines found, junctions, few false walls, and doors
found. **It does not punish false doors**, so `best.pt` is not always the best model. Before choosing one, also compare
walls, rooms, door precision and door recall, and look at the real drawings.

Export and compare:

    train/.venv/Scripts/python.exe train/export_onnx.py --ckpt train/runs/run8/best.pt --out worker/models/floorplan_unet_run8.onnx
    train/.venv/Scripts/python.exe train/evaluate_v6.py --mix train/mix_v8.json --ckpt train/runs/run8/best.pt --limit 150
    worker/.venv/Scripts/python.exe train/test_samples.py render      # once: the real drawings as pictures
    train/.venv/Scripts/python.exe train/test_samples.py test --ckpt train/runs/run8/best.pt --name run8_best

`test_samples.py` puts run 6 and the tested checkpoint side by side on the real drawings. They have no hand-made
labels, so the pictures are the judgement, not a number.

## Dataset v6 (hard cases) and the run-6 mix

`dataset_v4` is kept exactly as it is. The new hard-case images go into `dataset_v6`, and `mix_v6.json` tells
training to draw **40 %** of its images from `dataset_v4` and **60 %** from `dataset_v6`, reading both folders in
place (nothing is copied, nothing in v4 is written).

    train/render_hard.py       hard-case generator: exact geometry in metres -> image + labels + vector truth
    train/damage_v6.py         damage that moves image, mask and centre-lines together; 16-class label-aware shrink
    train/make_dataset_v6.py   builds dataset_v6 (resumable) and preview sheets
    train/audit_v6.py          checks labels, centre-lines, sizes, seeds, splits and that every room has a door path
    train/mix_v6.json          the 40 / 60 mix; train/mix_v6.py reads it (sampler + loader)

    python -I train/make_dataset_v6.py --count 30 --out train/samples_v6 --workers 10 --preview
    python -I train/make_dataset_v6.py --count 36000 --out train/dataset_v6 --workers 28
    python -I train/audit_v6.py train/dataset_v6
    python -I train/mix_v6.py train/mix_v6.json

Labels: the v4 classes 0-13 keep their meaning; two are new: **14 stairs** and **15 void** (hatched, cross-hatched,
dotted or grey-filled areas that are not wall: shafts, risers, voids, "open to sky", mezzanine fills).
Extra files per image: `lines/` (wall centre-lines, 255, never through openings) and `geom/` (room polygons, doors
with the two spaces they join, windows, wall lines). Old v4 images get their centre-lines from the wall mask at
load time.

What the hard cases contain (every element drawn from known geometry, so the labels are exact):

- building types: RF-design office, CAD office, factory / warehouse, schematic, hospital, hotel, mall,
  school with auditorium, car park, residential CAD; difficulty 1-5 per image
- geometry: L / U / T / chamfered / notched footprints, rotated wings, curved facades, circular and octagonal
  rooms with doors in the curve, heavier cores, variable wall thickness, double-loaded corridors, lift cores
- doors: swing, double, sliding, pocket, folding, roller shutter, revolving, plain gaps; every room reachable
- hard negatives (never wall): hatched voids beside hatched walls, stair treads, spiral stairs, lift X boxes,
  racks, conveyors, machines, parking bays, ducts, ceiling grids, sprinklers, lights, grid lines and bubbles,
  dimension chains (also across the plan), site roads, trees, truck docks, legends, title blocks, banners
- RF overlays: antenna / small-cell / Wi-Fi icons (class 6), ANT / AP / SPT / sector labels, cable runs that
  hug and cross walls, BBU boxes, coverage heat tints
- sheets: white, dark CAD, blueprint, sepia, grey; walls solid / outline / hatched / poche / thin / material
  colours / heavy exterior; department colour fills; highlighted room names; arrows
- damage: rotation, stretch, perspective, folds, torn corners (not judged), pen markups, stains, faded and
  broken ink, photocopies of photocopies, misregistered colour, low resolution, blur, noise, JPEG

## Dataset v7 (complex buildings) and run 7

`dataset_v7` has 10,000 drawings (8,000 train, 1,000 validation, 1,000 test).

    train/render_complex.py    75 %: curved, faceted and free-form buildings, courtyards, terminals, plants, hospitals,
                               malls, housing, DAS drawings; grids, dimension chains, title blocks, 2-5 plans on a sheet
    train/render_programs.py   what each room holds: desks with chairs, toilets, parking bays, racks, beds, seats
    train/render_v7.py         25 %: factory and RF cases drawn over run 6 plans
    train/make_dataset_v7.py   builds the dataset; train/preview_v7.py shows samples; train/mix_v7.json is the mix

    python -I train/make_dataset_v7.py --count 24 --out train/samples_v7 --workers 8 --preview

Run 7 was trained with preset E. Its best structure score was 0.880 at step 61,000. This is measured on other
validation pictures than run 6, so the two scores cannot be compared.

One cause of its weak result on large sheets was found: the importer reads them at about 120 px per metre, but run 7
had seen no more than about 45.

## Dataset v8 and run 8 <a id="run-8"></a>

`dataset_v8` has 10,000 new drawings (8,000 / 1,000 / 1,000) of the kinds of line-work that runs 6 and 7 read wrongly
on real sheets. No real drawing is copied. `render_v8.py` draws four kinds:

| Kind | Contents |
| --- | --- |
| podium | parking and office sheets: dashed beams, grid lines, parking bays, vehicle ramps, site walls, louvre facades, stairs, dimension lines |
| zoom | the same at 18 to 130 px per metre, the resolution at which the importer reads large sheets |
| rf | pale drawings with walls redrawn in thick colours by an RF tool, call-out boxes |
| sketch | simple hand-made plans: thin walls, large names, block arrows, "Open To SKY" crosses, printed lengths, logos |

    python -I train/make_dataset_v8.py --count 24 --out train/samples_v8 --workers 8 --preview
    python -I train/make_dataset_v8.py --count 10000 --out train/dataset_v8 --workers 22      # resumable, about 30 min

New settings in `mix_v8.json`:

- `random_crop: 0.5`: half of the training crops are taken at any place, so the model also sees areas without walls.
- `topo_balance: true`: the structure score uses the same number of pictures of v6, v7 and v8 and reports each one.

Start or continue it, and read its progress:

    powershell -ExecutionPolicy Bypass -File train/runs/run8_start.ps1      # local file, not in Git
    worker/.venv/Scripts/python.exe train/status_run8.py                    # only reads

The start script uses preset E, batch 4, learning rate 2e-4, at least 60,000 and at most 150,000 steps. It continues
from `last.pt` when there is one. Do not start it twice. `train/runs/run8/resource-control.json` sets the GPU share, as
for run 7. Copies of the model at several steps are kept in `train/runs/run8/snaps/`, because of the note on the
structure score above.

## Real plans: MLSTRUCT-FP (not used yet)

`train/raw/mlstruct_fp/` holds 934 real plan pictures and `fp.json` with about 70,900 wall rectangles. Only the main
(structural) walls are marked. Partitions, doors and windows are not, so in training those areas must be ignored and
not counted as "no wall". Wall coordinates in metres become pixels with `x * scale` and `-y * scale` from the top-left
corner. The download contains no licence file: get the authors' written permission for commercial use before training a
product model on it.
