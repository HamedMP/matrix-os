import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sql, type Kysely } from "kysely";
import { bootstrapCollaborationDatabase, type OwnerCollaborationDatabase } from "../../../packages/gateway/src/collaboration/database.js";
import { CollaborationChatScopeService } from "../../../packages/gateway/src/collaboration/chat-scope.js";
import { createProjectInheritanceResolver } from "../../../packages/gateway/src/collaboration/project-inheritance.js";
import { reconcileProjectMembershipAtPublication } from "../../../packages/gateway/src/collaboration/project-membership-transition.js";
import { CanonicalChatOrchestrator } from "../../../packages/gateway/src/chat/orchestrator.js";
import { CanonicalChatProviderRegistry, type CanonicalChatProviderAdapter, type CanonicalProviderRunInput } from "../../../packages/gateway/src/chat/provider-adapter.js";
import { loadChatResumeCheckpoint } from "../../../packages/gateway/src/chat/resume-checkpoint.js";
import { createChatMemoryContextSource } from "../../../packages/gateway/src/memory/context-builder.js";
import { MemoryRepository } from "../../../packages/gateway/src/memory/repository.js";
import { catalog } from "../chat-orchestrator-test-support.js";
import { createWs5TestApp } from "./ws5-test-app.js";

const ownerId = "user_ws5_owner";
const principal = { userId: ownerId, source: "jwt" as const };
const chatId = "chat_resume_private";
const scopeId = "10000000-0000-4000-8000-000000000c45";
const runtimeId = "vps:ws5_resume_test";
const at = "2026-12-08T00:00:00.000Z";
const env = { MATRIX_FLAGS: "all" };
const source = { kind: "chat" as const, label: "x" };
const selection = { instanceId: "codex_default", model: "gpt-5.6-sol" };
type State = { sessionId: string };
let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let memory: MemoryRepository;
let collaboration: Kysely<OwnerCollaborationDatabase>;
let orchestrator: CanonicalChatOrchestrator;
/** What each dispatched run was handed: its prompt memories and the native session it resumed, if any. */
let starts: Array<{ runId: string; resumed?: string; memories: string[] }>;
let hold: Promise<void> | undefined;

beforeEach(async () => {
  h = await createWs5TestApp(ownerId);
  memory = new MemoryRepository(h.fixture.db as never);
  collaboration = h.fixture.db as unknown as Kysely<OwnerCollaborationDatabase>;
  await bootstrapCollaborationDatabase(collaboration as never);
  await h.chats.create(h.owner(), { id: chatId, clientRequestId: "req_resume_private", title: "Budget planning" });
  await collaboration.insertInto("collaboration_scopes").values({
    id: scopeId, owner_type: "personal", owner_id: ownerId, organization_id: "org_ws5_resume",
    kind: "project", resource_id: "project_ws5_resume", parent_scope_id: null, membership_mode: "direct",
    lifecycle: "preparing", revision: 1, auth_epoch: 1, authority_runtime_id: runtimeId, authority_generation: 1,
    created_at: at, updated_at: at, deleted_at: null,
  } as never).execute();
  await createProjectInheritanceResolver({ db: collaboration }).bindOwnedResource({ projectScopeId: scopeId, ownerId,
    kind: "chat", resourceId: chatId, authorityRuntimeId: runtimeId, authorityGeneration: 1, revision: 1, readiness: "ready" });
  starts = [];
  hold = undefined;
  const prompts = createChatMemoryContextSource(h.fixture.db as never, env);
  // A native provider: a resumed run continues the session it is handed, a fresh one opens a new session. Prompt
  // memories are read the way dispatch reads them, and never quoted in the reply.
  async function* provider(input: CanonicalProviderRunInput<State>) {
    const read = await prompts.forRun(h.owner(), { chatId: input.chatId, runId: input.runId });
    starts.push({ runId: input.runId, resumed: input.resumeState?.sessionId,
      memories: (read?.memory.items ?? []).map((item) => item.content).sort() });
    yield { type: "state.updated" as const, state: { sessionId: input.resumeState?.sessionId ?? `native_${input.runId}` } };
    if (hold) await hold;
    yield { type: "assistant.delta" as const, delta: "Noted." };
    yield { type: "run.completed" as const, outcome: "completed" as const };
  }
  const adapter: CanonicalChatProviderAdapter<State> = {
    driverKind: "codex", stateSchemaVersion: 1,
    parseState: (value) => value as State, serializeState: (value) => value,
    start: provider, resume: provider,
  };
  orchestrator = new CanonicalChatOrchestrator({ repository: h.chats, catalog: { getCatalog: async () => catalog() },
    adapters: new CanonicalChatProviderRegistry([adapter]) });
});
afterEach(async () => { await orchestrator?.close(); await h?.destroy(); });

