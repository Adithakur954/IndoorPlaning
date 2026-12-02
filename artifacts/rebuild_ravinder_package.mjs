import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { bundleCustomerViewer } from '../scripts/customer-viewer-plugin.mjs';
import { viewerHtml } from '../src/infra/export/viewerHtml.js';
import { rfDistributionPdf } from '../src/infra/cellular/reportPdf.js';

const root = path.resolve('artifacts/ravinder-package');
const glbPath = path.join(root, '05_3D_Model/Building_Model.glb');
const pdfPath = path.join(root, '01_Design_Plans/ravinder_plan-design-report.pdf');
const workbookPath = path.join(root, '04_Link_Budget/ravinder_plan-link-budget.xlsx');
const read = (p) => fs.readFile(p);

function readGlb(bytes) {
  const jsonLength = bytes.readUInt32LE(12);
  const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + jsonLength));
  let offset = 20 + jsonLength;
  const chunks = [];
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32LE(offset), type = bytes.readUInt32LE(offset + 4);
    chunks.push({ type, bytes: bytes.subarray(offset + 8, offset + 8 + length) });
    offset += 8 + length;
  }
  return { gltf, chunks };
}
function writeGlb(gltf, chunks) {
  const json = Buffer.from(JSON.stringify(gltf));
  const paddedJson = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
  const bin = chunks.find((c) => c.type === 0x004e4942)?.bytes || Buffer.alloc(0);
  const paddedBin = Buffer.concat([bin, Buffer.alloc((4 - bin.length % 4) % 4)]);
  const total = 12 + 8 + paddedJson.length + 8 + paddedBin.length;
  const head = Buffer.alloc(12); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(total, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(paddedJson.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(paddedBin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, jh, paddedJson, bh, paddedBin]);
}
function pdfStrings(pdf, pages) {
  const found = new Map();
  for (const pageIndex of pages) {
    const content = pdf.context.lookup(pdf.getPage(pageIndex).node.Contents());
    for (let i = 0; i < content.size(); i++) {
      const stream = pdf.context.lookup(content.get(i));
      const filter = stream.dict.get(PDFName.of('Filter'))?.toString();
      const bytes = filter === '/FlateDecode' ? zlib.inflateSync(stream.contents) : stream.contents;
      const text = bytes.toString('latin1');
      for (const match of text.matchAll(/<([0-9A-Fa-f]*)>\s*Tj/g)) {
        const value = Buffer.from(match[1], 'hex').toString('latin1');
        if (value) found.set(Symbol(), value);
      }
    }
  }
  return [...found.values()];
}
function pdfLabelMap(pdf, names) {
  const map = new Map();
  for (let pageIndex = 6; pageIndex < 14; pageIndex++) {
    const content = pdf.context.lookup(pdf.getPage(pageIndex).node.Contents());
    const strings = [];
    for (let i = 0; i < content.size(); i++) {
      const stream = pdf.context.lookup(content.get(i));
      const filter = stream.dict.get(PDFName.of('Filter'))?.toString();
      const bytes = filter === '/FlateDecode' ? zlib.inflateSync(stream.contents) : stream.contents;
      for (const match of bytes.toString('latin1').matchAll(/<([0-9A-Fa-f]*)>\s*Tj/g)) strings.push(Buffer.from(match[1], 'hex').toString('latin1'));
    }
    for (let i = 0; i < strings.length; i++) if (names.has(strings[i]) && !map.has(strings[i])) map.set(strings[i], strings.slice(i + 1, i + 3));
  }
  return map;
}

const originalGlb = await read(glbPath);
const { gltf, chunks } = readGlb(originalGlb);
const equipmentNodes = gltf.nodes.filter((node) => node.extras?.kind === 'equipment');
const byId = new Map(equipmentNodes.map((node) => [node.extras.id, node.extras]));
const byName = new Map(equipmentNodes.map((node) => [node.extras.name, node.extras]));
if (byId.size !== 261 || byName.size !== 261) throw Error(`Unexpected equipment inventory: ids=${byId.size}, names=${byName.size}`);

const sourceArchive = await JSZip.loadAsync(await read('C:/Users/HP/Downloads/ravinder_plan-cellular-reports.zip'));
const originalPdf = await PDFDocument.load(await sourceArchive.file('01_Design_Plans/ravinder_plan-design-report.pdf').async('nodebuffer'));
if (originalPdf.getPageCount() !== 35) throw Error(`Expected the referenced 35-page PDF; got ${originalPdf.getPageCount()}`);
const labels = pdfLabelMap(originalPdf, new Set(byName.keys()));

const book = new ExcelJS.Workbook();
await book.xlsx.readFile(workbookPath);
const detail = book.getWorksheet('Detailed path steps');
const catalogByPart = new Map(), specById = new Map();
for (let row = 5; row <= detail.rowCount; row++) {
  const v = detail.getRow(row).values;
  const id = v[8], category = v[10], catalogId = v[11], modelName = v[13];
  if (!id || !category || !catalogId) continue;
  const spec = { category, catalogId, displayName: modelName || null };
  if (category === 'coupler' && String(v[18]).toLowerCase() === 'tap' && Number.isFinite(Number(v[22]))) spec.couplingDb = Number(v[22]);
  const existing = specById.get(id) || spec;
  if (spec.couplingDb != null) existing.couplingDb = Math.max(existing.couplingDb || 0, spec.couplingDb);
  if (!existing.displayName && spec.displayName) existing.displayName = spec.displayName;
  specById.set(id, existing);
  const part = catalogByPart.get(catalogId) || { ...spec };
  if (spec.couplingDb != null) part.couplingDb = Math.max(part.couplingDb || 0, spec.couplingDb);
  catalogByPart.set(catalogId, part);
}

const portsByEquipment = new Map();
const portPattern = /\b(IN|OUT)\s+([^:;]+):\s*([^;]+)/g;
for (const e of byId.values()) {
  const ports = Array.isArray(e.portConnections) ? e.portConnections.map(({ direction, port, equipmentId }) => ({ direction, port, equipmentId }))
    : [...String(e.ports || '').matchAll(portPattern)].map((m) => ({ direction: m[1], port: m[2].trim(), equipmentId: m[3].trim() }));
  portsByEquipment.set(e.id, ports);
}
const typeFor = { antenna: 'cellular', 'panel-antenna': 'cellular', source: 'das', splitter: 'das', coupler: 'das', combiner: 'das', riser: 'das' };
const dasTypeFor = { source: 'source', splitter: 'splitter', coupler: 'coupler', combiner: 'combiner', riser: 'riser' };
const nodes = equipmentNodes.map(({ extras: e }) => {
  const category = e.deviceType;
  const item = { id: e.id, name: e.name, kind: typeFor[category] || 'das', floorId: e.floorId, floorName: e.floor,
    dasType: dasTypeFor[category] || undefined, partId: e.model || undefined, sectorId: e.sector || undefined,
    antennaModelId: category === 'panel-antenna' ? 'panel' : category === 'antenna' ? 'omni' : undefined };
  if (category === 'splitter') {
    const text = labels.get(e.name)?.[0] || '';
    const ways = Number(/(\d+)-way splitter/i.exec(text)?.[1]);
    if (ways) item.partId = item.partId || 'splitter-' + ways;
  }
  return item;
});
const nodeMap = new Map(nodes.map((node) => [node.id, node]));
const edges = gltf.nodes.filter((node) => node.extras?.kind === 'cable').map((node, i) => {
  const e = node.extras; const fromNode = byName.get(e.from), toNode = byName.get(e.to);
  if (!fromNode || !toNode) throw Error(`Cable ${e.id} has unresolved named endpoint ${e.from} -> ${e.to}`);
  const fromPort = (portsByEquipment.get(fromNode.id) || []).find((p) => p.direction === 'OUT' && p.equipmentId === toNode.id);
  const toPort = (portsByEquipment.get(toNode.id) || []).find((p) => p.direction === 'IN' && p.equipmentId === fromNode.id);
  return { id: e.id, from: fromNode.id, to: toNode.id, fromNode: nodeMap.get(fromNode.id), toNode: nodeMap.get(toNode.id), port: fromPort?.port || toPort?.port || null,
    length: Number(e.linkBudgetLengthM ?? e.routeLengthM), estimated: Boolean(e.estimated), label: e.cable || 'Feeder cable', cableId: e.cable || 'Feeder cable' };
});
const catalogue = { antennas: {}, splitters: {}, couplers: {}, inline: {}, risers: {}, cables: {} };
for (const { extras: e } of equipmentNodes) {
  const type = e.deviceType, part = specById.get(e.id) || catalogByPart.get(e.model) || {};
  if (type === 'antenna' || type === 'panel-antenna') catalogue.antennas[type === 'panel-antenna' ? 'panel' : 'omni'] = { name: e.type, type: type === 'panel-antenna' ? 'panel' : 'omni' };
  if (type === 'splitter') {
    const ways = Number(/(\d+)-way splitter/i.exec(labels.get(e.name)?.[0] || '')?.[1]);
    if (ways) catalogue.splitters[e.model] = { name: `${ways}-way splitter`, ways };
  }
  if (type === 'coupler') catalogue.couplers[e.model] = { name: part.displayName || e.type, couplingDb: part.couplingDb };
  if (type === 'combiner') {
    const config = /(\d+)\s*[x×]\s*(\d+)/i.exec(part.displayName || '');
    catalogue.inline[e.model] = { name: part.displayName || e.type, inputs: Number(config?.[1]) || null, outputs: Number(config?.[2]) || null };
  }
  if (type === 'riser') catalogue.risers[e.model] = { name: e.name };
}
for (const edge of edges) catalogue.cables[edge.cableId] = { name: edge.label };

// Enrich real GLB extras using saved report/catalogue values; retain UUIDs in structured metadata.
for (const node of equipmentNodes) {
  const e = node.extras, category = e.deviceType, spec = specById.get(e.id) || catalogByPart.get(e.model) || {};
  const pdfLabel = labels.get(e.name)?.[0] || '';
  if (category === 'splitter') e.displayName = /(\d+-way splitter)/i.exec(pdfLabel)?.[1] || e.type;
  else if (category === 'coupler' && Number.isFinite(spec.couplingDb)) e.displayName = `${spec.couplingDb} dB directional coupler`;
  else if (category === 'combiner') e.displayName = spec.displayName || e.type;
  else if (category === 'source') e.displayName = `BTS source${/sector\s*\d+/i.exec(e.name)?.[0] ? ' | ' + /sector\s*\d+/i.exec(e.name)[0] : ''}`;
  else e.displayName = e.type;
  if (category === 'splitter') e.outputCount = Number(/(\d+)-way splitter/i.exec(pdfLabel)?.[1]) || null;
  if (category === 'coupler' && Number.isFinite(spec.couplingDb)) e.couplingDb = spec.couplingDb;
  if (category === 'combiner') {
    const config = /(\d+)\s*[x×]\s*(\d+)/i.exec(spec.displayName || '');
    if (config) { e.configuration = `${config[1]} inputs / ${config[2]} outputs`; e.inputCount = Number(config[1]); e.outputCount = Number(config[2]); }
  }
  const connected = (portsByEquipment.get(e.id) || []).map((p) => ({ ...p, equipmentName: byId.get(p.equipmentId)?.name || p.equipmentId }));
  if (connected.length) {
    e.ports = connected.map((p) => `${p.direction} ${p.port}: ${p.equipmentName}`).join('; ');
    e.portConnections = connected;
  }
}
let cableNumber = 0;
for (const node of gltf.nodes) if (node.extras?.kind === 'cable') node.extras.reportCableId = `RF-C${String(++cableNumber).padStart(3, '0')}`;
const updatedGlb = writeGlb(gltf, chunks);
await fs.writeFile(glbPath, updatedGlb);
execFileSync('python', ['artifacts/render_customer_glb.py'], { stdio: 'inherit' });

const floors = gltf.nodes.filter((node) => node.extras?.kind === 'floor').map((node) => ({ id: node.extras.floorId, name: node.extras.name, elevation: node.extras.elevation }));
const reportData = { name: 'ravinder_plan', nodes: new Map(nodes.map((node) => [node.id, node])), cables: edges, floors, plan: { designPlan: { feedColors: {} }, cellular: { catalogue } },
  settings: { company: '', designer: '', address: '' },
  meta: { projectName: 'ravinder_plan', revision: 'A', pageSize: 'A4', documentRef: null }, scope: { kind: 'building', label: 'Whole building' } };
const schematicBytes = await rfDistributionPdf(reportData);
const schematic = await PDFDocument.load(schematicBytes);
console.log('Updated RF source sheets:', schematic.getPageCount() - 1, '(excluding the helper document-control page)');

// Build the corrected 40-page PDF from the immutable original non-target pages,
// current source-generated RF sheets and measured floor views from the actual GLB.
const finalPdf = await PDFDocument.create();
const copy = async (source, indices) => { const pages = await finalPdf.copyPages(source, indices); pages.forEach((page) => finalPdf.addPage(page)); };
await copy(originalPdf, [0, 1, 2, 3, 4, 5]);
await copy(schematic, Array.from({ length: schematic.getPageCount() - 1 }, (_, i) => i + 1));
const imageDir = path.resolve('artifacts/ravinder-floor-views');
const font = await finalPdf.embedFont(StandardFonts.Helvetica); const bold = await finalPdf.embedFont(StandardFonts.HelveticaBold);
for (const floor of floors) {
  const key = floor.name.replaceAll(' ', '_'); const imageBytes = await read(path.join(imageDir, `${key}.png`)); const image = await finalPdf.embedPng(imageBytes);
  const page = finalPdf.addPage([842, 595]);
  page.drawText(`${floor.name} | 3D design overview`, { x: 34, y: 551, size: 20, font: bold, color: rgb(0.12, 0.22, 0.24) });
  page.drawText('Actual saved building and RF geometry rendered from Building_Model.glb', { x: 34, y: 527, size: 9, font, color: rgb(0.23, 0.34, 0.32) });
  const scale = Math.min(774 / image.width, 452 / image.height); const w = image.width * scale, h = image.height * scale;
  page.drawImage(image, { x: (842 - w) / 2, y: 62 + (452 - h) / 2, width: w, height: h });
}
await copy(originalPdf, Array.from({ length: 10 }, (_, i) => i + 25));
const generatedAt = new Date().toISOString();
const totalPages = finalPdf.getPageCount();
for (const [i, page] of finalPdf.getPages().entries()) {
  const { width } = page.getSize();
  page.drawRectangle({ x: 0, y: 0, width, height: 47, color: rgb(1, 1, 1) });
  page.drawLine({ start: { x: 34, y: 45 }, end: { x: width - 34, y: 45 }, thickness: 0.6, color: rgb(0.08, 0.42, 0.36) });
  page.drawText('ravinder_plan', { x: 34, y: 28, size: 9, font: bold, color: rgb(0.12, 0.22, 0.24) });
  page.drawText(`Whole building | Revision A | Snapshot 104dfa32092ecf | Updated ${generatedAt}`, { x: 34, y: 15, size: 7, font, color: rgb(0.12, 0.22, 0.24) });
  page.drawText(`Page ${i + 1} / ${totalPages}`, { x: width - 100, y: 21, size: 8, font, color: rgb(0.12, 0.22, 0.24) });
}
const finalPdfBytes = await finalPdf.save();
await fs.writeFile(pdfPath, finalPdfBytes);

const viewerScript = await bundleCustomerViewer();
const html = viewerHtml({ title: 'ravinder_plan | Interactive 3D RF Viewer', viewerScript, glb: updatedGlb, footer: 'Offline viewer | Snapshot 104dfa32092ecf | Generated ' + generatedAt });
const htmlPath = path.join(root, '05_3D_Model/Interactive_3D_Viewer.html');
await fs.writeFile(htmlPath, html, 'utf8');

const manifestPath = path.join(root, 'Report_Manifest.json');
const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
manifest.exportedAt = generatedAt;
manifest.model3d.glbBytes = updatedGlb.length;
manifest.model3d.displayLabels = true;
manifest.model3d.equipmentObjects = equipmentNodes.length;
manifest.checksums['01_Design_Plans/ravinder_plan-design-report.pdf'] = (await import('node:crypto')).createHash('sha256').update(finalPdfBytes).digest('hex');
manifest.checksums['05_3D_Model/Building_Model.glb'] = (await import('node:crypto')).createHash('sha256').update(updatedGlb).digest('hex');
manifest.checksums['05_3D_Model/Interactive_3D_Viewer.html'] = (await import('node:crypto')).createHash('sha256').update(html).digest('hex');
await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

const zip = new JSZip();
async function addTree(folder, prefix = '') {
  for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name), relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) await addTree(full, relative);
    else zip.file(relative, await fs.readFile(full));
  }
}
await addTree(root);
const out = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
const outPath = path.resolve('artifacts/ravinder_plan-cellular-reports-fixed.zip');
await fs.writeFile(outPath, out);
console.log(`PDF pages: ${totalPages}; PDF bytes: ${finalPdfBytes.length}; GLB bytes: ${updatedGlb.length}; HTML bytes: ${Buffer.byteLength(html)}; package: ${outPath}`);
