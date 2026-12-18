// Offline browser regression for shared viewer controls, network terminology,
// editable legends, independent comparisons, masks and cross-floor shaft routes.
// Uses generated synthetic GLBs and blocks all browser network traffic.
// Run from the repository root: node scripts/e2e-viewer-controls.mjs
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { bundleCustomerViewer } from "./customer-viewer-plugin.mjs";
import { viewerHtml } from "../src/infra/export/viewerHtml.js";
const OUT = resolve(process.argv[2] || "outputs/viewer-controls-e2e");
mkdirSync(OUT, { recursive: true });
const PORT = 9354,
  profile = mkdtempSync(join(tmpdir(), "viewer-controls-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name} ${detail}`);
};
const chrome = spawn(
  process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--remote-allow-origins=*",
    "--disable-gpu",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--proxy-server=http://127.0.0.1:9",
    "--proxy-bypass-list=<-loopback>",
    "--host-resolver-rules=MAP * ~NOTFOUND",
    "about:blank",
  ],
  { stdio: "ignore", windowsHide: true },
);
let ws;
try {
  let target;
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(200);
    try {
      target = (
        await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      ).find((t) => t.type === "page");
    } catch {}
  }
  if (!target) throw Error("Chrome did not start");
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let seq = 0;
  const pending = new Map(),
    errors = [];
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    } else if (m.method === "Runtime.exceptionThrown")
      errors.push(
        m.params.exceptionDetails?.exception?.description ||
          m.params.exceptionDetails?.text,
      );
  });
  const send = (method, params = {}) =>
    new Promise((ok, bad) => {
      const id = ++seq,
        t = setTimeout(() => bad(Error(method + " timeout")), 30000);
      pending.set(id, (m) => {
        clearTimeout(t);
        m.error ? bad(Error(m.error.message)) : ok(m.result);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails)
      throw Error(
        r.exceptionDetails.exception?.description || r.exceptionDetails.text,
      );
    return r.result?.value;
  };
  const waitFor = async (expression) => {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(expression).catch(() => false)) return true;
      await sleep(150);
    }
    return false;
  };
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const fixture = await build({
    stdin: {
      contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {ShaftIdentityField} from './src/components/planner/DasInspector.jsx';
        import CalibrateStage from './src/components/planner/multiFloor/CalibrateStage.jsx';
        import {ReviewStage} from './src/components/planner/multiFloor/ReviewStages.jsx';
        import {newDrawing,finishDrawingReading,workerScale,batchProgress} from './src/utils/batchImport.js';
        import {viewerFixture} from './test/fixtures/viewerPlans.js';import {customerModelGlb} from './src/infra/export/customerModel.js';
        globalThis.makeModel=async(plan,options)=>{const {bytes}=await customerModelGlb(plan,options);let s='';for(let i=0;i<bytes.length;i+=32768)s+=String.fromCharCode(...bytes.subarray(i,i+32768));return btoa(s);};
        globalThis.makeFixture=async(network,engineering=true)=>{const {plan,options}=viewerFixture(network);return makeModel(plan,{...options,engineering});};
        globalThis.mountShaftEditor=()=>{document.body.innerHTML='<div id="editor"></div>';const root=createRoot(document.getElementById('editor'));globalThis.editorPlan={sources:['f0','f1'].map((floorId,i)=>({id:'r'+i,kind:'das',dasType:'riser',floorId,x:2,z:2}))};const render=()=>root.render(React.createElement(ShaftIdentityField,{plan:editorPlan,part:editorPlan.sources[0],mutate:p=>{globalThis.editorPlan=p(editorPlan);render();}}));render();};
        globalThis.mountCalibration=()=>{
          document.body.innerHTML='<div id="calibration-test"></div>';
          function Harness(){
            const [stage,setStage]=React.useState('calibrate');
            const [rows,setRows]=React.useState([{...newDrawing({key:'test',fileName:'test.png',fileType:'image',pixelWidth:1000,pixelHeight:500}),status:'reconstructing',calibrationDraft:{points:{A:[0,0],B:[900,0],C:[0,0],D:[0,400]},lengths:{ab:'',cd:''}}}]);
            const row=rows[0];globalThis.calibrationHarness={row,stage};
            const patch=React.useCallback((key,change)=>setRows(list=>list.map(r=>r.key===key?{...r,...(typeof change==='function'?change(r):change)}:r)),[]);
            const image={url:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=',widthM:100,heightM:50};
            const props={rows,setRows,patch,current:'test',setCurrent:()=>{},created:{current:new Set()},previewOf:()=>new Promise(r=>setTimeout(()=>r({url:image.url,width:1000,height:500,previewScale:1}),100))};
            return React.createElement('div',null,
              React.createElement('button',{id:'change-import-stage',onClick:()=>setStage(s=>s==='calibrate'?'review':'calibrate')},'Review / Back'),
              React.createElement('button',{id:'finish-old-reading',onClick:()=>patch('test',r=>finishDrawingReading(r,null,{status:'calibration-required'}))},'Finish old reading'),
              React.createElement('button',{id:'finish-metric-reading',onClick:()=>patch('test',r=>finishDrawingReading(r,workerScale(r.calibration),{status:'review-required',image,draft:{rooms:[],interiorWalls:[],doors:[],windows:[],furniture:[]}}))},'Finish metric reading'),
              stage==='calibrate'?React.createElement(CalibrateStage,props):React.createElement(ReviewStage,{...props,phase:'review',progress:batchProgress(rows),floorsByRow:new Map(),paused:false,setPaused:()=>{},queue:()=>{},retry:()=>{},cancel:()=>{},onRecalibrate:()=>setStage('calibrate')}));
          }
          createRoot(document.getElementById('calibration-test')).render(React.createElement(Harness));
        };`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: "iife",
    write: false,
    minify: true,
    logLevel: "silent",
  });
  const bootstrap = join(OUT, "test-bootstrap.html");
  writeFileSync(bootstrap, "<!doctype html><html><body></body></html>");
  await send("Page.navigate", { url: pathToFileURL(bootstrap).href });
  await waitFor("document.readyState==='complete'");
  await evaluate(fixture.outputFiles[0].text);
  await evaluate("mountShaftEditor()");
  await waitFor("document.querySelectorAll('#editor input').length>0");
  await evaluate("document.querySelector('#editor input').focus()");
  await send("Input.insertText", { text: "West shaft" });
  await waitFor(
    "[...document.querySelectorAll('#editor button')].some(b=>b.textContent.includes('Confirm suggested')&&!b.disabled)",
  );
  await evaluate(
    "[...document.querySelectorAll('#editor button')].find(b=>b.textContent.includes('Confirm suggested')).click()",
  );
  check(
    "Inspector: confirming a suggestion saves one identity for both floors",
    await waitFor(
      "editorPlan.sources.every(s=>s.shaftId&&s.shaftId===editorPlan.sources[0].shaftId&&s.shaftName==='West shaft')",
    ),
  );
  const models = {};
  await evaluate("mountCalibration()");
  await waitFor(
    "document.querySelector('[data-apply-points]')&&!document.querySelector('[data-apply-points]').disabled",
  );
  for (const [label, value] of [
    ["Length A-B", "90"],
    ["Length C-D", "40"],
  ]) {
    await evaluate(`document.querySelector('[aria-label="${label}"]').focus()`);
    await send("Input.insertText", { text: value });
  }
  await evaluate("document.getElementById('change-import-stage').click()");
  await waitFor("calibrationHarness.stage==='review'");
  await evaluate("document.getElementById('change-import-stage').click()");
  check(
    "Import: Review / Back preserves entered lengths without a preview-loading crash",
    await waitFor(
      "document.querySelector('[aria-label=\"Length A-B\"]')?.value==='90'&&document.querySelector('[aria-label=\"Length C-D\"]')?.value==='40'",
    ),
  );
  await waitFor("!document.querySelector('[data-apply-points]').disabled");
  await evaluate("document.querySelector('[data-apply-points]').click()");
  check(
    "Import: applying 90 and 40 while reading saves a pending verified scale",
    await waitFor(
      "calibrationHarness.row.calibration.status==='verified'&&calibrationHarness.row.calibrationPending",
    ),
  );
  await evaluate("document.getElementById('finish-old-reading').click()");
  check(
    "Import: stale pixel-only result queues the calibrated rerun",
    await waitFor(
      "calibrationHarness.row.status==='calibrated'&&calibrationHarness.row.queued&&calibrationHarness.row.calibration.scale.lengthM===90&&calibrationHarness.row.calibration.scale.heightM===40",
    ),
  );
  await evaluate(
    "document.getElementById('finish-metric-reading').click();document.getElementById('change-import-stage').click()",
  );
  check(
    "Import: Approve enables after metric reconstruction",
    await waitFor(
      "[...document.querySelectorAll('button')].some(b=>b.textContent==='Approve'&&!b.disabled)",
    ),
  );
  await evaluate(
    "[...document.querySelectorAll('button')].find(b=>b.textContent==='Approve').click()",
  );
  check(
    "Import: calibrated geometry can be approved",
    await waitFor(
      "calibrationHarness.row.review==='approved'&&calibrationHarness.row.status==='ready'",
    ),
  );
  for (const network of ["wifi", "cellular"])
    models[network] = await evaluate(`makeFixture(${JSON.stringify(network)})`);
  const projectModel = process.env.VIEWER_GLB
    ? readFileSync(process.env.VIEWER_GLB).toString("base64")
    : null;
  const viewer = await bundleCustomerViewer();
  const hiddenPowerModel = await evaluate("makeFixture('cellular',false)");
  for (const network of ["wifi", "cellular"]) {
    const file = join(OUT, `${network}-viewer.html`);
    writeFileSync(
      file,
      viewerHtml({
        title: network,
        viewerScript: viewer,
        glb: new Uint8Array(Buffer.from(models[network], "base64")),
      }),
    );
    await send("Page.navigate", { url: pathToFileURL(file).href });
    check(
      `${network}: loads offline`,
      await waitFor("window.__viewerReady===true"),
    );
    const terms = await evaluate(
      `({text:document.getElementById('panel').innerText,keys:window.__viewer.state.heatmaps.map(h=>h.key)})`,
    );
    check(
      `${network}: separate terminology`,
      network === "wifi"
        ? !/BTS|DAS|RF feeder|Omni antenna/.test(terms.text)
        : !/Wi-Fi|PoE|Ethernet|GHz/.test(terms.text),
    );
    check(
      `${network}: smooth surface created from saved grid`,
      await evaluate(
        `(()=>{const m=window.__viewer.state.heatmaps[0].meshes[0];return m.material.map.image.width>m.userData.grid.nx})()`,
      ),
    );
    check(
      `${network}: close and restore section`,
      await evaluate(
        `(()=>{document.querySelector('[aria-label="Close appearance"]').click();const closed=document.querySelector('[data-section="appearance"]').hidden;document.getElementById('restore-panels').click();return closed&&!document.querySelector('[data-section="appearance"]').hidden})()`,
      ),
    );
    check(
      `${network}: minimise and expand section`,
      await evaluate(
        `(()=>{const b=document.querySelector('[aria-label="Minimise or expand appearance"]');b.click();const c=document.querySelector('[data-section="appearance"]').classList.contains('collapsed');b.click();return c&&!document.querySelector('[data-section="appearance"]').classList.contains('collapsed')})()`,
      ),
    );
    check(
      `${network}: independent same-current comparison`,
      await evaluate(
        `(()=>{document.getElementById('compare').click();const s=window.__viewer.state;const left=s.heatmap;document.getElementById('right-design').value='current';document.getElementById('right-design').dispatchEvent(new Event('change'));return s.compare&&s.heatmap===left&&s.heatmaps.find(h=>h.key===s.compareRight).variant==='current'})()`,
      ),
    );
    check(
      `${network}: two current bands/carriers can differ`,
      await evaluate(
        `(()=>{const s=window.__viewer.state;const left=s.heatmap;const select=document.getElementById('right-band');select.value=[...select.options].find(o=>o.value!==document.getElementById('heatmap-band').value).value;select.dispatchEvent(new Event('change'));return s.heatmap===left&&s.compareRight!==left})()`,
      ),
    );
    check(`${network}: two compact viewport legends follow the independent maps`, await evaluate(`(() => {
      const state = window.__viewer.state;
      const legends = [...document.querySelectorAll('.viewport-legend')];
      return legends.length === 2 && [state.heatmap, state.compareRight].every((key, index) => {
        const title = state.heatmaps.find((map) => map.key === key).label;
        return legends[index].querySelector('strong').textContent === title &&
          [...legends[index].querySelectorAll('.legend-row')].every((row) => row.children.length === 3);
      }) && !document.querySelector('.band-share-bar');
    })()`));
    const help = '.viewport-legend-left .viewer-help-trigger';
    await evaluate(`document.querySelector(${JSON.stringify(help)}).focus()`);
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    check(`${network}: offline legend information opens with Enter`, await waitFor("Boolean(document.querySelector('.viewport-legend-left .viewer-help:popover-open'))"));
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    check(`${network}: Escape closes legend information`, await waitFor("!document.querySelector('.viewer-help:popover-open')"));
    check(`${network}: leaving split view restores one sidebar legend`, await evaluate(`(() => {
      const compare = document.querySelector('#compare'); compare.click();
      const single = !document.querySelector('.viewport-legend') && Boolean(document.querySelector('#legend .legend-row'));
      compare.click(); return single;
    })()`));
    if (network === "wifi")
      check(
        "Wi-Fi: optimised right design has its own APs and no current cabling",
        await evaluate(
          `(async()=>{const select=document.getElementById('right-design');select.value='optimised';select.dispatchEvent(new Event('change'));await new Promise(requestAnimationFrame);const s=window.__viewer.state;const map=s.heatmaps.find(h=>h.key===s.compareRight);let right=0,current=0,shaft=0;s.root.traverse(o=>{if(o.userData.wifi&&o.visible){if(o.userData.variant==='optimised'&&o.userData.band===map.band)right++;else current++;}if(o.userData.routeKind==='shaft'&&o.visible)shaft++;});select.value='current';select.dispatchEvent(new Event('change'));return right>0&&current===0&&shaft===0})()`,
        ),
      );
    check(
      `${network}: threshold editor has correct units and scope`,
      await evaluate(
        `(()=>{document.getElementById('edit-thresholds').click();const t=document.querySelector('.threshold-editor').innerText;return t.includes('dBm')&&${network === "wifi" ? "t.includes('Wi-Fi')" : "t.includes('all exported carriers and floors for this KPI')"}})()`,
      ),
    );
    check(
      `${network}: add threshold and apply without changing samples`,
      await evaluate(
        `(()=>{const s=window.__viewer.state;window.__originalValues=JSON.stringify(s.heatmaps.map(h=>h.maps.map(m=>m.grid.values)));window.__sinrLegends=JSON.stringify(s.heatmaps.filter(h=>h.metric==='sinr').map(h=>h.maps.map(m=>m.legend)));const before=document.querySelectorAll('.threshold-row').length;document.querySelector('[aria-label^="Add a band above"]').click();const added=document.querySelectorAll('.threshold-row').length===before+1;document.getElementById('apply-thresholds').click();return added&&!document.querySelector('.threshold-error')&&window.__originalValues===JSON.stringify(s.heatmaps.map(h=>h.maps.map(m=>m.grid.values)))})()`,
      ),
    );
    if (network === "cellular")
      check(
        "Cellular: threshold edits keep the same ranges and colours across carriers",
        await evaluate(
          `(() => { const maps = window.__viewer.state.heatmaps.filter(h => h.metric === 'rsrp').flatMap(h => h.maps);
            const scale = (map) => JSON.stringify(map.legend.map(({ color, label }) => ({ color, label })));
            return maps.every(map => scale(map) === scale(maps[0])) && !document.getElementById('edit-right-thresholds'); })()`,
        ),
      );
    if (network === "cellular")
      check(
        "Cellular: editing RSRP leaves SINR unchanged and a split SINR map has its own editor",
        await evaluate(
          `(() => { const state = window.__viewer.state;
            const unchanged = window.__sinrLegends === JSON.stringify(state.heatmaps.filter(h => h.metric === 'sinr').map(h => h.maps.map(m => m.legend)));
            const kpi = document.getElementById('right-kpi'); kpi.value = 'sinr'; kpi.dispatchEvent(new Event('change'));
            document.getElementById('edit-right-thresholds').click();
            const correctEditor = document.querySelector('.threshold-editor').innerText.includes('SINR thresholds (dB)');
            document.getElementById('apply-thresholds').click(); kpi.value = 'rsrp'; kpi.dispatchEvent(new Event('change'));
            return unchanged && correctEditor; })()`,
        ),
      );
    check(
      `${network}: grid and gradient controls`,
      await evaluate(
        `(()=>{const s=document.getElementById('heatmap-surface');s.value='grid';s.dispatchEvent(new Event('change'));const h=window.__viewer.state.heatmaps.find(h=>h.key===window.__viewer.state.heatmap);const grid=h.meshes[0].material.map.image.width===h.maps[0].grid.nx;s.value='smooth';s.dispatchEvent(new Event('change'));const c=document.getElementById('heatmap-colouring');c.value='gradient';c.dispatchEvent(new Event('change'));return grid&&h.meshes[0].material.map.image.width>h.maps[0].grid.nx})()`,
      ),
    );
    check(
      `${network}: shaft survives source-floor hiding`,
      await evaluate(
        `(()=>{const s=document.getElementById('floor');s.value='f1';s.dispatchEvent(new Event('change'));const state=window.__viewer.state;return state.routes.length>0&&state.routes.every(o=>o.parent===state.root)&&state.routes.some(o=>o.userData.routeKind==='shaft'&&o.visible)})()`,
      ),
    );
    check(
      `${network}: exploded cables follow each floor anchor`,
      await evaluate(
        `(() => {
          const floor = document.querySelector('#floor'); floor.value = 'all'; floor.dispatchEvent(new Event('change'));
          document.querySelector('#exploded').click();
          const { state, THREE } = window.__viewer;
          const cable = state.routes.find((o) => o.userData.kind === 'cable');
          const { path } = cable.geometry.parameters || {};
          const centers = cable.userData.routePoints.map((p) => new THREE.Vector3(p.x, p.y + state.floors.find((f) => f.id === p.floorId).object.position.y, p.z));
          const points = path ? centers.filter((p, i) => !i || p.distanceToSquared(centers[i - 1]) > 1e-12) : centers;
          return points.every((p, i) => p.distanceTo(path ? path.getPoint(i / (points.length - 1)) : new THREE.Vector3().fromBufferAttribute(cable.geometry.attributes.position, i)) < 0.001);
        })()`,
      ),
    );
    check(
      `${network}: fit contains the exploded building in each viewport`,
      await evaluate(
        `(()=>{const {state,camera,THREE}=window.__viewer;state.root.updateMatrixWorld(true);let inside=true;state.root.traverse(o=>{if(!o.isMesh||o.userData.layer!=='walls')return;o.geometry.computeBoundingBox();const b=o.geometry.boundingBox;for(const x of[b.min.x,b.max.x])for(const y of[b.min.y,b.max.y])for(const z of[b.min.z,b.max.z]){const p=new THREE.Vector3(x,y,z).applyMatrix4(o.matrixWorld).project(camera);if(Math.abs(p.x)>1.001||Math.abs(p.y)>1.001)inside=false;}});return inside})()`,
      ),
    );
    check(
      `${network}: shafts stay straight when exploded`,
      await evaluate(
        `(()=>{const s=window.__viewer.state;const shafts=s.routes.filter(o=>o.userData.routeKind==='shaft');return shafts.length>0&&shafts.every(o=>o.userData.routePoints.every(p=>p.x===o.userData.routePoints[0].x&&p.z===o.userData.routePoints[0].z))})()`,
      ),
    );
    if (network === "wifi")
      check(
        "Wi-Fi: Cellular power controls remain absent",
        await evaluate(
          "!document.getElementById('power-metric')",
        ),
      );
    if (network === "cellular") {
      check(
        "Cellular: power filter counts exclude unavailable results",
        await evaluate(
          `(()=>{const carrier=document.getElementById('power-carrier');carrier.value='lte';carrier.dispatchEvent(new Event('change'));const op=document.getElementById('power-operator');op.value='below';op.dispatchEvent(new Event('change'));const n=document.getElementById('power-low');n.value='10';n.dispatchEvent(new Event('input'));const options=[...document.getElementById('power-antenna').options];return options.length===2&&options[1].value==='a1'&&document.getElementById('power-count').innerText.includes('1 unavailable')})()`,
        ),
      );
      check(
        "Cellular: antenna selection focuses the right exploded floor",
        await evaluate(
          `(()=>{const select=document.getElementById('power-antenna');select.value='a1';select.dispatchEvent(new Event('change'));const {state,controls,THREE}=window.__viewer;const selected=state.selected;return selected.userData.id==='a1'&&controls.target.distanceTo(selected.getWorldPosition(new THREE.Vector3()))<.01&&selected.parent.position.y>0})()`,
        ),
      );
      await sleep(100);
      const iconPoint = await evaluate(
        `(()=>{const {state,camera,renderer,THREE}=window.__viewer;const o=state.equipmentSprites.find(o=>o.userData.symbolFor.userData.id==='a1');const p=o.getWorldPosition(new THREE.Vector3()).project(camera);const r=renderer.domElement.getBoundingClientRect();state.selected=null;return {x:r.left+(p.x+1)*r.width/(state.compare?4:2)+8,y:r.top+(1-p.y)*r.height/2}})()`,
      );
      await send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        ...iconPoint,
        button: "left",
        clickCount: 1,
      });
      await send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        ...iconPoint,
        button: "left",
        clickCount: 1,
      });
      check(
        "Cellular: enlarged equipment symbol can be clicked",
        await evaluate("window.__viewer.state.selected?.userData.id==='a1'"),
        await evaluate(
          "JSON.stringify({selected:window.__viewer.state.selected?.name})",
        ),
      );
      check(
        "Cellular: port-power and editable range filters use distinct saved values",
        await evaluate(
          `(()=>{const metric=document.getElementById('power-metric');metric.value='portDbm';metric.dispatchEvent(new Event('change'));const two=document.getElementById('power-antenna').options.length===3;const op=document.getElementById('power-operator');op.value='between';op.dispatchEvent(new Event('change'));const low=document.getElementById('power-low'),high=document.getElementById('power-high');low.value='8';low.dispatchEvent(new Event('input'));high.value='9';high.dispatchEvent(new Event('input'));return two&&document.getElementById('power-antenna').options.length===2&&document.getElementById('power-antenna').options[1].value==='a2'})()`,
        ),
      );
      check(
        "Cellular: changing carrier changes matches independently of map selection",
        await evaluate(
          `(()=>{const s=window.__viewer.state,map=s.heatmap;document.getElementById('power-metric').value='eirpDbm';document.getElementById('power-metric').dispatchEvent(new Event('change'));const op=document.getElementById('power-operator');op.value='below';op.dispatchEvent(new Event('change'));const n=document.getElementById('power-low');n.value='10';n.dispatchEvent(new Event('input'));const carrier=document.getElementById('power-carrier');carrier.value='nr';carrier.dispatchEvent(new Event('change'));return document.getElementById('power-antenna').options[1].value==='a2'&&s.heatmap===map})()`,
        ),
      );
      await sleep(100);
      check(
        "Cellular: shared floor-plan symbols and highlight are visible",
        await evaluate(
          `(()=>{const s=window.__viewer.state;return s.equipmentSprites.length===s.equipmentObjects.length&&s.equipmentSprites.some(o=>o.visible&&o.userData.symbolFor.userData.id==='a2'&&o.renderOrder===105)&&document.querySelectorAll('.equipment-key-icon').length>=6})()`,
        ),
      );
      check(
        "Cellular: floor filter updates antenna counts",
        await evaluate(
          `(()=>{const f=document.getElementById('floor');f.value='f2';f.dispatchEvent(new Event('change'));const ok=document.getElementById('power-count').innerText.startsWith('0 of 1');f.value='all';f.dispatchEvent(new Event('change'));document.getElementById('power-operator').value='all';document.getElementById('power-operator').dispatchEvent(new Event('change'));return ok})()`,
        ),
      );
      check(
        "Cellular: locating an antenna also works in combined view",
        await evaluate(
          `(()=>{document.getElementById('exploded').click();const list=document.getElementById('power-antenna');list.value='a2';list.dispatchEvent(new Event('change'));const {state,controls,THREE}=window.__viewer;const ok=!state.exploded&&state.selected.userData.id==='a2'&&controls.target.distanceTo(state.selected.getWorldPosition(new THREE.Vector3()))<.01;document.getElementById('exploded').click();return ok})()`,
        ),
      );
      check("Cellular: operator, floor, name and carrier combine and isolate antennas", await evaluate(`(() => {
        const set = (id, value, event = 'change') => { const input = document.getElementById(id); input.value = value; input.dispatchEvent(new Event(event)); };
        set('power-network-operator', 'Operator B');
        set('power-floor', 'f0');
        set('power-search', 'A2', 'input');
        document.getElementById('power-isolate').click();
        const state = window.__viewer.state;
        return state.powerMatchIds.size === 1 && state.powerMatchIds.has('a2') &&
          state.equipmentObjects.find((o) => o.userData.id === 'a2').visible &&
          !state.equipmentObjects.find((o) => o.userData.id === 'a3').visible &&
          state.equipmentObjects.find((o) => o.userData.id === 'sp').visible;
      })()`));
    }
    await sleep(400);
    writeFileSync(
      join(OUT, `${network}-controls.png`),
      Buffer.from(
        (await send("Page.captureScreenshot", { format: "png" })).data,
        "base64",
      ),
    );
  }
  if (projectModel) {
    const file = join(OUT, "project-shaft-review.html");
    writeFileSync(
      file,
      viewerHtml({
        title: "Local project shaft review",
        viewerScript: viewer,
        glb: new Uint8Array(Buffer.from(projectModel, "base64")),
      }),
    );
    await send("Page.navigate", { url: pathToFileURL(file).href });
    await waitFor("window.__viewerReady===true");
    const summary = await evaluate(
      "(()=>{const s=window.__viewer.state;let shafts=0;s.root.traverse(o=>{if(o.userData.routeKind==='shaft')shafts++;});return {shafts,...s.root.userData.shaftSummary}})()",
    );
    check(
      "Local project: expected shaft group count",
      !process.env.EXPECTED_SHAFT_GROUPS ||
        summary.shafts === Number(process.env.EXPECTED_SHAFT_GROUPS),
      JSON.stringify(summary),
    );
    await evaluate("document.getElementById('exploded').click()");
    check(
      "Local project: exploded shaft axes remain straight",
      await evaluate(
        "window.__viewer.state.routes.filter(o=>o.userData.routeKind==='shaft').every(o=>o.userData.routePoints.every(p=>p.x===o.userData.routePoints[0].x&&p.z===o.userData.routePoints[0].z))",
      ),
    );
    writeFileSync(
      join(OUT, "project-shaft-review.png"),
      Buffer.from(
        (await send("Page.captureScreenshot", { format: "png" })).data,
        "base64",
      ),
    );
  }
  const hiddenFile = join(OUT, "hidden-power-viewer.html");
  writeFileSync(
    hiddenFile,
    viewerHtml({
      title: "Engineering values omitted",
      viewerScript: viewer,
      glb: new Uint8Array(Buffer.from(hiddenPowerModel, "base64")),
    }),
  );
  await send("Page.navigate", { url: pathToFileURL(hiddenFile).href });
  await waitFor("window.__viewerReady===true");
  check(
    "Cellular: omitted engineering values cannot become numeric power matches",
    await evaluate(
      "document.getElementById('power-operator').disabled&&document.getElementById('power-count').innerText.includes('3 unavailable')",
    ),
  );
  check("No viewer runtime errors", errors.length === 0, errors.join(" | "));
} catch (e) {
  check("Browser regression", false, e.stack || e.message);
} finally {
  ws?.close();
  chrome.kill();
  writeFileSync(join(OUT, "results.json"), JSON.stringify(checks, null, 2));
}
if (checks.some((c) => !c.ok)) process.exitCode = 1;
