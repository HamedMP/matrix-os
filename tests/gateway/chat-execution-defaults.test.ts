import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { adapter, catalog, owner, principal } from "./chat-orchestrator-test-support.js";
import { ChatExecutionRootError, type ChatExecutionRootResolver } from "../../packages/gateway/src/chat/execution-root.js";
import { CanonicalChatOrchestrator } from "../../packages/gateway/src/chat/orchestrator.js";
import { CanonicalChatProviderRegistry } from "../../packages/gateway/src/chat/provider-adapter.js";
import { writeChatExecutionDefault } from "../../packages/gateway/src/chat/execution-defaults.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { createCanonicalChatService } from "../../packages/gateway/src/chat/service.js";

const WORKTREE = "wt_0123456789abcdef";

/** A task chat keeps running in its worktree when a turn names no root (spec 2699 section 3). */
describe("chat default execution root", () => {
  let repository: ChatRepository;

  beforeEach(async () => {
    repository = new ChatRepository((await createTestPGlite()).dialect);
    await repository.bootstrap();
  });
  afterEach(async () => { await repository.kysely.destroy(); });

  function orchestrator(worktrees: "optional" | "none" = "optional", removed: "worktree" | null = null, missing = true) {
    const resolve = vi.fn<ChatExecutionRootResolver["resolve"]>(async (_owner, ref) => {
      if (ref.kind === removed) throw new ChatExecutionRootError("invalid_root", missing);
      return {
      ref, fingerprint: "a".repeat(64), primaryWorkspaceRoot: ref.kind === "worktree" ? "/safe/worktree" : "/safe/project", projectSlug: "demo",
      };
    });
    const prompts: string[] = [];
    const base = catalog();
    const instances = base.instances.map((instance) => ({ ...instance, supports: { ...instance.supports, worktrees } }));
    const run = new CanonicalChatOrchestrator({
      repository,
      catalog: { getCatalog: async () => ({ ...base, instances }) },
      adapters: new CanonicalChatProviderRegistry([adapter(async function* (input) {
        prompts.push(input.prompt);
        yield { type: "run.completed", outcome: "completed" };
      })]),
      executionRoots: { resolve, revalidate: vi.fn(async (_owner, provenance) => ({ ...provenance, primaryWorkspaceRoot: "/safe", projectSlug: "demo" })) },
    });
    return { run, resolve, prompts };
  }

  async function turn(run: CanonicalChatOrchestrator, chatId: string, requestId: string) {
    const chat = await repository.get(owner, chatId);
    await run.admitTurn(principal, owner, chatId, {
      clientRequestId: requestId, baseRevision: chat!.chat.revision, parts: [{ type: "text", text: "go" }],
      selection: { instanceId: "codex_default", model: "gpt-5.6-sol" }, interactionMode: "default", permissionMode: "supervised",
    });
    await run.drain();
  }

  it("binds a server-only default worktree on create, idempotently and only for the owner", async () => {
    const service = createCanonicalChatService(repository);
    const created = await service.create(owner, { clientRequestId: "req_task_one", title: "BD-1", projectId: "proj_demo" }, { defaultWorktreeId: WORKTREE });
    const again = await service.create(owner, { clientRequestId: "req_task_one", title: "BD-1", projectId: "proj_demo" }, { defaultWorktreeId: WORKTREE });
    expect(again.chat.id).toBe(created.chat.id);
    expect(await repository.getExecutionDefault(owner, created.chat.id)).toEqual({ projectId: "proj_demo", worktreeId: WORKTREE });
    expect(await repository.getExecutionDefault({ type: "personal", ownerId: "someone_else" }, created.chat.id)).toBeNull();

    await expect(service.create(owner, { clientRequestId: "req_task_bad", title: "x", projectId: "proj_demo" }, { defaultWorktreeId: "../etc" })).rejects.toThrow();
    await expect(service.create(owner, { clientRequestId: "req_task_none", title: "x" }, { defaultWorktreeId: WORKTREE })).rejects.toMatchObject({ status: 400 });
    expect(await repository.get(owner, "chat_missing_0123456789abcdef0123456789ab")).toBeNull();
  });

  it("runs a turn without a root in the default worktree, and in the project once the chat moves", async () => {
    const service = createCanonicalChatService(repository);
    const { chat } = await service.create(owner, { clientRequestId: "req_task_two", title: "BD-2", projectId: "proj_demo" }, { defaultWorktreeId: WORKTREE });
    const { run, resolve } = orchestrator();
    try {
      await turn(run, chat.id, "req_turn_one");
      expect(resolve).toHaveBeenLastCalledWith(owner, { kind: "worktree", projectId: "proj_demo", worktreeId: WORKTREE });
      await turn(run, chat.id, "req_turn_two");
      expect(resolve).toHaveBeenLastCalledWith(owner, { kind: "worktree", projectId: "proj_demo", worktreeId: WORKTREE });

      const current = await repository.get(owner, chat.id);
      await repository.update(owner, chat.id, { baseRevision: current!.chat.revision, projectId: "proj_other" });
      expect(await repository.getExecutionDefault(owner, chat.id)).toBeNull();
      await turn(run, chat.id, "req_turn_three");
      expect(resolve).toHaveBeenLastCalledWith(owner, { kind: "project", projectId: "proj_other" });
    } finally {
      await run.close();
    }
  });

  it("keeps a plain project chat in its project and uses the project for providers without worktrees", async () => {
    const service = createCanonicalChatService(repository);
    const plain = (await service.create(owner, { clientRequestId: "req_plain", title: "Plain", projectId: "proj_demo" })).chat;
    const task = (await service.create(owner, { clientRequestId: "req_task_three", title: "BD-3", projectId: "proj_demo" }, { defaultWorktreeId: WORKTREE })).chat;
    const optional = orchestrator();
    const none = orchestrator("none");
    try {
      await turn(optional.run, plain.id, "req_plain_turn");
      expect(optional.resolve).toHaveBeenLastCalledWith(owner, { kind: "project", projectId: "proj_demo" });
      await turn(none.run, task.id, "req_none_turn");
      expect(none.resolve).toHaveBeenLastCalledWith(owner, { kind: "project", projectId: "proj_demo" });
    } finally {
      await optional.run.close();
      await none.run.close();
    }
  });

  // Fault detected: once a task's worktree was removed, every composer message in its chat
  // failed with project_unavailable instead of running in the project folder.
  it("runs in the project folder when the default worktree was removed, but never swaps a named root", async () => {
    const service = createCanonicalChatService(repository);
    const { chat } = await service.create(owner, { clientRequestId: "req_task_gone", title: "BD-4", projectId: "proj_demo" }, { defaultWorktreeId: WORKTREE });
    const { run, resolve } = orchestrator("optional", "worktree");
    try {
      await turn(run, chat.id, "req_gone_turn");
      expect(resolve.mock.calls.map(([, ref]) => ref)).toEqual([
        { kind: "worktree", projectId: "proj_demo", worktreeId: WORKTREE },
        { kind: "project", projectId: "proj_demo" },
      ]);
      const current = await repository.get(owner, chat.id);
      await expect(run.admitTurn(principal, owner, chat.id, {
        clientRequestId: "req_named_turn", baseRevision: current!.chat.revision, parts: [{ type: "text", text: "go" }],
        selection: { instanceId: "codex_default", model: "gpt-5.6-sol" }, interactionMode: "default", permissionMode: "supervised",
        executionRoot: { kind: "worktree", projectId: "proj_demo", worktreeId: WORKTREE },
      })).rejects.toMatchObject({ status: 503 });
      expect(resolve).toHaveBeenCalledTimes(3);
    } finally {
      await run.close();
    }
  });

  // Fault detected: an unreadable default worktree sent the agent to the project folder, splitting the task's edits.
  it("fails the turn when the default worktree exists but cannot be used", async () => {
    const { chat } = await createCanonicalChatService(repository).create(owner, { clientRequestId: "req_task_locked", title: "BD-5", projectId: "proj_demo" }, { defaultWorktreeId: WORKTREE });
    const { run, resolve } = orchestrator("optional", "worktree", false);
    try {
      await expect(turn(run, chat.id, "req_locked_turn")).rejects.toMatchObject({ status: 503 });
      expect(resolve.mock.calls.map(([, ref]) => ref.kind)).toEqual(["worktree"]);
    } finally { await run.close(); }
  });

  // Fault detected: a fresh board task's first message ran in the project folder, so the task had no branch.
  it("prepares a chat's root once, before its first turn, and only when the turn may use a worktree", async () => {
    const service = createCanonicalChatService(repository);
    const fresh = (await service.create(owner, { clientRequestId: "req_fresh", title: "BD-6", projectId: "proj_demo" })).chat;
    const other = (await service.create(owner, { clientRequestId: "req_fresh_none", title: "BD-7", projectId: "proj_demo" })).chat;
    const prepared: [string, boolean][] = [];
    repository.setFirstTurnPreparer(async (chatOwner, chatId, { worktree }) => {
      prepared.push([chatId, worktree]);
      if (worktree) await writeChatExecutionDefault(repository.kysely, chatOwner, chatId, { projectId: "proj_demo", worktreeId: WORKTREE });
      return null;
    });
    const optional = orchestrator();
    const none = orchestrator("none");
    try {
      await turn(optional.run, fresh.id, "req_fresh_one");
      expect(optional.resolve).toHaveBeenLastCalledWith(owner, { kind: "worktree", projectId: "proj_demo", worktreeId: WORKTREE });
      await turn(optional.run, fresh.id, "req_fresh_two");
      await turn(none.run, other.id, "req_fresh_three");
      expect(none.resolve).toHaveBeenLastCalledWith(owner, { kind: "project", projectId: "proj_demo" });
      expect(prepared).toEqual([[fresh.id, true], [other.id, false]]);
    } finally {
      await optional.run.close();
      await none.run.close();
    }
  });

  // Fault detected: a task chat whose worktree could not be made ran its first message in the project folder for good.
  it("refuses the first turn with a retryable error when its root cannot be prepared, and prepares it on the retry", async () => {
    const { chat } = await createCanonicalChatService(repository).create(owner, { clientRequestId: "req_flaky", title: "BD-8", projectId: "proj_demo" });
    let broken = true;
    repository.setFirstTurnPreparer(async (chatOwner, chatId) => {
      if (broken) throw new Error("fatal: invalid reference: /home/owner/private");
      await writeChatExecutionDefault(repository.kysely, chatOwner, chatId, { projectId: "proj_demo", worktreeId: WORKTREE });
      return null;
    });
    const { run, resolve } = orchestrator();
    try {
      await expect(turn(run, chat.id, "req_flaky_one")).rejects.toMatchObject({
        status: 503, safeError: { code: "project_unavailable", retryable: true, safeMessage: expect.not.stringContaining("private") },
      });
      expect(resolve).not.toHaveBeenCalled();
      expect((await repository.get(owner, chat.id))!.chat.messageCount).toBe(0);
      broken = false;
      await turn(run, chat.id, "req_flaky_one");
      expect(resolve).toHaveBeenLastCalledWith(owner, { kind: "worktree", projectId: "proj_demo", worktreeId: WORKTREE });
    } finally { await run.close(); }
  });

  // Fault detected: a message typed in a board task's chat reached the agent without the task, so it
  // answered "There's no task in this chat yet".
  it("puts the task's brief before the first message, for providers with and without worktrees", async () => {
    const service = createCanonicalChatService(repository);
    const withWorktrees = (await service.create(owner, { clientRequestId: "req_brief", title: "BD-9", projectId: "proj_demo" })).chat;
    const without = (await service.create(owner, { clientRequestId: "req_brief_none", title: "BD-10", projectId: "proj_demo" })).chat;
    repository.setFirstTurnPreparer(async (_chatOwner, chatId) => chatId === withWorktrees.id
      ? "BD-9: Fix login\n\nUsers get logged out." : "BD-10: Tidy docs");
    const optional = orchestrator();
    const none = orchestrator("none");
    try {
      await turn(optional.run, withWorktrees.id, "req_brief_one");
      await turn(optional.run, withWorktrees.id, "req_brief_two");
      await turn(none.run, without.id, "req_brief_three");
      expect(optional.prompts).toEqual(["BD-9: Fix login\n\nUsers get logged out.\ngo", "go"].map((text) => expect.stringContaining(text)));
      // Later turns get the task from the chat's history; only the first message carries the brief.
      expect(optional.prompts[1]).toMatch(/Current user request:\ngo$/);
      expect(none.prompts).toEqual([expect.stringContaining("BD-10: Tidy docs\ngo")]);
      const detail = await repository.getDetailPage(owner, withWorktrees.id, { limit: 10 });
      expect(detail!.messages.find((message) => message.role === "user")!.parts).toEqual([
        { type: "text", text: "BD-9: Fix login\n\nUsers get logged out." }, { type: "text", text: "go" },
      ]);
    } finally {
      await optional.run.close();
      await none.run.close();
    }
  });

  // Fault detected: a long brief plus the typed text broke the message's 24,000-character limit, so the first turn failed.
  it("shortens the brief to the room the typed message leaves, and leaves it out when there is none", async () => {
    const service = createCanonicalChatService(repository);
    const roomy = (await service.create(owner, { clientRequestId: "req_long_brief", title: "BD-11", projectId: "proj_demo" })).chat;
    const full = (await service.create(owner, { clientRequestId: "req_full_text", title: "BD-12", projectId: "proj_demo" })).chat;
    repository.setFirstTurnPreparer(async () => `BD-11: Long\n\n${"é".repeat(15_990)}`);
    const { run, prompts } = orchestrator();
    const send = async (chatId: string, requestId: string, text: string) => {
      const chat = await repository.get(owner, chatId);
      await run.admitTurn(principal, owner, chatId, {
        clientRequestId: requestId, baseRevision: chat!.chat.revision, parts: [{ type: "text", text }],
        selection: { instanceId: "codex_default", model: "gpt-5.6-sol" }, interactionMode: "default", permissionMode: "supervised",
      });
      await run.drain();
      return (await repository.getDetailPage(owner, chatId, { limit: 10 }))!.messages.find((message) => message.role === "user")!.parts;
    };
    try {
      const typed = "x".repeat(10_000);
      const parts = await send(roomy.id, "req_long_one", typed);
      expect(parts).toHaveLength(2);
      expect(parts[1]).toEqual({ type: "text", text: typed });
      const shortened = (parts[0] as { text: string }).text;
      expect(shortened.startsWith("BD-11: Long")).toBe(true);
      expect(shortened.endsWith("[Task brief shortened to fit this message.]")).toBe(true);
      expect(shortened.length + typed.length).toBeLessThanOrEqual(24_000);

      const almostFull = "y".repeat(23_950);
      expect(await send(full.id, "req_full_one", almostFull)).toEqual([{ type: "text", text: almostFull }]);
      expect(prompts).toHaveLength(2);
    } finally { await run.close(); }
  });
});
