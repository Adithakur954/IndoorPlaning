"""Pass / fail check of one run8r copy (train/runs/run8r/snaps/step_N.pt), both sides:

  real       train/real_test_mlstruct.py --quick (30 real plans, full detail and two-zoom)
  generated  the 60 generated test pictures of the run (v6 / v7 / v8 / v8c), structure numbers

  classes    IoU of every one of the 18 classes on 150 generated test pictures (no class may drop more than 0.02)

A copy passes only if, on the real plans, it is at least as good as run 8 step 28000 (the start), AND on the generated
pictures it stays within run 8's own range (its copies at steps 28000-40000, which never saw a real plan).

    train/.venv/Scripts/python.exe train/gate_run8r.py train/runs/run8r/snaps/step_4000.pt
"""
import json
import os
import random
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
# run 8's own range on these 60 pictures (worst of its copies 28000 / 32000 / 36000 / 40000)
GEN_LIMIT = {"false_wall_rate": ("max", 0.1377), "room_closure": ("min", 0.6435), "door_p": ("min", 0.6896),
             "wall_iou": ("min", 0.6066)}
# run 8 step 28000 on the first 30 real test plans is measured by this script once (name run8_28000_q)
REAL_KEYS = {"found": "min", "notwall": "max", "floor": "max", "outside": "max", "right": "min"}
# real empty floor called void (percentage points over run 8 step 28000)
VOID_MARGIN = 0.5


def generated(ckpt):
    sys.path.insert(0, HERE)
    import metrics_v6 as M
    import mix_v6
    import train_seg as TS
    from test_samples import predictor
    m = mix_v6.read_manifest(os.path.join(HERE, "mix_v8r.json"))
    topo = [it for it in mix_v6.list_mix(m, "val") if it[3] is not None]
    random.Random(1).shuffle(topo)
    by = {}
    for it in topo:
        by.setdefault(it[4], []).append(it)
    topo = [it for row in zip(*by.values()) for it in row][:60]
    run, _ = predictor(ckpt)
    agg = M.Aggregate()
    for it in topo:
        img, mask, lines = mix_v6.load(it)
        agg.add(M.plan_metrics(run(img), TS._LUT[mask], lines, json.load(open(it[2])).get("px_per_m")))
    r = agg.result()
    return {k: r[k] for k in GEN_LIMIT}


def classes(ckpt, per_source=30):
    """IoU of every class on generated test pictures (v4 / v6 / v7 / v8 / v8c, 30 each; real plans left out because
    they only mark walls). Pictures are full size, read like the importer (tiles)."""
    sys.path.insert(0, HERE)
    import cv2
    import mix_v6
    import numpy as np
    import train_seg as TS
    from test_samples import predictor
    m = mix_v6.read_manifest(os.path.join(HERE, "mix_v8r.json"))
    by = {}
    for it in mix_v6.list_mix(m, "val"):
        if m["sources"][it[4]]["root"] != "dataset_mlstruct":
            by.setdefault(it[4], []).append(it)
    items = [it for lst in by.values() for it in random.Random(2).sample(lst, min(per_source, len(lst)))]
    run, _ = predictor(ckpt)
    names = list(m["classes"])
    cm = np.zeros((len(names),) * 2, np.int64)
    for it in items:
        img = cv2.imread(it[0])
        cm += TS.confusion(run(img), TS._LUT[cv2.imread(it[1], 0)], len(names))
    iou = {}
    for i, c in enumerate(names):
        u = cm[i, :].sum() + cm[:, i].sum() - cm[i, i]
        if cm[i, :].sum() > 0:
            iou[c] = round(float(cm[i, i] / u), 4)
    return iou


def real(ckpt, name):
    py = sys.executable
    subprocess.run([py, os.path.join(HERE, "real_test_mlstruct.py"), "score", "--ckpt", ckpt, "--name", name, "--quick"],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    res = os.path.join(HERE, "runs", "real_test_mlstruct")
    return {mode: json.load(open(os.path.join(res, f"{name}_{mode}.json")))["mean"] for mode in ("detail", "near")}


def main():
    ckpt = sys.argv[1]
    name = os.path.basename(os.path.dirname(os.path.dirname(ckpt))) + "_" + os.path.splitext(os.path.basename(ckpt))[0] + "_q"
    # the real numbers of the start, measured with the corrected labels (make_mlstruct_pv.py: possible walls outside
    # the marked plan are not "outside"); the class IoUs (generated pictures) are unchanged
    base_name = "run8_28000_pv"
    res = os.path.join(HERE, "runs", "real_test_mlstruct")
    if not os.path.exists(os.path.join(res, base_name + "_near.json")):
        real(os.path.join(HERE, "runs", "run8", "snaps", "step_28000.pt"), base_name)
    base = {mode: json.load(open(os.path.join(res, f"{base_name}_{mode}.json")))["mean"] for mode in ("detail", "near")}
    base_cls_f = os.path.join(res, "run8_28000_q_classes.json")
    if not os.path.exists(base_cls_f):
        json.dump(classes(os.path.join(HERE, "runs", "run8", "snaps", "step_28000.pt")), open(base_cls_f, "w"), indent=1)
    base_cls = json.load(open(base_cls_f))
    got, gen, cls, ok = real(ckpt, name), generated(ckpt), classes(ckpt), True
    for mode in ("detail", "near"):
        for k, how in REAL_KEYS.items():
            good = got[mode][k] >= base[mode][k] if how == "min" else got[mode][k] <= base[mode][k]
            ok &= good
            print(f"real {mode:6s} {k:8s} {got[mode][k]:6.1f} (start {base[mode][k]:6.1f}) {'ok' if good else 'WORSE'}")
    # real empty floor called void: at most 0.5 points above run 8 step 28000 (measured once with the void share)
    base_v = base
    for mode in ("detail", "near"):
        good = got[mode]["void"] <= base_v[mode]["void"] + VOID_MARGIN
        ok &= good
        print(f"real {mode:6s} void     {got[mode]['void']:6.1f} (start {base_v[mode]['void']:6.1f}, at most +{VOID_MARGIN}) {'ok' if good else 'WORSE'}")
    for k, (how, lim) in GEN_LIMIT.items():
        good = gen[k] <= lim if how == "max" else gen[k] >= lim
        ok &= good
        print(f"generated {k:16s} {gen[k]:.4f} (run 8 range limit {lim}) {'ok' if good else 'WORSE'}")
    for c, v in base_cls.items():                   # every class: no drop of more than 0.02 IoU against the start
        good = cls.get(c, 0.0) >= v - 0.02
        ok &= good
        print(f"class {c:12s} IoU {cls.get(c, 0.0):.3f} (start {v:.3f}) {'ok' if good else 'WORSE'}")
    print("PASS" if ok else "FAIL")
    json.dump({"ckpt": ckpt, "real": got, "generated": gen, "classes": cls, "pass": ok},
              open(os.path.join(res, name + "_gate.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
