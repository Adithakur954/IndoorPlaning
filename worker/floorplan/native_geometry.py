"""Optional Rust proximity kernel; Python/GEOS remains the reference fallback.

The kernel accepts pixels and the existing tolerance unchanged. It never
chooses thresholds, moves walls, predicts labels or changes RF assumptions.
"""
import json
import os
from pathlib import Path
import subprocess

_STATS = {}

def reset_stats():
    _STATS.clear()

def stats():
    return dict(_STATS)

def executable():
    if os.environ.get("FLOORPLAN_NATIVE", "1") == "0":
        return None
    suffix=".exe" if os.name=="nt" else ""
    root=Path(__file__).resolve().parents[2]
    candidates=[os.environ.get("FLOORPLAN_GEOMETRY_BIN"),root/"runtime"/("floorplan-geometry"+suffix),
                root/"service"/"target"/"release"/("floorplan-geometry"+suffix),
                root/"service"/"target"/"debug"/("floorplan-geometry"+suffix)]
    return next((str(p) for p in candidates if p and Path(p).is_file()),None)

def endpoint_links(walls, tolerance):
    binary=executable()
    if not binary:
        _STATS["backend"]="python-geos"
        return None
    try:
        flags={"creationflags":subprocess.CREATE_NO_WINDOW} if os.name=="nt" else {}
        result=subprocess.run([binary],input=json.dumps({"walls":[[w.a,w.b] for w in walls],"tolerance":tolerance}),
                              capture_output=True,text=True,timeout=30,**flags)
        if result.returncode:
            raise RuntimeError(result.stderr[-300:])
        joined=json.loads(result.stdout)["joined"]
        if len(joined)!=len(walls) or any(len(pair)!=2 or any(type(v) is not bool for v in pair) for pair in joined):
            raise ValueError("Invalid Rust geometry response")
        _STATS["backend"]="rust"
        _STATS["calls"]=_STATS.get("calls",0)+1
        return joined
    except Exception as error:
        _STATS.update(backend="python-geos",fallback=str(error)[:300])
        return None
