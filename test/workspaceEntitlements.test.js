import test from "node:test";
import assert from "node:assert/strict";
import { selectedWorkspace, workspacesFromLicense } from "../src/workspace.js";
import { licensedFeatures } from "../src/services/cellular.js";
import { projectWorkspace, requiredProjectFeatures } from "../server/services/projectEntitlements.js";

test("license entitlements control visible workspaces and automatic selection", () => {
  const wifi = workspacesFromLicense(["wifi"]);
  const cellular = workspacesFromLicense(["cellular"]);
  const combined = workspacesFromLicense(["wifi", "cellular"]);
  assert.deepEqual(wifi, ["wifi"]);
  assert.deepEqual(cellular, ["cellular"]);
  assert.deepEqual(combined, ["wifi", "cellular"]);
  assert.equal(selectedWorkspace(wifi, null), "wifi");
  assert.equal(selectedWorkspace(cellular, "wifi"), "cellular");
  assert.equal(selectedWorkspace(combined, "cellular"), "cellular");
  assert.equal(selectedWorkspace(combined, "invalid"), null);
  assert.deepEqual(workspacesFromLicense([]), []);
});

test("project imports require every workspace represented in their engineering data", () => {
  assert.deepEqual(requiredProjectFeatures({ projectType: "wifi", sources: [{ kind: "wifi" }] }), ["wifi"]);
  assert.deepEqual(requiredProjectFeatures({ projectType: "cellular", sources: [{ kind: "cellular" }] }), ["cellular"]);
  assert.deepEqual(requiredProjectFeatures({ projectType: "wifi", sources: [{ kind: "wifi" }, { kind: "das" }] }).sort(), ["cellular", "wifi"]);
  assert.equal(projectWorkspace({ cellularCount: 2, wifiCount: 0 }), "cellular");
  assert.equal(projectWorkspace({ cellularCount: 1, wifiCount: 3 }), "wifi");
});

test("expired and inactive license responses do not expose workspace features", async (t) => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  globalThis.window = { dispatchEvent() {} };
  t.after(() => { globalThis.fetch = originalFetch; globalThis.window = originalWindow; });
  for (const status of ["expired", "activation_required", "invalid_license"]) {
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ status, features: ["wifi", "cellular"] }) });
    assert.deepEqual(await licensedFeatures(), []);
  }
});
