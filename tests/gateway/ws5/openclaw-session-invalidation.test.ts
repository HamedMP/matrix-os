import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sql, type Kysely } from "kysely";
import { CanonicalProviderCatalogSchema } from "@matrix-os/contracts";
import type { OpenClawRpcCallOptions, OpenClawRpcClient, OpenClawRpcEvent } from "../../../packages/gateway/src/agent-config/openclaw-rpc.js";
import { bootstrapCollaborationDatabase, type OwnerCollaborationDatabase } from "../../../packages/gateway/src/collaboration/database.js";
import { createProjectInheritanceResolver } from "../../../packages/gateway/src/collaboration/project-inheritance.js";
import { reconcileProjectMembershipAtPublication } from "../../../packages/gateway/src/collaboration/project-membership-transition.js";
import { createOpenClawChatProviderAdapter, type OpenClawChatState } from "../../../packages/gateway/src/chat/openclaw-provider-adapter.js";
import { CanonicalChatOrchestrator } from "../../../packages/gateway/src/chat/orchestrator.js";
import { CanonicalChatProviderRegistry, type CanonicalChatProviderAdapter, type CanonicalProviderRunInput } from "../../../packages/gateway/src/chat/provider-adapter.js";
import { createChatMemoryContextSource } from "../../../packages/gateway/src/memory/context-builder.js";
import { MemoryRepository } from "../../../packages/gateway/src/memory/repository.js";
import { catalog } from "../chat-orchestrator-test-support.js";
import { createWs5TestApp } from "./ws5-test-app.js";

const ownerId = "user_ws5_owner";
const principal = { userId: ownerId, source: "jwt" as const };
const chatId = "chat_openclaw_session";
const scopeId = "10000000-0000-4000-8000-000000000d45";
const runtimeId = "vps:ws5_openclaw_session";
const at = "2026-12-08T00:00:00.000Z";
const source = { kind: "chat" as const, label: "x" };
const selection = { instanceId: "openclaw_default", model: "anthropic:claude-test" };

/**
 * An OpenClaw gateway that keeps one transcript per session key, as the real one does: a run on a key it has seen
 * continues that history. It accepts each turn under the requested key and completes it at once.
 */
class SessionRpc implements OpenClawRpcClient {
  readonly sessionKeys: string[] = [];
  private readonly listeners = new Set<(event: OpenClawRpcEvent) => void>();
  async call(method: string, params: unknown, _signal: AbortSignal, options?: OpenClawRpcCallOptions): Promise<unknown> {
    if (method !== "agent") throw new Error("unexpected method");
    const { sessionKey, idempotencyKey } = params as { sessionKey: string; idempotencyKey: string };
    this.sessionKeys.push(sessionKey);
    options?.onDispatched?.();
    options?.onAccepted?.({ runId: idempotencyKey, status: "accepted", agentId: "main", acceptedAt: 1 });
    for (const listener of this.listeners) {
      listener({ event: "agent", payload: { runId: idempotencyKey, sessionKey, seq: 1, stream: "assistant", ts: 1, data: { delta: "Noted." } } } as OpenClawRpcEvent);
    }
    return { runId: idempotencyKey, status: "ok" };
  }
  subscribe(listener: (event: OpenClawRpcEvent) => void) {
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  }
  async close() {}
}

function openClawCatalog() {
  const base = catalog();
  const [driver] = base.drivers;
  const [instance] = base.instances;
  return CanonicalProviderCatalogSchema.parse({
    ...base,
    drivers: [{ ...driver, kind: "openclaw", displayName: "OpenClaw" }],
    instances: [{ ...instance, id: "openclaw_default", driverKind: "openclaw", displayName: "OpenClaw",
      models: [{ ...instance!.models[0], id: "anthropic:claude-test", displayName: "Claude test" }] }],
  });
}

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let memory: MemoryRepository;
let collaboration: Kysely<OwnerCollaborationDatabase>;
let orchestrator: CanonicalChatOrchestrator;
let rpc: SessionRpc;

