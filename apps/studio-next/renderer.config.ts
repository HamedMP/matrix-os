import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readdirSync, readFileSync, realpathSync, type Dirent } from "node:fs";
import { join, resolve } from "node:path";
import { searchForWorkspaceRoot, type ProxyOptions, type UserConfig } from "vite";
import { presentsDoorOrigin } from "./src/shared/dev-proxy";

/**
 * One renderer config for both hosts: Electron (electron-vite) and the plain
 * web page used for captures (vite.web.config.ts). The renderer always talks to
 * its own origin; this dev server forwards Matrix paths to the dev door, so the
 * renderer code is the same in Electron and in the browser.
 */
export const DOOR_URL = process.env.STUDIO_DOOR_URL ?? "http://localhost:4781";
// `/billing` (status, details, portal) is answered by the door's platform, like `/api/auth`.
const MATRIX_PATHS = ["/api", "/vm", "/ws", "/files", "/apps", "/icons", "/billing/"];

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

/**
 * Dev speed: the workspace contracts and client are ~300 source modules, fetched one by one by
 * the dev server on every cold start. Pre-bundling them (they are never edited in this app's
 * branch) cuts the renderer's dev requests from ~640 to ~370 and the cold first paint by ~25%.
 * The specifiers are read from the sources, so a new `@matrix-os/contracts/<x>` import is picked
 * up on the next start. After pulling contracts or client changes, start once with `--force`.
 */
const PREBUNDLE_SOURCES = ["src/renderer/src", "../../packages/studio-ui/src", "../../packages/client/src"];
const WORKSPACE_IMPORT = /from\s+["'](@matrix-os\/(?:contracts|client)(?:\/[a-z0-9-]+)?)["']/g;
function workspacePrebundle(): string[] {
  const found = new Set<string>(["@matrix-os/client", "@matrix-os/contracts"]);
  const walk = (dir: string, depth: number) => {
    if (depth > 8) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path, depth + 1);
      else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        for (const match of readFileSync(path, "utf8").matchAll(WORKSPACE_IMPORT)) found.add(match[1]!);
      }
    }
  };
  for (const dir of PREBUNDLE_SOURCES) walk(resolve(__dirname, dir), 0);
  return [...found].sort();
}

export function rendererConfig(options: { port?: number } = {}): UserConfig {
  // The gateway denies /api/v1 calls from an Origin it doesn't serve (403 "denied"), and the web page's
  // origin is 127.0.0.1:53xx. Dev only: the proxy presents the door's own origin instead, except for
  // app files and icons, which keep the browser's Origin (src/shared/dev-proxy.ts says why).
  const origin = new URL(DOOR_URL).origin;
  const configure: ProxyOptions["configure"] = (server) => {
    server.on("proxyReq", (proxyReq, req) => { if (presentsDoorOrigin(req.url)) proxyReq.setHeader("origin", origin); });
    server.on("proxyReqWs", (proxyReq, req) => { if (presentsDoorOrigin(req.url)) proxyReq.setHeader("origin", origin); });
  };
  const proxy: Record<string, ProxyOptions> = Object.fromEntries(MATRIX_PATHS.map((path) => [path, { target: DOOR_URL, changeOrigin: true, ws: true, configure }]));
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
      // Transform the app graph while Electron is still starting, so the first paint doesn't wait on it.
      warmup: { clientFiles: ["./src/main.tsx"] },
    },
    optimizeDeps: { include: workspacePrebundle() },
    build: { outDir: resolve(__dirname, "out/renderer"), emptyOutDir: true },
  };
}
