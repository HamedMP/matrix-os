import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createCanonicalCodingChatProviderAdapter } from "../../../packages/gateway/src/chat/coding-provider-adapter.js";
import type { CanonicalProviderRunEvent } from "../../../packages/gateway/src/chat/provider-adapter.js";
import { createCodingAgentThreadStore } from "../../../packages/gateway/src/coding-agents/thread-store.js";
import { createWorkspaceCodingAgentProvider } from "../../../packages/gateway/src/coding-agents/workspace-provider.js";

const owner = { type: "personal" as const, ownerId: "owner_plan" };
const principal = { userId: owner.ownerId, source: "configured-container" as const };

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

/** The real canonical coding adapter, thread store and Codex workspace provider; only the session runtime is faked. */
async function codexChat(runtimeKind: "terminal" | "background") {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-ws5-plan-codex-"));
  const session = (sessionId: string) => ({
    id: sessionId, kind: "agent", agent: "codex",
    runtime: { type: "zellij", status: "running", zellijSession: "matrix-agent-plan", createdAt: "2026-12-08T10:00:00.500Z" },
    terminalRef: { workspaceId: "tws_00000000000000000000000000000001", tabId: "tt_00000000000000000000000000000001" },
    startedAt: "2026-12-08T10:00:00.000Z", lastActivityAt: "2026-12-08T10:00:00.000Z",
    transcriptPath: `/home/matrix/home/system/sessions/${sessionId}.jsonl`, attachedClients: 0, writeMode: "owner", ownerId: owner.ownerId,
  });
  const startSession = vi.fn(async (input: { request: { sessionId: string; sandboxMode?: string; approvalPolicy?: string; mode?: string } }) => (
    { ok: true as const, status: 201, session: session(input.request.sessionId) }));
  const sendInput = vi.fn(async (sessionId: string) => ({ ok: true as const, session: session(sessionId) }));
  const submitTurn = vi.fn(async () => undefined);
  const provider = createWorkspaceCodingAgentProvider({
    providerId: "codex", agent: "codex",
    runtime: { startSession, sendInput, stopSession: vi.fn(async (sessionId: string) => ({ ok: true as const, session: session(sessionId) })) } as never,
    ...(runtimeKind === "background" ? {
      codexEvents: { healthCheck: vi.fn(async () => ({ ok: true })), watch: vi.fn(async () => ({ path: "/tmp/provider-events.jsonl" })), unwatch: vi.fn(), markStopped: vi.fn() },
      codexControl: { submitTurn, interruptTurn: vi.fn(async () => undefined), submitApproval: vi.fn(), submitInput: vi.fn() },
    } as never : {}),
  });
  const threads = createCodingAgentThreadStore({ homePath, providers: [provider] });
  const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads, homePath });
  cleanup = async () => { await threads.shutdownTurns(); await rm(homePath, { recursive: true, force: true }); };
  const input = (interactionMode: string, permissionMode: string, runId: string) => ({
    owner, chatId: "chat_plan", turnId: `cturn_${runId.slice(4)}`, runId, prompt: "Refactor the parser", parts: [{ type: "text" as const, text: "Refactor the parser" }],
    selection: { instanceId: "codex_default", model: "gpt-5.6-sol" }, interactionMode, permissionMode, signal: new AbortController().signal,
  });
  return {
    threads, adapter, input, startSession, submitTurn, sendInput,
    /** Whether a follow-up reached the live harness session. */
    delivered: () => (runtimeKind === "background" ? submitTurn : sendInput).mock.calls.length,
    /** A session a previous turn launched with this sandbox. */
    async launched(sandboxMode: "read_only" | "workspace_write") {
      const created = await threads.createThread(principal, {
        providerId: "codex", prompt: "Earlier turn", mode: "default", approvalPolicy: "on_request", sandboxMode, clientRequestId: `req_launch_${sandboxMode}`,
      });
      return { conversationId: created.snapshot.thread.id };
    },
  };
}

// Fault (P0-5): a Plan mode turn starts Codex with the saved, writable permission mode.
it.each(["supervised", "auto", "full_access"])("starts a Codex Plan turn in a read-only sandbox whatever the access setting (%s)", async (permissionMode) => {
  const chat = await codexChat("terminal");
  const iterator = chat.adapter.start(chat.input("review", permissionMode, "run_plan_start"))[Symbol.asyncIterator]();
  await expect(iterator.next()).resolves.toMatchObject({ value: { type: "state.updated" } });
  await iterator.return?.(undefined);
  expect(chat.startSession).toHaveBeenCalledTimes(1);
  expect(chat.startSession.mock.calls[0]![0].request).toMatchObject({ mode: "review", sandboxMode: "read_only" });
  const acting = await codexChat("terminal");
  const act = acting.adapter.start(acting.input("default", permissionMode, "run_act_start"))[Symbol.asyncIterator]();
  await act.next();
  await act.return?.(undefined);
  expect(acting.startSession.mock.calls[0]![0].request.sandboxMode).not.toBe("read_only");
});

// Fault (P0-5): a Plan turn on a chat whose Codex session is already writable is typed into that session and can edit files.
it.each(["terminal", "background"] as const)("refuses a Plan turn on a live writable Codex session instead of sending it (%s runtime)", async (runtimeKind) => {
  const chat = await codexChat(runtimeKind);
  const resumeState = await chat.launched("workspace_write");
  const events: CanonicalProviderRunEvent[] = [];
  for await (const event of chat.adapter.resume!({ ...chat.input("review", "full_access", "run_plan_resume"), resumeState })) events.push(event);
  expect(chat.delivered()).toBe(0);
  expect(events.at(-1)).toMatchObject({ type: "run.completed", outcome: "failed", error: { code: "capability_mismatch", retryable: false } });
});

// A chat that began in Plan mode keeps planning in its read-only session; an ordinary turn is still delivered.
it.each(["terminal", "background"] as const)("delivers Plan turns to a session launched read-only, and ordinary turns to a writable one (%s runtime)", async (runtimeKind) => {
  const planning = await codexChat(runtimeKind);
  const planState = await planning.launched("read_only");
  const plan = planning.adapter.resume!({ ...planning.input("review", "supervised", "run_plan_again"), resumeState: planState })[Symbol.asyncIterator]();
  await plan.next();
  await vi.waitFor(() => expect(planning.delivered()).toBe(1));
  await plan.return?.(undefined);
  await cleanup?.();
  const acting = await codexChat(runtimeKind);
  const actState = await acting.launched("workspace_write");
  const act = acting.adapter.resume!({ ...acting.input("default", "supervised", "run_act_again"), resumeState: actState })[Symbol.asyncIterator]();
  await act.next();
  await vi.waitFor(() => expect(acting.delivered()).toBe(1));
  await act.return?.(undefined);
});
