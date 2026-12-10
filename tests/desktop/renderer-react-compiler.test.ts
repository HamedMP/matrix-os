import { expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");

// The Web shell builds with the React Compiler (Next `reactCompiler`), so its
// components memoize renders. Electron must compile the same components the same
// way, or a value memoized in render (Date.now(), a non-reactive store read)
// breaks only on Web and Electron Desktop stops being the reference for it.
it("compiles Electron renderer and shared packages/ui components with the React Compiler", () => {
  const env = { ...process.env };
  delete env.GITHUB_SHA;
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", `
  import { resolve } from "node:path";
  const { build, loadConfigFromFile } = await import("vite");
  const config = await loadConfigFromFile({ command: "build", mode: "production" }, resolve("desktop/electron.vite.config.ts"));
  const entry = resolve("desktop/src/renderer/src/react-compiler-fixture.tsx");
  const shared = resolve("packages/ui/src/studio/StudioGallery.tsx");
  const renderer = config.config.renderer;
  const brand = resolve("packages/brand/src");
  const alias = [
    { find: /^@matrix-os\\/brand$/, replacement: brand + "/index.ts" },
    { find: /^@matrix-os\\/brand\\/(.+)$/, replacement: brand + "/$1" },
    ...Object.entries(renderer.resolve?.alias ?? {}).map(([find, replacement]) => ({ find, replacement })),
  ];
  const compiled = {};
  await build({ ...renderer, resolve: { ...renderer.resolve, alias }, configFile: false, root: resolve("desktop"), logLevel: "silent", plugins: [...renderer.plugins, {
    name: "react-compiler-fixture",
    enforce: "post",
    resolveId(id) { if (id === entry) return entry; },
    load(id) {
      if (id === entry) return 'import { useState } from "react"; export { StudioGallery } from ' + JSON.stringify(shared) + '; export function Counter({ label }: { label: string }) { const [n, setN] = useState(0); return <button onClick={() => setN(n + 1)}>{label} {n}</button>; }';
    },
    transform(code, id) {
      if (id === entry || id === shared) compiled[id === entry ? "renderer" : "shared"] = code.includes("compiler-runtime");
    },
  }], build: { write: false, minify: false, lib: { entry, formats: ["es"] }, rollupOptions: { external: [] } } });
  console.log(JSON.stringify(compiled));
  `], { cwd: root, env, encoding: "utf8", timeout: 90_000, maxBuffer: 1024 * 1024, stdio: "pipe" });
  expect(JSON.parse(output)).toEqual({ renderer: true, shared: true });
}, 95_000);
