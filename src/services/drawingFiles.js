// Drawing files in the browser for the multi-floor import: small thumbnails,
// sizes, and the picture kept with the plan, without holding every
// full-resolution drawing in memory at once.
//
// Resolutions (see docs/MULTI_FLOOR_IMAGE_IMPORT.md):
//   thumbnail       220 px longest side, JPEG, for the lists
//   calibration     the worker's 1800 px preview (PDF pages), or the picture itself
//   reconstruction  the original file, read by the worker (PDF pages at 200 dpi, working size up to 4000 px)
//   plan picture    2400 px longest side, WebP 0.85, stored with the project

export const LIMITS = {
  maxFileBytes: 60 * 1024 * 1024, // the worker upload limit
  maxDrawings: 40, // drawings in one batch (the server queue holds 40)
  thumbnailSide: 220,
  previewSide: 1800,
  pictureSide: 2400,
  pictureQuality: 0.85,
  concurrency: 2, // drawings read at the same time (the worker runs two by default)
};

export const ACCEPT = "image/png,image/jpeg,application/pdf,.png,.jpg,.jpeg,.pdf";
const EXT = /\.(png|jpe?g|pdf)$/i;

/** Files that can be imported, and the reasons the others cannot. */
export function screenFiles(files) {
  const ok = [];
  const rejected = [];
  for (const file of files) {
    if (!EXT.test(file.name)) rejected.push({ name: file.name, reason: "not a PNG, JPG or PDF" });
    else if (!file.size) rejected.push({ name: file.name, reason: "the file is empty" });
    else if (file.size > LIMITS.maxFileBytes) rejected.push({ name: file.name, reason: "larger than 60 MB" });
    else ok.push(file);
  }
  return { ok, rejected };
}

export const isPdf = (file) => /\.pdf$/i.test(file?.name || "") || file?.type === "application/pdf";

async function bitmapOf(source) {
  if (typeof source === "string") {
    const response = await fetch(source);
    if (!response.ok) throw new Error("Could not load the drawing.");
    return createImageBitmap(await response.blob());
  }
  return createImageBitmap(source);
}

/**
 * The picture turned by 0 / 90 / 180 / 270 degrees (clockwise) and brought down
 * to `maxSide`, as a data URL. Returns { url, width, height } (pixels of the result).
 */
export async function raster(source, { rotate = 0, maxSide = LIMITS.pictureSide, type = "image/webp", quality = LIMITS.pictureQuality } = {}) {
  const bitmap = await bitmapOf(source);
  try {
    const quarter = ((Number(rotate) || 0) % 360 + 360) % 360;
    const side = quarter === 90 || quarter === 270;
    const w0 = side ? bitmap.height : bitmap.width;
    const h0 = side ? bitmap.width : bitmap.height;
    const k = Math.min(1, maxSide / Math.max(w0, h0));
    const width = Math.max(1, Math.round(w0 * k));
    const height = Math.max(1, Math.round(h0 * k));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.rotate((quarter * Math.PI) / 180);
    const dw = (side ? height : width), dh = (side ? width : height);
    ctx.drawImage(bitmap, -dw / 2, -dh / 2, dw, dh);
    const url = canvas.toDataURL(type, quality);
    canvas.width = canvas.height = 0; // free the pixels now
    return { url, width, height };
  } finally {
    bitmap.close?.();
  }
}

/** Pixel size and a small thumbnail of a picture file (the full picture is not kept). */
export async function readPictureFile(file) {
  const bitmap = await createImageBitmap(file);
  const pixelWidth = bitmap.width, pixelHeight = bitmap.height;
  bitmap.close?.();
  const thumb = await raster(file, { maxSide: LIMITS.thumbnailSide, type: "image/jpeg", quality: 0.8 });
  return { pixelWidth, pixelHeight, thumbUrl: thumb.url };
}

/** Pages written as "1-3, 5, 8-9" (1-based) -> sorted 0-based page indices within count. */
export function parsePageRange(text, count) {
  const pages = new Set();
  for (const part of String(text || "").split(/[,;\s]+/).filter(Boolean)) {
    const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part);
    if (!m) throw new Error(`"${part}" is not a page or a range of pages.`);
    const a = +m[1], b = m[2] ? +m[2] : a;
    if (a < 1 || b < a || b > count) throw new Error(`Pages ${part} are not in this document (1-${count}).`);
    for (let p = a; p <= b; p += 1) pages.add(p - 1);
  }
  return [...pages].sort((x, y) => x - y);
}
