import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { z } from "zod/v4";
import { TerminalHostLaunchSchema } from "./host-descriptor.js";
export const TerminalHarnessSchema = z.enum(["claude", "codex", "hermes", "opencode", "pi"]);
export type TerminalHarness = z.infer<typeof TerminalHarnessSchema>;
/** A user selects a server-owned builder. No argv/env/identity/target/permission overrides. */
export const TerminalManagedLaunchSchema = z.object({ harness: TerminalHarnessSchema }).strict();
export type TerminalManagedLaunch = z.infer<typeof TerminalManagedLaunchSchema>;
const NATIVE_LOGIN_PATH = "/opt/matrix/app/node_modules/.bin";
const commands: Record<TerminalHarness, { command: string; displayName: string; args: string[] }> = {
  claude: { command: "claude", displayName: "Claude", args: [] },
  codex: { command: "codex", displayName: "Codex", args: ["--no-alt-screen"] },
  hermes: { command: "hermes", displayName: "Hermes", args: [] },
  opencode: { command: "opencode", displayName: "OpenCode", args: [] },
  pi: { command: "pi", displayName: "Pi", args: [] },
};
/** Original menu command, resolved by the owner's login shell. No source authority. */
export function terminalNativeOrdinaryCommand(raw: TerminalManagedLaunch): string[] {
  const selected = commands[TerminalManagedLaunchSchema.parse(raw).harness];
  return ["sh", "-lc", [selected.command, ...selected.args].join(" ")];
}
type Runner = (command: string, args: string[], options: { cwd: string; timeout: number; env: Record<string, string> }) => Promise<{ stdout: string; stderr: string }>;
const quoteShell = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
/** Interactive native CLI commands inherit the owner's permission configuration. */
export function createTerminalNativeLauncher(options: {
  homePath: string; nodePrefix?: string; searchDirectories?: string[]; runCommand?: Runner;
  claudeSessionHook?: { node: string; hook: string };
}) {
  const home = resolve(options.homePath), prefix = resolve(options.nodePrefix ?? process.env.MATRIX_NODE_PREFIX ?? "/opt/matrix/runtime/node");
  const directories = options.searchDirectories ?? [join(home, ".local", "bin"), join(prefix, "bin"), "/opt/matrix/bin", "/usr/local/bin", "/usr/bin", "/bin"];
  if (directories.length > 32 || directories.some(path => !isAbsolute(path) || /[\0\r\n:]/.test(path))) throw new Error("Terminal launch unavailable");
  const env = { HOME: home, MATRIX_HOME: home, MATRIX_NODE_PREFIX: prefix, PATH: directories.join(":"), TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "C.UTF-8" };
  const exec = promisify(execFile), run: Runner = options.runCommand ?? ((command, args, input) => exec(command, args, { ...input, encoding: "utf8", maxBuffer: 128 * 1024 }));
  async function executable(harness: TerminalHarness) {
    for (const directory of directories) {
      const candidate = join(directory, commands[harness].command);
      try { await access(candidate, constants.X_OK); const path = await realpath(candidate); if ((await stat(path)).isFile()) return path; }
      catch (error) { if (!(error instanceof Error && "code" in error && ["ENOENT", "EACCES", "ENOTDIR"].includes(String(error.code)))) throw error; }
    }
    return undefined;
  }
  async function ready(harness: TerminalHarness) {
    const path = await executable(harness);
    if (!path) return { installState: "missing" as const };
    try { const version = await run(path, ["--version"], { cwd: home, timeout: 5000, env }); return { installState: "installed" as const, path, version: (version.stdout || version.stderr).trim().split("\n")[0]?.slice(0, 256) }; }
    catch (error) { console.warn("[terminal-launch] Native readiness unavailable", error instanceof Error ? error.name : "UnknownError"); return { installState: "unknown" as const }; }
  }
  async function build(raw: TerminalManagedLaunch, cwd: string, observedCommand?: string) {
    const { harness } = TerminalManagedLaunchSchema.parse(raw);
    if (cwd.includes("\0") || cwd !== "" && (isAbsolute(cwd) || cwd.split(sep).some(part => !part || part === "." || part === ".."))) {
      throw new Error("Terminal launch unavailable");
    }
    const [actualHome, actualCwd] = await Promise.all([realpath(home), realpath(join(home, cwd))]), rel = relative(actualHome, actualCwd);
    if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel) || !(await stat(actualCwd)).isDirectory()) throw new Error("Terminal launch unavailable");
    const [, loginFlag, command] = terminalNativeOrdinaryCommand({ harness });
    // Resolve the CLI after the same login profile as the ordinary Zellij command.
    return TerminalHostLaunchSchema.parse({
      command: "/usr/bin/env",
      args: ["sh", loginFlag, 'export PATH="$PATH:' + NATIVE_LOGIN_PATH + '"; ' + (observedCommand ?? command)],
      cwd: actualCwd,
      env: { HOME: home, MATRIX_HOME: home, PATH: [join(home, ".local", "bin"), "/opt/matrix/bin", join(prefix, "bin"), "/usr/local/bin", "/usr/bin", "/bin"].join(":"),
        TERM: "xterm-256color", COLORTERM: "truecolor" },
      inheritEnv: false,
      profile: "login-shell",
    });
  }
  return {
    async status(harness: TerminalHarness) {
      const selected = TerminalHarnessSchema.parse(harness), state = await ready(selected);
      return { id: selected, command: commands[selected].command, displayName: commands[selected].displayName,
        installState: state.installState, installed: state.installState === "unknown" ? null : state.installState === "installed",
        authState: "unknown" as const, workspaceCompatibility: "not_applicable" as const,
        ...(state.installState === "installed" && state.version ? { version: state.version } : {}),
        errorCode: state.installState === "installed" ? null : state.installState === "missing" ? "agent_missing" : "agent_check_failed" };
    },
    build(raw: TerminalManagedLaunch, cwd: string) { return build(raw, cwd); },
    async buildObservedClaude(cwd: string) {
      const hook = options.claudeSessionHook;
      if (!hook) return undefined;
      const claudeExecutable = await executable("claude");
      if (!claudeExecutable) return undefined;
      const command = "exec /usr/bin/env -u NODE_OPTIONS -u NODE_PATH -u LD_PRELOAD -u LD_LIBRARY_PATH " +
        quoteShell(hook.node) + " " + quoteShell(hook.hook);
      const settings = { hooks: { SessionStart: [{ hooks: [{ type: "command", command, async: true, timeout: 4 }] }] } };
      const observedCommand = 'if [ -z "${CLAUDE_CONFIG_DIR:-}" ] && [ "$HOME" = ' + quoteShell(home) +
        ' ] && [ "$(command -v claude)" -ef ' + quoteShell(claudeExecutable) + ' ]; then ' +
        "exec claude --settings " + quoteShell(JSON.stringify(settings)) + "; fi; claude";
      return { launch: await build({ harness: "claude" }, cwd, observedCommand), claudeExecutable };
    },
  };
}
