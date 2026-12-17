"""Read-only progress and metric summary: python train/status_run7.py."""
import json
from pathlib import Path
import re

root = Path(__file__).resolve().parent / "runs"
run = root / "run7"
rows = [json.loads(line) for line in (run / "log.jsonl").read_text().splitlines() if line.strip()]
latest = rows[-1]
best = max(rows, key=lambda row: row["score"])
active = json.loads((run / "active-run.json").read_text(encoding="utf-8-sig"))
path = Path(active["stderr"])
with path.open("rb") as handle:
    handle.seek(max(0, path.stat().st_size - 16384))
    tail = handle.read().decode("utf-8", errors="replace")
steps = re.findall(r"(\d+)/(200000)\s+\[", tail)
step = int(steps[-1][0]) if steps else latest["step"]
postfix = re.findall(r"loss=([\d.]+)", tail)
output = {
    "process_id": active["pid"],
    "current_step_from_log": step,
    "target_steps": 200000,
    "completed_percent": round(100 * step / 200000, 2),
    "remaining_steps": 200000 - step,
    "last_evaluated_step": latest["step"],
    "recent_training_loss": float(postfix[-1]) if postfix else None,
    "evaluation_loss": latest["loss"],
    "topology_score": latest["score"],
    "mean_iou": latest["miou"],
    "pixel_iou": {key: latest["iou"].get(key) for key in ("wall", "door", "window", "ap", "rf_device", "equipment")},
    "room_closure": latest["topo"]["room_closure"],
    "false_wall_rate": latest["topo"]["false_wall_rate"],
    "centreline_recall": latest["topo"]["centreline_recall"],
    "best_topology_score": best["score"],
    "best_step": best["step"],
    "real_plan_check": latest.get("real"),
    "resource_control": json.loads(Path(active["dutyFile"]).read_text()),
    "last_resource_sample": json.loads((run / "resource-sample.json").read_text(encoding="utf-8-sig")) if (run / "resource-sample.json").exists() else None,
    "stdout": active["stdout"],
    "stderr": active["stderr"],
}
print(json.dumps(output, indent=2))
