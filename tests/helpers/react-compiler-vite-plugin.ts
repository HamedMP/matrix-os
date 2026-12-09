// Component tests run the same React Compiler as the shell's Next build (`reactCompiler: true`), so bugs that exist
// only in compiled code show up in vitest. Two did on 2026-12-09: a memoized preferences read in the Files view
// switcher (8b733bce0b) and a hook passed as a prop named `use` (121f229d12); both passed uncompiled tests.
//
// Scope: modules under shell/src and packages/ui/src (what Next compiles). The plugin runs before esbuild, parses
// TypeScript and JSX, adds only babel-plugin-react-compiler, and leaves types and JSX for esbuild as Next does.
// The compiler package and @babel/core resolve from shell/ so tests use the exact versions Next uses.
// Run with MATRIX_TEST_REACT_COMPILER=1 (opt-in for now, see the gate below). Cost: about +22% test time.
import { createRequire } from "node:module";
import path from "node:path";
import type { Plugin } from "vite";

const COMPILED_ROOTS = ["shell/src", "packages/ui/src"];
// A "use client" directive, allowing leading comments.
const USE_CLIENT = /^\s*(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*["']use client["']/;
// A .ts module can hold hooks the compiler memoizes; skip ones that declare none (most of them).
const DECLARES_HOOK = /\b(?:function\s+use[A-Z]\w*|(?:const|let)\s+use[A-Z]\w*\s*=)/;

export function reactCompilerForTests(repoRoot: string): Plugin {
  const shellRequire = createRequire(path.join(repoRoot, "shell/package.json"));
  const roots = COMPILED_ROOTS.map((dir) => path.join(repoRoot, dir) + path.sep);
  const appRouterRoot = path.join(repoRoot, "shell/src/app") + path.sep;
  let babel: typeof import("@babel/core") | null = null;
  let compilerPlugin = "";
  return {
    name: "matrix-react-compiler-for-tests",
    enforce: "pre",
    async transform(code, id) {
      // Opt-in until the compiler-only failures listed in the 2026-12-09 findings are fixed by their owners;
      // then this becomes opt-out (`=== "0"`) so every component run compiles like the Next build.
      if (process.env.MATRIX_TEST_REACT_COMPILER !== "1") return null;
      const file = id.split("?", 1)[0]!;
      if (file.includes(`${path.sep}node_modules${path.sep}`) || !roots.some((root) => file.startsWith(root))) return null;
      // Server components (app router files without "use client") render once per request, so memoizing them
      // tests nothing; tests also call them as plain functions, where a compiled component has no dispatcher.
      if (file.startsWith(appRouterRoot) && !USE_CLIENT.test(code)) return null;
      const jsx = /\.[jt]sx$/.test(file);
      if (!jsx && !(/\.[jt]s$/.test(file) && DECLARES_HOOK.test(code))) return null;
      babel ??= shellRequire("@babel/core") as typeof import("@babel/core");
      compilerPlugin ||= shellRequire.resolve("babel-plugin-react-compiler");
      const result = await babel.transformAsync(code, {
        filename: file,
        babelrc: false,
        configFile: false,
        sourceMaps: true,
        parserOpts: { plugins: jsx ? ["jsx", "typescript"] : ["typescript"] },
        plugins: [[compilerPlugin, {}]],
      });
      return result?.code ? { code: result.code, map: result.map } : null;
    },
  };
}
