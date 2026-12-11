#!/bin/sh
# Continue Run 7 trials after a stop: finish D (resume from last.pt), then E.
cd "$(dirname "$0")/.."
echo "=== trial D resume $(date)"
PYTHONIOENCODING=utf-8 train/.venv/Scripts/python.exe train/train_seg.py --mix train/mix_v7.json --preset D --short --resume \
    --out train/runs/run7_D > train/runs/run7_D_resume.log 2>&1
echo "=== trial D end $(date) exit $?"
echo "=== trial E start $(date)"
PYTHONIOENCODING=utf-8 train/.venv/Scripts/python.exe train/train_seg.py --mix train/mix_v7.json --preset E --short \
    --out train/runs/run7_E > train/runs/run7_E.log 2>&1
echo "=== trial E end $(date) exit $?"
