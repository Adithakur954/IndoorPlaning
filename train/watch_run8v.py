"""Watcher of run8v: every 4,000 steps copies runs/run8v/last.pt to snaps/step_N.pt, runs the pass / fail check
(gate_run8r.py: real plans vs run 8 step 28000, generated range, every class incl. void) and writes step_N.gate.txt.
At the first copy that passes it stops the training (only the train_seg.py process of run8v) and writes PASS.txt.
Ends when the training has ended and every copy is checked."""
import os
import shutil
import subprocess
import sys
import time

import torch

HERE = os.path.dirname(os.path.abspath(__file__))
RUN = os.path.join(HERE, "runs", "run8v")
SNAPS = os.path.join(RUN, "snaps")
EVERY = 4000
PY = sys.executable


def training_pids():
    out = subprocess.run(["powershell", "-NoProfile", "-Command",
                          "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -like "
                          "'*train_seg.py*runs/run8v*' } | ForEach-Object { $_.ProcessId }"], capture_output=True, text=True)
    return [int(x) for x in out.stdout.split() if x.strip().isdigit()]


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def main():
    os.makedirs(SNAPS, exist_ok=True)
    done = {int(f[5:-8]) for f in os.listdir(SNAPS) if f.endswith(".gate.txt")}
    log("watching", RUN, "gated already:", sorted(done))
    while True:
        last = os.path.join(RUN, "last.pt")
        step = None
        if os.path.exists(last):
            try:
                step = torch.load(last, map_location="cpu", weights_only=False)["state"]["step"]
            except Exception:
                step = None   # being written: next round
        if step and step % EVERY == 0 and step not in done:
            snap = os.path.join(SNAPS, f"step_{step}.pt")
            shutil.copyfile(last, snap)
            log("copied", snap, "- gating")
            r = subprocess.run([PY, os.path.join(HERE, "gate_run8r.py"), snap], capture_output=True, text=True, encoding="utf-8")
            text = r.stdout + ("\n" + r.stderr[-3000:] if r.returncode else "")
            open(snap[:-3] + ".gate.txt", "w", encoding="utf-8").write(text)
            done.add(step)
            verdict = text.strip().splitlines()[-1] if text.strip() else "no output"
            log(f"step {step}: {verdict}")
            if verdict == "PASS":
                open(os.path.join(RUN, "PASS.txt"), "w").write(f"step {step} passed the gate: {snap}\n")
                for pid in training_pids():
                    subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True)
                log("PASS: training stopped at", snap)
                return
        if not training_pids() and (step is None or step % EVERY != 0 or step in done):
            log("training has ended; last step", step)
            return
        time.sleep(60)


if __name__ == "__main__":
    main()
