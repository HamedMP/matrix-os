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
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sql, type Kysely } from "kysely";
import { SLACK_BRAIN_THREAD_CONTEXT_MARKER } from "@matrix-os/contracts";
import { createCollaborationTestDatabase, createRealCollaborationTestDatabase, collaborationActors as actors, collaborationIds as ids,
  collaborationExecutionEligibility, type CollaborationTestDatabase } from "../../gateway/collaboration-test-support.js";
import { bootstrapChatDatabase } from "../../../packages/gateway/src/chat/database.js";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { bootstrapCollaborationDatabase } from "../../../packages/gateway/src/collaboration/database.js";
import { CollaborationRepository } from "../../../packages/gateway/src/collaboration/repository.js";
import { CollaborationAuthority } from "../../../packages/gateway/src/collaboration/authority.js";
import { createOrganizationPrecondition } from "../../../packages/gateway/src/collaboration/organization-precondition.js";
import { CompanyBrainService } from "../../../packages/gateway/src/company-brain/service.js";
import { bootstrapCompanyBrainDatabase, type CompanyBrainDatabase } from "../../../packages/gateway/src/company-brain/database.js";
import { bootstrapSlackCompanyDatabase, type SlackCompanyDatabase } from "../../../packages/gateway/src/slack/database.js";
import { SlackCompanyService } from "../../../packages/gateway/src/slack/company-service.js";
import { SlackEphemeralContext, type ChatEphemeralContextPort } from "../../../packages/gateway/src/slack/ephemeral-context.js";
import type { SlackHomeEnvelope } from "../../../packages/gateway/src/slack/schemas.js";

