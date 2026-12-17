import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

test("project HTTP API preserves its contract using SQLite storage", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "planner-api-db-"));
  process.env.INDOOR_DATA_DIR = dir;
  process.env.INDOOR_LICENSE_MODE = "development";
  const { app } = await import("../server/app.js");
  const { projectStore } =
    await import("../server/repositories/projectRepository.js");
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/projects`;
  const send = (url, method, body) =>
    fetch(base + url, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    assert.equal((await send("", "POST", { name: "Invalid" })).status, 400);
    const plan = {
      floors: [{ id: "f" }],
      rooms: [],
      preferences: { view: "3d" },
    };
    const response = await send("", "POST", { name: " Office ", plan });
    assert.equal(response.status, 201);
    const item = await response.json();
    assert.equal(item.name, "Office");
    assert.deepEqual(item.plan, plan);
    assert.deepEqual(await (await fetch(base + "/" + item.id)).json(), item);
    const portable = await fetch(base + "/" + item.id + "/portable");
    assert.equal(portable.status, 200);
    assert.match(portable.headers.get("content-type"), /^application\/octet-stream/i);
    assert.equal(portable.headers.get("x-content-type-options"), "nosniff");
    assert.match(portable.headers.get("content-disposition"), /filename="Office\.ida"/);
    assert.match(portable.headers.get("content-disposition"), /filename\*=UTF-8''Office\.ida/);
    assert.doesNotMatch(portable.headers.get("content-disposition"), /\.ida\.zip/i);
    const list = await (await fetch(base)).json();
    assert.equal(list[0].floorCount, 1);
    assert.equal(list[0].roomCount, 0);
    assert.equal("plan" in list[0], false);
    const saved = await (
      await send("/" + item.id, "PUT", {
        name: "Renamed",
        plan: { ...plan, rooms: [{ id: "r" }] },
      })
    ).json();
    assert.equal(saved.name, "Renamed");
    assert.equal(saved.createdAt, item.createdAt);
    assert.equal(
      (await send("/missing", "PUT", { name: "Missing", plan })).status,
      404,
    );
    assert.equal((await send("/" + item.id, "DELETE")).status, 204);
    assert.equal((await fetch(base + "/" + item.id)).status, 404);
    assert.deepEqual(await (await fetch(base)).json(), []);

    // The cellular feature guard must run before the generic simulation proxy,
    // including requests made directly without opening the dashboard.
    const upstream = await import("node:http");
    const simulation = upstream.createServer((_req, res) => res.end("upstream"));
    simulation.listen(0, "127.0.0.1");
    await new Promise((resolve) => simulation.once("listening", resolve));
    const previousMode = process.env.INDOOR_LICENSE_MODE;
    const previousPort = process.env.SIM_PORT;
    const previousKey = process.env.LICENSE_PUBLIC_KEY_FILE;
    try {
      process.env.SIM_PORT = String(simulation.address().port);
      const active = await fetch(`http://127.0.0.1:${server.address().port}/api/cellular/predictions`);
      assert.equal(active.status, 200);
      assert.equal(await active.text(), "upstream");
      process.env.INDOOR_LICENSE_MODE = "production";
      delete process.env.LICENSE_PUBLIC_KEY_FILE;
      const guarded = await fetch(`http://127.0.0.1:${server.address().port}/api/cellular/predictions`);
      assert.equal(guarded.status, 402);
      assert.equal((await guarded.json()).code, "LICENSE_REQUIRED");
    } finally {
      if (previousMode === undefined) delete process.env.INDOOR_LICENSE_MODE; else process.env.INDOOR_LICENSE_MODE = previousMode;
      if (previousPort === undefined) delete process.env.SIM_PORT; else process.env.SIM_PORT = previousPort;
      if (previousKey === undefined) delete process.env.LICENSE_PUBLIC_KEY_FILE; else process.env.LICENSE_PUBLIC_KEY_FILE = previousKey;
      await new Promise((resolve) => simulation.close(resolve));
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    projectStore().close();
    rmSync(dir, { recursive: true, force: true });
  }
});
