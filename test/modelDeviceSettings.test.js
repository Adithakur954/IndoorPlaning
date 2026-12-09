import "./helpers/jsx.js";
import { test } from "node:test";
import assert from "node:assert/strict";

// Settings → Floor-plan model device, rendered with the saved choices a real detection writes.
test("model device settings show the saved GPU, the CPU choice and detect again", async () => {
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { ModelDeviceSettings } = await import("../src/components/panels/SettingsPanel.jsx");
  const html = (initial) => renderToString(React.createElement(ModelDeviceSettings, { initial })).replace(/<!-- -->/g, "");
  const gpu = html({ device: "gpu", provider: "DmlExecutionProvider", name: "NVIDIA GeForce RTX 5070 Ti", runSeconds512: 0.0123, available: ["DmlExecutionProvider", "CPUExecutionProvider"] });
  assert.match(gpu, /Floor-plan model device/);
  assert.match(gpu, /data-model-device-settings="gpu"/);
  assert.match(gpu, /NVIDIA GeForce RTX 5070 Ti · test run 12 ms/);
  assert.match(gpu, /checked="" value="gpu"/);
  assert.match(gpu, /Detect again/);
  assert.match(gpu, /Chosen automatically/);
  const cpu = html({ device: "cpu", provider: "CPUExecutionProvider", chosenBy: "user", available: ["CPUExecutionProvider"] });
  assert.match(cpu, /checked="" value="cpu"/);
  assert.match(cpu, /You chose it here/);
  assert.match(cpu, /No GPU that can run the model was found/);
  assert.match(cpu, /disabled="" name="model-device" value="gpu"/);
});
