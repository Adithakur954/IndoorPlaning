import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { FloorplanWorkerPool } from "../server/services/floorplanWorkerPool.js";
const python = path.resolve("worker/.venv/Scripts/python.exe");

test(
  "persistent workers reuse processes, bound concurrency, recover after cancellation, and retire cleanly",
  { skip: !existsSync(python) },
  async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "floorplan-pool-"));
    await mkdir(path.join(cwd, "floorplan"));
    await writeFile(path.join(cwd, "floorplan/__init__.py"), "");
    await writeFile(
      path.join(cwd, "floorplan/__main__.py"),
      `import sys,json,time,os
for line in sys.stdin:
    value=json.loads(line)['job']
    if value=='slow':time.sleep(10)
    print(json.dumps({'status':'failed' if value=='fail' else 'done','workerPid':os.getpid()}),flush=True)
`,
    );
    const pool = new FloorplanWorkerPool({
      python,
      cwd,
      env: process.env,
      limit: 1,
      idleMs: 60000,
    });
    try {
      const first = JSON.parse(
        (await pool.run("one", { timeoutMs: 5000 })).stdout,
      );
      const second = JSON.parse(
        (await pool.run("two", { timeoutMs: 5000 })).stdout,
      );
      assert.equal(first.workerPid, second.workerPid);
      assert.equal((await pool.run("fail", { timeoutMs: 5000 })).code, 1);
      let child;
      const slow = pool.run("slow", {
        timeoutMs: 5000,
        onChild: (c) => (child = c),
      });
      await assert.rejects(pool.run("extra", { timeoutMs: 5000 }), /No free/);
      child.kill();
      const replacement = pool.run("restart", { timeoutMs: 5000 });
      assert.notEqual((await slow).code, 0);
      const next = JSON.parse((await replacement).stdout);
      assert.notEqual(next.workerPid, first.workerPid);
      const timeout = await pool.run("slow", { timeoutMs: 50 });
      assert.notEqual(timeout.code, 0);
      assert.match(timeout.stderr, /time limit/);
      await pool.run("final", { timeoutMs: 5000 });
      pool.retire();
      assert.equal(pool.workers.size, 0);
    } finally {
      pool.close();
    }
  },
);
