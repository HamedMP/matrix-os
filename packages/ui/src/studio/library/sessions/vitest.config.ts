import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["packages/ui/src/studio/library/sessions/*.test.{ts,tsx}"] },
});
