// SHA-256 of export files (Web Crypto: browsers and Node 20+).

const bytesOf = async (data) => {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof Blob !== "undefined" && data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
  if (typeof data === "string") return new TextEncoder().encode(data);
  throw Error("Unsupported data for a checksum.");
};

export async function sha256Hex(data) {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", await bytesOf(data));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
