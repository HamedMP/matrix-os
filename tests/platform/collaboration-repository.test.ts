import sharp from "sharp";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { bootstrapPlatformCollaborationDatabase } from "../../packages/platform/src/collaboration/database.js";
import {
  PlatformCollaborationRepository,
  PlatformCollaborationRepositoryError,
} from "../../packages/platform/src/collaboration/repository.js";
import {
  createPlatformCollaborationTestDatabase,
  createRealPlatformCollaborationTestDatabase,
  destroyPlatformCollaborationTestDatabase,
  platformCollaborationActors,
  type RealPlatformCollaborationTestDatabase,
  type PlatformCollaborationTestDatabase,
} from "./collaboration-test-support.js";

const now = new Date("2026-09-07T12:00:00.000Z");
const scopeId = "10000000-0000-4000-8000-000000000001";

describe("PlatformCollaborationRepository", () => {
  let fixture: PlatformCollaborationTestDatabase;
  let repository: PlatformCollaborationRepository;

  beforeEach(async () => {
    fixture = await createPlatformCollaborationTestDatabase();
    await bootstrapPlatformCollaborationDatabase(fixture.collaborationDb);
    repository = new PlatformCollaborationRepository(fixture.collaborationDb, { now: () => now });
  });

  afterEach(async () => {
    await destroyPlatformCollaborationTestDatabase(fixture);
  });

  it("stores content-free directory and recipient discovery projections idempotently", async () => {
    const event = {
      eventId: "20000000-0000-4000-8000-000000000001",
      scopeId,
      runtimeId: "runtime_owner",
      ownerId: platformCollaborationActors.owner,
      kind: "chat" as const,
      authorityGeneration: 1,
      metadataRevision: 2,
      recipients: [{ actorId: platformCollaborationActors.recipientWithoutComputer, status: "invited" as const }],
    };
    await repository.applyDirectoryEvent(event);
    await repository.applyDirectoryEvent(event);

    expect(await repository.listForActor(platformCollaborationActors.recipientWithoutComputer)).toEqual([{
      scopeId,
      runtimeId: "runtime_owner",
      ownerId: platformCollaborationActors.owner,
      kind: "chat",
      authorityGeneration: 1,
      status: "invited",
    }]);
    const rows = await fixture.collaborationDb.selectFrom("collaboration_directory").selectAll().execute();
    for (const { app_icon_bytes, app_icon_content_type, ...routing } of rows) {
      expect(app_icon_bytes).toBeNull();
      expect(app_icon_content_type).toBeNull();
      expect(JSON.stringify(routing)).not.toMatch(/title|message|transcript|content/i);
    }
  });

  it("projects standalone file, folder and app scopes for member discovery", async () => {
    for (const [index, kind] of (["file", "folder", "app"] as const).entries()) {
      const resourceScopeId = `10000000-0000-4000-8000-${(index + 101).toString().padStart(12, "0")}`;
      await repository.applyDirectoryEvent({
        eventId: `20000000-0000-4000-8000-${(index + 101).toString().padStart(12, "0")}`,
        scopeId: resourceScopeId,
        runtimeId: "runtime_owner",
        ownerId: platformCollaborationActors.owner,
        kind,
        organizationId: "org_matrix_team",
        authorityGeneration: 1,
        metadataRevision: 1,
        recipients: [{ actorId: platformCollaborationActors.recipientWithoutComputer, status: "invited" }],
      });
      await expect(repository.getDirectoryRoute(resourceScopeId)).resolves.toMatchObject({ kind });
    }
    const shares = await repository.listForActor(platformCollaborationActors.recipientWithoutComputer);
    expect(shares.map((share) => share.kind)).toEqual(["file", "folder", "app"]);
  });

  it("upgrades an existing directory kind constraint before accepting standalone resources", async () => {
    await sql`ALTER TABLE collaboration_directory DROP CONSTRAINT collaboration_directory_kind_check`.execute(fixture.collaborationDb);
    await sql`ALTER TABLE collaboration_directory ADD CONSTRAINT collaboration_directory_kind_check
      CHECK (kind IN ('chat', 'terminal', 'project'))`.execute(fixture.collaborationDb);

    await bootstrapPlatformCollaborationDatabase(fixture.collaborationDb);
    await repository.applyDirectoryEvent({
      eventId: "20000000-0000-4000-8000-000000000104",
      scopeId: "10000000-0000-4000-8000-000000000104",
      runtimeId: "runtime_owner",
      ownerId: platformCollaborationActors.owner,
      kind: "file",
      organizationId: "org_matrix_team",
      authorityGeneration: 1,
      metadataRevision: 1,
      recipients: [{ actorId: platformCollaborationActors.recipientWithoutComputer, status: "invited" }],
    });
    await expect(repository.getDirectoryRoute("10000000-0000-4000-8000-000000000104"))
      .resolves.toMatchObject({ kind: "file" });
  });

  it("adds shared app presentation columns to an existing directory and clears the icon when a share stops", async () => {
    await sql`ALTER TABLE collaboration_directory DROP COLUMN app_name`.execute(fixture.collaborationDb);
    await sql`ALTER TABLE collaboration_directory DROP COLUMN app_icon_sha256`.execute(fixture.collaborationDb);

    await bootstrapPlatformCollaborationDatabase(fixture.collaborationDb);
    await bootstrapPlatformCollaborationDatabase(fixture.collaborationDb);

    const icon = await sharp({ create: { width: 16, height: 16, channels: 4, background: "red" } }).png().toBuffer();
    const iconSha256 = createHash("sha256").update(icon).digest("hex");
    const appScope = "10000000-0000-4000-8000-000000000105";
    const app = {
      appId: "team-tracker",
      catalogId: "50000000-0000-4000-8000-000000000001",
      readinessId: "60000000-0000-4000-8000-000000000001",
      registrationIncarnation: "a".repeat(64),
      buildId: "b".repeat(64),
    };
    const event = (revision: number, state: "active" | "stopped") => repository.applyDirectoryEvent({
      eventId: `20000000-0000-4000-8000-00000000010${revision}`,
      scopeId: appScope,
      runtimeId: "runtime_owner",
      ownerId: platformCollaborationActors.owner,
      kind: "app",
      organizationId: "org_matrix_team",
      ...(state === "active" ? { audience: "current_membership" as const } : {}),
      authorityGeneration: 1,
      metadataRevision: revision,
      app: { ...app, shareRevision: revision, state, name: "Team Tracker", thumbnail: { sha256: iconSha256, contentType: "image/png", base64: icon.toString("base64") } },
      recipients: [],
    });
    await event(1, "active");
    await expect(repository.getDirectoryRoute(appScope)).resolves.toMatchObject({
      app: { name: "Team Tracker", iconSha256 },
    });
    await event(2, "stopped");
    const stopped = await repository.getDirectoryRoute(appScope);
    expect(stopped?.app).toMatchObject({ state: "stopped", name: "Team Tracker" });
    expect(stopped?.app?.iconSha256).toBeUndefined();
  });

  it("does not let a different event at the same revision replace newer directory state", async () => {
    await repository.applyDirectoryEvent({
      eventId: "20000000-0000-4000-8000-000000000010",
      scopeId,
      runtimeId: "runtime_owner",
      ownerId: platformCollaborationActors.owner,
      kind: "chat",
      authorityGeneration: 2,
      metadataRevision: 4,
      recipients: [{ actorId: platformCollaborationActors.recipientWithoutComputer, status: "accepted" }],
    });
    await repository.applyDirectoryEvent({
      eventId: "20000000-0000-4000-8000-000000000009",
      scopeId,
      runtimeId: "runtime_owner",
      ownerId: platformCollaborationActors.owner,
      kind: "chat",
      authorityGeneration: 1,
      metadataRevision: 4,
      recipients: [{ actorId: platformCollaborationActors.recipientWithoutComputer, status: "revoked" }],
    });

    expect(await repository.listForActor(platformCollaborationActors.recipientWithoutComputer)).toMatchObject([{
      authorityGeneration: 2,
      status: "accepted",
    }]);
  });

  it("projects an opaque organization grant pointer by revision and clears it on revocation", async () => {
    const event = {
      eventId: "20000000-0000-4000-8000-000000000201", scopeId,
      runtimeId: "runtime_owner", ownerId: platformCollaborationActors.owner,
      kind: "chat" as const, organizationId: "org_matrix_team", audience: "organization" as const,
      organizationGrantId: "70000000-0000-4000-8000-000000000001",
      authorityGeneration: 1, metadataRevision: 3, recipients: [],
    };
    await repository.applyDirectoryEvent(event);
    expect((await repository.listOrganizationSharesForActorPage(platformCollaborationActors.recipientWithoutComputer, ["org_matrix_team"], { limit: 100 })).items)
      .toMatchObject([{ grantId: event.organizationGrantId }]);
    await repository.applyDirectoryEvent({ ...event, eventId: "20000000-0000-4000-8000-000000000202", metadataRevision: 2, organizationGrantId: "70000000-0000-4000-8000-000000000002" });
    expect((await repository.listOrganizationSharesForActorPage(platformCollaborationActors.recipientWithoutComputer, ["org_matrix_team"], { limit: 100 })).items)
      .toMatchObject([{ grantId: event.organizationGrantId }]);
    await repository.applyDirectoryEvent({ ...event, eventId: "20000000-0000-4000-8000-000000000203", metadataRevision: 4, audience: "members", organizationGrantId: undefined });
    expect((await repository.listOrganizationSharesForActorPage(platformCollaborationActors.recipientWithoutComputer, ["org_matrix_team"], { limit: 100 })).items)
      .toEqual([]);
    expect((await fixture.collaborationDb.selectFrom("collaboration_directory").selectAll().where("scope_id", "=", scopeId).executeTakeFirstOrThrow()).organization_grant_id)
      .toBeNull();
  });

  // Spec 2789 §19 Stop sharing: one scope-wide revocation withdraws every entry of the scope, also the
  // ones an event does not list (organization-grant members, audiences past the per-event cap).
  it("withdraws every entry of a scope on a scope-wide revocation, listed or not", async () => {
    const base = {
      scopeId, runtimeId: "runtime_owner", ownerId: platformCollaborationActors.owner,
      kind: "chat" as const, organizationId: "org_matrix_team", authorityGeneration: 1,
    };
    await repository.applyDirectoryEvent({
      ...base, eventId: "20000000-0000-4000-8000-000000000301", metadataRevision: 2,
      audience: "organization", organizationGrantId: "70000000-0000-4000-8000-000000000001",
      recipients: [
        { actorId: platformCollaborationActors.recipientWithoutComputer, status: "accepted" },
        { actorId: platformCollaborationActors.outsider, status: "invited",
          invitationId: "30000000-0000-4000-8000-000000000301" },
      ],
    });
    expect(await repository.listForActor(platformCollaborationActors.outsider)).toHaveLength(1);
    expect((await repository.listOrganizationSharesForActorPage("user_platform_org_member", ["org_matrix_team"],
      { limit: 100 })).items).toHaveLength(1);

    // The Stop event names only the owner (its other recipients were in an earlier chunk or never listed).
    await repository.applyDirectoryEvent({
      ...base, eventId: "20000000-0000-4000-8000-000000000302", metadataRevision: 3, authorityGeneration: 2,
      scopeRevoked: true, recipients: [{ actorId: platformCollaborationActors.owner, status: "revoked" }],
    });
    expect(await repository.listForActor(platformCollaborationActors.recipientWithoutComputer)).toEqual([]);
    expect(await repository.listForActor(platformCollaborationActors.outsider)).toEqual([]);
    expect((await repository.listOrganizationSharesForActorPage("user_platform_org_member", ["org_matrix_team"],
      { limit: 100 })).items).toEqual([]);
    const rows = await fixture.collaborationDb.selectFrom("collaboration_user_index")
      .select(["actor_id", "status", "invitation_id", "grant_id", "locator_generation"])
      .where("scope_id", "=", scopeId).execute();
    expect(rows.map((row) => ({ ...row, locator_generation: Number(row.locator_generation) }))
      .sort((left, right) => left.actor_id.localeCompare(right.actor_id))).toEqual([
      { actor_id: platformCollaborationActors.outsider, status: "revoked", invitation_id: null, grant_id: null, locator_generation: 2 },
      { actor_id: platformCollaborationActors.owner, status: "revoked", invitation_id: null, grant_id: null, locator_generation: 2 },
      { actor_id: platformCollaborationActors.recipientWithoutComputer, status: "revoked", invitation_id: null, grant_id: null,
        locator_generation: 2 },
    ]);

    // A delayed older event cannot reopen the stopped share; a later re-share publishes fresh entries.
    await repository.applyDirectoryEvent({
      ...base, eventId: "20000000-0000-4000-8000-000000000303", metadataRevision: 2,
      recipients: [{ actorId: platformCollaborationActors.recipientWithoutComputer, status: "accepted" }],
    });
    expect(await repository.listForActor(platformCollaborationActors.recipientWithoutComputer)).toEqual([]);
    await repository.applyDirectoryEvent({
      ...base, eventId: "20000000-0000-4000-8000-000000000304", metadataRevision: 4, authorityGeneration: 3,
      audience: "organization", organizationGrantId: "70000000-0000-4000-8000-000000000002",
      recipients: [{ actorId: platformCollaborationActors.owner, status: "accepted" }],
    });
    expect(await repository.listForActor(platformCollaborationActors.owner)).toMatchObject([{ authorityGeneration: 3 }]);
    expect(await repository.listForActor(platformCollaborationActors.outsider)).toEqual([]);
    const formerMember = platformCollaborationActors.recipientWithoutComputer;
    expect(await repository.listForActor(formerMember)).toEqual([]);
    const rediscovered = await repository.listOrganizationSharesForActorPage(formerMember, ["org_matrix_team"], { limit: 100 });
    expect(rediscovered.items).toMatchObject([{
      scopeId, authorityGeneration: 3, grantId: "70000000-0000-4000-8000-000000000002",
    }]);
  });

  it("keeps a member grant pointer only while the grant is pending for that member", async () => {
    // Adding the column to an index created before grant pointers existed is part of the bootstrap.
    await sql`ALTER TABLE collaboration_user_index DROP COLUMN grant_id`.execute(fixture.collaborationDb);
    await bootstrapPlatformCollaborationDatabase(fixture.collaborationDb);
    const actorId = platformCollaborationActors.recipientWithoutComputer;
    const grantId = "70000000-0000-4000-8000-000000000401";
    const event = {
      eventId: "20000000-0000-4000-8000-000000000401", scopeId,
      runtimeId: "runtime_owner", ownerId: platformCollaborationActors.owner,
      kind: "project" as const, organizationId: "org_matrix_team",
      authorityGeneration: 1, metadataRevision: 2,
      recipients: [{ actorId, status: "invited" as const, grantId }],
    };
    await repository.applyDirectoryEvent(event);
    expect((await repository.listForActorPage(actorId, "invited", { limit: 10 })).items)
      .toMatchObject([{ scopeId, status: "invited", grantId, organizationId: "org_matrix_team" }]);
    expect(await repository.getScopeActorEntry(scopeId, actorId)).toEqual({ status: "invited", invitationId: null, grantId });
    // A pointer is never kept on a decided row, even if a home sends one along.
    await repository.applyDirectoryEvent({ ...event, eventId: "20000000-0000-4000-8000-000000000402", metadataRevision: 3,
      recipients: [{ actorId, status: "accepted" as const, grantId }] });
    expect(await repository.getScopeActorEntry(scopeId, actorId)).toEqual({ status: "accepted", invitationId: null, grantId: null });
    expect((await repository.listForActorPage(actorId, "accepted", { limit: 10 })).items[0]).not.toHaveProperty("grantId");
  });

  it("removes revoked discovery projections through a bounded retention cleanup", async () => {
    await repository.applyDirectoryEvent({
      eventId: "20000000-0000-4000-8000-000000000020",
      scopeId,
      runtimeId: "runtime_owner",
      ownerId: platformCollaborationActors.owner,
      kind: "chat",
      authorityGeneration: 1,
      metadataRevision: 1,
      recipients: [{ actorId: platformCollaborationActors.outsider, status: "revoked" }],
    });

    await expect(repository.cleanupRevokedDirectoryEntries({
      olderThan: "2026-09-07T12:00:01.000Z",
      limit: 1,
    })).resolves.toBe(1);
    await expect(fixture.collaborationDb.selectFrom("collaboration_user_index").selectAll().execute())
      .resolves.toEqual([]);
    await expect(fixture.collaborationDb.selectFrom("collaboration_directory").selectAll().execute())
      .resolves.toEqual([]);
  });

  it("paginates one actor and status without dropping entries at the same timestamp", async () => {
    for (let index = 1; index <= 3; index += 1) {
      await repository.applyDirectoryEvent({
        eventId: `20000000-0000-4000-8000-${index.toString().padStart(12, "0")}`,
        scopeId: `10000000-0000-4000-8000-${index.toString().padStart(12, "0")}`,
        runtimeId: "runtime_owner",
        ownerId: platformCollaborationActors.owner,
        kind: "chat",
        authorityGeneration: 1,
        metadataRevision: 1,
        recipients: [{ actorId: platformCollaborationActors.recipientWithoutComputer, status: "accepted" }],
      });
    }
    const first = await repository.listForActorPage(
      platformCollaborationActors.recipientWithoutComputer,
      "accepted",
      { limit: 2 },
    );
    expect(first.items.map((entry) => entry.scopeId)).toEqual([
      "10000000-0000-4000-8000-000000000001",
      "10000000-0000-4000-8000-000000000002",
    ]);
    expect(first.nextCursor).toBeDefined();
    const second = await repository.listForActorPage(
      platformCollaborationActors.recipientWithoutComputer,
      "accepted",
      { limit: 2, after: first.nextCursor },
    );
    expect(second.items.map((entry) => entry.scopeId)).toEqual([
      "10000000-0000-4000-8000-000000000003",
    ]);
    expect(second.nextCursor).toBeUndefined();
  });

  it("stores only hashed one-use tickets, enforces expiry, and caps outstanding tickets", async () => {
    const first = await repository.createConnectionTicket({
      token: "ticket-secret-one",
      actorId: platformCollaborationActors.recipientWithoutComputer,
      scopeId,
      purpose: "events",
      expiresAt: "2026-09-07T12:00:30.000Z",
    });
    const rows = await fixture.collaborationDb.selectFrom("collaboration_connection_tickets")
      .selectAll().execute();
    expect(rows[0]?.token_hash).toBe(createHash("sha256").update("ticket-secret-one").digest("hex"));
    expect(JSON.stringify(rows)).not.toContain("ticket-secret-one");
    await expect(repository.consumeConnectionTicket({
      token: "ticket-secret-one",
      actorId: platformCollaborationActors.recipientWithoutComputer,
      scopeId,
      purpose: "events",
    })).resolves.toMatchObject({ ticketId: first.ticketId });
    await expect(repository.consumeConnectionTicket({
      token: "ticket-secret-one",
      actorId: platformCollaborationActors.recipientWithoutComputer,
      scopeId,
      purpose: "events",
    })).rejects.toMatchObject({ code: "invalid_ticket" });

    for (let index = 0; index < 20; index += 1) {
      await repository.createConnectionTicket({
        token: `ticket-${index}`,
        actorId: platformCollaborationActors.outsider,
        scopeId,
        purpose: "events",
        expiresAt: "2026-09-07T12:00:30.000Z",
      });
    }
    await expect(repository.createConnectionTicket({
      token: "ticket-over-cap",
      actorId: platformCollaborationActors.outsider,
      scopeId,
      purpose: "events",
      expiresAt: "2026-09-07T12:00:30.000Z",
    })).rejects.toBeInstanceOf(PlatformCollaborationRepositoryError);
  });
});

