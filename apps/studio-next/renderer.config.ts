import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { searchForWorkspaceRoot, type UserConfig } from "vite";

/**
 * One renderer config for both hosts: Electron (electron-vite) and the plain
 * web page used for captures (vite.web.config.ts). The renderer always talks to
 * its own origin; this dev server forwards Matrix paths to the dev door, so the
 * renderer code is the same in Electron and in the browser.
 */
export const DOOR_URL = process.env.STUDIO_DOOR_URL ?? "http://localhost:4781";
const MATRIX_PATHS = ["/api", "/vm", "/ws", "/files", "/apps"];

// pnpm's global virtual store links packages from outside the checkout; let the
// dev server read the bundled font files there and nothing else.
const FONT_PACKAGES = ["@fontsource-variable/geist", "@fontsource-variable/geist-mono"];
function fontPackageDirs(): string[] {
  return FONT_PACKAGES.flatMap((name) => {
    try {
      return [realpathSync(resolve(__dirname, "node_modules", name))];
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  });
}

export function rendererConfig(options: { port?: number } = {}): UserConfig {
  // The gateway denies /api/v1 calls from an Origin it doesn't serve (403 "denied"), and the web page's
  // origin is 127.0.0.1:53xx. Dev only: the proxy presents the door's own origin instead.
  const origin = new URL(DOOR_URL).origin;
  const proxy = Object.fromEntries(MATRIX_PATHS.map((path) => [path, { target: DOOR_URL, changeOrigin: true, ws: true, headers: { origin } }]));
  return {
    root: resolve(__dirname, "src/renderer"),
    plugins: [react(), tailwindcss()],
    // One React and one zod, even for workspace packages (contracts, client) outside the app.
    resolve: { alias: { "@": resolve(__dirname, "src/renderer/src") }, dedupe: ["react", "react-dom", "lucide-react", "zod", "@matrix-os/contracts"] },
    server: {
      host: "127.0.0.1",
      ...(options.port ? { port: options.port, strictPort: true } : {}),
      proxy,
      fs: { allow: [searchForWorkspaceRoot(__dirname), ...fontPackageDirs()] },
    },
    build: { outDir: resolve(__dirname, "out/renderer"), emptyOutDir: true },
  };
}
