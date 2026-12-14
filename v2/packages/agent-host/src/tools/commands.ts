import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HarnessCommands, HarnessKind, SlashCommand } from "../chat.ts";
import { binaryPath } from "../provider/probe.ts";
import { codexRequests, parseCodexSkills } from "./codex-rpc.ts";
import { claudeSkills } from "./skills.ts";

const ttlMs = 60_000;
const maxCached = 32;
const cache = new Map<string, { at: number; value: Promise<HarnessCommands> }>();

export const codexCommands: SlashCommand[] = [
  { name: "compact", description: "Summarize the conversation to free context", hint: "" },
];

function withTimeout<T>(promise: Promise<T>, ms: number) {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Timed out")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function claudeCommands(binary: string, cwd: string): Promise<SlashCommand[]> {
  const stop = new AbortController();
  const none: SDKUserMessage[] = [];
  async function* idle(): AsyncGenerator<SDKUserMessage> {
    await new Promise((resolve) => stop.signal.addEventListener("abort", resolve, { once: true }));
    yield* none;
  }
  const runtime = query({
    prompt: idle(),
    options: {
      abortController: stop,
      cwd,
      pathToClaudeCodeExecutable: binary,
      settingSources: ["user", "project", "local"],
      settings: { disableAllHooks: true },
    },
  });
  try {
    const commands = await withTimeout(runtime.supportedCommands(), 20_000);
    const seen = new Set<string>();
    return commands.flatMap((command) => {
      const name = command.name.trim();
      if (!name || name.length > 120 || /\s/.test(name) || seen.has(name)) return [];
      seen.add(name);
      return [{ name, description: command.description.slice(0, 500), hint: command.argumentHint.slice(0, 200) }];
    });
  } finally {
    stop.abort();
    runtime.close();
  }
}

async function load(harness: HarnessKind, cwd: string): Promise<HarnessCommands> {
  const binary = await binaryPath(harness);
  if (harness === "claude-code") {
    const [commands, skills] = await Promise.all([binary ? claudeCommands(binary, cwd) : [], claudeSkills(cwd)]);
    return { commands: commands.slice(0, 1000), skills };
  }
  if (harness === "codex") {
    const skills = binary
      ? await codexRequests(binary, cwd, async (request) =>
          parseCodexSkills(await request("skills/list", { cwds: [cwd] }), cwd),
        )
      : [];
    return { commands: codexCommands, skills };
  }
  return { commands: [], skills: [] };
}

export function harnessCommands(harness: HarnessKind, cwd: string) {
  const key = `${harness}\0${cwd}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < ttlMs) return cached.value;
  const value = load(harness, cwd);
  cache.delete(key);
  cache.set(key, { at: Date.now(), value });
  value.catch(() => cache.delete(key));
  for (const entry of cache.keys()) {
    if (cache.size <= maxCached) break;
    cache.delete(entry);
  }
  return value;
}
