import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { jsonTailBytes, runChecksCommand } from "../../../../packages/gateway/src/factory/runner/checks.js";
import { stageEnvUnsets, withoutPlatformCredentials } from "../../../../packages/gateway/src/factory/runner/child-env.js";
import { buildStageCommand } from "../../../../packages/gateway/src/factory/runner/harness-commands.js";
import { createFactoryGit, type GitRunner } from "../../../../packages/gateway/src/factory/runner/git.js";

const PARENT = {
  PATH: process.env.PATH, HOME: "/home/matrix", LANG: "C.UTF-8",
  MATRIX_FACTORY_RUNTIME_TOKEN: "rt_secret", MATRIX_FACTORY_RELAY_SECRET: "relay_secret", MATRIX_AUTH_TOKEN: "auth_secret",
  MATRIX_SYNC_RUNTIME_TOKEN: "sync_secret", MATRIX_FUNDED_AI_RUNTIME_TOKEN: "funded_secret", UPGRADE_TOKEN: "upgrade_secret",
  DATABASE_URL: "postgres://secret", SOME_TOOL_SETTING: "kept-out",
} as NodeJS.ProcessEnv;

describe("factory child environments", () => {
  // Fault detected: agent-written code run by the checks command read the runtime token and forged a passing checks event.
  it("runs the checks command without any platform credential", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "factory-checks-env-"));
    try {
      const run = await runChecksCommand({ command: "env", cwd, timeoutMs: 10_000, parentEnv: PARENT, env: { FACTORY_EXTRA: "1", MATRIX_AUTH_TOKEN: "x" } });
      expect(run.exitCode).toBe(0);
      for (const secret of ["rt_secret", "relay_secret", "auth_secret", "sync_secret", "funded_secret", "upgrade_secret", "postgres://secret", "kept-out"]) {
        expect(run.tail).not.toContain(secret);
      }
      expect(run.tail).not.toMatch(/^MATRIX_AUTH_TOKEN=/m);
      expect(run.tail).toMatch(/^CI=1$/m);
      expect(run.tail).toMatch(/^FACTORY_EXTRA=1$/m);
      expect(run.tail).toMatch(/^HOME=\/home\/matrix$/m);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  // Fault detected: a stage tab inherited the gateway's runtime and relay tokens.
  it("unsets platform credentials in the stage tab command", () => {
    const unset = stageEnvUnsets({ ...PARENT, MATRIX_SOMETHING_NEW_TOKEN: "x" });
    expect(unset).toEqual(expect.arrayContaining([
      "MATRIX_FACTORY_RUNTIME_TOKEN", "MATRIX_FACTORY_RELAY_SECRET", "MATRIX_AUTH_TOKEN", "MATRIX_SYNC_RUNTIME_TOKEN",
      "MATRIX_FUNDED_AI_RUNTIME_TOKEN", "UPGRADE_TOKEN", "DATABASE_URL", "MATRIX_SOMETHING_NEW_TOKEN",
    ]));
    expect(unset).not.toContain("PATH");
    const command = buildStageCommand({ harness: "claude", model: null, mode: "full_auto", stageRunId: "stg_abcdef123456", stageDir: "/home/m/x", unset });
    expect(command).toMatch(/^exec env (-u [A-Z_]+ )+MATRIX_FACTORY_STAGE_RUN=/);
    expect(command).toContain("-u MATRIX_FACTORY_RUNTIME_TOKEN");
    expect(withoutPlatformCredentials(PARENT)).toEqual({ PATH: PARENT.PATH, HOME: "/home/matrix", LANG: "C.UTF-8", SOME_TOOL_SETTING: "kept-out" });
  });

  // Fault detected: `a/app` and `b/app` shared one clone, so b's factory worked on a's origin.
  it("gives a second repo with the same name its own clone", async () => {
    const home = await mkdtemp(join(tmpdir(), "factory-clone-"));
    try {
      await mkdir(join(home, "projects", "app"), { recursive: true });
      const calls: string[][] = [];
      const runGit: GitRunner = async (args) => {
        calls.push(args);
        if (args.includes("remote.origin.url")) return { stdout: "https://github.com/a/app.git\n", stderr: "" };
        return { stdout: "", stderr: "" };
      };
      const factoryGit = createFactoryGit({ homePath: home, runGit });
      expect(await factoryGit.clonePath("a/app")).toBe(join(home, "projects", "app"));
      expect(await factoryGit.clonePath("b/app")).toBe(join(home, "projects", "b__app"));
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe("checks result tail", () => {
  // Fault detected: a tail of quotes and newlines doubled under JSON escaping, so the relay rejected the finished event.
  it("keeps the tail within its byte budget after JSON escaping", () => {
    const tail = jsonTailBytes(`${"\"\n".repeat(20_000)}last line`, 24 * 1024);
    expect(Buffer.byteLength(JSON.stringify(tail))).toBeLessThanOrEqual(24 * 1024);
    expect(tail.endsWith("last line")).toBe(true);
  });
});
