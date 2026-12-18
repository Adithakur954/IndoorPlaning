import { drawSymbolCanvas } from "../infra/cellular/editorSymbols.js";
import { WIFI_AP_COLORS, drawWifiApFace } from "../infra/export/wifiApFace.js";

export function equipmentSymbolDescriptor(data) {
  // models exported before `added` was stored say it in the type text
  if (data.wifi) return { wifi: true, color: data.added || /added by the optimiser/.test(data.type || "") ? WIFI_AP_COLORS.added : WIFI_AP_COLORS.current };
  if (data.editorSymbol) return data.editorSymbol;
  const antenna = ["antenna", "panel-antenna"].includes(data.deviceType);
  return {
    item: {
      kind: antenna ? "cellular" : "das",
      dasType: data.deviceType,
      mount: data.deviceType === "panel-antenna" ? "wall" : "ceiling",
    },
    part: {
      ways: data.outputCount,
      inputs: data.inputCount,
      outputs: data.outputCount,
      couplingDb: data.couplingDb,
    },
  };
}
export function equipmentIconCanvas(
  data,
  { selected = false, matched = false } = {},
) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 160;
  const ctx = canvas.getContext("2d");
  if (selected || matched) {
    ctx.beginPath();
    ctx.arc(80, 80, 72, 0, Math.PI * 2);
    ctx.fillStyle = selected ? "#fb923c" : "#fde047";
    ctx.fill();
    ctx.strokeStyle = "#713f12";
    ctx.lineWidth = 4;
    ctx.stroke();
  }
  const { item, part, wifi, color } = equipmentSymbolDescriptor(data);
  if (wifi) {
    drawWifiApFace(ctx, color, 80, 60);
    return canvas;
  }
  // Same renderer, port fan and ratings as the floor-plan editor.
  drawSymbolCanvas(ctx, item, part, 80, 80, 43, 8);
  return canvas;
}
