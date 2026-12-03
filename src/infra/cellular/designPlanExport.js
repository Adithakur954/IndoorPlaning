import { downloadBlob } from "../../utils/sceneExport.js";

const SVG_STYLE_PROPERTIES = [
  "color", "display", "fill", "fill-opacity", "fill-rule", "filter",
  "font-family", "font-size", "font-style", "font-weight", "opacity",
  "paint-order", "stroke", "stroke-dasharray", "stroke-dashoffset",
  "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-opacity",
  "stroke-width", "text-anchor", "visibility",
];

export function designPlanFileName(projectName, extension) {
  const base = String(projectName || "Indoor Planner")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/g, "")
    .trim() || "Indoor Planner";
  return `${base}-design-plan.${extension}`;
}

function svgSnapshot(source) {
  const clone = source.cloneNode(true);
  const originals = [source, ...source.querySelectorAll("*")];
  const copies = [clone, ...clone.querySelectorAll("*")];
  for (let i = 0; i < originals.length; i++) {
    const computed = getComputedStyle(originals[i]);
    for (const property of SVG_STYLE_PROPERTIES) {
      const value = computed.getPropertyValue(property);
      if (value) copies[i].style.setProperty(property, value);
    }
  }
  const width = Number(source.getAttribute("width")) || source.getBoundingClientRect().width;
  const height = Number(source.getAttribute("height")) || source.getBoundingClientRect().height;
  if (!(width > 0 && height > 0)) throw Error("The design plan has no printable area.");
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  clone.setAttribute("viewBox", `0 0 ${width} ${height}`);
  clone.setAttribute("preserveAspectRatio", "xMinYMin meet");
  clone.style.setProperty("background", "#fff");
  return { blob: new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml;charset=utf-8" }), width, height };
}

async function renderPng(svg) {
  const snapshot = svgSnapshot(svg);
  const url = URL.createObjectURL(snapshot.blob);
  try {
    const image = new Image();
    image.src = url;
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(Error("The design plan could not be rendered for export."));
    });
    const scale = Math.min(3, 14000 / snapshot.width, 14000 / snapshot.height, Math.sqrt(48_000_000 / (snapshot.width * snapshot.height)));
    const width = Math.max(1, Math.round(snapshot.width * scale));
    const height = Math.max(1, Math.round(snapshot.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw Error("Image export is unavailable in this window.");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    const png = await new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(Error("The design plan image could not be created.")), "image/png"));
    return { png, width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function exportDesignPlan(svg, projectName, format) {
  if (!svg || !["png", "pdf"].includes(format)) throw Error("Choose a valid design plan export format.");
  const { png, width, height } = await renderPng(svg);
  if (format === "png") {
    downloadBlob(png, designPlanFileName(projectName, "png"));
    return;
  }
  const { PDFDocument } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${projectName || "Indoor Planner"} - Design Plan`);
  pdf.setSubject("Cellular design plan schematic");
  const image = await pdf.embedPng(new Uint8Array(await png.arrayBuffer()));
  const scale = 1400 / Math.max(width, height);
  const pageWidth = width * scale;
  const pageHeight = height * scale;
  const page = pdf.addPage([pageWidth, pageHeight]);
  page.drawImage(image, { x: 0, y: 0, width: pageWidth, height: pageHeight });
  downloadBlob(new Blob([await pdf.save()], { type: "application/pdf" }), designPlanFileName(projectName, "pdf"));
}
