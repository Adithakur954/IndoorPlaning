// Local-only benchmark: node scripts/bench-floorplan.mjs <spec.json> [output-dir]
// Never changes the input job, project database or drawing.
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { FloorplanWorkerPool } from "../server/services/floorplanWorkerPool.js";
import { pythonPath, deviceFile } from "../server/services/floorplanService.js";
const source = JSON.parse(await readFile(process.argv[2], "utf8"));
const out = path.resolve(process.argv[3] || "outputs/floorplan-benchmark");
await mkdir(out, { recursive: true });
const cwd = path.resolve("worker"),
  env = {
    ...process.env,
    PYTHONIOENCODING: "utf-8",
    FLOORPLAN_DEVICE_FILE: deviceFile,
  };
const reference = new FloorplanWorkerPool({
  python: pythonPath(),
  cwd,
  env: { ...env, FLOORPLAN_NATIVE: "0" },
  limit: 1,
});
const native = new FloorplanWorkerPool({
  python: pythonPath(),
  cwd,
  env,
  limit: 1,
});
const rows = [],
  results = [];
try {
  for (const [name, pool] of [
    ["reference", reference],
    ["native-cold", native],
    ["native-warm", native],
  ]) {
    const job = {
      ...source,
      out_dir: path.join(out, name),
      options: { ...source.options, engine: "model" },
    };
    const spec = path.join(out, name + ".json");
    await writeFile(spec, JSON.stringify(job));
    const start = performance.now();
    const response = await pool.run(spec, { timeoutMs: 600000 });
    assert.equal(response.code, 0, response.stdout || response.stderr);
    const result = JSON.parse(
      await readFile(path.join(job.out_dir, "result.json"), "utf8"),
    );
    results.push(result);
    const row = {
      name,
      wallSeconds: Number(((performance.now() - start) / 1000).toFixed(3)),
      metrics: result.metrics,
      modelSeconds: result.model?.seconds,
      segmentationCached: result.model?.cached || false,
      geometryBackend: result.geometryBackend,
      walls: result.walls.length,
      rooms: result.rooms.length,
      openings: result.openings.length,
    };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
  for (const result of results.slice(1))
    for (const key of [
      "walls",
      "rooms",
      "openings",
      "columns",
      "furniture",
      "scale",
      "topology",
    ])
      assert.deepEqual(
        result[key],
        results[0][key],
        `${key} differs from reference geometry`,
      );
  await writeFile(
    path.join(out, "summary.json"),
    JSON.stringify({ rows, identicalGeometry: true }, null, 2),
  );
  console.log("PASS: reference, Rust and warm-cache geometry are identical.");
} finally {
  reference.close();
  native.close();
}
