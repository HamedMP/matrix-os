import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: { include: ["packages/ui/src/studio/library/pages/*.test.{ts,tsx}"] },
});
