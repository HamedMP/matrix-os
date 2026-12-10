// Component tests run the same React Compiler as the shell's Next build (`reactCompiler: true`), so bugs that exist
// only in compiled code show up in vitest. Two did on 2026-12-09: a memoized preferences read in the Files view
// switcher (8b733bce0b) and a hook passed as a prop named `use` (121f229d12); both passed uncompiled tests.
//
// Scope: modules under shell/src and packages/ui/src (what Next compiles). The plugin runs before esbuild, parses
// TypeScript and JSX, adds only babel-plugin-react-compiler, and leaves types and JSX for esbuild as Next does.
// The compiler package and @babel/core resolve from shell/ so tests use the exact versions Next uses.
// On by default; MATRIX_TEST_REACT_COMPILER=0 opts one run out. Cost: about +22% cold, less with the disk cache.
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import type { Plugin } from "vite";

// Compiled output is cached on disk by content, compiler version and file, so only changed modules pay the Babel cost
// (a cold compile of the store graph took ~30 s). Bounded: oldest entries are pruned past CACHE_MAX_ENTRIES.
const CACHE_FORMAT = "1";
const CACHE_MAX_ENTRIES = 6000;
const CACHE_PRUNE_TO = 4500;

type CachedTransform = { code: string; map: unknown };

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error ? String((error as { code: unknown }).code) : undefined;
}

async function readCached(file: string): Promise<CachedTransform | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as CachedTransform;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    console.warn(`[react-compiler-tests] ignoring unreadable cache entry ${path.basename(file)}:`, error);
    return null;
  }
}

async function writeCached(file: string, value: CachedTransform): Promise<void> {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(value), "utf8");
    await rename(temp, file);
  } catch (error) {
    console.warn(`[react-compiler-tests] could not cache ${path.basename(file)}:`, error);
    await unlink(temp).catch((cleanupError: unknown) => {
      if (errorCode(cleanupError) !== "ENOENT") console.warn("[react-compiler-tests] could not remove temp cache file:", cleanupError);
    });
  }
}

/** Keeps the cache bounded: past CACHE_MAX_ENTRIES, removes the oldest regular files (never follows symlinks). */
async function pruneCache(dir: string): Promise<void> {
  const names = await readdir(dir);
  if (names.length <= CACHE_MAX_ENTRIES) return;
  const entries: { file: string; mtime: number }[] = [];
  for (const name of names) {
    const file = path.join(dir, name);
    const stat = await lstat(file);
    if (stat.isFile()) entries.push({ file, mtime: stat.mtimeMs });
  }
  entries.sort((a, b) => a.mtime - b.mtime);
  for (const { file } of entries.slice(0, Math.max(0, entries.length - CACHE_PRUNE_TO))) await unlink(file);
}

const COMPILED_ROOTS = ["shell/src", "packages/ui/src"];
// A "use client" directive, allowing leading comments.
const USE_CLIENT = /^\s*(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*["']use client["']/;
// A .ts module can hold hooks the compiler memoizes; skip ones that declare none (most of them).
const DECLARES_HOOK = /\b(?:function\s+use[A-Z]\w*|(?:const|let)\s+use[A-Z]\w*\s*=)/;

export function reactCompilerForTests(repoRoot: string): Plugin {
  const shellRequire = createRequire(path.join(repoRoot, "shell/package.json"));
  const roots = COMPILED_ROOTS.map((dir) => path.join(repoRoot, dir) + path.sep);
  const appRouterRoot = path.join(repoRoot, "shell/src/app") + path.sep;
  const cacheDir = path.join(repoRoot, "node_modules/.cache/matrix-react-compiler-tests");
  let babel: typeof import("@babel/core") | null = null;
  let compilerPlugin = "";
  let cacheSalt = "";
  let cacheReady: Promise<boolean> | null = null;
  const prepareCache = async (): Promise<boolean> => {
    try {
      await mkdir(cacheDir, { recursive: true });
      await pruneCache(cacheDir);
      return true;
    } catch (error) {
      console.warn("[react-compiler-tests] compile cache disabled for this run:", error);
      return false;
    }
  };
  return {
    name: "matrix-react-compiler-for-tests",
    enforce: "pre",
    async transform(code, id) {
      // On by default (2026-12-10, after every 2026-12-09 finding was fixed or triaged). MATRIX_TEST_REACT_COMPILER=0
      // turns it off for one run, e.g. to A/B a compiler-only failure: red compiled + green uncompiled = a Web-only bug.
      if (process.env.MATRIX_TEST_REACT_COMPILER === "0") return null;
      const file = id.split("?", 1)[0]!;
      if (file.includes(`${path.sep}node_modules${path.sep}`) || !roots.some((root) => file.startsWith(root))) return null;
      // Server components (app router files without "use client") render once per request, so memoizing them
      // tests nothing; tests also call them as plain functions, where a compiled component has no dispatcher.
      if (file.startsWith(appRouterRoot) && !USE_CLIENT.test(code)) return null;
      const jsx = /\.[jt]sx$/.test(file);
      if (!jsx && !(/\.[jt]s$/.test(file) && DECLARES_HOOK.test(code))) return null;
      babel ??= shellRequire("@babel/core") as typeof import("@babel/core");
      compilerPlugin ||= shellRequire.resolve("babel-plugin-react-compiler");
      cacheSalt ||= [CACHE_FORMAT, babel.version, (shellRequire("babel-plugin-react-compiler/package.json") as { version: string }).version].join(":");
      cacheReady ??= prepareCache();
      const cacheFile = path.join(cacheDir, `${createHash("sha256").update(cacheSalt).update("\0").update(file).update("\0").update(code).digest("hex")}.json`);
      const useCache = await cacheReady;
      if (useCache) {
        const cached = await readCached(cacheFile);
        if (cached) return cached as { code: string; map: null };
      }
      const result = await babel.transformAsync(code, {
        filename: file,
        babelrc: false,
        configFile: false,
        sourceMaps: true,
        parserOpts: { plugins: jsx ? ["jsx", "typescript"] : ["typescript"] },
        plugins: [[compilerPlugin, {}]],
      });
      if (!result?.code) return null;
      const output = { code: result.code, map: result.map ?? null };
      if (useCache) await writeCached(cacheFile, output);
      return output as { code: string; map: null };
    },
  };
}