/** The real project publication step: every chat of the project becomes shared through its inherited scope. */
function publish() {
  return collaboration.transaction().execute(async (trx) => {
    await trx.selectFrom("collaboration_scopes").select("id").where("id", "=", scopeId).forUpdate().executeTakeFirstOrThrow();
    await reconcileProjectMembershipAtPublication(trx, { projectScopeId: scopeId, ownerType: "personal", ownerId,
      requestedBy: ownerId, destinationAuthorityRuntimeId: runtimeId, destinationAuthorityGeneration: 1, now: new Date(at),
      createEventId: () => "60000000-0000-4000-8000-000000000c45" });
    await trx.updateTable("collaboration_scopes").set({ lifecycle: "shared" }).where("id", "=", scopeId).execute();
  });
}
const fenced = async () => {
  await expect(publish()).rejects.toMatchObject({ name: "ProjectMembershipTransitionError", code: "conflict" });
  expect((await collaboration.selectFrom("collaboration_scopes").select("lifecycle").where("id", "=", scopeId).executeTakeFirstOrThrow()).lifecycle).toBe("preparing");
};
/** Send a turn and wait until its provider has started (the run is live). */
async function send(text: string, chat = chatId) {
  const revision = (await h.chats.get(h.owner(), chat))!.chat.revision;
  const started = starts.length;
  const admitted = await orchestrator.admitTurn(principal, h.owner(), chat, { clientRequestId: `req_${text.replaceAll(" ", "_")}`,
    baseRevision: revision, selection, interactionMode: "default", permissionMode: "supervised", parts: [{ type: "text", text }] });
  await vi.waitFor(() => expect(starts.length).toBe(started + 1));
  return { runId: admitted.run.id, start: starts[started]! };
}
async function settle() {
  await orchestrator.drain();
  expect((await sql<{ live: number }>`SELECT count(*)::int AS live FROM chat_runs
    WHERE status IN ('accepted', 'running', 'waiting_for_approval', 'waiting_for_input')`.execute(h.fixture.db)).rows[0]?.live).toBe(0);
}
const latestCheckpoint = (chat = chatId) => h.chats.getLatestAdapterStateForChat(h.owner(), { chatId: chat, driverKind: "codex",
  instanceId: "codex_default", schemaVersion: 1, executionRootFingerprint: null, includeInterrupted: true });

// Fault: a run's native session received a private memory and finished without quoting it. The owner forgets the
// memory and sends a follow-up, which resumes the same native session but reads no private rows, so its marker stays
// false and the project publishes while the follow-up can still surface the memory to collaborators.
it("refuses to publish while a live run resumes a native session that received private memory", async () => {
  const secret = await memory.remember(h.owner(), { content: "Salary is 90k", kind: "fact", scope: "private", source, state: "active" });
  const first = await send("plan my budget");
  expect(first.start.memories).toEqual(["Salary is 90k"]);
  await settle();
  await memory.forget(h.owner(), secret.item.id, { baseRevision: secret.item.revision, suppress: false, clientRequestId: "req_forget_salary" });
  let release!: () => void;
  hold = new Promise<void>((resolve) => { release = resolve; });
  const follow = await send("and next month");
  expect(follow.start).toMatchObject({ resumed: `native_${first.runId}`, memories: [] });
  await fenced();
  release();
  await settle();
  await expect(publish()).resolves.toBeUndefined();
});

