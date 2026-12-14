import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { build, type BuildOptions, type Plugin } from "esbuild";

// Vite and Next resolve these source-relative assets at build time. An offline
// esbuild IIFE has no import.meta.url, so load the actual assets as data URLs.
const relativeAsset = /new URL\(\s*(["'])(\.\.?\/[\w./-]+\.(?:png|svg|webp))\1\s*,\s*import\.meta\.url\s*\)\.href/g;
const inlineUiAssets: Plugin = {
  name: "fixture-inline-ui-assets",
  setup(builder) {
    builder.onLoad({ filter: /\/packages\/ui\/src\/.*\.tsx?$/ }, async ({ path }) => {
      const imports: string[] = [];
      const source = await readFile(path, "utf8");
      const contents = source.replace(relativeAsset, (_match, _quote, asset: string) => {
        const name = `__matrixFixtureAsset${imports.length}`;
        imports.push(`import ${name} from ${JSON.stringify(asset)};`);
        return name;
      });
      if (!imports.length) return undefined;
      return {
        contents: [...imports, contents].join("\n"),
        loader: path.endsWith(".tsx") ? "tsx" : "ts",
        resolveDir: dirname(path),
        watchFiles: [path],
      };
    });
  },
};

export function buildBrowserFixture(options: BuildOptions & { write: false }) {
  return build({
    ...options,
    loader: { ".svg": "dataurl", ".png": "dataurl", ".webp": "dataurl", ...options.loader },
    plugins: [...(options.plugins ?? []), inlineUiAssets],
  });
}
