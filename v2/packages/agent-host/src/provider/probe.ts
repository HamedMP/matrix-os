import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { z } from "zod";
import type { ComputerId, HarnessStatus } from "../chat.ts";
import { HarnessKind, type Effort, type Model } from "../chat.ts";

const binaryNames = {
  "claude-code": "claude",
  codex: "codex",
  opencode: "opencode",
  pi: "pi",
  antigravity: "agy",
  hermes: "hermes",
};
const efforts: Effort[] = ["low", "medium", "high", "max"];
const catalog: Partial<Record<HarnessKind, Model[]>> = {
  "claude-code": [
    { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", efforts },
    { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", efforts },
    { id: "claude-opus-5-5", name: "Claude Opus 5.5", efforts },
    { id: "claude-fable-5-2", name: "Claude Fable 5.2", efforts },
  ],
  codex: [
    { id: "gpt-6.1-sol", name: "GPT-6.1 Sol", efforts },
    { id: "gpt-6-astra", name: "GPT-6 Astra", efforts },
    { id: "gpt-6-luna", name: "GPT-6 Luna", efforts },
  ],
};

export async function binaryPath(harness: HarnessKind, env = process.env) {
  const directories = (env.PATH?.split(delimiter) ?? []).filter(isAbsolute);
  const candidates = await Promise.all(
    directories.map(async (directory) => {
      const candidate = join(directory, binaryNames[harness] + (process.platform === "win32" ? ".exe" : ""));
      try {
        await access(candidate, constants.X_OK);
        if ((await stat(candidate)).isFile()) return candidate;
      } catch (error) {
        if (!(
          error instanceof Error &&
          "code" in error &&
          ["ENOENT", "EACCES", "ENOTDIR"].includes(String(error.code))
        ))
          throw error;
      }
      return null;
    }),
  );
  return candidates.find((candidate) => candidate !== null) ?? null;
}

function run(binary: string, args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<{ output: string; ok: boolean; timedOut: boolean }>((resolve) => {
    const child = execFile(
      binary,
      args,
      { env, timeout: 3000, killSignal: "SIGKILL", maxBuffer: 65536, windowsHide: true },
      (error, stdout, stderr) => {
        resolve({ output: stdout.trim() || stderr.trim(), ok: !error, timedOut: !!error?.killed });
      },
    );
    child.stdin?.end();
  });
}

async function credentialPresent(harness: HarnessKind, env: NodeJS.ProcessEnv) {
  const home = env.HOME ?? homedir();
  const file = {
    "claude-code": join(env.CLAUDE_CONFIG_DIR ?? join(home, ".claude"), ".credentials.json"),
    codex: join(env.CODEX_HOME ?? join(home, ".codex"), "auth.json"),
    opencode: join(env.XDG_DATA_HOME ?? join(home, ".local/share"), "opencode/auth.json"),
    pi: join(env.PI_CODING_AGENT_DIR ?? join(home, ".pi/agent"), "auth.json"),
    antigravity: join(env.GEMINI_HOME ?? join(home, ".gemini"), "antigravity-acp/acp_token.json"),
    hermes: join(env.HERMES_HOME ?? join(home, ".hermes"), "auth.json"),
  }[harness];
  try {
    return (await stat(file)).isFile();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

async function loginState(
  harness: HarnessKind,
  binary: string,
  env: NodeJS.ProcessEnv,
): Promise<HarnessStatus["state"]> {
  if (harness === "claude-code" || harness === "codex") {
    const result = await run(binary, harness === "codex" ? ["login", "status"] : ["auth", "status", "--json"], env);
    if (result.timedOut) return "broken";
    if (harness === "claude-code") {
      const status = z.object({ loggedIn: z.boolean() }).safeParse(parseStatus(result.output));
      if (status.success) return status.data.loggedIn ? "ready" : "signed-out";
    }
    if (/not logged in|signed out|not signed in/i.test(result.output)) return "signed-out";
    if (result.ok && /logged in|signed in/i.test(result.output)) return "ready";
  }
  return (await credentialPresent(harness, env)) ? "ready" : "signed-out";
}
function parseStatus(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function probe(harness: HarnessKind, computerId: ComputerId, env = process.env): Promise<HarnessStatus> {
  const binary = await binaryPath(harness, env);
  const versionResult = binary ? await run(binary, ["--version"], env) : null;
  const version = versionResult?.ok ? (versionResult.output.match(/\d+\.\d+\.\d+(?:-[\w.-]+)?/)?.[0] ?? null) : null;
  const state = !binary ? "missing" : !version ? "broken" : await loginState(harness, binary, env);
  const enabled = state === "ready" && !!catalog[harness];
  return {
    harness,
    computerId,
    state,
    binary,
    version,
    models: enabled ? (catalog[harness] ?? []) : [],
    capabilities: {
      streamsText: enabled,
      streamsReasoning: enabled,
      interrupt: enabled,
      resume: enabled,
      queue: false,
      steer: false,
      approvals: { commands: enabled, fileChanges: enabled },
      rollbackConversation: false,
      modelSwitchInSession: enabled,
      efforts: enabled ? efforts : [],
    },
  };
}

export const harnesses = (computerId: ComputerId) =>
  Promise.all(HarnessKind.options.map((harness) => probe(harness, computerId)));
