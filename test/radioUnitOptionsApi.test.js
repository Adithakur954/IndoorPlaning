import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

test("radio unit option HTTP API adds, renames and deletes saved values", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "planner-ru-options-"));
  process.env.INDOOR_DATA_DIR = dir;
  process.env.INDOOR_LICENSE_MODE = "development";
  const { app } = await import("../server/app.js");
  const { projectStore } = await import("../server/repositories/projectRepository.js");
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/radio-unit-options`;
  const send = (url, method, body) =>
    fetch(base + url, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) });
  try {
    const added = await (await send("/manufacturer", "POST", { value: " Acme " })).json();
    assert.deepEqual(added.manufacturer, ["Acme"]);
    assert.equal((await send("/bandwidth", "POST", { value: "abc" })).status, 400);
    assert.equal((await send("/vendor", "POST", { value: "x" })).status, 400);
    const renamed = await (await send("/manufacturer", "PUT", { from: "Acme", to: "Acme Radio" })).json();
    assert.deepEqual(renamed.manufacturer, ["Acme Radio"]);
    assert.equal((await send("/manufacturer", "PUT", { from: "Nope", to: "X" })).status, 400);
    const after = await (await send("/manufacturer", "DELETE", { value: "Acme Radio" })).json();
    assert.deepEqual(after.manufacturer, []);
    assert.equal((await send("/manufacturer", "DELETE", { value: "Acme Radio" })).status, 404);
    assert.deepEqual((await (await fetch(base)).json()).manufacturer, []);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    projectStore().close();
    rmSync(dir, { recursive: true, force: true });
  }
});
