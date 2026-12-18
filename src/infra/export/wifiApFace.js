// The Wi-Fi AP symbol of the 3D model: a white disc with a coloured ring and the
// Wi-Fi fan. Drawn on the AP in the model and as the viewer's screen symbol.
export const WIFI_AP_COLORS = { current: "#7c3aed", added: "#ea580c" };

export function drawWifiApFace(ctx, color, c, radius) {
  const n = radius * 2;
  ctx.fillStyle = "#ffffff";
  ctx.beginPath(); ctx.arc(c, c, radius, 0, Math.PI * 2); ctx.fill();
  ctx.lineWidth = n * 0.09; ctx.strokeStyle = color;
  ctx.beginPath(); ctx.arc(c, c, radius * 0.9, 0, Math.PI * 2); ctx.stroke();
  ctx.lineCap = "round"; ctx.lineWidth = n * 0.065;
  const base = c + n * 0.17;
  for (const r of [0.13, 0.25, 0.37]) {
    ctx.beginPath(); ctx.arc(c, base, n * r, Math.PI * 1.25, Math.PI * 1.75); ctx.stroke();
  }
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.arc(c, base, n * 0.05, 0, Math.PI * 2); ctx.fill();
}