// Fault: publication leaves the private session's checkpoints resumable, so the first run in the shared chat resumes
// a native session holding the owner's private memory and can repeat it to collaborators.
it("invalidates private-memory sessions when the chat is shared, so later runs start a fresh session", async () => {
  await memory.remember(h.owner(), { content: "Salary is 90k", kind: "fact", scope: "private", source, state: "active" });
  const first = await send("plan my budget");
  await settle();
  const follow = await send("and next month");
  expect(follow.start.resumed).toBe(`native_${first.runId}`);
  await settle();
  await expect(publish()).resolves.toBeUndefined();
  expect(await latestCheckpoint()).toBeNull();
  const shared = await send("summarize for the team");
  expect(shared.start).toMatchObject({ resumed: undefined, memories: [] });
  await settle();
});

// Fault: sharing a chat directly (not through a project) leaves its private-memory session resumable, so the next
// run in the now-shared chat continues a native session that holds the owner's private memory.
it("invalidates private-memory sessions when the chat is shared directly", async () => {
  const direct = "chat_resume_direct";
  await h.chats.create(h.owner(), { id: direct, clientRequestId: "req_resume_direct", title: "Trip planning" });
  await memory.remember(h.owner(), { content: "Salary is 90k", kind: "fact", scope: "private", source, state: "active" });
  expect((await send("plan my budget", direct)).start.memories).toEqual(["Salary is 90k"]);
  await settle();
  expect(await latestCheckpoint(direct)).not.toBeNull();
  const sharing = new CollaborationChatScopeService(collaboration, { runtimeId,
    preflightSecret: "0123456789abcdef0123456789abcdef", now: () => new Date(at), createScopeId: () => "10000000-0000-4000-8000-000000000c46" });
  const preflight = await sharing.preflight({ ownerId, organizationId: "org_ws5_resume", chatId: direct });
  await sharing.shareChat({ ownerId, organizationId: "org_ws5_resume", chatId: direct, clientRequestId: "50000000-0000-4000-8000-000000000c46",
    payloadHash: "a".repeat(64), expectedChatRevision: preflight.chatRevision, confirmationToken: preflight.confirmationToken! });
  expect(await latestCheckpoint(direct)).toBeNull();
});

// Fault: a follow-up loads the private checkpoint, the chat is shared before that follow-up is admitted, and the
// follow-up still resumes the now-invalidated session in the shared chat.
it("does not let a checkpoint loaded before sharing be resumed after it", async () => {
  await memory.remember(h.owner(), { content: "Salary is 90k", kind: "fact", scope: "private", source, state: "active" });
  const first = await send("plan my budget");
  await settle();
  const loaded = await loadChatResumeCheckpoint({ repository: h.chats, owner: h.owner(), chatId,
    adapter: { driverKind: "codex", stateSchemaVersion: 1, resume: () => { throw new Error("unused"); },
      parseState: (value: unknown) => value, serializeState: (value: unknown) => value, start: () => { throw new Error("unused"); } },
    instanceId: "codex_default", selection, interactionMode: "default", permissionMode: "supervised",
    executionRootFingerprint: null, mode: "follow_up" });
  expect(loaded).toEqual({ state: { sessionId: `native_${first.runId}` }, sourceRunId: first.runId });
  await publish();
  await expect(h.chats.bindResumeCheckpoint(h.owner(), { chatId, runId: first.runId, sourceRunId: loaded!.sourceRunId }))
    .resolves.toBe(false);
});

// Fault: every resumed session fences publication, so an ordinary follow-up blocks sharing while it runs and loses
// its native session afterwards.
it("neither fences nor resets a resumed session that never received private memory", async () => {
  await memory.remember(h.owner(), { content: "Prefers metric units", kind: "preference", source, state: "active" });
  const first = await send("plan my budget");
  expect(first.start.memories).toEqual(["Prefers metric units"]);
  await settle();
  let release!: () => void;
  hold = new Promise<void>((resolve) => { release = resolve; });
  const follow = await send("and next month");
  expect(follow.start.resumed).toBe(`native_${first.runId}`);
  await expect(publish()).resolves.toBeUndefined();
  release();
  await settle();
  hold = undefined;
  const later = await send("one more thing");
  expect(later.start.resumed).toBe(`native_${first.runId}`);
  await settle();
});
