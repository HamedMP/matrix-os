/**
 * App AI on the owner's own Codex login (their ChatGPT subscription), for
 * callers such as the blackboard composer when Matrix AI is not funded. One
 * `codex exec` per request, as a text completion only:
 *
 * - read-only sandbox, no approvals, every tool feature off, web search off,
 *   no user `config.toml` (so no MCP servers, hooks or profiles), no rules,
 *   no saved session, in a fresh empty working folder removed afterwards;
 * - the login Chat uses: `CODEX_HOME` from the owner's native Codex
 *   environment, and only the environment keys that locate it. No provider or
 *   platform secret reaches the child, whatever the parent holds;
 * - the prompt on stdin, never the command line; a deadline, then SIGKILL;
 *   bounded stdout and stderr;
 * - before and after the run, the owner's grant is rechecked and the login's
 *   account must still be the exact authenticated account the route names.
 */
import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CodexNativeAccountMetadata } from "../ai-providers/codex-native-account-metadata.js";
import type { NativeProviderProfileGuard } from "../ai-providers/native-provider-profile-guard.js";

const DEFAULT_TIMEOUT_MS = 120_000;
const KILL_GRACE_MS = 2_000;
const MAX_PROMPT_BYTES = 192 * 1024;
const MAX_LINE_BYTES = 1024 * 1024;
const MAX_STDOUT_BYTES = 4 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const MAX_EVENTS = 2_048;
const MAX_TEXT_CHARS = 64_000;
/** The catalog's "Selected in Codex" model: the CLI's own default, so no `--model`. */
const CODEX_DEFAULT_MODEL = "provider-default";
const MODEL = /^[A-Za-z0-9._:/-]{1,128}$/;
/** Keys that locate the binary and the login; everything else is dropped. */
const ENVIRONMENT_KEYS = ["HOME", "CODEX_HOME", "PATH", "LANG", "LC_ALL", "TMPDIR"] as const;
/** The same tool features the scope runtime's text-only Codex turns turn off (CLI 0.171). */
const DISABLED_FEATURES = [
  "shell_tool", "unified_exec", "view_image", "sleep_tool", "code_mode", "code_mode_host", "multi_agent", "multi_agent_v2",
  "apps", "plugins", "tool_suggest", "goals", "standalone_web_search", "image_generation",
] as const;

type SpawnProcess = (command: string, args: readonly string[], options: SpawnOptionsWithoutStdio & { stdio: ["pipe", "pipe", "pipe"] }) => ChildProcessWithoutNullStreams;

export interface CodexProfileCompletion {
  generate(input: { modelId: string; prompt: string; accountLabel: string; signal: AbortSignal; revalidate: () => Promise<boolean> }): Promise<string>;
}

export function codexExecArgs(modelId: string): string[] {
  return [
    "--ask-for-approval", "never", "--sandbox", "read-only",
    ...DISABLED_FEATURES.flatMap((feature) => ["--disable", feature]),
    "--config", "web_search=\"disabled\"",
    "--config", "tools.update_plan.enabled=false",
    "--config", "tools.experimental_request_user_input.enabled=false",
    "exec", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--json", "--skip-git-repo-check", "--color", "never",
    ...(modelId === CODEX_DEFAULT_MODEL ? [] : ["--model", modelId]),
    "-",
  ];
}

function safeEnvironment(source: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = { NO_COLOR: "1" };
  for (const key of ENVIRONMENT_KEYS) if (typeof source[key] === "string" && source[key]) env[key] = source[key];
  if (!env.HOME || !env.CODEX_HOME) throw new Error("Codex login unavailable");
  return env;
}

/** The final agent message of a completed turn, from `codex exec --json` events. */
export function codexFinalMessage(lines: readonly string[]): string {
  let text: string | undefined;
  let completed = false;
  for (const line of lines) {
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch (error) {
      if (error instanceof SyntaxError) throw new Error("Invalid Codex event");
      throw error;
    }
    if (!event || typeof event !== "object") continue;
    const { type, item } = event as { type?: unknown; item?: { type?: unknown; text?: unknown } };
    if (type === "turn.failed" || type === "error") throw new Error("Codex turn failed");
    if (type === "turn.completed") completed = true;
    if (type === "item.completed" && item?.type === "agent_message" && typeof item.text === "string") text = item.text;
  }
  if (!completed || text === undefined || !text.trim() || text.length > MAX_TEXT_CHARS) throw new Error("Codex turn incomplete");
  return text;
}

