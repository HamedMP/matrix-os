// Spec 2797 → Kernel tools → Who can call these tools (T059). Faults caught:
// a blackboard tool reachable from Chat, a bot, a channel or a routine (all of
// which run the default kernel tool set and read untrusted messages); a compose
// turn that can also use Bash, files or other MCP servers; and a tool that
// still acts after its turn ended or for another owner's turn.
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MatrixDB } from "../../../packages/kernel/src/db.js";

const sdk = vi.hoisted(() => ({
  createSdkMcpServer: vi.fn((config: { name: string; tools: Array<{ name: string }> }) => config),
  tool: vi.fn((name: string, _description: string, _schema: unknown, handler: unknown) => ({ name, handler })),
  query: vi.fn(),
}));
vi.mock("@anthropic-ai/claude-agent-sdk", () => sdk);

import { createBlackboardIpcServer, createIpcServer } from "../../../packages/kernel/src/ipc-server.js";
import { composeToolGuard, runComposeKernelTurn } from "../../../packages/kernel/src/compose-turn.js";
import {
  BLACKBOARD_IPC_TOOL_NAMES,
  BLACKBOARD_TOOL_NAMES,
  blackboardToolDefinitions,
  type BlackboardToolDeps,
} from "../../../packages/kernel/src/tools/blackboard.js";

const ROOT = join(__dirname, "../../..");
const TURN = "turn_01JF9M4TABCDEF";

function deps(isLive: (ownerId: string, turnId: string) => boolean): BlackboardToolDeps {
  const port = () => vi.fn(async () => ({ ok: true }));
  return {
    turnId: TURN, ownerId: "user_a",
    turns: { isLive: vi.fn(isLive) },
    views: { catalog: port(), get: port(), sources: port() },
    drafts: { patch: port(), commit: port(), patchSpace: port() },
    ask: { ask: vi.fn(async () => ({ answered: false as const })) },
    blocks: { create: port() },
  };
}

async function sourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name === "dist" ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  }));
  return nested.flat();
}

describe("blackboard tool scope", () => {
  afterEach(() => vi.clearAllMocks());

  it("leaves every blackboard tool out of the default kernel tool set", async () => {
    await createIpcServer({} as MatrixDB, "/home/matrix/home", undefined, undefined, undefined, { request: vi.fn() } as never);
    const registered = sdk.createSdkMcpServer.mock.calls[0]![0].tools.map((tool) => tool.name);
    expect(registered.length).toBeGreaterThan(10);
    expect(registered.filter((name) => (BLACKBOARD_TOOL_NAMES as readonly string[]).includes(name))).toEqual([]);
  });

  it("is imported only by the compose turn path, never by Chat, bot, channel or routine code", async () => {
    const files = (await Promise.all(["packages", "shell/src"].map((dir) => sourceFiles(join(ROOT, dir))))).flat();
    const users: string[] = [];
    for (const file of files) {
      const text = await readFile(file, "utf8");
      if (/tools\/blackboard(?:-prompt)?\.js|createBlackboardIpcServer|blackboardToolDefinitions|runComposeKernelTurn/.test(text)) {
        users.push(relative(ROOT, file));
      }
    }
    const allowed = [
      /^packages\/kernel\/src\/(index|ipc-server|compose-turn)\.ts$/,
      /^packages\/kernel\/src\/tools\/blackboard(-prompt)?\.ts$/,
      /^packages\/gateway\/src\/blackboard\/compose[a-z-]*\.ts$/,
    ];
    expect(users.filter((file) => !allowed.some((pattern) => pattern.test(file)))).toEqual([]);
  });

  it("gives a compose turn the eight tools and nothing else", async () => {
    sdk.query.mockReturnValue({
      async *[Symbol.asyncIterator]() {
        yield { type: "result", subtype: "success", is_error: false, result: "Done", usage: { input_tokens: 3, output_tokens: 2 } };
      },
      close: vi.fn(),
    });
    const result = await runComposeKernelTurn({ deps: deps(() => true), prompt: "Make a money view", model: "claude-haiku-4-5", env: { ANTHROPIC_API_KEY: "test" }, signal: new AbortController().signal });
    expect(result).toEqual({ text: "Done", tokensIn: 3, tokensOut: 2 });

    const options = sdk.query.mock.calls[0]![0].options;
    expect(options.tools).toEqual([]);
    expect(options.allowedTools).toEqual(BLACKBOARD_IPC_TOOL_NAMES);
    expect(Object.keys(options.mcpServers)).toEqual(["matrix-os-blackboard"]);
    expect(options.mcpServers["matrix-os-blackboard"].tools.map((tool: { name: string }) => tool.name)).toEqual([...BLACKBOARD_TOOL_NAMES]);
    expect(options.settingSources).toEqual([]);
    expect(options.persistSession).toBe(false);
    expect(options.strictMcpConfig).toBe(true);
    expect(options.permissionMode).toBeUndefined();
    expect(await options.canUseTool("Bash", {})).toMatchObject({ behavior: "deny" });
  });

  it("runs the compose turn on the system prompt the gateway built (instructions plus the skill)", async () => {
    sdk.query.mockReturnValue({
      async *[Symbol.asyncIterator]() {
        yield { type: "result", subtype: "success", is_error: false, result: "Done", usage: { input_tokens: 1, output_tokens: 1 } };
      },
      close: vi.fn(),
    });
    await runComposeKernelTurn({ deps: deps(() => true), system: "Instructions\n\n# Skill", prompt: "p", model: "claude-haiku-4-5", env: {}, signal: new AbortController().signal });
    expect(sdk.query.mock.calls[0]![0].options.systemPrompt).toBe("Instructions\n\n# Skill");
  });

  it("denies any other tool in the compose turn's PreToolUse hook", async () => {
    const guard = composeToolGuard();
    expect(await guard({ tool_name: "Bash" })).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(await guard({ tool_name: "mcp__matrix-os-ipc__send_message" })).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(await guard({ tool_name: "mcp__matrix-os-blackboard__views_patch" })).toEqual({});
  });

  it("checks dependencies before the server is registered", async () => {
    const broken = { ...deps(() => true), drafts: { patch: vi.fn() } } as unknown as BlackboardToolDeps;
    await expect(createBlackboardIpcServer(broken)).rejects.toThrow(/BlackboardToolDepsMissing/);
    expect(sdk.createSdkMcpServer).not.toHaveBeenCalled();
  });

  it("refuses every tool once the turn is stale or belongs to another owner", async () => {
    const live = new Set<string>();
    const turns = deps((ownerId, turnId) => live.has(`${ownerId}:${turnId}`));
    live.add(`user_b:${TURN}`);
    for (const definition of blackboardToolDefinitions(turns)) {
      const result = await definition.handler({});
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain("no longer running");
    }
    expect(turns.turns.isLive).toHaveBeenCalledWith("user_a", TURN);
    for (const port of [turns.views.catalog, turns.views.get, turns.views.sources, turns.drafts.patch, turns.drafts.commit, turns.drafts.patchSpace, turns.ask.ask, turns.blocks.create]) {
      expect(port).not.toHaveBeenCalled();
    }
  });
});
