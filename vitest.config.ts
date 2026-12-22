import { defineConfig } from "vitest/config";

export default defineConfig({
  assetsInclude: ["**/*.wasm"],
  test: {
    include: ["**/*.test.ts"],
    environment: "node",
  },
});
