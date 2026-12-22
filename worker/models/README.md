# Floor-plan segmentation model

[Repository overview](../../README.md) · [Reconstruction worker](../floorplan/README.md) · [Training workflow](../../train/README.md)

This directory holds the learned segmentation artifact used by local floor-plan reconstruction. Model weights are separate from the npm dependencies and are not tracked in Git. Obtain the approved model through the project's model distribution process, or export a checkpoint using the training tooling. Do not substitute a customer drawing or dataset for the model file.

## Current model and selection

The default in [model.py](../floorplan/model.py) is `floorplan_unet_run6.onnx`. `FLOORPLAN_MODEL` can select a different path. The source constant is the authority for the default, and the Windows packager bundles the file it names.

| Model file                   | Classes | Status                                                                                   |
| ---------------------------- | ------- | ---------------------------------------------------------------------------------------- |
| `floorplan_unet_run6.onnx`   | 16      | **In use**                                                                               |
| `floorplan_unet_run7.onnx`   | 18      | Tried, not in use: it was not better than run 6 on the project's real test drawings      |
| `floorplan_unet_run5.onnx`   | 14      | Older, kept for comparison                                                               |
| `floorplan_unet_run4.onnx`   | 7       | Older, kept for comparison                                                               |

Run 8 is in training and has no file here. It replaces run 6 only if it is better on the real test drawings; see [training](../../train/README.md#run-8). A CAD PDF whose layers name the walls is read without any model.

The run-6 model is a U-Net with a ResNet-34 encoder trained from scratch. Its 16 classes are:

| IDs   | Classes                                                  |
| ----- | -------------------------------------------------------- |
| 0-6   | Background, wall, door, window, floor, column, AP marker |
| 7-13  | Desk, chair, table, sofa, plant, pod/booth, storage      |
| 14-15 | Stairs, void                                             |

Runs 7 and 8 add 16 (RF device: splitter, coupler, combiner, riser, radio box) and 17 (equipment or fixture). Run 6 knows only the AP symbol, so with run 6 the import proposes access points and does not recognise cellular antennas or RF devices.

The model produces pixel labels. [The reconstruction pipeline](../floorplan/pipeline.py) then extracts wall lines, openings and rooms; the ONNX file alone does not produce a verified building or installed equipment list. See [model.py](../floorplan/model.py) for preprocessing, size handling and provider selection.

## Inference versus training

Application inference uses ONNX Runtime and does not require PyTorch. Windows uses the DirectML distribution selected in [requirements.txt](../requirements.txt). Device detection probes the model, saves the result and reports fallback when the selected GPU fails; follow the [worker device instructions](../floorplan/README.md#model-and-device-prerequisites).

Training/export uses a separate environment under `train/`. See [training documentation](../../train/README.md) and [export_onnx.py](../../train/export_onnx.py). Use an available approved checkpoint and an explicit output path; an example export from an older run must not be mistaken for regeneration of the current model. Changing models can change proposed geometry and should be followed by regression review before adopting the result in a design.

## Provenance and evaluation limits

Run 6 was documented as trained on a 40% dataset-v4 / 60% dataset-v6 hard-case mix, with a connectivity loss and a wall centre-line training head removed during export. Historical training records reported a best checkpoint at step 76,000, structure score 0.937 on v6 validation and 99.999-100% export label agreement with PyTorch. These are recorded training/export figures, not fresh validation or accuracy guarantees on real drawings.

The repository also recorded an earlier synthetic test split of 2,719 images (key IoU 0.924) and the following single, loosely hand-traced real-plan comparison. That earlier evaluation is not identified as a fresh run-6 benchmark and must not be used as one:

| Engine    | Wall recall | Wall precision | Rooms found (10 in reference) | Room IoU |
| --------- | ----------- | -------------- | ----------------------------- | -------- |
| Classical | 0.98        | 0.91           | 10                            | 0.93     |
| Learned   | 0.82        | 0.75           | 3                             | 0.00     |
| Hybrid    | 0.98        | 0.71           | 16                            | 0.71     |

The classical method was developed against that drawing, which favours it in this comparison. Synthetic splits use related generators and can overstate performance on unrelated drawings. Known review concerns include small/low-resolution images, outer-edge geometry and symbols confused with building features. Confirm scale, topology, openings and voids against the original plan.

## Data attribution and checks

The documented training sources are rendered ResPlan homes and project-generated synthetic offices/hard cases. See [training data licences and attribution](../../train/LICENSES.md). Keep attribution with redistributed artifacts; the recorded evaluation is not a licence determination for new datasets.

Run the [floor-plan test commands](../floorplan/README.md#checks) with the worker environment. Model-dependent tests can skip when weights or ONNX Runtime are missing; report skips explicitly. Do not publish model files, private checkpoints or real survey drawings as README examples.
