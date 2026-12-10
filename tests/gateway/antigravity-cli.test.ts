import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const touchedPaths = vi.hoisted(() => [] as string[]);
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const record = <T extends (...args: never[]) => unknown>(fn: T) => ((...args: Parameters<T>) => {
    touchedPaths.push(String(args[0]));
    return fn(...args);
  }) as T;
  return { ...actual, access: record(actual.access), realpath: record(actual.realpath), stat: record(actual.stat),
    readFile: record(actual.readFile), lstat: record(actual.lstat), readdir: record(actual.readdir), open: record(actual.open) };
});

import {
  createAntigravityCliProbe,
  parseAntigravityModels,
} from "../../packages/gateway/src/coding-agents/antigravity-cli.js";

const homes: string[] = [];
afterEach(async () => {
  touchedPaths.splice(0);
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

const MODELS = "Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\n";

async function fakeAgy(script: string) {
  const home = await mkdtemp("/tmp/agy-probe-"); homes.push(home);
  const bin = join(home, ".local", "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "agy"), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  return { home, executable: join(bin, "agy") };
}

describe("parseAntigravityModels", () => {
  it("reads agy's tab-separated model list and drops progress, ANSI, and unsafe lines", () => {
    expect(parseAntigravityModels(`\x1b[2mFetching available models...\x1b[0m\n${MODELS}`
      + "bad model\tSpaces in id\nctl-model\tName\x07Bell\nUPPER\tUpper case\n../escape\tTraversal\n"
      + "gemini-4-neon-high\tDuplicate\n\x1b[32mgemini-4-carbon-low\tGemini 4 Carbon (Low)\x1b[0m\r\n")).toEqual([
      { id: "antigravity:gemini-4-neon-high", displayName: "Gemini 4 Neon (High)" },
      { id: "antigravity:claude-opus-5-5-low", displayName: "Claude Opus 5.5 (Low)" },
      { id: "antigravity:gemini-4-carbon-low", displayName: "Gemini 4 Carbon (Low)" },
    ]);
  });

  it("caps the list at 64 models", () => {
    const output = Array.from({ length: 80 }, (_, index) => `model-${index}\tModel ${index}`).join("\n");
    expect(parseAntigravityModels(output)).toHaveLength(64);
  });
});

describe("createAntigravityCliProbe", () => {
  it("runs agy models without a shell, inside the owner home, with an allowlisted environment", async () => {
    const { home, executable } = await fakeAgy(
      `[ "$1" = models ] && [ "$#" = 1 ] || exit 9\n[ "$PWD" = "$HOME" ] || exit 8\n`
      + `[ -z "$ANTHROPIC_API_KEY$MATRIX_SECRET" ] || exit 7\n[ "$NO_COLOR" = 1 ] && [ "$TERM" = dumb ] || exit 6\n`
      + `read line && exit 5\nprintf '${MODELS.replaceAll("\n", "\\n").replaceAll("\t", "\\t")}'`);
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-test");
    vi.stubEnv("MATRIX_SECRET", "secret");
    const at = new Date("2026-12-07T10:00:00.000Z");
    const probe = createAntigravityCliProbe({ homePath: home, resolveExecutable: async () => executable, now: () => at });
    await expect(probe()).resolves.toEqual({
      state: "ready",
      models: [
        { id: "antigravity:gemini-4-neon-high", displayName: "Gemini 4 Neon (High)" },
        { id: "antigravity:claude-opus-5-5-low", displayName: "Claude Opus 5.5 (Low)" },
      ],
      defaultModelId: "antigravity:gemini-4-neon-high",
      checkedAt: "2026-12-07T10:00:00.000Z",
      staleAfter: "2026-12-07T10:01:00.000Z",
    });
    vi.unstubAllEnvs();
  });

  it.each([
    ["exit 1", "echo 'Please sign in to use Antigravity' >&2; exit 1"],
    ["exit 0", `printf '${MODELS.replaceAll("\n", "\\n").replaceAll("\t", "\\t")}Please sign in first\\n'`],
  ])("reports signed_out whenever agy asks to sign in (%s)", async (_label, script) => {
    const { home, executable } = await fakeAgy(script);
    const probe = createAntigravityCliProbe({ homePath: home, resolveExecutable: async () => executable });
    await expect(probe()).resolves.toEqual({ state: "signed_out" });
  });

  it("reports missing without spawning when agy is not installed", async () => {
    const run = vi.fn();
    const probe = createAntigravityCliProbe({ homePath: "/tmp", resolveExecutable: async () => undefined, run });
    await expect(probe()).resolves.toEqual({ state: "missing" });
    expect(run).not.toHaveBeenCalled();
  });

  it("kills a hung agy with SIGKILL and reports a timeout", async () => {
    const { home, executable } = await fakeAgy("trap '' TERM\nexec sleep 30");
    const probe = createAntigravityCliProbe({ homePath: home, resolveExecutable: async () => executable, timeoutMs: 200 });
    const started = Date.now();
    await expect(probe()).resolves.toEqual({ state: "unavailable", reason: "timeout" });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it.each([
    ["output over 256 KiB", "head -c 300000 /dev/zero | tr '\\0' 'a'", "error"],
    ["a failing exit without models", "echo boom >&2; exit 3", "error"],
    ["no recognizable models", "echo 'Fetching available models...'", "invalid_output"],
    // A partial list before a failing exit is not proof that the account works.
    ["model lines followed by a failing exit", "printf 'gemini-4-neon-high\\tGemini 4 Neon (High)\\n'; exit 2", "error"],
  ] as const)("fails closed on %s", async (_label, script, reason) => {
    const { home, executable } = await fakeAgy(script);
    const probe = createAntigravityCliProbe({ homePath: home, resolveExecutable: async () => executable });
    await expect(probe()).resolves.toEqual({ state: "unavailable", reason });
  });

  it("shares one run between concurrent callers, caches, and lets refresh bypass the cache", async () => {
    let at = Date.parse("2026-12-07T10:00:00.000Z");
    const run = vi.fn(async () => ({ status: "exited" as const, code: 0, stdout: MODELS, stderr: "" }));
    const probe = createAntigravityCliProbe({ homePath: "/tmp", resolveExecutable: async () => "/fake/agy", run, now: () => new Date(at) });
    const [first, second] = await Promise.all([probe(), probe()]);
    expect(first).toBe(second);
    expect(run).toHaveBeenCalledTimes(1);
    at += 59_000;
    await probe();
    expect(run).toHaveBeenCalledTimes(1);
    await probe({ refresh: true });
    expect(run).toHaveBeenCalledTimes(2);
    at += 10_000;
    await probe({ maxAgeMs: 5_000 });
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("keeps a non-ready verdict for only 15 seconds", async () => {
    let at = 0;
    const run = vi.fn(async () => ({ status: "exited" as const, code: 1, stdout: "", stderr: "Please sign in" }));
    const probe = createAntigravityCliProbe({ homePath: "/tmp", resolveExecutable: async () => "/fake/agy", run, now: () => new Date(at) });
    await probe();
    at += 14_000;
    await probe();
    expect(run).toHaveBeenCalledTimes(1);
    at += 2_000;
    await probe();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("never reads or stats agy's credential directory", async () => {
    const { home } = await fakeAgy(`printf '${MODELS.replaceAll("\n", "\\n").replaceAll("\t", "\\t")}'`);
    await mkdir(join(home, ".gemini", "antigravity-cli"), { recursive: true });
    await writeFile(join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"), "secret");
    const probe = createAntigravityCliProbe({ homePath: home });
    await expect(probe()).resolves.toMatchObject({ state: "ready" });
    expect(touchedPaths.length).toBeGreaterThan(0);
    expect(touchedPaths.filter((path) => path.includes(".gemini") || path.includes("antigravity"))).toEqual([]);
  });
});
