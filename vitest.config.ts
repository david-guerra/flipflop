import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  assetsInclude: ["**/*.wasm"],
  test: {
    include: ["**/*.test.ts"],
    exclude: [...configDefaults.exclude, ".claude/**", "local/**"],
    environment: "node",
  },
});
