import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import { resolve } from "node:path";
import { rendererConfig } from "./renderer.config";

const port = Number(process.env.STUDIO_WEB_PORT ?? 0) || undefined;

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ["zod"] })],
    build: { rollupOptions: { external: ["electron"], input: { index: resolve(__dirname, "src/main/index.ts") } } },
  },
  preload: {
    // A sandboxed preload cannot require sibling files: one CJS entry, no shared chunks.
    plugins: [externalizeDepsPlugin()],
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
