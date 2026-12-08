/**
 * R-S8 storage audit (spec 2795): Matrix stores only the messages sent to it.
 *
 * User outcome: a Slack thread that Matrix reads for context is never kept by
 * Matrix. Fault detected: fetched thread text written to the inbox receipt, the
 * canonical Chat user turn, a Company Brain source, a log line or a home file.
 *
 * Real boundaries: the Slack company service, its repository, the canonical
 * Chat repository and the Company Brain service on one Postgres database. Only
 * Slack (thread read and reply) and the model are fakes; the fake model never
 * echoes context, so any stored thread canary is a storage defect.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sql, type Kysely } from "kysely";
import { CollaborationAiRequestAcceptedResponseSchema, CollaborationCreateAiRequestSchema } from "@matrix-os/contracts";
import { createCollaborationTestDatabase, createRealCollaborationTestDatabase, collaborationActors as actors, collaborationIds as ids,
  collaborationExecutionEligibility, type CollaborationTestDatabase } from "../../gateway/collaboration-test-support.js";
import { bootstrapChatDatabase } from "../../../packages/gateway/src/chat/database.js";
import { createChatSeams, type ChatEphemeralEntry } from "../../../packages/gateway/src/chat/chat-seams.js";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { bootstrapCollaborationDatabase } from "../../../packages/gateway/src/collaboration/database.js";
import { CollaborationRepository } from "../../../packages/gateway/src/collaboration/repository.js";
import { CollaborationAuthority } from "../../../packages/gateway/src/collaboration/authority.js";
import { createOrganizationPrecondition } from "../../../packages/gateway/src/collaboration/organization-precondition.js";
import { CompanyBrainService } from "../../../packages/gateway/src/company-brain/service.js";
import { bootstrapCompanyBrainDatabase, type CompanyBrainDatabase } from "../../../packages/gateway/src/company-brain/database.js";
import { bootstrapSlackCompanyDatabase, type SlackCompanyDatabase } from "../../../packages/gateway/src/slack/database.js";
import { SlackCompanyService } from "../../../packages/gateway/src/slack/company-service.js";
import { SlackEphemeralContext } from "../../../packages/gateway/src/slack/ephemeral-context.js";
import { slackIdentity } from "../../../packages/gateway/src/slack/repository.js";
import type { SlackHomeEnvelope } from "../../../packages/gateway/src/slack/schemas.js";

const now = new Date("2026-09-30T11:00:00.000Z");
const childId = "10000000-0000-4000-8000-000000000002";
const MENTION_CANARY = `mentioncanary${randomUUID().replaceAll("-", "")}`;
const THREAD_CANARIES = Array.from({ length: 20 }, (_, index) => `threadcanary${index}x${randomUUID().replaceAll("-", "")}`);
const owner = { type: "personal", ownerId: actors.owner } as const;
const providerAuthority = {
  driverKind: "claude_code" as const,
  selection: { instanceId: "claude_code_default", model: "opus" },
  currentOwnerRoute: true as const,
  providerAccessSourceId: "audit-owner-profile",
  routeGeneration: "a".repeat(64),
};

interface CanaryHit { location: string; canary: string }

async function scanDatabase(db: Kysely<unknown>, canaries: string[]): Promise<CanaryHit[]> {
  const columns = await sql<{ table_name: string; column_name: string }>`
    SELECT c.table_name, c.column_name FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = current_schema() AND t.table_type = 'BASE TABLE'
      AND c.data_type IN ('text', 'jsonb', 'json', 'character varying', 'character')`.execute(db);
  const hits: CanaryHit[] = [];
  for (const { table_name, column_name } of columns.rows) {
    for (const canary of canaries) {
      const found = await sql<{ count: string }>`SELECT count(*)::text AS count FROM ${sql.table(table_name)}
        WHERE ${sql.ref(column_name)}::text LIKE ${`%${canary}%`}`.execute(db);
      if (Number(found.rows[0]?.count ?? 0) > 0) hits.push({ location: `${table_name}.${column_name}`, canary });
    }
  }
  return hits;
}

async function scanFiles(root: string, canaries: string[]): Promise<CanaryHit[]> {
  const hits: CanaryHit[] = [];
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    if ((await stat(path)).size > 4 * 1024 * 1024) continue;
    const text = await readFile(path, "utf8");
    for (const canary of canaries) if (text.includes(canary)) hits.push({ location: `file:${path.slice(root.length)}`, canary });
  }
  return hits;
}

describe("R-S8 Slack storage audit: only messages sent to Matrix are stored", () => {
  let fixture: CollaborationTestDatabase;
  let home: string;
  let captured: string[];
  const restore: Array<() => void> = [];

  beforeEach(async () => {
    captured = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      const spy = vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { captured.push(args.map(String).join(" ")); });
      restore.push(() => spy.mockRestore());
    }
    home = await mkdtemp(join(tmpdir(), "matrix-slack-audit-"));
    fixture = await (process.env.MATRIX_TEST_POSTGRES_URL ? createRealCollaborationTestDatabase() : createCollaborationTestDatabase());
  });
  afterEach(async () => {
    for (const undo of restore.splice(0)) undo();
    await fixture.destroy();
    await rm(home, { recursive: true, force: true });
  });

  async function runAudit(withPort: boolean) {
    const db = fixture.db;
    await bootstrapChatDatabase(db); await bootstrapCollaborationDatabase(db);
    await bootstrapSlackCompanyDatabase(db as unknown as Kysely<SlackCompanyDatabase>);
    await bootstrapCompanyBrainDatabase(db as unknown as Kysely<CompanyBrainDatabase>);
    const collaboration = new CollaborationRepository(db, { now: () => now });
    await collaboration.createDirectScope({ scopeId: ids.scope, ownerId: actors.owner, organizationId: "org_team", kind: "project", resourceId: "company_project", authorityRuntimeId: ids.runtime });
    await collaboration.createDirectScope({ scopeId: childId, ownerId: actors.owner, organizationId: "org_team", kind: "chat", resourceId: ids.chat, authorityRuntimeId: ids.runtime });
    await db.updateTable("collaboration_scopes").set({ lifecycle: "shared" }).where("id", "=", ids.scope).execute();
    await db.updateTable("collaboration_scopes").set({ lifecycle: "shared", membership_mode: "inherited", parent_scope_id: ids.scope, execution_generation: 1,
      execution_eligibility: JSON.stringify(collaborationExecutionEligibility()) }).where("id", "=", childId).execute();
    await db.insertInto("chats").values({ id: ids.chat, owner_type: "personal", owner_id: actors.owner, create_request_id: "req_slack_audit", project_id: "company_project",
      title: "Slack company thread", lifecycle: "active", attention: "none", revision: 1, message_count: 0,
      collaboration: JSON.stringify({ scopeId: childId, mode: "shared_ai", executionFenced: true }), user_state: null, shell_state: null,
      fork_provenance: null, last_message_preview: null, current_selection: JSON.stringify(providerAuthority.selection),
      bound_driver_kind: null, bound_instance_id: null, bound_at_turn_id: null,
      created_at: now.toISOString(), updated_at: now.toISOString() }).execute();
    const organizationPrecondition = createOrganizationPrecondition({
      source: { async assertMembership() {
        return { member: true, expiresAt: new Date(now.getTime() + 20_000).toISOString(), aiSubmission: "members" as const, membershipEpoch: "1" };
      } },
      now: () => now,
    });
    const authority = new CollaborationAuthority(collaboration, { now: () => now, organizationPrecondition });
    const brain = new CompanyBrainService({ db: db as unknown as Kysely<CompanyBrainDatabase>, authority, ownerId: actors.owner, now: () => now });
    const chats = new ChatRepository(db);
    chats.setSharedAuthorizer((scopeId, actorId, action) => authority.authorize({ scopeId, actorId, action }));
    chats.setSharedProviderAuthorityResolver(async () => providerAuthority);
    const seams = createChatSeams({ db: db as unknown as Kysely<unknown>, addOutboxObserver: (observer) => chats.addOutboxObserver(observer) });
    const ephemeral = new SlackEphemeralContext({ port: withPort ? seams.ephemeralContext : undefined, now: () => now });

    // The fake model reads the committed input and the real Chat port's separate context.
    const modelInputs: { prompt: string; context: readonly ChatEphemeralEntry[] }[] = [];
    const readThread = vi.fn(async () => ({
      messages: THREAD_CANARIES.map((canary, index) => ({ ts: `1790765000.${String(index).padStart(6, "0")}`, text: `Earlier note ${canary}`, user: "U999" })),
    }));
    const service = new SlackCompanyService({
      db: db as unknown as Kysely<SlackCompanyDatabase>, ownerId: actors.owner, authority, now: () => now, brain, ephemeral,
      execution: {
        resourceRevision: async () => "1",
        async submit(context, input) {
          const request = CollaborationCreateAiRequestSchema.parse(input);
          const queuedTurnId = "qturn_slack_audit";
          const queued = await chats.enqueueSharedQueuedTurn(owner, {
            chatId: ids.chat, scopeId: childId, queuedTurnId, clientRequestId: request.clientRequestId, requestingActorId: actors.owner,
            acceptedAuthEpoch: context.authEpoch, payloadHash: slackIdentity(request),
            expectedRevision: Number(request.expectedRevision), canonicalProviderAuthority: providerAuthority,
            parts: [{ type: "text", text: request.text }], interactionMode: "default", permissionMode: "supervised", acceptedAt: now.toISOString(),
            capabilitySnapshot: { revision: "shared-catalog-1", rootChat: true, attachments: [], resources: [], tools: [], approvals: true,
              userInput: false, resume: true, cancellation: true, steering: "none", worktrees: "none", interactionModes: ["default"], permissionModes: ["supervised"] } });
          const claimed = await chats.claimNextQueuedTurn(owner, {
            chatId: ids.chat, collaborationScopeId: childId, turnId: "cturn_slack_audit", runId: "run_slack_audit",
            messageId: "msg_slack_audit", claimedAt: now.toISOString(),
          });
          if (!claimed) throw new Error("Slack audit turn was not claimed");
          modelInputs.push({
            prompt: claimed.message.parts.flatMap((part) => part.type === "text" ? part.text : []).join("\n"),
            context: await seams.ephemeralContext.forRun(owner, claimed.run),
          });
          return CollaborationAiRequestAcceptedResponseSchema.parse({
            request: { id: queuedTurnId, chatId: ids.chat, acceptedSequence: String(queued.acceptedSequence),
              actor: { actorId: actors.owner, displayName: "Owner" }, state: "queued", text: request.text, selection: queued.selection,
              acceptedAt: queued.createdAt, updatedAt: queued.updatedAt },
            resourceRevision: String(queued.resourceRevision),
          });
        },
      },
      resolveThread: async () => ({ scopeId: childId, chatId: ids.chat, projectScopeId: ids.scope, projectId: "company_project" }),
      readThread,
      readResult: async () => ({ status: "completed", requestingActorId: actors.owner, runId: "run_slack_audit", text: "Done. The launch is on track." }),
      sendReply: async () => ({ status: "sent", messageTs: "1790766001.000001" }),
    });
    const envelope: SlackHomeEnvelope = { ownerId: actors.owner, organizationId: "org_team", actorId: actors.owner, channelScopeId: ids.scope,
      companyPublicationApproved: true,
      event: { appId: "A123", teamId: "T123", userId: "U123", channelId: "C123", eventId: "Ev123", ts: "1790766000.000001", threadTs: "1790765000.000000",
        text: `<@UMATRIX> what is the launch status? ${MENTION_CANARY}`, kind: "mention" } };
    try {
      await service.receive(envelope);
      await service.drain();
      await service.drain();
      await writeFile(join(home, "note.txt"), "home files are scanned too");
      return { modelInputs, readThread };
    } finally {
      try { await service.close(); } finally { seams.close(); }
    }
  }

  it.each([true, false])("stores the mention and never a fetched thread canary (ephemeral port present=%s)", async (withPort) => {
    const { modelInputs, readThread } = await runAudit(withPort);
    const canaries = [MENTION_CANARY, ...THREAD_CANARIES];
    const hits = [
      ...(await scanDatabase(fixture.db as unknown as Kysely<unknown>, canaries)),
      ...captured.flatMap((line) => canaries.filter((canary) => line.includes(canary)).map((canary) => ({ location: "log", canary }))),
      ...(await scanFiles(home, canaries)),
    ];
    // Non-vacuous: the run happened, the mention reached storage and the model saw the request.
    expect(modelInputs).toHaveLength(1);
    const input = modelInputs[0]!;
    expect(input.prompt).toContain(MENTION_CANARY);
    const mentionLocations = new Set(hits.filter((hit) => hit.canary === MENTION_CANARY).map((hit) => hit.location));
    expect(mentionLocations.size).toBeGreaterThan(0);
    expect(mentionLocations.has("slack_company_inbox.request_text")).toBe(true);
    expect(mentionLocations.has("chat_messages.parts")).toBe(true);
    // Thread text reaches the transient channel only for a run with the port.
    expect(readThread).toHaveBeenCalledTimes(withPort ? 1 : 0);
    if (withPort) {
      expect(input.context).toHaveLength(1);
      expect(input.context[0]?.source).toBe("slack");
      expect(THREAD_CANARIES.every((canary) => input.context[0]!.text.includes(canary))).toBe(true);
    } else {
      expect(input.context).toEqual([]);
    }
    expect(hits.filter((hit) => hit.canary !== MENTION_CANARY)).toEqual([]);
  });
});
