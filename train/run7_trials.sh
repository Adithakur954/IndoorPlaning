#!/bin/sh
# Run 7 trials: presets C, D, E, 12,000 steps each, from scratch, same data mix (mix_v7.json, 18 classes).
cd "$(dirname "$0")/.."
for P in C D E; do
  echo "=== trial $P start $(date)"
  PYTHONIOENCODING=utf-8 train/.venv/Scripts/python.exe train/train_seg.py --mix train/mix_v7.json --preset $P --short \
      --out train/runs/run7_$P > train/runs/run7_$P.log 2>&1
  echo "=== trial $P end $(date) exit $?"
done
