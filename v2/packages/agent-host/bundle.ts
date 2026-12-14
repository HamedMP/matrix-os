import { join } from "node:path";
import { Rolldown } from "vite-plus/pack";

const bundle = await Rolldown.rolldown({ input: join(import.meta.dirname, "src/main.ts"), platform: "node" });
try {
  await bundle.write({
    file: process.argv[2] ?? join(import.meta.dirname, "dist/agent-host"),
    format: "esm",
    codeSplitting: false,
    minify: true,
  });
} finally {
  await bundle.close();
}
