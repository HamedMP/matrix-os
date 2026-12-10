/**
 * Spec 2789 §19 (ENG-767), WS-15 blockers B1 and B2: after Stop sharing the owner USES the kept Chat
 * privately (a real private AI turn is admitted) and its first private prompt carries no team
 * discussion (121 prompt separation); the owner can then SHARE it AGAIN with a fresh authority
 * generation and fresh grants, while old grants, old sessions and old generations stay dead.
 * Faults detected: the private turn still fenced after Stop, discussion text leaking into the private
 * model history, re-share refused for a stopped scope, and an old collaborator or old generation
 * regaining access through the re-share.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod/v4";
import { CollaborationScopeSchema } from "@matrix-os/contracts";
import { jsonb } from "../../packages/gateway/src/collaboration/repository-shared.js";
import { CanonicalChatOrchestrator } from "../../packages/gateway/src/chat/orchestrator.js";
import {
  CanonicalChatProviderRegistry,
  type CanonicalChatProviderAdapter,
  type CanonicalProviderRunInput,
} from "../../packages/gateway/src/chat/provider-adapter.js";
import { createDiscussionOnlyChatExecutionGuard } from "../../packages/gateway/src/collaboration/chat-scope.js";
import { createCanonicalProviderCatalogFixture } from "../contracts/fixtures/canonical-chat";
import {
  actors,
  chatId,
  createStopHarness,
  memberRow,
  organizationId,
  RecordingSocket,
  request,
  runtimeId,
  scopeId,
  stopPath,
  type StopHarness,
} from "./collaboration-chat-scope-stop-support.js";

const owner = { type: "personal" as const, ownerId: actors.owner };
const principal = { userId: actors.owner, source: "jwt" as const };
const selection = { instanceId: "codex_fixture", model: "gpt-5.6-sol" };
const TEAM_DISCUSSION = "TEAM_ONLY_DISCUSSION_must_not_reach_the_model";
const EDITOR_DISCUSSION = "EDITOR_DISCUSSION_must_not_reach_the_model";
const PRIVATE_PROMPT = "Summarize where we landed, privately.";
const runtimeScopes = `/api/collaboration/runtimes/${runtimeId}/scopes`;

describe("Stop sharing, then private use and a fresh re-share", () => {
  let harness: StopHarness;
  let orchestrator: CanonicalChatOrchestrator;
  let calls: CanonicalProviderRunInput[];

  beforeEach(async () => {
    harness = await createStopHarness({
      seed: async () => undefined,
      routeOptions: () => ({ teamChatSharesEnabled: async () => true }),
    });
    calls = [];
    const adapter: CanonicalChatProviderAdapter = {
      driverKind: "codex", stateSchemaVersion: 1,
      parseState: (value) => z.object({ sessionId: z.string() }).parse(value), serializeState: (value) => value,
      start: async function* (input) {
        calls.push(input);
        yield { type: "state.updated" as const, state: { sessionId: `codex_${input.runId}` } };
        yield { type: "assistant.delta" as const, delta: "Private summary." };
        yield { type: "run.completed" as const, outcome: "completed" as const };
      },
    };
    orchestrator = new CanonicalChatOrchestrator({
      repository: harness.chatRepository,
      catalog: { getCatalog: async () => createCanonicalProviderCatalogFixture() },
      adapters: new CanonicalChatProviderRegistry([adapter]),
      collaborationGuard: createDiscussionOnlyChatExecutionGuard(harness.fixture.db),
    });
    await harness.chatRepository.create(owner, {
      id: chatId, clientRequestId: "req_create_reshare", title: "Release notes", currentSelection: selection,
    });
  });

  afterEach(async () => {
    await orchestrator.close();
    await harness.close();
  });

  async function shareThroughRoutes(clientRequestIndex: number) {
    const preflight = await harness.signedJson({
      actorId: actors.owner, method: "POST", path: `${runtimeScopes}/preflight`,
      body: { kind: "chat", resourceId: chatId, organizationId },
    });
    expect(preflight.status).toBe(200);
    const answer = await preflight.json() as { eligible: boolean; resourceRevision: string; confirmationToken?: string };
    expect(answer).toMatchObject({ eligible: true });
    const created = await harness.signedJson({
      actorId: actors.owner, method: "POST", path: runtimeScopes,
      body: { kind: "chat", resourceId: chatId, organizationId, clientRequestId: request(clientRequestIndex),
        expectedRevision: answer.resourceRevision, confirmationToken: answer.confirmationToken },
    });
    expect(created.status).toBe(201);
    return CollaborationScopeSchema.parse(await created.json());
  }

  async function postDiscussion(actorId: string, text: string, index: number, revision: string) {
    const response = await harness.signedJson({
      actorId, scopeId, method: "POST", path: `/api/collaboration/scopes/${scopeId}/chat/messages`,
      body: { clientRequestId: request(index), expectedRevision: revision, text },
    });
    expect(response.status).toBe(201);
  }

  async function sendPrivate(text: string, index: number) {
    const revision = (await harness.chatRepository.get(owner, chatId))!.chat.revision;
    const admitted = await orchestrator.admitTurn(principal, owner, chatId, {
      clientRequestId: `req_private_${index}`, baseRevision: revision, selection,
      interactionMode: "default", permissionMode: "supervised", parts: [{ type: "text", text }],
    });
    await vi.waitFor(() => expect(orchestrator.activeCount).toBe(0), { timeout: 5_000 });
    return admitted;
  }

  it("rebuilds a legacy private Retry snapshot without the retained team discussion", async () => {
    const shared = await shareThroughRoutes(80);
    await postDiscussion(actors.owner, TEAM_DISCUSSION, 81, shared.revision);
    const stopped = await harness.signedJson({
      actorId: actors.owner, scopeId, method: "POST", path: stopPath,
      body: { clientRequestId: request(82), expectedRevision: shared.revision },
    });
    expect(stopped.status).toBe(200);
    const admitted = await sendPrivate(PRIVATE_PROMPT, 83);
    const original = admitted.run.context!;
    expect(original.history?.text).not.toContain(TEAM_DISCUSSION);
    // A prior release captured the same immutable prefix before the model-history filter existed.
    await harness.fixture.db.updateTable("chat_runs").set({ context_snapshot: jsonb({
      ...original, history: { ...original.history, text: TEAM_DISCUSSION },
    }) }).where("id", "=", admitted.run.id).execute();
    const revision = (await harness.chatRepository.get(owner, chatId))!.chat.revision;
    await orchestrator.retryTurn(principal, owner, chatId, admitted.turn.id, {
      clientRequestId: "req_retry_legacy_private", baseRevision: revision,
    });
    await vi.waitFor(() => expect(orchestrator.activeCount).toBe(0), { timeout: 5_000 });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.context?.history?.text).not.toContain(TEAM_DISCUSSION);
  });

  it("runs privately without discussion history after Stop, then re-shares with a fresh generation", async () => {
    // 1. Share, and the team talks in the Chat: discussion rows land in the canonical transcript.
    const first = await shareThroughRoutes(60);
    expect(first).toMatchObject({ id: scopeId, lifecycle: "shared", authorityGeneration: "1" });
    await harness.fixture.db.insertInto("collaboration_members").values(memberRow(scopeId, actors.editor, "editor", "accepted"))
      .execute();
    await postDiscussion(actors.owner, TEAM_DISCUSSION, 61, first.revision);
    await postDiscussion(actors.editor, EDITOR_DISCUSSION, 62, first.revision);
    await expect(sendPrivate(PRIVATE_PROMPT, 1)).rejects.toMatchObject({ safeError: { code: "capability_mismatch" } });

    // 2. Stop sharing.
    const stopped = await harness.signedJson({
      actorId: actors.owner, scopeId, method: "POST", path: stopPath,
      body: { clientRequestId: request(63), expectedRevision: first.revision },
    });
    expect(stopped.status).toBe(200);
    const receipt = await stopped.json() as { scope: { authorityGeneration: string } };
    expect(receipt.scope.authorityGeneration).toBe("2");

    // 3. B1 + B2: a real private turn is admitted and its history carries no discussion rows.
    await sendPrivate(PRIVATE_PROMPT, 2);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.parts).toEqual([{ type: "text", text: PRIVATE_PROMPT }]);
    const promptMaterial = JSON.stringify({ history: calls[0]!.context?.history, parts: calls[0]!.parts });
    expect(promptMaterial).not.toContain(TEAM_DISCUSSION);
    expect(promptMaterial).not.toContain(EDITOR_DISCUSSION);
    // The owner keeps the whole history in the Chat itself.
    const detail = await harness.chatRepository.getDetailPage(owner, chatId, { limit: 50 });
    expect(JSON.stringify(detail?.messages)).toContain(TEAM_DISCUSSION);

    // 4. Re-share: same scope id, a fresh authority generation, no access carried over.
    const reshared = await shareThroughRoutes(64);
    expect(reshared).toMatchObject({ id: scopeId, lifecycle: "shared", authorityGeneration: "3", role: "owner" });
    expect(Number(reshared.revision)).toBeGreaterThan(Number(first.revision));
    await expect(harness.authority.authorize({ scopeId, actorId: actors.editor, action: "read" }))
      .rejects.toMatchObject({ code: "not_found" });
    expect((await harness.fixture.db.selectFrom("collaboration_members").select("status")
      .where("scope_id", "=", scopeId).where("actor_id", "=", actors.editor).executeTakeFirstOrThrow()).status).toBe("revoked");
    await expect(sendPrivate("Back to private?", 3)).rejects.toMatchObject({ safeError: { code: "capability_mismatch" } });

    // Old generations stay dead for streams; a fresh grant admits a new collaborator on generation 3.
    for (const generation of [1, 2]) {
      await expect(harness.events.open({
        connectionId: `owner-old-${generation}`, scopeId, actorId: actors.owner, authorityGeneration: generation,
        socket: new RecordingSocket(),
      })).rejects.toThrow();
    }
    const grant = await harness.signedJson({
      actorId: actors.owner, scopeId, method: "POST", path: `/api/collaboration/scopes/${scopeId}/grants`,
      body: { clientRequestId: request(65), expectedRevision: reshared.revision,
        audience: { kind: "member", actorId: actors.newcomer }, preset: "viewer" },
    });
    expect(grant.status).toBe(201);
    const grantId = (await grant.json() as { id: string }).id;
    const accepted = await harness.signedJson({
      actorId: actors.newcomer, scopeId, method: "POST",
      path: `/api/collaboration/scopes/${scopeId}/grants/${grantId}/accept`, body: {},
    });
    expect(accepted.status).toBe(200);
    const read = await harness.signedJson({
      actorId: actors.newcomer, scopeId, method: "GET", path: `/api/collaboration/scopes/${scopeId}`,
    });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ role: "viewer", authorityGeneration: "3" });
    await expect(harness.events.open({
      connectionId: "newcomer-current", scopeId, actorId: actors.newcomer, authorityGeneration: 3,
      socket: new RecordingSocket(),
    })).resolves.toBeTruthy();
    const oldEditor = await harness.signedJson({
      actorId: actors.editor, scopeId, method: "GET", path: `/api/collaboration/scopes/${scopeId}`,
    });
    expect(oldEditor.status).toBe(404);
  });

  it("refuses to re-share while old shared work is still draining", async () => {
    const first = await shareThroughRoutes(70);
    await harness.fixture.db.insertInto("collaboration_operations").values({
      scope_id: scopeId, actor_id: actors.owner, client_request_id: request(71), operation_kind: "scope.stop",
      payload_hash: "a".repeat(64), status: "accepted", result_ref: null, expected_revision: Number(first.revision),
      accepted_auth_epoch: 1, created_at: new Date(), expires_at: new Date(Date.now() + 60_000),
    }).execute();
    await harness.fixture.db.updateTable("collaboration_scopes").set({ lifecycle: "private", revision: 2 })
      .where("id", "=", scopeId).execute();
    await harness.fixture.db.updateTable("chats").set({ collaboration: null }).where("id", "=", chatId).execute();
    const preflight = await harness.signedJson({
      actorId: actors.owner, method: "POST", path: `${runtimeScopes}/preflight`,
      body: { kind: "chat", resourceId: chatId, organizationId },
    });
    expect(await preflight.json()).toMatchObject({ eligible: false, reason: "active_work" });
  });
});
