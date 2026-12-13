import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["packages/ui/src/studio/library/keys/*.test.{ts,tsx}"] },
});
