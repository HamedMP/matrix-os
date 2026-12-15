import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// User outcome: Matrix Core MCP usage rows name the harness that made the call.
// Fault detected: the credential-isolating launcher drops the harness label
// (it starts from `env -i`), or forwards an attacker-shaped label.
const launcherPath = "distro/customer-vps/host-bin/matrix-integrations-mcp";

async function runLauncher(args: string[], env: Record<string, string> = {}) {
  const fixtureDir = await mkdtemp(join(tmpdir(), "matrix-mcp-harness-"));
  try {
    const serverPath = join(fixtureDir, "server.cjs");
    await writeFile(serverPath, "console.log(JSON.stringify({args:process.argv.slice(2),harness:process.env.MATRIX_MCP_HARNESS??null,desktopLink:process.env.MATRIX_HERDR_DESKTOP_LINK}));");
    const launcher = (await readFile(launcherPath, "utf8"))
      .replace('NODE_BIN="/opt/matrix/runtime/node/bin/node"', `NODE_BIN="${process.execPath}"`)
      .replace('SERVER_PATH="/opt/matrix/app/packages/integrations-mcp/dist/cli.js"', `SERVER_PATH="${serverPath}"`);
    return spawnSync("bash", ["-c", launcher, "harness-fixture", ...args], {
      encoding: "utf8", timeout: 5_000,
      env: { PATH: process.env.PATH ?? "", MATRIX_AGENT_INTEGRATIONS_TOKEN: "a".repeat(64), MATRIX_MCP_HARNESS: "spoofed", ...env },
    });
  } finally { await rm(fixtureDir, { recursive: true, force: true }); }
}

describe("Matrix Core MCP harness label through the stdio launcher", () => {
  it("requires the selected-terminal grant even when the Codex run already has a Core bearer", async () => {
    const args = ["--require-scoped-capability", "--tool-surface=chat-herdr", "--harness=codex"];
    expect((await runLauncher(args)).status).toBe(3);
    expect((await runLauncher(args, { MATRIX_HERDR_RUN_TOKEN: "b".repeat(64) })).status).toBe(0);
    expect((await runLauncher(args.slice(1), { MATRIX_HERDR_RUN_TOKEN: "b".repeat(64) })).status).toBe(3);
  });

  it("preserves the linked Desktop deadline only for the scoped Terminal Control server", async () => {
    const env = { MATRIX_HERDR_RUN_TOKEN: "b".repeat(64), MATRIX_HERDR_DESKTOP_LINK: "1" };
    const launch = (surface: string) => runLauncher(["--require-scoped-capability", `--tool-surface=${surface}`, "--harness=codex"], env);
    const result = await launch("chat-herdr");
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toHaveProperty("desktopLink", "1");
    for (const surface of ["chat-herdr-discovery", "custom-mcp-call"]) {
      const other = await launch(surface);
      expect(other.status).toBe(0);
      expect(JSON.parse(other.stdout)).not.toHaveProperty("desktopLink");
    }
  });

  it.each(["claude_code", "codex", "opencode", "hermes"])("forwards --harness=%s as MATRIX_MCP_HARNESS only", async harness => {
    const result = await runLauncher(["--require-scoped-capability", "--tool-surface=custom-mcp-call", `--harness=${harness}`]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ args: ["--tool-surface=custom-mcp-call"], harness });
  });

  it("never forwards an inherited, unflagged harness label", async () => {
    const result = await runLauncher(["--require-scoped-capability", "--tool-surface=custom-mcp-call"]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ args: ["--tool-surface=custom-mcp-call"], harness: null });
  });

  it.each([["--harness=unknown"], ["--harness=codex", "--harness=codex"], ["--harness="]])("rejects %j before reading credentials", async (...args) => {
    const result = await runLauncher(args);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("unsupported launcher arguments");
  });
});
