import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildHarnessArgv, buildStageCommand, factoryTemplateName, renderFactoryTemplate, resolveFactoryCommandMode, shellQuote, writeFactoryTemplate,
} from "../../../../packages/gateway/src/factory/runner/harness-commands.js";
import { createTerminalTemplates } from "../../../../packages/gateway/src/terminal-agent/templates.js";

const run = promisify(execFile);
describe("factory command mode", () => {
  it("uses full-auto only on factory computers, interactive in local test mode, and refuses elsewhere", () => {
    expect(resolveFactoryCommandMode({ provisioningClass: "factory", localMode: false })).toBe("full_auto");
    expect(resolveFactoryCommandMode({ provisioningClass: undefined, localMode: true })).toBe("interactive");
    expect(() => resolveFactoryCommandMode({ provisioningClass: "standard", localMode: false })).toThrow(
      expect.objectContaining({ code: "full_auto_refused" }),
    );
    expect(() => resolveFactoryCommandMode({ provisioningClass: undefined, localMode: false })).toThrow(
      expect.objectContaining({ code: "full_auto_refused" }),
    );
  });
  it("adds full-auto flags only in full-auto mode and leaves the default model to the harness", () => {
    expect(buildHarnessArgv("claude", "default", "full_auto")).toEqual(["claude", "--dangerously-skip-permissions"]);
    expect(buildHarnessArgv("claude", "claude-opus-5", "interactive")).toEqual(["claude", "--model", "claude-opus-5"]);
    expect(buildHarnessArgv("codex", null, "full_auto")).toEqual(["codex", "--dangerously-bypass-approvals-and-sandbox"]);
    expect(buildHarnessArgv("opencode", "x/y", "full_auto")).toEqual(["opencode", "--model", "x/y"]);
    expect(() => buildHarnessArgv("claude", "a; rm -rf /", "interactive")).toThrow(expect.objectContaining({ code: "invalid_request" }));
  });
});
describe("stage command", () => {
  it("quotes every word so the shell runs exactly the harness with the stage identity", async () => {
    const command = buildStageCommand({
      harness: "claude", model: "opus[1m]", mode: "full_auto", stageRunId: "stg_abcdef123456", stageDir: "/home/m/factory/it's here",
    });
    expect(command).toBe(
      "exec env MATRIX_FACTORY_STAGE_RUN='stg_abcdef123456' MATRIX_FACTORY_STAGE_DIR='/home/m/factory/it'\\''s here' "
      + "'claude' '--dangerously-skip-permissions' '--model' 'opus[1m]'",
    );
    // The shell sees the same words (replace the harness with printf to observe argv).
    const probe = command.replace("'claude'", "'printf' '%s\\n'").replace("exec env", "env");
    const { stdout } = await run("sh", ["-c", probe]);
    expect(stdout.split("\n").filter(Boolean)).toEqual(["--dangerously-skip-permissions", "--model", "opus[1m]"]);
  });
  it("refuses ids and paths that are not validated", () => {
    expect(() => buildStageCommand({ harness: "pi", model: null, mode: "interactive", stageRunId: "stg_$(id)", stageDir: "/x" })).toThrow();
    expect(() => buildStageCommand({ harness: "pi", model: null, mode: "interactive", stageRunId: "stg_abcdef123456", stageDir: "relative" })).toThrow();
    expect(shellQuote("a'b")).toBe("'a'\\''b'");
  });
});
describe("derived template", () => {
  let home: string;
  beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "factory-template-")); });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });
  it("is a terminal template the terminal agents can load, owner-only", async () => {
    const command = buildStageCommand({ harness: "codex", model: null, mode: "interactive", stageRunId: "stg_abcdef123456", stageDir: `${home}/s` });
    const path = await writeFactoryTemplate(home, "engineer", "stg_abcdef123456", renderFactoryTemplate({ roleId: "engineer", stageRunId: "stg_abcdef123456", roleName: "Engineer", command }));
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const name = factoryTemplateName("engineer", "stg_abcdef123456");
    expect(await createTerminalTemplates({ homePath: home }).get(name)).toMatchObject({ name, command, body: "", source: "matrix" });
  });
});
