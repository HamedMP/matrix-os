import { defineConfig } from "vite-plus";
import type { PackUserConfig } from "vite-plus/pack";

const shared: PackUserConfig = {
  format: "cjs",
  platform: "node",
  target: "node24",
  outDir: "dist-electron",
  clean: false,
  dts: false,
  hash: false,
  sourcemap: true,
  deps: { neverBundle: ["electron"] },
};

export default defineConfig({
  pack: [
    { ...shared, entry: { main: "src/main.ts" } },
    { ...shared, entry: { preload: "src/preload.ts" } },
    { ...shared, entry: { link: "src/link/process.ts" } },
  ],
});
