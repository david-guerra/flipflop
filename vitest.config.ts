import { defineConfig } from "vitest/config";

export default defineConfig({
  assetsInclude: ["**/*.wasm"],
  test: {
    include: ["ui/src/**/*.test.ts"],
    environment: "node",
  },
});