describe.skipIf(!process.env.MATRIX_TEST_POSTGRES_URL)("PlatformCollaborationRepository PostgreSQL cleanup races", () => {
  let fixture: RealPlatformCollaborationTestDatabase;
  let repository: PlatformCollaborationRepository;

  beforeEach(async () => {
    fixture = await createRealPlatformCollaborationTestDatabase();
    await bootstrapPlatformCollaborationDatabase(fixture.collaborationDb);
    repository = new PlatformCollaborationRepository(fixture.collaborationDb, { now: () => now });
  });

  afterEach(async () => {
    await fixture.destroy();
  });

  it("migrates an old directory and atomically projects the newest grant pointer", async () => {
    await sql`ALTER TABLE collaboration_directory DROP COLUMN organization_grant_id`.execute(fixture.collaborationDb);
    await bootstrapPlatformCollaborationDatabase(fixture.collaborationDb);
    const event = {
      eventId: "20000000-0000-4000-8000-000000000301", scopeId,
      runtimeId: "runtime_owner", ownerId: platformCollaborationActors.owner,
      kind: "chat" as const, organizationId: "org_matrix_team", audience: "organization" as const,
      organizationGrantId: "70000000-0000-4000-8000-000000000301",
      authorityGeneration: 1, metadataRevision: 2, recipients: [],
    };
    await Promise.all([
      repository.applyDirectoryEvent(event),
      repository.applyDirectoryEvent({ ...event, eventId: "20000000-0000-4000-8000-000000000300", metadataRevision: 1,
        organizationGrantId: "70000000-0000-4000-8000-000000000300" }),
    ]);
    expect((await repository.listOrganizationSharesForActorPage(platformCollaborationActors.recipientWithoutComputer, ["org_matrix_team"], { limit: 100 })).items)
      .toMatchObject([{ grantId: event.organizationGrantId }]);
    await repository.applyDirectoryEvent({ ...event, eventId: "20000000-0000-4000-8000-000000000302", metadataRevision: 3,
      audience: "members", organizationGrantId: undefined });
    expect((await repository.listOrganizationSharesForActorPage(platformCollaborationActors.recipientWithoutComputer, ["org_matrix_team"], { limit: 100 })).items)
      .toEqual([]);
  });

  it("preserves a fresh recipient committed while revoked cleanup waits on the directory", async () => {
    await repository.applyDirectoryEvent({
      eventId: "20000000-0000-4000-8000-000000000030",
      scopeId,
      runtimeId: "runtime_owner",
      ownerId: platformCollaborationActors.owner,
      kind: "chat",
      authorityGeneration: 1,
      metadataRevision: 1,
      recipients: [{ actorId: platformCollaborationActors.outsider, status: "revoked" }],
    });

    let directoryLocked!: () => void;
    const locked = new Promise<void>((resolve) => { directoryLocked = resolve; });
    let releaseWriter!: () => void;
    const writerGate = new Promise<void>((resolve) => { releaseWriter = resolve; });
    const writer = fixture.collaborationDb.transaction().execute(async (trx) => {
      await trx.selectFrom("collaboration_directory")
        .select("scope_id")
        .where("scope_id", "=", scopeId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      directoryLocked();
      await writerGate;
      await trx.insertInto("collaboration_user_index").values({
        actor_id: platformCollaborationActors.recipientWithoutComputer,
        scope_id: scopeId,
        status: "accepted",
        invitation_id: null,
        locator_generation: 1,
        last_event_id: "20000000-0000-4000-8000-000000000031",
        updated_at: now.toISOString(),
      }).execute();
    });
    await locked;

    let cleanupSettled = false;
    const cleanup = repository.cleanupRevokedDirectoryEntries({
      olderThan: "2026-09-07T12:00:01.000Z",
      limit: 1,
    }).finally(() => { cleanupSettled = true; });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(cleanupSettled).toBe(false);
    releaseWriter();
    await writer;

    await expect(cleanup).resolves.toBe(1);
    await expect(repository.listForActor(platformCollaborationActors.recipientWithoutComputer)).resolves.toHaveLength(1);
    await expect(fixture.collaborationDb.selectFrom("collaboration_directory").select("scope_id").executeTakeFirst())
      .resolves.toMatchObject({ scope_id: scopeId });
  });
});
