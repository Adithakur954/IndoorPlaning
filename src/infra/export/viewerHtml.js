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
export function viewerHtml({ title = "Building model", viewerScript, glb = null, footer = "" }) {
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
  #panel fieldset { border: 1px solid #d5dfdb; margin: 8px 0; }
  .buttons { display: flex; gap: 6px; margin: 10px 0; }
  .buttons button { flex: 1; }
  .legend { padding: 8px 10px; border: 1px solid #d5dfdb; border-radius: 8px; }
  .legend strong, .legend small { display: block; }
  .legend small { margin: 3px 0; color: #50645e; }
  .legend-row { display: flex; align-items: center; gap: 6px; font-size: 12px; }
  .legend .legend-average { margin-top: 7px; }
  .swatch { width: 14px; height: 8px; flex: none; border-radius: 2px; }
  .rf-legend-item { font-size: 12px; cursor: pointer; }
  .rf-legend-item input { margin-right: 3px; }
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
<body>
<div id="app"><div id="viewer"><div id="status">Starting viewer…</div><footer>${escapeHtml(footer)}</footer></div><aside id="panel"></aside></div>
<script type="application/octet-stream" id="model-data">${glb ? base64Of(glb) : ""}</script>
<script>${script}</script>
</body>
</html>
`;
}
