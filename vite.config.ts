import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { companionPort } from "./scripts/companion-port.mjs";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

// Two single-file pages: the MCP viewer (the default) and the browser editor. Only the editor uses React and Tailwind.
export default defineConfig(({ mode }) => {
  const editor = mode === "editor";
  return {
    root: path(editor ? "editor" : "mcp/viewer"),
    plugins: editor ? [react(), tailwindcss(), viteSingleFile()] : [viteSingleFile()],
    resolve: { alias: { "@": path("editor") } },
    assetsInclude: ["**/*.wasm"],
    define: { PORT_AT_BUILD: companionPort },
    build: {
      outDir: path("dist"),
      emptyOutDir: false,
      rollupOptions: editor ? { input: path("editor/editor.html") } : undefined,
    },
  };
});
