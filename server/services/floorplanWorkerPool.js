import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

// Each process owns one ONNX/OCR session and handles one request at a time.
// Killing a cancelled or timed-out process also discards its cached state.
export class FloorplanWorkerPool {
  constructor({ python, cwd, env, limit = 2, idleMs = 120_000 }) {
    Object.assign(this, { python, cwd, env, limit, idleMs });
    this.workers = new Set();
    this.exit = () => this.close();
    process.once("exit", this.exit);
  }
  create() {
    const child = spawn(this.python, ["-m", "floorplan", "serve"], {
      cwd: this.cwd,
      env: this.env,
      windowsHide: true,
    });
    const worker = {
      child,
      busy: false,
      pending: null,
      stderr: "",
      idle: null,
    };
    this.workers.add(worker);
    const discard = () => {
      clearTimeout(worker.idle);
      this.workers.delete(worker);
    };
    const settle = (result) => {
      const pending = worker.pending;
      if (!pending) return;
      worker.pending = null;
      worker.busy = false;
      clearTimeout(pending.timeout);
      pending.resolve(result);
      if (worker.retired) {
        discard();
        child.kill();
        return;
      }
      if (this.workers.has(worker)) {
        worker.idle = setTimeout(() => {
          discard();
          child.kill();
        }, this.idleMs);
        worker.idle.unref();
        child.unref();
        child.stdout.unref?.();
        child.stderr.unref?.();
        child.stdin.unref?.();
      }
    };
    createInterface({ input: child.stdout }).on("line", (line) => {
      let info;
      try {
        info = JSON.parse(line);
      } catch {
        return;
      }
      if (info.status === "done" || info.status === "failed")
        settle({
          code: info.status === "done" ? 0 : 1,
          stdout: line,
          stderr: worker.stderr,
        });
    });
    child.stderr.on("data", (data) => {
      worker.stderr = (worker.stderr + data).slice(-16000);
    });
    child.stdin.on("error", (error) => {
      discard();
      settle({ code: -1, stdout: "", stderr: error.message });
      child.kill();
    });
    child.on("error", (error) => {
      discard();
      settle({ code: -1, stdout: "", stderr: error.message });
    });
    child.on("close", (code) => {
      discard();
      settle({
        code: code ?? -1,
        stdout: "",
        stderr: worker.stderr || "Floor-plan worker stopped.",
      });
    });
    return worker;
  }
  run(job, { timeoutMs, onChild } = {}) {
    // Cancellation frees the API queue immediately; don't let a process still
    // emitting its close event occupy the replacement worker's slot.
    for (const w of this.workers)
      if (w.child.killed) {
        clearTimeout(w.idle);
        this.workers.delete(w);
      }
    let worker = [...this.workers].find((w) => !w.busy);
    if (!worker) {
      if (this.workers.size >= this.limit)
        return Promise.reject(Error("No free floor-plan worker slot."));
      worker = this.create();
    }
    clearTimeout(worker.idle);
    worker.busy = true;
    worker.stderr = "";
    const child = worker.child;
    child.ref();
    child.stdout.ref?.();
    child.stderr.ref?.();
    child.stdin.ref?.();
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        worker.stderr = "Floor-plan reconstruction exceeded its time limit.";
        child.kill();
      }, timeoutMs);
      worker.pending = { resolve, timeout };
      onChild?.(child);
      child.stdin.write(JSON.stringify({ job }) + "\n");
    });
  }
  close() {
    process.removeListener("exit", this.exit);
    for (const w of this.workers) {
      clearTimeout(w.idle);
      w.child.kill();
    }
    this.workers.clear();
  }
  retire() {
    process.removeListener("exit", this.exit);
    for (const w of this.workers) {
      w.retired = true;
      if (!w.busy) {
        clearTimeout(w.idle);
        this.workers.delete(w);
        w.child.kill();
      }
    }
  }
}
