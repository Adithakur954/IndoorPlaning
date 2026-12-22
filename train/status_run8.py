"""Read-only progress of run 8: python train/status_run8.py [run8r]   (run8r: run 8 continued on real plans)"""
import json
import re
import sys
from pathlib import Path

run = Path(__file__).resolve().parent / "runs"
name = sys.argv[1] if len(sys.argv) > 1 else "run8"
rows = [json.loads(x) for x in (run / name / "log.jsonl").read_text().splitlines() if x.strip()]
with (run / (name + ".err.log")).open("rb") as f:
    f.seek(max(0, f.seek(0, 2) - 2000))
    tail = f.read().decode("utf-8", "replace")
step = re.findall(r"(\d+)/\d+ \[", tail)
print("step now", step[-1] if step else "?", "| best",
      max((r["score"], r["step"]) for r in rows if r["step"]))
for r in rows[:1] + rows[1:][-12:]:
    s = r["topo"]["by_source"]
    print(r["step"], "score", round(r["score"], 4), "| wrong walls % new/run7/run6 type",
          *(round(100 * s[k]["false_walls"], 1) for k in ("dataset_v8", "dataset_v7", "dataset_v6")),
          "| rooms closed new", s["dataset_v8"]["rooms"], "| no gain", r.get("since_gain"), "| lr", r.get("lr"),
          "| min", round(r.get("minutes") or 0))
