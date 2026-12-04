// Node module hooks for tests that render components: .jsx is compiled with
// esbuild (Vite's own compiler), stylesheets load as empty modules.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

export async function load(url, context, next) {
  if (url.endsWith(".css")) return { format: "module", source: "export default {};", shortCircuit: true };
  if (!url.endsWith(".jsx")) return next(url, context);
  const code = await readFile(fileURLToPath(url), "utf8");
  const out = await transform(code, { loader: "jsx", jsx: "automatic", format: "esm", sourcefile: fileURLToPath(url) });
  return { format: "module", source: out.code, shortCircuit: true };
}
