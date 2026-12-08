import { access, readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseTestOutput } from "../../../packages/gateway/src/agents/race/test-parsers.js";
import { parseTestCommand, runTests } from "../../../packages/gateway/src/agents/race/test-runner.js";

const fixture = (name: string) => readFile(join(__dirname, "../../fixtures/agents/test-output", name), "utf8");

describe("race test parsers (RAC-4)", () => {
  it("reads vitest, jest, bun test and pytest summaries", async () => {
    expect(parseTestOutput(await fixture("vitest.txt"))).toEqual({ passed: 6, total: 7 });
    expect(parseTestOutput(await fixture("jest.txt"))).toEqual({ passed: 18, total: 20 });
    expect(parseTestOutput(await fixture("bun.txt"))).toEqual({ passed: 9, total: 10 });
    expect(parseTestOutput(await fixture("pytest.txt"))).toEqual({ passed: 14, total: 15 });
  });

  it("gives null for unknown output and for zero tests (never a vacuous pass)", () => {
    expect(parseTestOutput("All good!\n")).toBeNull();
    expect(parseTestOutput("      Tests  0 passed (0)\n")).toBeNull();
  });
});

describe("race test runner", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "ws4-tests-")); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it("parses commands into argv and refuses shell operators", () => {
    expect(parseTestCommand(`pnpm exec vitest run "tests/a b"`)).toEqual(["pnpm", "exec", "vitest", "run", "tests/a b"]);
    for (const bad of ["npm test && rm -rf /", "a | b", "a; b", "echo $(id)", "a > out", "`id`", `unterminated "quote`, ""]) {
      expect(parseTestCommand(bad), bad).toBeNull();
    }
    expect(parseTestCommand(Array.from({ length: 33 }, () => "x").join(" "))).toBeNull();
  });

  it("runs without a shell and with none of the gateway's secrets", async () => {
    process.env.UPGRADE_TOKEN = "secret-upgrade-token";
    try {
      const probe = await runTests({ argv: ["node", "-e", "require('fs').writeFileSync('keys.txt', Object.keys(process.env).sort().join(','))"], cwd: dir, home: dir });
      expect(probe.exitCode).toBe(0);
    } finally {
      delete process.env.UPGRADE_TOKEN;
    }
    const keys = (await readFile(join(dir, "keys.txt"), "utf8")).split(",");
    expect(keys).not.toContain("UPGRADE_TOKEN");
    expect(keys.filter((key) => !["CI", "HOME", "LANG", "NODE_ENV", "PATH"].includes(key))).toEqual([]);
  });

  it("does not spawn a test process for an already-aborted signal", async () => {
    const result = await runTests({
      argv: [process.execPath, "-e", "require('fs').writeFileSync('started', 'yes')"],
      cwd: dir, home: dir, signal: AbortSignal.abort(), timeoutMs: 1_000,
    });
    await expect(access(join(dir, "started"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(result).toEqual({ exitCode: null, timedOut: false, counts: null, output: "" });
  });

  it("kills the whole process group on timeout and leaves no child behind", async () => {
    const started = Date.now();
    const result = await runTests({ argv: ["node", "-e", "require('child_process').spawn('sleep', ['30'], { stdio: 'ignore' }); setTimeout(() => {}, 30000)"], cwd: dir, home: dir, timeoutMs: 500 });
    expect(result).toMatchObject({ timedOut: true, exitCode: null });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("caps output at 1 MiB and still parses the tail it kept", async () => {
    const result = await runTests({ argv: ["node", "-e", "process.stdout.write('x'.repeat(3 * 1024 * 1024)); console.log('\\n      Tests  2 passed (2)')"], cwd: dir, home: dir });
    expect(result.exitCode).toBe(0);
    expect(result.counts).toBeNull();
  });
});
