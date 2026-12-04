// Import this first, then import .jsx components dynamically (await import()).
import { register } from "node:module";

register("./jsxHooks.mjs", import.meta.url);
