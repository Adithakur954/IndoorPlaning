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
  :root { color-scheme: light; --ink:#172b29; --muted:#60736f; --line:#dbe5e2; --accent:#087c68; --soft:#f5f8f7; }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; font: 13px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--ink); background: #eaf0ee; }
  #app { display: flex; height: 100%; min-height: 0; }
  #viewer { flex: 1; min-width: 0; min-height: 0; position: relative; overflow: hidden; background: radial-gradient(ellipse at 50% 42%,#fff 0%,#f3f7f6 64%,#e9f0ee 100%); }
  #viewer canvas { display: block; width: 100%; height: 100%; }
  #panel { width: 350px; flex: 0 0 350px; min-height:0; overflow: auto; overscroll-behavior: contain; padding: 18px 16px 24px; background: #fff; border-left: 1px solid var(--line); box-shadow: -8px 0 24px #203b3510; scrollbar-color:#bdccc7 transparent; }
  #panel h2 { font-size: 19px; line-height:1.25; letter-spacing:-.025em; margin: 0 0 4px; color:#102a26; }
  #panel label { display: block; margin: 7px 0; }
  #panel select { width: 100%; min-height:32px; padding:5px 8px; border:1px solid #cbd8d4; border-radius:6px; background:#fff; color:var(--ink); font:inherit; }
  #panel input[type="checkbox"] { accent-color:var(--accent); }
  #panel button { min-height:30px; border:1px solid #cbd8d4; border-radius:6px; padding:5px 9px; color:#183a34; background:#fff; font:600 12px/1.2 system-ui,-apple-system,"Segoe UI",sans-serif; cursor:pointer; }
  #panel button:hover { border-color:#7ba79a; background:#f3f8f6; }
  #panel fieldset { position: relative; border: 1px solid var(--line); border-radius:9px; padding:9px 10px 8px; margin: 10px 0; background:#fff; }
  #panel fieldset > legend { width:100%;box-sizing:border-box;display:flex;align-items:center;gap:6px; }
  #panel fieldset > legend, .legend > button.section-toggle { font-weight:700; color:#23443d; }
  #panel fieldset > legend { padding:0 2px; }
  .section-heading { min-width:0;flex:1; }
  #panel fieldset > legend .section-actions { position:static;flex:none; }
  .workspace-title { display:block;color:var(--muted);margin-bottom:12px;font-size:12px; }
  #restore-panels { width:100%;padding:6px;margin-bottom:8px; }
  .section-actions { display:flex;gap:3px;position:absolute;right:3px;top:0;background:#fff; }
  .section-actions button { width:22px;height:22px;min-height:22px;line-height:18px;padding:0;border:1px solid var(--line);border-radius:5px;cursor:pointer;background:#fff; }
  .shaft-focus { display:block;margin:7px 0 2px;width:100%;text-align:left;cursor:pointer; }
  .shaft-focus + small { display:block;color:#50645e;font-size:11px; }
  #panel .heatmap-choices { display: grid; gap: 6px; padding: 6px 10px 10px; }
  #panel .heatmap-choice { display: grid; grid-template-columns: 52px minmax(0, 1fr); align-items: center; gap: 8px; margin: 0; }
  #panel .heatmap-choice span { color: #50645e; font-size: 12px; font-weight: 600; }
  #panel .heatmap-choice select { min-height: 26px; }
  .buttons { display: flex; gap: 6px; margin: 10px 0; }
  .buttons button { flex: 1; }
  .legend { position:relative;padding: 9px 10px; border: 1px solid var(--line); border-radius: 9px; background:var(--soft); }
  .legend > button.section-toggle { padding-right:48px; }
  .legend > .section-actions { top:7px;right:7px; }
  .legend strong, .legend small { display: block; }
  .legend small { margin: 3px 0; color: #50645e; }
  .legend-heading { display:flex;align-items:center;gap:6px;margin:4px 0; }
  .legend-heading strong { min-width:0;overflow-wrap:anywhere; }
  .legend-row { display:grid;grid-template-columns:14px minmax(0,1fr) auto;align-items:center;gap:6px;font-size:12px;line-height:1.35;padding:2px 0; }
  .legend-coverage { text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums; }
  .viewport-legend { position:absolute;z-index:2;bottom:42px;width:max-content;max-width:calc(50% - 20px);max-height:50%;overflow:auto;padding:6px 8px;border:1px solid var(--line);border-radius:7px;background:#ffffffed;color:var(--ink);box-shadow:0 3px 12px #193c3915; }
  .viewport-legend-left { left:10px; }
  .viewport-legend-right { left:calc(50% + 10px); }
  .viewer-help-anchor { display:inline-flex;flex:none; }
  #panel .viewer-help-trigger, .viewer-help-trigger { display:inline-grid;place-items:center;width:18px;height:18px;min-height:18px;padding:0;border:1px solid #adc6be;border-radius:50%;background:#fff;color:#176552;font:700 11px/1 system-ui,sans-serif;cursor:pointer; }
  .viewer-help-trigger:focus-visible { outline:2px solid var(--accent);outline-offset:2px; }
  .viewer-help { position:fixed;inset:auto;margin:0;width:min(264px,calc(100vw - 16px));max-height:calc(50vh - 12px);overflow:auto;padding:9px 11px;border:1px solid var(--line);border-radius:7px;background:#fff;color:var(--ink);box-shadow:0 5px 18px #203b3526;font:12px/1.45 system-ui,sans-serif; }
  .legend-tools { display: flex; flex-wrap:wrap;gap: 6px; margin: 6px 0; }
  .legend-tools select { flex: 1; min-width: 0; }
  .legend-tools button.active { background: #e7f4ef; border-color: #2f8f6b; }
  .threshold-editor { margin-top: 6px; }
  .threshold-row { display: grid; grid-template-columns: 24px minmax(0, 1fr) 40px 12px 40px 20px 20px; gap: 3px; align-items: center; margin: 4px 0; font-size: 11px; }
  .threshold-row input[type="color"] { width: 24px; height: 22px; padding: 0; }
  .threshold-row input[type="text"], .threshold-row input:disabled { width: 100%; min-width: 0; box-sizing: border-box; padding: 2px 4px; font-size: 11px; }
  .threshold-row button { padding: 1px 0; min-width: 0; width: 20px; }
  .threshold-editor { overflow: hidden; }
  [hidden] { display: none !important; }
  .section-toggle { cursor: pointer; user-select: none; }
  button.section-toggle::after { content: "▾"; margin-left: 6px; font-size: 14px; line-height: 1; color: #50645e; display: inline-block; transition: transform .15s; }
  fieldset.collapsed > legend .section-toggle::after, .legend.collapsed button.section-toggle::after { transform: rotate(-90deg); }
  fieldset.collapsed > :not(legend):not(.section-actions) { display: none !important; }
  fieldset.collapsed { padding-bottom: 0; }
  button.section-toggle { display: block; width: 100%; text-align: left; padding: 0; border: 0; background: none; font: inherit; font-weight: 700; color: inherit; }
  #panel legend button.section-heading { width:auto;min-height:22px;padding:0;border:0;background:none;color:inherit;font:inherit; }
  .threshold-error { color: #b42318; font-size: 11px; margin: 4px 0; }
  .swatch { width: 14px; height: 8px; flex: none; border-radius: 2px; }
  .rf-legend-item { font-size: 12px; cursor: pointer; }
  .rf-legend-item input { margin-right: 3px; }
  .equipment-key-icon { width:28px;height:28px;vertical-align:middle;margin-right:4px; }
  #panel [data-section="antenna-power"] :is(input[type="number"], input[type="search"]) { width:100%;min-height:28px;padding:4px 7px;border:1px solid #cbd8d4;border-radius:6px;color:var(--ink);font:inherit; }
  #power-count { display:block;margin:8px 0; }
  .power-error { color:#b42318;display:block; }
  .rf-legend-item.is-off { color: #84938e; }
  .info table { border-collapse: collapse; font-size: 12px; width: 100%; }
  .info th { text-align: left; color: #50645e; font-weight: 500; padding-right: 6px; vertical-align: top; }
  .note { color: var(--muted); display: block; margin-top: 7px; line-height:1.4; }
  #status { position: absolute; z-index:2; left: 14px; top: 14px; background:#ffffffed; padding:7px 11px; border:1px solid var(--line); border-radius:7px; box-shadow:0 4px 15px #1c373012; }
  #status:empty { display: none; }
  footer { position: absolute; left: 14px; bottom: 12px; font-size: 11px; color: var(--muted); background:#ffffffd9; padding:4px 7px; border-radius:5px; pointer-events:none; }
  .side-title { position:absolute;z-index:1;top:14px;max-width:calc(50% - 28px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:6px 10px;border:1px solid #d5e1dd;border-radius:7px;background:#ffffffed;color:#183e3a;font:600 12px/1.25 system-ui,sans-serif;pointer-events:none;box-shadow:0 3px 12px #193c3915; }
  .side-title-left { left:14px; }
  .side-title-right { left:calc(50% + 14px); }
  .split-divider { position:absolute;z-index:1;top:0;bottom:0;left:50%;width:2px;background:#91aaa2;box-shadow:0 0 8px #fff9;pointer-events:none; }
  #compare { width:16px;height:16px;vertical-align:middle;margin:0 7px 0 0; }
  .compare { display:flex!important;align-items:center;gap:8px;padding:10px 11px;margin:10px 0!important;border:1px solid #b8d9ce;border-radius:8px;background:#eff8f4;color:#145847;font-weight:700;cursor:pointer; }
  .compare input { flex:none; }
  .heatmap-choices { background:#f8fbfa!important; }
  .info { overflow-wrap:anywhere; }
  .info strong { display:block;margin:1px 0 8px;font-size:14px;color:#183e38; }
  .info table th,.info table td { padding:4px 3px 4px 0;border-bottom:1px solid #edf1f0; }
  @media (max-width: 760px) { #app { flex-direction: column; } #viewer { flex:1 1 55%;min-height:260px; } #panel { width:auto;flex:0 1 45%;height:45%;border-left:0;border-top:1px solid var(--line);padding:14px 16px; } }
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
