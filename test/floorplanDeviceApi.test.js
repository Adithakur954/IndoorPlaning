import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// The model's device: read the saved choice, choose CPU, detect again; the file is what every run uses.
const tmp = mkdtempSync(path.join(os.tmpdir(), "fp-device-"));
process.env.FLOORPLAN_DEVICE_FILE = path.join(tmp, "floorplan-device.json");
process.env.INDOOR_LICENSE_MODE = "development";
const { app } = await import("../server/app.js");
const { rootDir } = await import("../server/config/paths.js");

test("floor-plan device API: choose CPU, detect again, refuse other choices", { skip: !existsSync(path.join(rootDir, "worker", ".venv")) }, async () => {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/floorplan/device`;
  const post = (device) => fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ device }) });
  try {
    assert.equal((await post("fast")).status, 400);
    const cpu = await (await post("cpu")).json();
    assert.equal(cpu.device, "cpu");
    assert.equal(cpu.chosenBy, "user");
    assert.equal(JSON.parse(readFileSync(process.env.FLOORPLAN_DEVICE_FILE, "utf8")).device, "cpu");
    assert.equal((await (await fetch(base)).json()).device, "cpu");
    const detected = await (await post("detect")).json();
    assert.ok(["gpu", "cpu"].includes(detected.device));
    assert.equal(detected.file, process.env.FLOORPLAN_DEVICE_FILE);
  } finally {
    server.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
