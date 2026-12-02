import { EventEmitter } from "node:events";
import { readFileSync, statSync } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createClaudeChatProviderAdapter } from "../../packages/gateway/src/chat/claude-provider-adapter.js";
import { createMatrixMcpCapabilityRegistry, type MatrixMcpCapabilityIssuer } from "../../packages/gateway/src/chat/matrix-mcp-launch.js";

function fakeClaude() {
  return vi.fn(() => {
    const process = new EventEmitter();
    const stdout = new EventEmitter(), stderr = new EventEmitter();
    return Object.assign(process, { stdout, stderr, kill: vi.fn(), stdin: {
      write(line: string, callback?: (error?: Error | null) => void) {
        callback?.();
        if (JSON.parse(line).type === "user") queueMicrotask(() => {
          stdout.emit("data", Buffer.from(`${JSON.stringify({ type: "result", subtype: "success", result: "ok", session_id: "session_fixture" })}\n`));
          process.emit("exit", 0, null);
        });
        return true;
      },
    } });
  });
}

async function run(input: { projectSlug?: string; sharedScopeId?: string; interactionMode?: string }) {
  const registry = createMatrixMcpCapabilityRegistry({ configuredOwnerId: "owner_fixture" });
  const issued: Array<{ input: Parameters<MatrixMcpCapabilityIssuer["issue"]>[0]; token?: string }> = [];
  const issuer: MatrixMcpCapabilityIssuer = {
    issue(value) {
      const capability = registry.issue(value);
      // Keep the grant alive past the run so the test can read what it allows.
      issued.push({ input: value, ...(capability ? { token: capability.token } : {}) });
      return capability ? { ...capability, revoke: () => {} } : null;
    },
  };
  const adapter = createClaudeChatProviderAdapter({
    homePath: "/safe/home", spawnFn: fakeClaude(), resolveCredentialEnv: async () => ({}), matrixMcpCapabilityIssuer: issuer,
  });
  for await (const _ of adapter.start({
    owner: { type: "personal", ownerId: "owner_fixture" }, chatId: "chat_fixture", turnId: "cturn_fixture", runId: "run_fixture",
    prompt: "Work on the task", parts: [{ type: "text", text: "Work on the task" }],
    selection: { instanceId: "claude_code_default", model: "claude-haiku-4-5" },
    interactionMode: input.interactionMode ?? "default", permissionMode: "supervised", signal: new AbortController().signal,
    ...(input.projectSlug ? { projectSlug: input.projectSlug } : {}),
    ...(input.sharedScopeId ? { sharedScopeId: input.sharedScopeId } : {}),
  })) { /* Drain the native transport. */ }
  return { registry, issued };
}

// Fault detected: a chat run's token covered only integrations and Custom MCP, so its
// project board tools were refused by the gateway.
describe("Claude chat run board grant", () => {
  it("grants a project chat's run token its own board, as the chat", async () => {
    const { registry, issued } = await run({ projectSlug: "alpha" });
    try {
      expect(issued[0]!.input.board).toEqual({ chatId: "chat_fixture", projectSlug: "alpha" });
      const token = issued[0]!.token!;
      expect(registry.resolveRunContext(token, "POST", "/api/projects/alpha/tasks")?.board)
        .toEqual({ chatId: "chat_fixture", projectSlug: "alpha", readOnly: false });
      expect(registry.resolveRunContext(token, "GET", "/api/project-tasks/session")).not.toBeNull();
      expect(registry.resolveRunContext(token, "GET", "/api/projects/beta/tasks")).toBeNull();
      expect(registry.resolveRunContext(token, "DELETE", "/api/projects/alpha/tasks/task_1")).toBeNull();
    } finally { registry.close(); }
  });

  it("keeps a review run read-only and gives no board to a chat without a project or a shared chat", async () => {
    const review = await run({ projectSlug: "alpha", interactionMode: "review" });
    try {
      const token = review.issued[0]!.token!;
      expect(review.registry.resolveRunContext(token, "GET", "/api/projects/alpha/tasks")?.board?.readOnly).toBe(true);
      expect(review.registry.resolveRunContext(token, "POST", "/api/projects/alpha/tasks")).toBeNull();
    } finally { review.registry.close(); }
    for (const input of [{}, { projectSlug: "alpha", sharedScopeId: "scope_1" }]) {
      const { registry, issued } = await run(input);
      try {
        expect(issued[0]!.input.board).toBeUndefined();
        expect(registry.resolveRunContext(issued[0]!.token!, "GET", "/api/project-tasks/session")).toBeNull();
      } finally { registry.close(); }
    }
  });
});

