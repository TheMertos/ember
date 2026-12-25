import { build } from "esbuild";
import path from "node:path";
const root = path.resolve(import.meta.dirname, "..");
await build({
  entryPoints: { mcp: path.join(root, "src/mcp/main.ts"), admin: path.join(root, "src/admin/main.ts") },
  outdir: path.join(root, "dist"),
  outExtension: { ".js": ".mjs" },
  bundle: true, platform: "node", format: "esm", target: "node24", sourcemap: false,
  alias: { "@": path.join(root, "src") },
  external: ["better-sqlite3"],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: "warning",
});
