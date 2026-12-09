import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import { resolve } from "node:path";
import { rendererConfig } from "./renderer.config";

const port = Number(process.env.STUDIO_WEB_PORT ?? 0) || undefined;

export default defineConfig({
  main: {
    // herdr-core-client ships TypeScript source: bundle it rather than require it at runtime.
    plugins: [externalizeDepsPlugin({ exclude: ["zod", "@matrix-os/herdr-core-client"] })],
    build: { rollupOptions: { external: ["electron"], input: { index: resolve(__dirname, "src/main/index.ts") } } },
  },
  preload: {
    // A sandboxed preload cannot require sibling files or packages: one CJS entry with zod inside.
    plugins: [externalizeDepsPlugin({ exclude: ["zod", "@matrix-os/herdr-core-client"] })],
    build: {
      rollupOptions: {
        external: ["electron"],
        input: resolve(__dirname, "src/preload/index.ts"),
        output: { format: "cjs", entryFileNames: "index.cjs", inlineDynamicImports: true },
      },
    },
  },
  renderer: {
    ...rendererConfig(port ? { port } : {}),
    build: { outDir: resolve(__dirname, "out/renderer"), rollupOptions: { input: resolve(__dirname, "src/renderer/index.html") } },
  },
});
