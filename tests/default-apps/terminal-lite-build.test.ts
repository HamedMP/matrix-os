// Terminal Lite ships a minified Vite build. With Vite's default build target, esbuild
// rewrites xterm's `let r; ...(r ||= {})` in requestMode into an assignment to an
// undeclared name, so the first DECRQM query from the shell throws and the terminal
// view stops showing output. This runs the real xterm parser through the same
// esbuild minification at the target Terminal Lite's own Vite config resolves to.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { transform } from "esbuild";
import { resolveConfig } from "vite";
import { afterAll, describe, expect, it } from "vitest";

const APP_DIR = resolve("examples/apps/terminal-lite");
const dirs: string[] = [];

afterAll(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function minifiedXterm(target: string | string[]) {
  const require = createRequire(resolve("packages/gateway/package.json"));
  const root = require.resolve("@xterm/headless/package.json").replace(/package\.json$/, "");
  const source = await readFile(`${root}lib-headless/xterm-headless.mjs`, "utf8");
  const { code } = await transform(source, { format: "esm", loader: "js", minify: true, target });
  const dir = await mkdtemp(resolve(tmpdir(), "terminal-lite-build-"));
  dirs.push(dir);
  const file = resolve(dir, "xterm.mjs");
  await writeFile(file, code);
  return (await import(pathToFileURL(file).href)) as typeof import("@xterm/headless");
}

describe("Terminal Lite build", () => {
  it("keeps showing output after the shell asks which modes are set", async () => {
    const config = await resolveConfig({ root: APP_DIR, configFile: resolve(APP_DIR, "vite.config.ts"), logLevel: "silent" }, "build", "production");
    const target = config.build.target;
    expect(target).not.toBe(false);
    const { Terminal } = await minifiedXterm(target as string | string[]);

    const terminal = new Terminal({ allowProposedApi: true, cols: 40, rows: 4 });
    const replies: string[] = [];
    terminal.onData((data) => replies.push(data));
    const failures: unknown[] = [];
    const onError = (error: unknown) => { failures.push(error); };
    process.on("uncaughtException", onError);
    try {
      // A parser that throws never calls back, so stop waiting after a second.
      await new Promise<void>((done) => {
        const timer = setTimeout(done, 1000);
        terminal.write("\x1b[?2026$pready", () => { clearTimeout(timer); done(); });
      });
    } finally {
      process.off("uncaughtException", onError);
    }

    expect(failures).toEqual([]);
    expect(replies).toEqual(["\x1b[?2026;2$y"]);
    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe("ready");
    terminal.dispose();
  });
});