const now = new Date("2026-09-30T11:00:00.000Z");
const childId = "10000000-0000-4000-8000-000000000002";
const MENTION_CANARY = `mentioncanary${randomUUID().replaceAll("-", "")}`;
const THREAD_CANARIES = Array.from({ length: 20 }, (_, index) => `threadcanary${index}x${randomUUID().replaceAll("-", "")}`);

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

  async function runAudit(withPort: boolean, seed?: (brain: CompanyBrainService) => Promise<void>) {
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
    await db.insertInto("chats").values({ id: ids.chat, owner_type: "personal", owner_id: actors.owner, create_request_id: "req_slack_audit", project_id: null,
      title: "Slack company thread", lifecycle: "active", attention: "none", revision: 1, message_count: 0,
      collaboration: JSON.stringify({ scopeId: childId, mode: "shared_ai", executionFenced: true }), user_state: null, shell_state: null,
      fork_provenance: null, last_message_preview: null, current_selection: JSON.stringify({ instanceId: "claude_code_default", model: "opus" }),
      bound_driver_kind: "claude_code", bound_instance_id: "claude_code_default", bound_at_turn_id: null,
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
    // An inherited Chat scope is admitted only through the live authority and the owner's current provider route.
    chats.setSharedAuthorizer((scopeId, actorId, action) => authority.authorize({ scopeId, actorId, action }));

    // The fake model sees only what the run is given and answers without echoing it.
    const modelInputs: string[] = [];
    const attached = new Map<string, string>();
    const port: ChatEphemeralContextPort | undefined = withPort ? {
      registerSource(_source, read) { return () => { void read; }; },
    } : undefined;
    const ephemeral = new SlackEphemeralContext({ port, now: () => now });
    let queued = 0;
    const service = new SlackCompanyService({
      db: db as unknown as Kysely<SlackCompanyDatabase>, ownerId: actors.owner, authority, now: () => now, brain, ephemeral,
      execution: {
        resourceRevision: async () => "1",
        async submit(_context, request) {
          const context = ephemeral.read(request.clientRequestId);
          if (context) attached.set(request.clientRequestId, context);
          modelInputs.push(request.text + (context ?? ""));
          const queuedTurnId = `qturn_audit_${++queued}`;
          await chats.enqueueSharedQueuedTurn({ type: "personal", ownerId: actors.owner }, {
            chatId: ids.chat, scopeId: childId, queuedTurnId, clientRequestId: request.clientRequestId, requestingActorId: actors.owner,
            acceptedAuthEpoch: 0, payloadHash: createHash("sha256").update(request.text).digest("hex"), expectedRevision: 1,
            parts: [{ type: "text", text: request.text }], interactionMode: "default", permissionMode: "supervised", acceptedAt: now.toISOString(),
            canonicalProviderAuthority: { driverKind: "claude_code", selection: { instanceId: "claude_code_default", model: "opus" },
              currentOwnerRoute: true, providerAccessSourceId: "source_audit", routeGeneration: "f".repeat(64) },
            capabilitySnapshot: { revision: "shared-catalog-1", rootChat: true, attachments: [], resources: [], tools: [], approvals: true,
              userInput: false, resume: true, cancellation: true, steering: "none", worktrees: "none", interactionModes: ["default"], permissionModes: ["supervised"] } });
          return { request: { id: queuedTurnId } };
        },
      },
      resolveThread: async () => ({ scopeId: childId, chatId: ids.chat, projectScopeId: ids.scope, projectId: "company_project" }),
      readThread: async () => ({ messages: THREAD_CANARIES.map((canary, index) => ({ ts: `1790765000.${String(index).padStart(6, "0")}`, text: `Earlier note ${canary}`, user: "U999" })) }),
      readResult: async () => ({ status: "completed", requestingActorId: actors.owner, runId: "run_slack_audit", text: "Done. The launch is on track." }),
      sendReply: async () => ({ status: "sent", messageTs: "1790766001.000001" }),
    });
    const envelope: SlackHomeEnvelope = { ownerId: actors.owner, organizationId: "org_team", actorId: actors.owner, channelScopeId: ids.scope,
      companyPublicationApproved: true,
      event: { appId: "A123", teamId: "T123", userId: "U123", channelId: "C123", eventId: "Ev123", ts: "1790766000.000001", threadTs: "1790765000.000000",
        text: `<@UMATRIX> what is the launch status? ${MENTION_CANARY}`, kind: "mention" } };
    await seed?.(brain);
    await service.receive(envelope);
    await service.drain();
    await service.drain();
    await writeFile(join(home, "note.txt"), "home files are scanned too");
    await service.close();
    ephemeral.close();
    return { modelInputs, attached };
  }

  it.each([true, false])("stores the mention and never a fetched thread canary (ephemeral port present=%s)", async (withPort) => {
    const { modelInputs, attached } = await runAudit(withPort);
    const canaries = [MENTION_CANARY, ...THREAD_CANARIES];
    const hits = [
      ...(await scanDatabase(fixture.db as unknown as Kysely<unknown>, canaries)),
      ...captured.flatMap((line) => canaries.filter((canary) => line.includes(canary)).map((canary) => ({ location: "log", canary }))),
      ...(await scanFiles(home, canaries)),
    ];
    // Non-vacuous: the run happened, the mention reached storage and the model saw the request.
    expect(modelInputs.length).toBeGreaterThan(0);
    expect(modelInputs[0]).toContain(MENTION_CANARY);
    const mentionLocations = new Set(hits.filter((hit) => hit.canary === MENTION_CANARY).map((hit) => hit.location));
    expect(mentionLocations.size).toBeGreaterThan(0);
    expect(mentionLocations.has("slack_company_inbox.request_text")).toBe(true);
    // The canonical Chat write really happened, so the scan below covers it.
    expect(mentionLocations.has("chat_queued_turns.parts")).toBe(true);
    // The thread was read and, when the port exists, given to the model for this run only.
    if (withPort) {
      expect(attached.size).toBe(1);
      expect(THREAD_CANARIES.every((canary) => modelInputs[0].includes(canary))).toBe(true);
    } else {
      expect(attached.size).toBe(0);
    }
    expect(hits.filter((hit) => hit.canary !== MENTION_CANARY)).toEqual([]);
  });

  // Codex #4150 P0-2. Fault detected: a request admitted before the legacy scrub reaches a Brain source copies
  // that source's stored thread text into the receipt and the Chat, where later scrub passes skip it.
  it("copies no legacy thread text into a new request while the scrub has not run", async () => {
    const legacyCanary = `legacythreadcanary${randomUUID().replaceAll("-", "")}`;
    const cleanCanary = `cleansourcecanary${randomUUID().replaceAll("-", "")}`;
    await runAudit(false, async (brain) => {
      // What an earlier release stored: the mention, then the fetched thread under the legacy marker.
      await brain.captureSlackMention(ids.scope, childId, actors.owner, {
        approval: { ownerId: actors.owner, organizationId: "org_team", scopeId: ids.scope }, appId: "A123", teamId: "T123", channelId: "C123",
        eventId: "EvLegacy", ts: "1790760000.000001", text: `What is the launch status?${SLACK_BRAIN_THREAD_CONTEXT_MARKER}\n[{"text":"launch status ${legacyCanary}"}]` });
      await brain.publish(ids.scope, actors.owner, { sourceId: "c".repeat(64), audienceScopeId: ids.scope, title: "Launch plan",
        text: `The launch status is green ${cleanCanary}`, permalink: "https://example.com/launch-plan", sourceUpdatedAt: now.toISOString(), expectedRevision: 0 });
    });
    const db = fixture.db as unknown as Kysely<unknown>;
    const legacyHits = (await scanDatabase(db, [legacyCanary])).map((hit) => hit.location);
    // Non-vacuous: the legacy source is still unscrubbed, and evidence did reach the request.
    expect(legacyHits).toContain("company_brain_documents.text");
    expect((await scanDatabase(db, [cleanCanary])).map((hit) => hit.location)).toEqual(expect.arrayContaining(["slack_company_inbox.request_text", "chat_queued_turns.parts"]));
    expect(legacyHits.filter((location) => location !== "company_brain_documents.text")).toEqual([]);
    expect(captured.some((line) => line.includes(legacyCanary))).toBe(false);
  });
});
