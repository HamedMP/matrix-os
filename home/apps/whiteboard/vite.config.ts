import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const sdkFontReference = /"(\.\/fonts\/[A-Za-z0-9./-]+\.woff2)"/g;

// The platform signs the editor's module URLs, including dynamic imports.
// FontFace and SVG export fetch these fonts from that same app asset scope.
const editorFonts: Plugin = {
  name: "whiteboard-editor-fonts",
  enforce: "pre",
  apply: "build",
  async transform(code, id) {
    if (!id.includes("/@excalidraw/excalidraw/dist/") || !id.endsWith(".js")) return null;
    const references = [...code.matchAll(sdkFontReference)];
    if (!references.length) return null;
    const replacements = new Map(await Promise.all(references.map(async ([literal, path]) => {
      const relative = path.replace("./fonts/", "editor-fonts/");
      this.emitFile({ type: "asset", fileName: `assets/${relative}`, source: await readFile(join(dirname(id), path)) });
      const url = `new URL(${JSON.stringify(relative)} + new URL(import.meta.url).search, import.meta.url).href`;
      return [literal, url] as const;
    })));
    return { code: code.replace(sdkFontReference, (literal) => replacements.get(literal) ?? literal), map: null };
  },
};

export default defineConfig({
  plugins: [editorFonts, react()],
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // The opaque iframe cannot send credentials for Vite dependency-array preloads.
    modulePreload: false,
    cssCodeSplit: false,
  },
});
