import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);

// terminal-runtime runs in production as plain `node dist/service.js` (no tsx),
// so every module it imports from @matrix-os/herdr-core-client must load under
// Node's strip-only TypeScript support.
describe("herdr-core-client under plain node", () => {
  it("loads every export without a TypeScript loader", async () => {
    const script = [
      "const m = await import('@matrix-os/herdr-core-client');",
      "const names = Object.keys(m).sort();",
      "if (!names.includes('connectHc') || !names.includes('HcVersionMismatchError')) throw new Error('missing exports');",
      "const e = new m.HcVersionMismatchError('0.1.22');",
      "if (e.found !== '0.1.22') throw new Error('field lost');",
      "console.log(names.length);",
    ].join("\n");
    const { stdout } = await run(process.execPath, ["--input-type=module", "-e", script], {
      cwd: join(process.cwd(), "packages/terminal-runtime"),
      env: { ...process.env, NODE_OPTIONS: "" },
      timeout: 30_000,
    });
    expect(Number(stdout.trim())).toBeGreaterThan(5);
  }, 40_000);
});
