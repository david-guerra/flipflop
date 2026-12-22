import { build } from "esbuild";

await build({
  entryPoints: ["server/src/stdio.ts"],
  outfile: "dist/stdio.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  loader: { ".wasm": "binary" },
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
});
