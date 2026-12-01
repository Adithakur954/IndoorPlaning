// Bundles the standalone customer viewer (src/viewer/customerViewer.js plus
// Three.js, OrbitControls and GLTFLoader) into one minified IIFE script with
// esbuild, and serves it to the app as the virtual module
// "virtual:customer-viewer" (default export: the script text). The export
// inlines it into Interactive_3D_Viewer.html, so the page needs no network.
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const ENTRY = fileURLToPath(new URL("../src/viewer/customerViewer.js", import.meta.url));
const ID = "virtual:customer-viewer";

export async function bundleCustomerViewer() {
  const out = await build({
    entryPoints: [ENTRY],
    bundle: true,
    format: "iife",
    minify: true,
    write: false,
    legalComments: "inline",
    target: "es2020",
    logLevel: "silent",
  });
  return out.outputFiles[0].text;
}

export default function customerViewerPlugin() {
  let cached = null;
  return {
    name: "customer-viewer",
    resolveId: (id) => (id === ID ? `\0${ID}` : null),
    async load(id) {
      if (id !== `\0${ID}`) return null;
      this.addWatchFile(ENTRY);
      cached ??= await bundleCustomerViewer();
      return `export default ${JSON.stringify(cached)};`;
    },
    handleHotUpdate({ file }) {
      if (file.replace(/\\/g, "/").endsWith("src/viewer/customerViewer.js")) cached = null;
    },
  };
}
