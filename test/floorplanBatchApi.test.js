import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { app } from "../server/app.js";
import { rootDir } from "../server/config/paths.js";
import { MAX_RUNNING, checkPage } from "../server/services/floorplanService.js";

process.env.INDOOR_LICENSE_MODE = "development";
const python = path.join(rootDir, "worker", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");

test("page numbers are checked, never replaced by another page", () => {
  assert.equal(checkPage(0, 4), 0);
  assert.equal(checkPage("3", 4), 3);
  for (const bad of [4, -1, 1.5, "x", null]) assert.throws(() => checkPage(bad, 4), /does not exist/);
});

test(
  "floor-plan API: multi-page PDF pages as drawings, thumbnails, bounded parallel jobs, cancel",
  { skip: !existsSync(python) },
  async () => {
    // a drawing set: cover, ground floor, first floor, legend (made by the worker's test helper)
    const folder = mkdtempSync(path.join(os.tmpdir(), "stracer-set-"));
    const made = spawnSync(python, ["-c", `from pathlib import Path; from tests.test_multipage import make_drawing_set; print(make_drawing_set(Path(r"${folder}")))`], {
      cwd: path.join(rootDir, "worker"), encoding: "utf8",
    });
    assert.equal(made.status, 0, made.stderr);
    const pdf = made.stdout.trim();
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}/api/floorplan`;
    const post = (url, body) => fetch(base + url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
    const ids = [];
    try {
      const up = await (await post("/uploads", { name: "Tower set.pdf", dataBase64: (await readFile(pdf)).toString("base64") })).json();
      ids.push(up.id);
      assert.equal(up.pages, 4);
      assert.equal(up.page, 0);
      assert.equal(up.thumbnails.length, 4);
      const thumb = await fetch(`${base}/jobs/${up.id}/files/thumb-3.png`);
      assert.equal(thumb.status, 200);
      assert.equal(thumb.headers.get("content-type"), "image/png");
      assert.equal((await fetch(`${base}/jobs/${up.id}/files/thumb-9.png`)).status, 404);
      assert.equal((await fetch(`${base}/jobs/${up.id}/files/thumb-..%2Fupload.json`)).status, 404);

      // pages 2 and 3 (0-based 1 and 2) become drawings of their own; page 5 does not exist
      const missing = await post(`/uploads/${up.id}/pages`, { page: 4 });
      assert.equal(missing.status, 422);
      assert.match((await missing.json()).error, /Page 5 does not exist: the document has 4 pages/);
      const p1 = await (await post(`/uploads/${up.id}/pages`, { page: 1 })).json();
      const p2 = await (await post(`/uploads/${up.id}/pages`, { page: 2, rotate: 0 })).json();
      const turned = await (await post(`/uploads/${up.id}/pages`, { page: 1, rotate: 90 })).json();
      ids.push(p1.id, p2.id, turned.id);
      assert.deepEqual([p1.page, p2.page, p1.sourceId], [1, 2, up.id]);
      assert.notEqual(p1.originalWidth, p2.originalWidth); // really two different pages
      assert.deepEqual([turned.originalWidth, turned.originalHeight], [p1.originalHeight, p1.originalWidth]);
      assert.equal((await post(`/uploads/${up.id}/pages`, { page: 1, rotate: 45 })).status, 400);

      // a run for another page than the drawing's is refused
      const wrong = await post(`/jobs/${p1.id}/run`, { scale: { imageWidthM: 46 }, options: { page: 2 } });
      assert.equal(wrong.status, 422);

      // three runs with two worker slots: two run, one waits; cancelling one leaves the others alone
      const opts = { scale: { imageWidthM: 46 }, options: { ocr: false, engine: "classical", pdf_dpi: 72 } };
      for (const id of [p1.id, p2.id, turned.id]) assert.equal((await post(`/jobs/${id}/run`, opts)).status, 200);
      assert.equal((await post(`/jobs/${p1.id}/run`, opts)).status, 409);
      const statuses = await Promise.all([p1.id, p2.id, turned.id].map(async (id) => (await (await fetch(`${base}/jobs/${id}`)).json()).status));
      assert.ok(statuses.filter((s) => s === "running").length <= MAX_RUNNING, statuses.join());
      const cancelled = await (await post(`/jobs/${turned.id}/cancel`)).json();
      assert.equal(cancelled.status, "cancelled");
      const results = {};
      for (let i = 0; i < 240; i += 1) {
        for (const id of [p1.id, p2.id]) results[id] = await (await fetch(`${base}/jobs/${id}`)).json();
        if (Object.values(results).every((r) => r.status === "done" || r.status === "failed")) break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      assert.equal(results[p1.id].status, "done", results[p1.id].error);
      assert.equal(results[p2.id].status, "done", results[p2.id].error);
      assert.equal(results[p1.id].result.engine, "model");
      assert.ok(results[p1.id].result.walls.length > 0);
      assert.ok(results[p1.id].result.rooms.length > 0);
      assert.equal((await (await fetch(`${base}/jobs/${turned.id}`)).json()).status, "cancelled");

      // removing the source upload leaves its pages readable (their input is their own link or copy)
      await fetch(`${base}/jobs/${up.id}`, { method: "DELETE" });
      assert.equal((await fetch(`${base}/jobs/${p1.id}/files/overlay.png`)).status, 200);
    } finally {
      for (const id of ids) await fetch(`${base}/jobs/${id}`, { method: "DELETE" }).catch(() => {});
      server.close();
      rmSync(folder, { recursive: true, force: true });
    }
  },
);