beforeEach(async () => {
  h = await createWs5TestApp(ownerId);
  memory = new MemoryRepository(h.fixture.db as never);
  collaboration = h.fixture.db as unknown as Kysely<OwnerCollaborationDatabase>;
  await bootstrapCollaborationDatabase(collaboration as never);
  await h.chats.create(h.owner(), { id: chatId, clientRequestId: "req_openclaw_session", title: "Budget planning" });
  await collaboration.insertInto("collaboration_scopes").values({
    id: scopeId, owner_type: "personal", owner_id: ownerId, organization_id: "org_ws5_openclaw",
    kind: "project", resource_id: "project_ws5_openclaw", parent_scope_id: null, membership_mode: "direct",
    lifecycle: "preparing", revision: 1, auth_epoch: 1, authority_runtime_id: runtimeId, authority_generation: 1,
    created_at: at, updated_at: at, deleted_at: null,
  } as never).execute();
  await createProjectInheritanceResolver({ db: collaboration }).bindOwnedResource({ projectScopeId: scopeId, ownerId,
    kind: "chat", resourceId: chatId, authorityRuntimeId: runtimeId, authorityGeneration: 1, revision: 1, readiness: "ready" });
  rpc = new SessionRpc();
  const openclaw = createOpenClawChatProviderAdapter({ rpc, homePath: "/home/matrix/home" });
  const prompts = createChatMemoryContextSource(h.fixture.db as never, { MATRIX_FLAGS: "all" });
  // Prompt memories are read the way dispatch reads them, which marks a run that receives a private one.
  async function* withMemory(input: CanonicalProviderRunInput<OpenClawChatState>) {
    await prompts.forRun(h.owner(), { chatId: input.chatId, runId: input.runId });
    yield* input.resumeState ? openclaw.resume!({ ...input, resumeState: input.resumeState }) : openclaw.start(input);
  }
  const adapter: CanonicalChatProviderAdapter<OpenClawChatState> = { ...openclaw, start: withMemory, resume: withMemory };
  orchestrator = new CanonicalChatOrchestrator({ repository: h.chats, catalog: { getCatalog: async () => openClawCatalog() },
    adapters: new CanonicalChatProviderRegistry([adapter]) });
});
afterEach(async () => { await orchestrator?.close(); await h?.destroy(); });

/** Send a turn, let it finish, and return the OpenClaw session key it ran on. */
async function send(text: string, chat = chatId) {
  const revision = (await h.chats.get(h.owner(), chat))!.chat.revision;
  const sent = rpc.sessionKeys.length;
  await orchestrator.admitTurn(principal, h.owner(), chat, { clientRequestId: `req_${text.replaceAll(" ", "_")}`,
    baseRevision: revision, selection, interactionMode: "default", permissionMode: "supervised", parts: [{ type: "text", text }] });
  await vi.waitFor(() => expect(rpc.sessionKeys.length).toBe(sent + 1));
  await orchestrator.drain();
  expect((await sql<{ live: number }>`SELECT count(*)::int AS live FROM chat_runs
    WHERE status IN ('accepted', 'running', 'waiting_for_approval', 'waiting_for_input')`.execute(h.fixture.db)).rows[0]?.live).toBe(0);
  return rpc.sessionKeys[sent]!;
}

function publish() {
  return collaboration.transaction().execute(async (trx) => {
    await trx.selectFrom("collaboration_scopes").select("id").where("id", "=", scopeId).forUpdate().executeTakeFirstOrThrow();
    await reconcileProjectMembershipAtPublication(trx, { projectScopeId: scopeId, ownerType: "personal", ownerId,
      requestedBy: ownerId, destinationAuthorityRuntimeId: runtimeId, destinationAuthorityGeneration: 1, now: new Date(at),
      createEventId: () => "60000000-0000-4000-8000-000000000d45" });
    await trx.updateTable("collaboration_scopes").set({ lifecycle: "shared" }).where("id", "=", scopeId).execute();
  });
}

// Fault: a follow-up loses its OpenClaw session although nothing invalidated it.
it("keeps the OpenClaw session across follow-ups while its checkpoint is valid", async () => {
  const first = await send("plan my budget");
  expect(await send("and next month")).toBe(first);
  expect(await send("one more thing")).toBe(first);
});

// Fault: rewind invalidates the checkpoint, but OpenClaw's fallback key is derived from the chat id alone, so the
// next run reattaches to the old session and still holds the rewound turns.
it("starts a new OpenClaw session after a rewind", async () => {
  const first = await send("plan my budget");
  expect(await send("and next month")).toBe(first);
  const ids = (await sql<{ id: string }>`SELECT id FROM chat_messages WHERE chat_id = ${chatId} ORDER BY seq`.execute(h.fixture.db)).rows.map((row) => row.id);
  const revision = (await h.chats.get(h.owner(), chatId))!.chat.revision;
  await h.request(`/api/chats/${chatId}/rewind`, "POST", { clientRequestId: "req_rw_openclaw", baseRevision: revision, throughMessageId: ids[1] });
  const after = await send("try another plan");
  expect(after).not.toBe(first);
  expect(await send("and then")).toBe(after);
});

// Fault: publication invalidates the private-memory checkpoint, but the next OpenClaw run falls back to the chat-id
// key and continues the session that received the owner's private memory, now in a shared chat.
it("starts a new OpenClaw session after a private-memory chat is published", async () => {
  await memory.remember(h.owner(), { content: "Salary is 90k", kind: "fact", scope: "private", source, state: "active" });
  const first = await send("plan my budget");
  expect((await sql<{ marked: boolean }>`SELECT bool_or(received_private_memory) AS marked FROM chat_runs WHERE chat_id = ${chatId}`
    .execute(h.fixture.db)).rows[0]?.marked).toBe(true);
  await expect(publish()).resolves.toBeUndefined();
  const shared = await send("summarize for the team");
  expect(shared).not.toBe(first);
  expect(await send("and the next steps")).toBe(shared);
});
