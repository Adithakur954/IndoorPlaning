import fs from 'node:fs/promises';
import zlib from 'node:zlib';
import path from 'node:path';
import { PDFDocument, PDFName } from 'pdf-lib';

const file = 'artifacts/ravinder-package/01_Design_Plans/ravinder_plan-design-report.pdf';
const out = path.resolve('artifacts/rf-sheet-contact.html');
const pdf = await PDFDocument.load(await fs.readFile(file));
const dims = pdf.getPage(6).getSize();
const multiply = (a, b) => [
  a[0]*b[0]+a[2]*b[1], a[1]*b[0]+a[3]*b[1], a[0]*b[2]+a[2]*b[3], a[1]*b[2]+a[3]*b[3],
  a[0]*b[4]+a[2]*b[5]+a[4], a[1]*b[4]+a[3]*b[5]+a[5],
];
const point = (m, x, y) => [m[0]*x+m[2]*y+m[4], m[1]*x+m[3]*y+m[5]];
const color = (a) => `rgb(${a.slice(0,3).map(x=>Math.round(Math.max(0,Math.min(1,+x))*255)).join(',')})`;
function renderPage(pageIndex) {
  const arr = pdf.context.lookup(pdf.getPage(pageIndex).node.Contents());
  let source = '';
  for (let i=0;i<arr.size();i++) { const stream=pdf.context.lookup(arr.get(i)); const f=stream.dict.get(PDFName.of('Filter'))?.toString(); const b=f==='/FlateDecode'?zlib.inflateSync(stream.contents):stream.contents; source+=b.toString('latin1')+'\n'; }
  const tokens = source.match(/<[^>]*>|\[[^\]]*\]|\/[A-Za-z0-9_.+-]+|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[Ee][-+]?\d+)?|[A-Za-z*]+/g)||[];
  const stack=[]; let ctm=[1,0,0,1,0,0], stroke='#000', fill='#000', lw=1, dash='', fontSize=10, fontName='Helvetica', tm=[1,0,0,1,0,0], lead=12;
  const saved=[]; let pathOps='', output=[];
  const flush=(op)=>{if(pathOps){output.push(`<path d="${pathOps}" fill="${op.includes('f')?fill:'none'}" stroke="${op.includes('S')||op.includes('B')?stroke:'none'}" stroke-width="${lw}" stroke-dasharray="${dash}"/>`);pathOps='';}};
  for(const token of tokens){
    const isNumber=/^[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[Ee][-+]?\d+)?$/.test(token);
    if(isNumber||token.startsWith('/')||token.startsWith('<')||token.startsWith('[')){stack.push(token);continue;}
    const nums=stack.filter(x=>/^[-+\d.]/.test(x)&&!x.startsWith('/')).map(Number);
    if(token==='q'){saved.push({ctm:[...ctm],stroke,fill,lw,dash,fontSize,fontName,tm:[...tm],lead});}
    else if(token==='Q'){flush('');const s=saved.pop();if(s)({ctm,stroke,fill,lw,dash,fontSize,fontName,tm,lead}=s);}
    else if(token==='cm'&&nums.length>=6)ctm=multiply(ctm,nums.slice(-6));
    else if(token==='RG'||token==='rg'){const vals=stack.slice(-3).map(Number);if(token==='RG')stroke=color(vals);else fill=color(vals);}
    else if(token==='G'||token==='g'){const v=Number(stack.at(-1));if(token==='G')stroke=color([v,v,v]);else fill=color([v,v,v]);}
    else if(token==='w')lw=Number(stack.at(-1));
    else if(token==='d'){const arrTok=stack.at(-2)||'[]';dash=arrTok==='[]'?'':arrTok.replace(/[\[\]]/g,'').replace(/\s+/g,',');}
    else if(token==='m'&&nums.length>=2){const p=point(ctm,...nums.slice(-2));pathOps+=`${pathOps?' ':''}M${p[0]},${dims.height-p[1]}`;}
    else if(token==='l'&&nums.length>=2){const p=point(ctm,...nums.slice(-2));pathOps+=` L${p[0]},${dims.height-p[1]}`;}
    else if(token==='c'&&nums.length>=6){const q=nums.slice(-6);const p1=point(ctm,q[0],q[1]),p2=point(ctm,q[2],q[3]),p3=point(ctm,q[4],q[5]);pathOps+=` C${p1[0]},${dims.height-p1[1]} ${p2[0]},${dims.height-p2[1]} ${p3[0]},${dims.height-p3[1]}`;}
    else if(token==='h')pathOps+=' Z';
    else if(token==='re'&&nums.length>=4){const [x,y,w,h]=nums.slice(-4),p1=point(ctm,x,y),p2=point(ctm,x+w,y),p3=point(ctm,x+w,y+h),p4=point(ctm,x,y+h);pathOps+=` M${p1[0]},${dims.height-p1[1]} L${p2[0]},${dims.height-p2[1]} L${p3[0]},${dims.height-p3[1]} L${p4[0]},${dims.height-p4[1]} Z`;}
    else if(['S','s','f','F','f*','B','B*','b','b*'].includes(token))flush(token);
    else if(token==='BT'){tm=[1,0,0,1,0,0];}
    else if(token==='Tf'){fontName=stack.at(-2);fontSize=Number(stack.at(-1));}
    else if(token==='TL')lead=Number(stack.at(-1));
    else if(token==='Tm'&&nums.length>=6)tm=nums.slice(-6);
    else if(token==='Td'&&nums.length>=2)tm=multiply(tm,[1,0,0,1,nums.at(-2),nums.at(-1)]);
    else if(token==='T*')tm=multiply(tm,[1,0,0,1,0,-lead]);
    else if(token==='Tj'){
      const h=stack.at(-1);if(h?.startsWith('<')){const bytes=Buffer.from(h.slice(1,-1),'hex');const text=bytes.toString('latin1').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const p=point(ctm,tm[4],tm[5]);const bold=/Bold/.test(fontName);output.push(`<text x="${p[0]}" y="${dims.height-p[1]}" font-family="Arial, sans-serif" font-size="${fontSize}" font-weight="${bold?700:400}" fill="${fill}">${text}</text>`);}
    }
    stack.length=0;
  }
  flush('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dims.width} ${dims.height}" width="842" height="595" style="background:white"><g>${output.join('')}</g></svg>`;
}
const pages=Array.from({length:13},(_,i)=>`<article><header>RF sheet ${i+1} · PDF page ${i+7}</header>${renderPage(i+6)}</article>`);
const html=`<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:8px;background:#e9efed;font:12px Arial;display:grid;grid-template-columns:repeat(4,1fr);gap:8px}article{background:white;border:1px solid #a8b8b4}header{padding:4px;color:#183e3a}svg{display:block;width:100%;height:auto}</style>${pages.join('')}`;
await fs.writeFile(out,html);
console.log(`Rendered vector contact sheet with ${pages.length} RF pages: ${out}`);