// Fault detected: a retained Claude process keeps its launch environment, so Bash commands
// such as `matrix tasks done` used the first turn's run token after it was revoked.
describe("Claude chat run board token file", () => {
  it("writes each turn's run token to an owner-only file named in the launch env and clears it at turn end", async () => {
    const home = await mkdtemp(join(tmpdir(), "matrix-board-token-home-"));
    try {
      const registry = createMatrixMcpCapabilityRegistry({ configuredOwnerId: "owner_fixture" });
      const tokens: string[] = [];
      const issuer: MatrixMcpCapabilityIssuer = {
        issue(value) {
          const capability = registry.issue(value);
          if (capability) tokens.push(capability.token);
          return capability;
        },
      };
      const seen: Array<{ file?: string; content?: string; mode?: number }> = [];
      const claude = fakeClaude();
      const spawnFn = vi.fn((command: string, args: string[], options: { env?: Record<string, string> }) => {
        // The gateway writes the turn's token before the process can run a Bash command.
        const file = options.env?.MATRIX_AGENT_BOARD_TOKEN_FILE;
        seen.push(file ? { file, content: readFileSync(file, "utf8").trim(), mode: statSync(file).mode & 0o777 } : {});
        return claude(command, args, options);
      });
      const adapter = createClaudeChatProviderAdapter({
        homePath: home, spawnFn: spawnFn as never, resolveCredentialEnv: async () => ({}), matrixMcpCapabilityIssuer: issuer,
      });
      for (const turn of [1, 2]) {
        for await (const _ of adapter.start({
          owner: { type: "personal", ownerId: "owner_fixture" }, chatId: "chat_fixture", turnId: `cturn_${turn}`, runId: `run_${turn}`,
          prompt: "Work on the task", parts: [{ type: "text", text: "Work on the task" }],
          selection: { instanceId: "claude_code_default", model: "claude-haiku-4-5" },
          interactionMode: "default", permissionMode: "supervised", signal: new AbortController().signal, projectSlug: "alpha",
        })) { /* Drain the native transport. */ }
      }
      const file = join(home, ".cache", "matrix", "chat-board-tokens", "chat_fixture.token");
      expect(seen.map((entry) => entry.content)).toEqual(tokens);
      expect(seen.every((entry) => entry.file === file && entry.mode === 0o600)).toBe(true);
      await vi.waitFor(async () => { await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" }); });
      registry.close();
    } finally { await rm(home, { recursive: true, force: true }); }
  });
});

// Fault detected: a supervised Claude chat was handed the board tools and a board grant,
// but its permission settings never allowed them and the stdio permission handler has
// no approval path for them, so every board tool call was denied.
describe("Claude chat run board tool permissions", () => {
  const READ = ["mcp__matrix-integrations__project_task_list", "mcp__matrix-integrations__project_task_get"];
  const WRITE = ["create", "update", "move", "comment", "start"].map((name) => `mcp__matrix-integrations__project_task_${name}`);

  async function allowList(input: { projectSlug?: string; sharedScopeId?: string; interactionMode?: string }): Promise<string[]> {
    const registry = createMatrixMcpCapabilityRegistry({ configuredOwnerId: "owner_fixture" });
    const claude = fakeClaude();
    let settings: { permissions?: { allow?: string[] } } = {};
    const spawnFn = vi.fn((command: string, args: string[], options: unknown) => {
      settings = JSON.parse(args[args.indexOf("--settings") + 1]!);
      return claude(command, args, options as never);
    });
    const adapter = createClaudeChatProviderAdapter({
      homePath: "/safe/home", spawnFn: spawnFn as never, resolveCredentialEnv: async () => ({}), matrixMcpCapabilityIssuer: registry,
    });
    try {
      for await (const _ of adapter.start({
        owner: { type: "personal", ownerId: "owner_fixture" }, chatId: "chat_fixture", turnId: "cturn_fixture", runId: "run_fixture",
        prompt: "Work on the task", parts: [{ type: "text", text: "Work on the task" }],
        selection: { instanceId: "claude_code_default", model: "claude-haiku-4-5" },
        interactionMode: input.interactionMode ?? "default", permissionMode: "supervised", signal: new AbortController().signal,
        ...(input.projectSlug ? { projectSlug: input.projectSlug } : {}),
        ...(input.sharedScopeId ? { sharedScopeId: input.sharedScopeId } : {}),
      })) { /* Drain the native transport. */ }
    } finally { registry.close(); }
    return settings.permissions?.allow ?? [];
  }

  it("allows a supervised project chat its own board tools", async () => {
    expect(await allowList({ projectSlug: "alpha" })).toEqual(expect.arrayContaining([...READ, ...WRITE]));
  });

  it("allows only board reads to a review run and no board tools without a board grant", async () => {
    const review = await allowList({ projectSlug: "alpha", interactionMode: "review" });
    expect(review).toEqual(expect.arrayContaining(READ));
    expect(review.some((tool) => WRITE.includes(tool))).toBe(false);
    for (const input of [{}, { projectSlug: "alpha", sharedScopeId: "scope_1" }]) {
      expect((await allowList(input)).some((tool) => tool.includes("__project_task_"))).toBe(false);
    }
  });
});
