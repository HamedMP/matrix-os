import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, resolve } from "node:path";
import type { Plugin } from "esbuild";

const inactiveSurfaces = new Set([
  "ActivityMonitorApp", "AppSiteButton", "AppViewer", "CanvasAppViewer", "ChatApp",
  "FileBrowser", "PreviewWindow", "TerminalApp", "WebEditorWorkspace",
]);

/** Leave both window renderers, their chrome, and the Discover registration real. */
export function isolateDiscoverWindow(): Plugin {
  return {
    name: "discover-window-fixture",
    setup(build) {
      build.onResolve({ filter: /.*/ }, ({ path, importer }) => {
        const owner = basename(importer);
        if (owner === "builtin-surface-mounts.ts" && !path.endsWith("/discover-builtin")) {
          return { path, namespace: "unrelated-builtin" };
        }
        const surface = basename(path);
        if ((owner === "CanvasWindow.tsx" || owner === "DesktopWindow.tsx") && inactiveSurfaces.has(surface)) {
          return { path: surface, namespace: "unrelated-window" };
        }
        return undefined;
      });
      build.onLoad({ filter: /.*/, namespace: "unrelated-builtin" }, () => ({ contents: "" }));
      build.onLoad({ filter: /.*/, namespace: "unrelated-window" }, ({ path }) => ({
        contents: `export function ${path}() { throw new Error("Unexpected window surface: ${path}"); }`
          + (path === "CanvasAppViewer" ? "export const openCanvasApp = CanvasAppViewer;" : ""),
      }));
    },
  };
}

/** Compile the shell's real sizing, overflow and utility styles for the Web hosts. */
export async function buildWebWindowStyles(root: string) {
  const shell = resolve(root, "shell");
  const require = createRequire(resolve(shell, "package.json"));
  const tailwindPath = require.resolve("@tailwindcss/postcss");
  const tailwind = require(tailwindPath) as (options: { base: string }) => import("postcss").Plugin;
  const postcss = createRequire(tailwindPath)("postcss") as typeof import("postcss");
  const from = resolve(shell, "src/app/globals.css");
  const result = await postcss([tailwind({ base: shell })]).process(await readFile(from, "utf8"), { from });
  return result.css;
}
