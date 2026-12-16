// The blackboard eval lane (run.eval.ts): live model, manual only. The unit
// lane (vitest.config.ts, *.test.ts) never collects *.eval.ts.
import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  root: path.resolve(__dirname, "../.."),
  test: {
    include: ["tests/blackboard-evals/**/*.eval.ts"],
    testTimeout: 60 * 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
