// Three-step importer regression with actual components, production CSS and
// synthetic image/API fixtures. This checks UI/state, not model accuracy.
// Run after npm run build: node scripts/e2e-simple-floor-import.mjs
import { spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
const OUT = resolve(process.argv[2] || "outputs/simple-floor-import-e2e");
mkdirSync(OUT, { recursive: true });
const PORT = 9361,
  profile = mkdtempSync(join(tmpdir(), "simple-floor-import-"));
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
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });

  const resultFixture = JSON.parse(
    readFileSync("test/fixtures/floorplan-office-result.json", "utf8"),
  );
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
    import React from 'react';import {createRoot} from 'react-dom/client';
    import MultiFloorImport from './src/components/planner/multiFloor/MultiFloorImport.jsx';
    import {initialPlan} from './src/models/plan.js';import {applyBatchImport} from './src/utils/batchImport.js';
    const h=React.createElement;const fixture=${JSON.stringify(resultFixture)};
    const canvas=document.createElement('canvas');canvas.width=1000;canvas.height=500;
    const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,1000,500);ctx.strokeRect(50,50,900,400);
    const picture=canvas.toDataURL('image/png');const png=Uint8Array.from(atob(picture.split(',')[1]),c=>c.charCodeAt(0));
    let root;let jobs={};let sequence=0;const realFetch=window.fetch.bind(window);
    window.fetch=async(url,options={})=>{
      const path=String(url);if(!path.startsWith('/api/floorplan/'))return realFetch(url,options);
      const json=value=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
      if(path.endsWith('/uploads')){const id=String(++sequence).padStart(24,'0');jobs[id]={};return json({id,width:1000,height:500,originalWidth:1000,originalHeight:500,previewScale:1,pages:1});}
      const id=path.split('/jobs/')[1]?.split('/')[0];
      if(path.includes('/files/'))return new Response(png,{headers:{'Content-Type':'image/png'}});
      if(path.endsWith('/run')){const body=JSON.parse(options.body);jobs[id]={body};globalThis.lastImportRequest=body;return json({status:'running'});}
      if(options.method==='DELETE'||path.endsWith('/cancel'))return json({removed:true,status:'cancelled'});
      if(globalThis.holdImportResult)return json({status:'running'});
      const result=structuredClone(fixture);result.engine='model';const given=jobs[id].body?.scale;
      // no length was sent: the drawing has a printed size only when the test says so
      result.scale=given?{...result.scale,confirmed:true,pxPerM:10}:{...result.scale,confirmed:false,pxPerM:globalThis.printedScale?10:null,confidence:globalThis.printedScale?0.95:0,source:'printed sizes',printedLines:globalThis.printedScale?[{text:'90 M',metres:90,horizontal:true,a:[50,30],b:[950,30],agrees:true}]:[]};
      globalThis.runs=(globalThis.runs||0)+1;
      result.image={...result.image,widthPx:1000,heightPx:500};
      return json({status:'done',result});
    };
    globalThis.mountImporter=async(mode='first',count=1)=>{
      root?.unmount();document.body.innerHTML='<div id="test-root"></div>';jobs={};globalThis.holdImportResult=false;globalThis.lastImportRequest=null;globalThis.importedPlan=null;
      let plan=initialPlan();
      if(mode!=='first')plan={...plan,floors:[{id:'g',name:'Ground',elevation:0},{id:'f',name:'First',elevation:3.2}],rooms:[{id:'old',floorId:'g',name:'Existing room',shape:'rectangle',x:0,z:0,width:5,depth:5,height:3}],sources:[{id:'bts',kind:'das',dasType:'source',floorId:'g',x:1,z:1}],cellular:{cables:[{id:'c',from:'bts',to:'a'}]}};
      globalThis.originalImportPlan=structuredClone(plan);
      const files=Array.from({length:count},(_,i)=>new File([png],'Drawing '+(i+1)+'.png',{type:'image/png'}));
      root=createRoot(document.getElementById('test-root'));
      root.render(h(MultiFloorImport,{plan,initialFiles:files,onClose:()=>{},onApply:(rows,settings,batchId)=>{let n=0;const out=applyBatchImport(plan,rows,{settings,batchId,newId:()=> 'id'+(++n)});globalThis.importedPlan=out.plan;return out;}}));
    };
  `,
    },
    bundle: true,
    format: "iife",
    write: false,
    minify: true,
    logLevel: "silent",
  });
  const cssFile = readdirSync("dist/assets").find((f) => f.endsWith(".css"));
  const css = cssFile ? readFileSync(join("dist/assets", cssFile), "utf8") : "";
  const file = join(OUT, "simple-import.html");
  writeFileSync(
    file,
    "<!doctype html><html><head><style>" +
      css +
      "</style></head><body></body></html>",
  );
  await send("Page.navigate", { url: pathToFileURL(file).href });
  await sleep(100);
  await evaluate(bundle.outputFiles[0].text);
  const clickText = async (text) =>
    evaluate(
      `[...document.querySelectorAll('dialog[open] button')].find(b=>b.textContent===${JSON.stringify(text)})?.click()`,
    );
  const setInput = async (selector, value) => {
    await evaluate(
      `(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.focus();e.select?.();})()`,
    );
    await send("Input.insertText", { text: value });
  };
  const processCurrent = async (waitReady = true) => {
    await waitFor(
      "!!document.querySelector('[data-calibration-canvas] img')&&document.querySelector('[data-calibration-canvas] img').complete",
    );
    await evaluate(
      "document.querySelector('[data-calibration-canvas] img').scrollIntoView({block:'center'})",
    );
    const rect = await evaluate(
      "(()=>{const r=document.querySelector('[data-calibration-canvas] img').getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})()",
    );
    for (const [u, v] of [
      [0.05, 0.1],
      [0.95, 0.1],
      [0.1, 0.1],
      [0.1, 0.9],
    ]) {
      const point = { x: rect.x + rect.w * u, y: rect.y + rect.h * v };
      await send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        ...point,
        button: "left",
        clickCount: 1,
      });
      await send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        ...point,
        button: "left",
        clickCount: 1,
      });
    }
    await setInput('[aria-label="Length A-B"]', "90");
    await setInput('[aria-label="Length C-D"]', "40");
    await evaluate("document.querySelector('[data-apply-points]').click()");
    return waitFor(
      waitReady
        ? "document.querySelector('[data-row-action]')?.textContent.startsWith('Ready')"
        : "!!lastImportRequest?.scale",
    );
  };
  for (const mode of ["first", "above", "below", "replace"]) {
    await evaluate(`mountImporter(${JSON.stringify(mode)})`);
    await waitFor("document.querySelectorAll('[data-destination]').length===1");
    check(
      mode + ": exactly three steps",
      await evaluate(
        "document.querySelectorAll('nav[aria-label=\"Import steps\"] button').length===3",
      ),
    );
    if (mode === "first")
      writeFileSync(
        join(OUT, "1-destination.png"),
        Buffer.from(
          (await send("Page.captureScreenshot", { format: "png" })).data,
          "base64",
        ),
      );
    if (mode === "below" || mode === "replace")
      await evaluate(
        `(()=>{const s=document.querySelector('[aria-label^="Destination of"]');s.value=${JSON.stringify(mode)};s.dispatchEvent(new Event('change',{bubbles:true}));})()`,
      );
    if (mode === "replace") {
      await evaluate(
        "(()=>{const s=document.querySelector('[aria-label^=\"Reference floor of\"]');s.value='g';s.dispatchEvent(new Event('change',{bubbles:true}));})()",
      );
      check(
        "replacement requires confirmation",
        await evaluate("document.querySelector('[data-next-stage]').disabled"),
      );
      await evaluate(
        "document.querySelector('[data-destination] input[type=checkbox]').click()",
      );
    }
    await evaluate("document.querySelector('[data-next-stage]').click()");
    await waitFor("!!document.querySelector('[data-calibration-canvas]')");
    if (mode === "first")
      writeFileSync(
        join(OUT, "2-dimensions.png"),
        Buffer.from(
          (await send("Page.captureScreenshot", { format: "png" })).data,
          "base64",
        ),
      );
    check(
      mode + ": no duplicate approval step",
      await evaluate(
        "!document.querySelector('[data-approve]')&&!document.querySelector('[data-approve-all]')",
      ),
    );
    await evaluate("document.querySelector('[data-next-stage]').click()");
    check(
      mode + ": incomplete dimensions stay on the same screen",
      await evaluate(
        "document.querySelector('[aria-current=step]').textContent.includes('Dimensions and review')",
      ),
    );
    check(
      mode + ": dimensions and model request processed",
      await processCurrent(),
    );
    check(
      mode + ": 90/40 sent to trained model",
      await evaluate(
        "lastImportRequest.options.engine==='model'&&lastImportRequest.scale.lengthM===90&&lastImportRequest.scale.heightM===40",
      ),
    );
    await evaluate("document.querySelector('[data-next-stage]').click()");
    await waitFor("!!document.querySelector('[data-import]')");
    if (mode === "first")
      writeFileSync(
        join(OUT, "3-confirmation.png"),
        Buffer.from(
          (await send("Page.captureScreenshot", { format: "png" })).data,
          "base64",
        ),
      );
    check(
      mode + ": confirmation describes destination",
      await evaluate(
        `document.querySelector('[data-import-actions]').textContent.includes(${JSON.stringify(mode === "first" ? "Create first floor" : mode === "replace" ? "Replace Ground" : mode)})`,
      ),
    );
    await evaluate("document.querySelector('[data-import]').click()");
    await waitFor("!!importedPlan");
    const valid = await evaluate(
      `(()=>{const p=importedPlan,o=originalImportPlan;if(${JSON.stringify(mode)}==='first')return p.floors.length===1&&p.rooms.length>0;const preserved=JSON.stringify(p.sources)===JSON.stringify(o.sources)&&JSON.stringify(p.cellular)===JSON.stringify(o.cellular)&&o.floors.every(f=>p.floors.some(g=>JSON.stringify(g)===JSON.stringify(f)));return preserved&&(${JSON.stringify(mode)}==='replace'?p.floors.length===2&&!p.rooms.some(r=>r.id==='old'):p.floors.length===3&&p.floors.some(f=>f.elevation===(${JSON.stringify(mode)}==='above'?6.4:-3.2)))})()`,
    );
    check(
      mode + ": import preserves existing planning and correct elevation",
      valid,
    );
  }
  await evaluate("printedScale=true;mountImporter('first')");
  check("read first: the model starts on step 1 without any length", await waitFor("!!lastImportRequest&&!lastImportRequest.scale"));
  await waitFor("document.querySelectorAll('[data-destination]').length===1");
  await evaluate("document.querySelector('[data-next-stage]').click()");
  check("read first: the printed scale is shown to check", await waitFor("document.querySelector('[data-scale-check]')?.textContent.includes('90 M')"));
  await evaluate("document.querySelector('[data-next-stage]').click()");
  check("read first: import waits for the scale to be checked", await evaluate("!document.querySelector('[data-import]')"));
  await evaluate("lastImportRequest=null;document.querySelector('[data-scale-right]').click()");
  check("read first: yes is enough, the model does not run again",
    await waitFor("document.querySelector('[data-row-action]')?.textContent.startsWith('Ready')") && await evaluate("lastImportRequest===null"));
  await evaluate("printedScale=false");
  await evaluate("mountImporter('above',2)");
  await waitFor("document.querySelectorAll('[data-destination]').length===2");
  await evaluate("document.querySelector('[data-next-stage]').click()");
  const firstProcessed = await processCurrent();
  check(
    "multiple: first drawing processes",
    firstProcessed,
    firstProcessed
      ? ""
      : await evaluate("document.body.innerText.slice(-2500)"),
  );
  await evaluate("document.querySelector('[data-next-stage]').click()");
  check(
    "multiple: unfinished drawing is opened instead of skipped",
    await waitFor(
      "!!document.querySelector('[data-calibration-canvas]')&&document.querySelector('[data-review]').dataset.review.includes('2')",
    ),
  );
  check("multiple: second drawing processes", await processCurrent());
  await evaluate("document.querySelector('[data-next-stage]').click()");
  await waitFor("!!document.querySelector('[data-import]')");
  check(
    "multiple: confirmation lists both floors",
    await evaluate(
      "document.querySelectorAll('[data-import-actions] p').length===2",
    ),
  );
  await evaluate("document.querySelector('[data-import]').click()");
  await waitFor("!!importedPlan");
  check(
    "multiple: imports both above existing floors",
    await evaluate(
      "importedPlan.floors.length===4&&importedPlan.floors.some(f=>f.elevation===6.4)&&importedPlan.floors.some(f=>f.elevation===9.6)",
    ),
  );
  await evaluate("mountImporter('above',2)");
  await waitFor("document.querySelectorAll('[data-destination]').length===2");
  await evaluate("document.querySelector('[data-next-stage]').click()");
  await processCurrent();
  await evaluate("document.querySelector('[data-next-stage]').click()");
  await waitFor("!!document.querySelector('[data-calibration-canvas]')");
  await clickText("Exclude this drawing");
  await evaluate("document.querySelector('[data-next-stage]').click()");
  await waitFor("!!document.querySelector('[data-import]')");
  check(
    "excluded drawing is clearly listed before import",
    await evaluate(
      "document.querySelector('[data-excluded-drawings]')?.textContent.includes('2')&&document.querySelectorAll('[data-import-actions] p').length===1",
    ),
  );
  await evaluate("mountImporter('above',2)");
  await waitFor("document.querySelectorAll('[data-destination]').length===2");
  await evaluate("document.querySelector('[data-next-stage]').click()");
  await waitFor("!!document.querySelector('[data-calibration-canvas]')");
  await clickText("Exclude this drawing");
  await evaluate("document.querySelector('[data-next-stage]').click()");
  await waitFor("document.querySelector('[data-review]')?.dataset.review.includes('2')");
  await processCurrent();
  await evaluate("document.querySelector('[data-next-stage]').click()");
  await waitFor("!!document.querySelector('[data-import]')");
  check("exclusion: confirmation retains the second floor elevation", await evaluate("document.querySelector('[data-preview-floor=\"Drawing 2\"]')?.textContent.includes('9.60')"));
  await evaluate("document.querySelector('[data-import]').click()");
  await waitFor("!!importedPlan");
  check("exclusion: imported elevation matches the confirmation", await evaluate("importedPlan.floors.some(f=>f.elevation===9.6)&&!importedPlan.floors.some(f=>f.elevation===6.4)"));
  await evaluate("mountImporter('first')");
  await waitFor("document.querySelectorAll('[data-destination]').length===1");
  await evaluate(
    "document.querySelector('[data-next-stage]').click();holdImportResult=true",
  );
  await processCurrent(false);
  await clickText("Back");
  await evaluate("document.querySelector('[data-next-stage]').click()");
  check(
    "navigation: Back during processing keeps the review mounted",
    await waitFor("!!document.querySelector('[data-working]')"),
    await evaluate("document.body.innerText.slice(0,900)"),
  );
  await clickText("Edit dimensions");
  await waitFor("!!document.querySelector('[data-calibration-canvas]')");
  check(
    "navigation: applied points and 90/40 survive Back and reopening",
    await evaluate(
      "document.querySelector('[aria-label=\"Length A-B\"]').value==='90'&&document.querySelector('[aria-label=\"Length C-D\"]').value==='40'&&document.querySelectorAll('[data-calibration-canvas] circle').length===4",
    ),
  );
  await setInput('[aria-label="Length A-B"]', "80");
  await evaluate(
    "document.querySelector('[data-apply-points]').click();holdImportResult=false",
  );
  check(
    "navigation: latest calibration replaces a stale job result",
    await waitFor(
      "lastImportRequest?.scale?.lengthM===80&&document.querySelector('[data-row-action]')?.textContent.startsWith('Ready')",
    ),
  );
  await clickText("Edit dimensions");
  await evaluate("document.querySelector('[data-next-stage]').click()");
  check(
    "navigation: editing an existing result requires applying dimensions",
    await evaluate(
      "!document.querySelector('[data-import]')&&document.querySelector('[aria-current=step]').textContent.includes('Dimensions and review')",
    ),
  );
  check("No page errors", errors.length === 0, errors.join(" | "));
} catch (e) {
  check("Browser regression", false, e.stack || e.message);
} finally {
  ws?.close();
  chrome.kill();
  writeFileSync(join(OUT, "results.json"), JSON.stringify(checks, null, 2));
}
if (checks.some((c) => !c.ok)) process.exitCode = 1;
