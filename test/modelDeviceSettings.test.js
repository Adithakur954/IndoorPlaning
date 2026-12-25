import "./helpers/jsx.js";
import { test } from "node:test";
import assert from "node:assert/strict";

// Settings → Run system (the floor-plan model device): one drop-down, Auto / GPU / CPU / Detect,
// rendered with the saved choices a real detection writes.
test("model device settings show the saved GPU, the CPU choice and detect again", async () => {
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { ModelDeviceSettings } = await import("../src/components/panels/SettingsPanel.jsx");
  const html = (initial) => renderToString(React.createElement(ModelDeviceSettings, { initial })).replace(/<!-- -->/g, "");
  // chosen automatically: the drop-down shows Auto
  const auto = html({ device: "gpu", provider: "DmlExecutionProvider", name: "NVIDIA GeForce RTX 5070 Ti", available: ["DmlExecutionProvider", "CPUExecutionProvider"] });
  assert.match(auto, /Run system/);
  assert.match(auto, /data-model-device-settings="auto"/);
  assert.match(auto, /<option value="auto" selected="">Auto<\/option>/);
  assert.match(auto, /<option value="detect">Detect<\/option>/);
  // the user picked the GPU: its name is shown
  const gpu = html({ device: "gpu", provider: "DmlExecutionProvider", name: "NVIDIA GeForce RTX 5070 Ti", chosenBy: "user", available: ["DmlExecutionProvider", "CPUExecutionProvider"] });
  assert.match(gpu, /data-model-device-settings="gpu"/);
  assert.match(gpu, /NVIDIA GeForce RTX 5070 Ti runs the floor-plan model/);
  // the CPU chosen, and no GPU that can run the model: GPU cannot be picked
  const cpu = html({ device: "cpu", provider: "CPUExecutionProvider", chosenBy: "user", available: ["CPUExecutionProvider"] });
  assert.match(cpu, /<option value="cpu" selected="">CPU<\/option>/);
  assert.match(cpu, /The floor-plan model runs on the CPU/);
  assert.match(cpu, /<option value="gpu" disabled="">GPU<\/option>/);
});
