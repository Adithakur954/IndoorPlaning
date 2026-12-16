// Interactive_3D_Viewer.html: one self-contained page (viewer script with
// Three.js inlined, the model embedded as base64 or opened from a file). No
// external URL, font, CDN or fetch is used, so it opens from file:// offline.

const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function base64Of(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * The viewer page. glb: Uint8Array to embed, or null for the companion-file
 * option (the page asks for Building_Model.glb).
 */
export function viewerHtml({ title = "Building model", viewerScript, glb = null, footer = "", splitView = false }) {
  if (!viewerScript) throw Error("The viewer script is missing.");
  const script = viewerScript.replace(/<\/script/gi, "<\\/script");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src data: blob:; worker-src blob:">
<title>${escapeHtml(title)}</title>
<style>
  html, body { margin: 0; height: 100%; font: 14px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #1f2d2a; background: #eef3f1; }
  #app { display: flex; height: 100%; }
  #viewer { flex: 1; min-width: 0; position: relative; }
  #viewer canvas { display: block; width: 100%; height: 100%; }
  #panel { width: 290px; overflow: auto; padding: 12px 14px; background: #fff; border-left: 1px solid #d5dfdb; box-sizing: border-box; }
  #panel h2 { font-size: 16px; margin: 0 0 10px; }
  #panel label { display: block; margin: 6px 0; }
  #panel select { width: 100%; }
  #panel fieldset { position: relative; border: 1px solid #d5dfdb; margin: 8px 0; }
  #panel fieldset > legend { width:100%;box-sizing:border-box;display:flex;align-items:center;gap:6px; }
  .section-heading { min-width:0;flex:1; }
  #panel fieldset > legend .section-actions { position:static;flex:none; }
  .workspace-title { display:block;color:#50645e;margin-bottom:8px; }
  #restore-panels { width:100%;padding:6px;margin-bottom:8px; }
  .section-actions { display:flex;gap:3px;position:absolute;right:3px;top:0;background:#fff; }
  .section-actions button { width:22px;height:22px;line-height:18px;padding:0;border:1px solid #d5dfdb;border-radius:3px;cursor:pointer;background:#fff; }
  .shaft-focus { display:block;margin:7px 0 2px;width:100%;text-align:left;cursor:pointer; }
  .shaft-focus + small { display:block;color:#50645e;font-size:11px; }
  #panel .heatmap-choices { display: grid; gap: 6px; padding: 6px 10px 10px; }
  #panel .heatmap-choice { display: grid; grid-template-columns: 52px minmax(0, 1fr); align-items: center; gap: 8px; margin: 0; }
  #panel .heatmap-choice span { color: #50645e; font-size: 12px; font-weight: 600; }
  #panel .heatmap-choice select { min-height: 26px; }
  .buttons { display: flex; gap: 6px; margin: 10px 0; }
  .buttons button { flex: 1; }
  .legend { position:relative;padding: 8px 10px; border: 1px solid #d5dfdb; border-radius: 8px; }
  .legend > button.section-toggle { padding-right:48px; }
  .legend > .section-actions { top:7px;right:7px; }
  .legend strong, .legend small { display: block; }
  .legend small { margin: 3px 0; color: #50645e; }
  .legend-row { display: flex; align-items: center; gap: 6px; font-size: 12px; }
  .legend .legend-average { margin-top: 7px; }
  .legend .legend-title { margin-top: 8px; font-weight: 700; color: #183e3a; }
  .legend-tools { display: flex; flex-wrap:wrap;gap: 6px; margin: 6px 0; }
  .legend-tools select { flex: 1; min-width: 0; }
  .legend-tools button.active { background: #e7f4ef; border-color: #2f8f6b; }
  .band-share { margin: 6px 0; font-size: 12px; }
  .band-share-head { display: flex; align-items: center; gap: 6px; }
  .band-share-range { display: inline-flex; align-items: center; gap: 5px; font-weight: 600; color: #1f2f2b; white-space: nowrap; }
  .band-share-name { padding: 1px 7px; border-radius: 999px; font-size: 10px; font-weight: 700; white-space: nowrap; }
  .band-share-value { margin-left: auto; white-space: nowrap; font-variant-numeric: tabular-nums; color: #35504a; }
  .band-share-bar { height: 5px; margin-top: 3px; border-radius: 999px; background: #eef2f1; overflow: hidden; }
  .band-share-bar span { display: block; height: 100%; border-radius: 999px; }
  .threshold-editor { margin-top: 6px; }
  .threshold-row { display: grid; grid-template-columns: 24px minmax(0, 1fr) 40px 12px 40px 20px 20px; gap: 3px; align-items: center; margin: 4px 0; font-size: 11px; }
  .threshold-row input[type="color"] { width: 24px; height: 22px; padding: 0; }
  .threshold-row input[type="text"], .threshold-row input:disabled { width: 100%; min-width: 0; box-sizing: border-box; padding: 2px 4px; font-size: 11px; }
  .threshold-row button { padding: 1px 0; min-width: 0; width: 20px; }
  .threshold-editor { overflow: hidden; }
  [hidden] { display: none !important; }
  .section-toggle { cursor: pointer; user-select: none; }
  legend.section-toggle::after, button.section-toggle::after { content: "▾"; margin-left: 6px; font-size: 14px; line-height: 1; color: #50645e; display: inline-block; transition: transform .15s; }
  fieldset.collapsed > legend.section-toggle::after, .legend.collapsed button.section-toggle::after { transform: rotate(-90deg); }
  fieldset.collapsed > :not(legend):not(.section-actions) { display: none !important; }
  fieldset.collapsed { padding-bottom: 0; }
  button.section-toggle { display: block; width: 100%; text-align: left; padding: 0; border: 0; background: none; font: inherit; font-weight: 700; color: inherit; }
  .threshold-error { color: #b42318; font-size: 11px; margin: 4px 0; }
  .swatch { width: 14px; height: 8px; flex: none; border-radius: 2px; }
  .rf-legend-item { font-size: 12px; cursor: pointer; }
  .rf-legend-item input { margin-right: 3px; }
  .equipment-key-icon { width:28px;height:28px;vertical-align:middle;margin-right:4px; }
  #panel [data-section="antenna-power"] input[type="number"] { width:100%;box-sizing:border-box; }
  #power-count { display:block;margin:8px 0; }
  .power-error { color:#b42318;display:block; }
  .rf-legend-item.is-off { color: #84938e; }
  .info table { border-collapse: collapse; font-size: 12px; width: 100%; }
  .info th { text-align: left; color: #50645e; font-weight: 500; padding-right: 6px; vertical-align: top; }
  .note { color: #50645e; display: block; margin-top: 10px; }
  #status { position: absolute; left: 12px; top: 10px; background: #fffd; padding: 4px 8px; border-radius: 4px; }
  #status:empty { display: none; }
  footer { position: absolute; left: 12px; bottom: 8px; font-size: 11px; color: #50645e; }
  @media (max-width: 700px) { #app { flex-direction: column; } #panel { width: auto; height: 45%; border-left: 0; border-top: 1px solid #d5dfdb; } }
</style>
</head>
<body data-split-view="${splitView ? "true" : "false"}">
<div id="app"><div id="viewer"><div id="status">Starting viewer…</div><footer>${escapeHtml(footer)}</footer></div><aside id="panel"></aside></div>
<script type="application/octet-stream" id="model-data">${glb ? base64Of(glb) : ""}</script>
<script>${script}</script>
</body>
</html>
`;
}
