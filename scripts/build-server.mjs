import { build } from "esbuild";
import { companionPort } from "./companion-port.mjs";

await build({
  entryPoints: ["mcp/stdio.ts"],
  outfile: "dist/stdio.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  define: { PORT_AT_BUILD: String(companionPort) },
  loader: { ".wasm": "binary" },
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
});