async function runCodex(input: { spawnProcess: SpawnProcess; executable: string; args: string[]; cwd: string; env: Record<string, string>; prompt: string; signal: AbortSignal }): Promise<string[]> {
  input.signal.throwIfAborted();
  const child = input.spawnProcess(input.executable, input.args, { cwd: input.cwd, env: input.env, stdio: ["pipe", "pipe", "pipe"] });
  const lines: string[] = [];
  let pending = "";
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let overflow = false;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    child.kill("SIGTERM");
    killTimer ??= setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
    killTimer.unref?.();
  };
  const exceed = () => { overflow = true; stop(); };
  child.stdout.on("data", (chunk: Buffer | string) => {
    stdoutBytes += Buffer.byteLength(chunk);
    if (overflow || stdoutBytes > MAX_STDOUT_BYTES) return exceed();
    const parts = (pending + String(chunk)).split("\n");
    pending = parts.pop() ?? "";
    if (Buffer.byteLength(pending) > MAX_LINE_BYTES) return exceed();
    for (const part of parts) if (part.trim()) lines.push(part);
    if (lines.length > MAX_EVENTS) exceed();
  });
  child.stderr.on("data", (chunk: Buffer | string) => {
    stderrBytes += Buffer.byteLength(chunk);
    if (stderrBytes > MAX_STDERR_BYTES) exceed();
  });
  input.signal.addEventListener("abort", stop, { once: true });
  try {
    const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child.once("error", () => reject(new Error("Codex unavailable")));
      child.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
        clearTimeout(killTimer);
        resolve({ code, signal });
      });
    });
    child.stdin.on("error", (error: Error) => console.warn("[app-ai] Codex input closed:", error.name));
    child.stdin.end(input.prompt);
    const result = await exit;
    input.signal.throwIfAborted();
    if (overflow) throw new Error("Codex output too large");
    if (result.signal !== null || result.code !== 0) throw new Error("Codex exited");
    if (pending.trim()) lines.push(pending);
    return lines;
  } finally {
    input.signal.removeEventListener("abort", stop);
    if (child.exitCode === null && child.signalCode === null) stop();
  }
}

export function createCodexProfileCompletion(options: {
  executable: string;
  homePath: string;
  /** The owner's native Codex environment (the one Chat and Settings use). */
  environment(): Record<string, string>;
  /** Fresh native identity of the Codex login; without one the route never runs. */
  readAccount?: (options: { includeUsage: false }) => Promise<CodexNativeAccountMetadata | null>;
  profileGuard?: Pick<NativeProviderProfileGuard, "assertReadable">;
  spawnProcess?: SpawnProcess;
  timeoutMs?: number;
  tempRoot?: string;
}): CodexProfileCompletion {
  const spawnProcess = options.spawnProcess ?? (spawn as unknown as SpawnProcess);
  return {
    async generate(input) {
      const deadline = AbortSignal.any([input.signal, AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS)]);
      let cwd: string | undefined;
      try {
        deadline.throwIfAborted();
        if (!MODEL.test(input.modelId) || !input.prompt.trim() || Buffer.byteLength(input.prompt) > MAX_PROMPT_BYTES) throw new Error("Invalid request");
        const exactAccount = async () => {
          await options.profileGuard?.assertReadable("codex");
          const account = await options.readAccount?.({ includeUsage: false });
          deadline.throwIfAborted();
          return account?.authMethod === "terminal" && account.accountLabel === input.accountLabel
            && Date.parse(account.checkedAt) <= Date.now() && Date.parse(account.staleAfter) > Date.now();
        };
        if (!await input.revalidate() || !await exactAccount()) throw new Error("Codex login changed");
        const env = safeEnvironment(options.environment());
        cwd = await mkdtemp(join(options.tempRoot ?? tmpdir(), "matrix-app-ai-codex-"));
        const lines = await runCodex({ spawnProcess, executable: options.executable, args: codexExecArgs(input.modelId), cwd, env, prompt: input.prompt, signal: deadline });
        const text = codexFinalMessage(lines);
        if (!await input.revalidate()) throw new Error("App AI access revoked");
        return text;
      } catch (error) {
        console.warn("[app-ai] Codex login completion unavailable:", error instanceof Error ? error.name : "UnknownError");
        throw new Error("App AI is unavailable");
      } finally {
        if (cwd) await rm(cwd, { recursive: true, force: true }).catch((error: unknown) => console.warn("[app-ai] Codex folder not removed:", error instanceof Error ? error.name : "UnknownError"));
      }
    },
  };
}
