import { readDirectoryThumbnail } from "./app-thumbnail.js";
import type { CollaborationRuntimeWriteAdmission } from "./runtime-write-admission.js";
import { createHash, randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import type { CollaborationDirectoryKind, CollaborationPlatformDatabase } from "./database.js";
import { lockLegacyDirectoryIngestion } from "./legacy-ingestion-lock.js";

const MAX_OUTSTANDING_TICKETS = 20;
const MAX_TICKET_LIFETIME_MS = 30_000;

export type PlatformCollaborationRepositoryErrorCode =
  | "conflict"
  | "capacity"
  | "invalid_ticket"
  | "invalid_expiry";

export class PlatformCollaborationRepositoryError extends Error {
  constructor(
    public readonly code: PlatformCollaborationRepositoryErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PlatformCollaborationRepositoryError";
  }
}

export interface DirectoryEventInput {
  eventId: string;
  scopeId: string;
  runtimeId: string;
  ownerId: string;
  kind: CollaborationDirectoryKind;
  organizationId?: string;
  audience?: "members" | "organization" | "current_membership";
  organizationGrantId?: string;
  app?: {
    appId: string;
    catalogId: string;
    readinessId: string;
    registrationIncarnation: string;
    buildId: string;
    shareRevision: number;
    state: "active" | "needs_recheck" | "stopped";
    name?: string;
    thumbnail?: { base64: string; contentType: "image/png"; sha256: string };
    iconSha256?: string;
  };
  /** A shared project's Chat route: same home, owner and organization as the project, no recipients of its own. */
  parentScopeId?: string;
  /** Spec 2789 §19 Stop sharing: withdraw every entry of the scope, listed in this event or not. */
  scopeRevoked?: true;
  authorityGeneration: number;
  metadataRevision: number;
  recipients: Array<{
    actorId: string;
    status: "invited" | "accepted" | "revoked";
    invitationId?: string;
    grantId?: string;
  }>;
}

export interface CollaborationDirectoryEntry {
  scopeId: string;
  runtimeId: string;
  ownerId: string;
  kind: CollaborationDirectoryKind;
  authorityGeneration: number;
  status: "invited" | "accepted" | "revoked";
  invitationId?: string;
  /** A pending grant addressed to this actor alone (only while `status` is `invited`). */
  grantId?: string;
  organizationId?: string;
}

/** An organization-wide share a current member has not opened (S06 / T032); content stays on the home. */
export interface CollaborationOrganizationShareEntry {
  scopeId: string;
  runtimeId: string;
  ownerId: string;
  kind: CollaborationDirectoryKind;
  authorityGeneration: number;
  organizationId: string;
  /** Standalone organization shares still require explicit activation; projects do not. */
  grantId?: string;
}

export interface CollaborationCurrentMembershipAppEntry {
  scopeId: string;
  runtimeId: string;
  ownerId: string;
  organizationId: string;
  authorityGeneration: number;
  appId: string;
  catalogId: string;
  readinessId: string;
  registrationIncarnation: string;
  buildId: string;
  shareRevision: number;
  name?: string;
  iconSha256?: string;
}

/**
 * A project Chat may only be routed beside its own shared project: the same home, owner and
 * organization. The parent row is locked so a concurrent project change cannot slip between the
 * check and the write.
 */
async function requireProjectChatParent(
  trx: Transaction<CollaborationPlatformDatabase>,
  input: DirectoryEventInput,
): Promise<void> {
  const parent = await trx.selectFrom("collaboration_directory")
    .select(["kind", "runtime_id", "owner_id", "organization_id", "parent_scope_id"])
    .where("scope_id", "=", input.parentScopeId!)
    .forUpdate()
    .executeTakeFirst();
  if (!parent || parent.kind !== "project" || parent.parent_scope_id !== null
    || parent.runtime_id !== input.runtimeId || parent.owner_id !== input.ownerId
    || !input.organizationId || parent.organization_id !== input.organizationId) {
    throw new PlatformCollaborationRepositoryError("conflict", "Project Chat parent is unavailable");
  }
}

export class PlatformCollaborationRepository {
  private readonly now: () => Date;
  private readonly admitRuntimeWrite?: CollaborationRuntimeWriteAdmission;

  constructor(
    public readonly db: Kysely<CollaborationPlatformDatabase>,
    options: { now?: () => Date; admitRuntimeWrite?: CollaborationRuntimeWriteAdmission } = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.admitRuntimeWrite = options.admitRuntimeWrite;
  }

  async applyDirectoryEvent(input: DirectoryEventInput): Promise<boolean> {
    const now = this.now().toISOString();
    const thumbnail = input.app && input.app.state !== "stopped" ? await readDirectoryThumbnail(input.app.thumbnail) : null;
    return this.db.transaction().execute(async (trx) => {
      await this.admitRuntimeWrite?.(trx, input);
      // A person-to-person event is legacy ingestion: it must not commit inside
      // the cutover's final inventory-to-activation interval, so it takes the
      // shared ingestion lock after runtime admission but before directory
      // locks. Organization events skip it and stay parallel. Retirement uses
      // the same machine-before-directory lock order.
      if (!input.organizationId) await lockLegacyDirectoryIngestion(trx);
      const existing = await trx.selectFrom("collaboration_directory")
        .selectAll()
        .where("scope_id", "=", input.scopeId)
        .forUpdate()
        .executeTakeFirst();
      const cutover = await trx.selectFrom("collaboration_cutover_journal")
        .select(["phase", "target_generation"])
        .where("scope_id", "=", input.scopeId)
        .executeTakeFirst();
      // The cutover journal freezes directory writes under the same row lock
      // used by generation activation. A delayed pre-cutover event cannot
      // reopen an older authority generation after direct activation.
      if (cutover && (cutover.phase !== "active"
        || input.authorityGeneration < Number(cutover.target_generation))) {
        throw new PlatformCollaborationRepositoryError("conflict", "Directory is fenced for collaboration cutover");
      }
      if (existing && (existing.owner_id !== input.ownerId || existing.runtime_id !== input.runtimeId)) {
        throw new PlatformCollaborationRepositoryError("conflict", "Directory authority changed without transition");
      }
      if (existing && Number(existing.metadata_revision) >= input.metadataRevision) return false;
      // A project Chat stays under its project. A directly shared Chat may join a project once,
      // when the owner shares the project that contains it.
      if (existing?.parent_scope_id && existing.parent_scope_id !== input.parentScopeId) {
        throw new PlatformCollaborationRepositoryError("conflict", "Directory parent changed without transition");
      }
      if (input.parentScopeId) await requireProjectChatParent(trx, input);
      const appIconSha256 = thumbnail?.sha256 ?? null;
      const appName = input.app?.name ?? null;

      // The pre-read cannot fence a concurrent event: FOR UPDATE locks nothing while the row is
      // still absent, so two first-writers both pass the guard above and the loser's unconditional
      // DO UPDATE would replay its stale metadata over the winner's. The revision test belongs in
      // the write statement itself. Owner/runtime checks must fence that same first-writer race.
      const applied = await trx.insertInto("collaboration_directory").values({
        scope_id: input.scopeId,
        runtime_id: input.runtimeId,
        owner_id: input.ownerId,
        kind: input.kind,
        organization_id: input.organizationId ?? null,
        audience: input.audience ?? null,
        organization_grant_id: input.audience === "organization" ? input.organizationGrantId ?? null : null,
        app_id: input.app?.appId ?? null,
        app_catalog_id: input.app?.catalogId ?? null,
        app_readiness_id: input.app?.readinessId ?? null,
        app_registration_incarnation: input.app?.registrationIncarnation ?? null,
        app_build_id: input.app?.buildId ?? null,
        app_share_revision: input.app?.shareRevision ?? null,
        app_state: input.app?.state ?? null,
        app_name: appName,
        app_icon_sha256: appIconSha256,
        app_icon_bytes: thumbnail ? Buffer.from(thumbnail.bytes) : null,
        app_icon_content_type: thumbnail?.contentType ?? null,
        parent_scope_id: input.parentScopeId ?? null,
        authority_generation: input.authorityGeneration,
        metadata_revision: input.metadataRevision,
        last_event_id: input.eventId,
        updated_at: now,
      }).onConflict((conflict) => conflict.column("scope_id").doUpdateSet({
        kind: input.kind,
        ...(input.organizationId ? { organization_id: input.organizationId } : {}),
        audience: input.audience ?? null,
        organization_grant_id: input.audience === "organization" ? input.organizationGrantId ?? null : null,
        app_id: input.app?.appId ?? null,
        app_catalog_id: input.app?.catalogId ?? null,
        app_readiness_id: input.app?.readinessId ?? null,
        app_registration_incarnation: input.app?.registrationIncarnation ?? null,
        app_build_id: input.app?.buildId ?? null,
        app_share_revision: input.app?.shareRevision ?? null,
        app_state: input.app?.state ?? null,
        app_name: appName,
        app_icon_sha256: appIconSha256,
        app_icon_bytes: thumbnail ? Buffer.from(thumbnail.bytes) : null,
        app_icon_content_type: thumbnail?.contentType ?? null,
        parent_scope_id: input.parentScopeId ?? null,
        authority_generation: input.authorityGeneration,
        metadata_revision: input.metadataRevision,
        last_event_id: input.eventId,
        updated_at: now,
      }).where("collaboration_directory.metadata_revision", "<", input.metadataRevision)
        .where("collaboration_directory.runtime_id", "=", input.runtimeId)
        .where("collaboration_directory.owner_id", "=", input.ownerId))
        .returning("collaboration_directory.scope_id")
        .executeTakeFirst();
      // A newer revision or different winning authority fences the whole event in the write itself.
      if (!applied) return false;
      // A project Chat has no recipients of its own; any left from a direct share no longer apply.
      if (input.parentScopeId) {
        await trx.deleteFrom("collaboration_user_index").where("scope_id", "=", input.scopeId).execute();
      }

      for (const recipient of input.recipients) {
        // The grant pointer only means something while the grant is pending for this actor.
        const grantId = recipient.status === "invited" ? recipient.grantId ?? null : null;
        await trx.insertInto("collaboration_user_index").values({
          actor_id: recipient.actorId,
          scope_id: input.scopeId,
          status: recipient.status,
          invitation_id: recipient.invitationId ?? null,
          grant_id: grantId,
          locator_generation: input.authorityGeneration,
          last_event_id: input.eventId,
          updated_at: now,
        }).onConflict((conflict) => conflict.columns(["actor_id", "scope_id"]).doUpdateSet({
          status: recipient.status,
          invitation_id: recipient.invitationId ?? null,
          grant_id: grantId,
          locator_generation: input.authorityGeneration,
          last_event_id: input.eventId,
          updated_at: now,
        })).execute();
      }
      // Stop sharing withdraws every entry of the scope in one set-based write under the directory row lock,
      // including organization-grant members and audiences no event listed. The audience and grant pointer
      // were already cleared above because a scope-wide revocation carries neither.
      if (input.scopeRevoked) {
        await trx.updateTable("collaboration_user_index").set({
          status: "revoked",
          invitation_id: null,
          grant_id: null,
          locator_generation: input.authorityGeneration,
          last_event_id: input.eventId,
          updated_at: now,
        }).where("scope_id", "=", input.scopeId).execute();
      }
      return true;
    });
  }

  async getDirectoryRoute(scopeId: string): Promise<{
    scopeId: string;
    runtimeId: string;
    ownerId: string;
    kind: CollaborationDirectoryKind;
    /** S05: owning organization, null only for pre-organization rows (tickets fail closed). */
    organizationId: string | null;
    audience: "members" | "organization" | "current_membership" | null;
    organizationGrantId: string | null;
    app: {
      appId: string;
      catalogId: string;
      readinessId: string;
      registrationIncarnation: string;
      buildId: string;
      shareRevision: number;
      state: "active" | "needs_recheck" | "stopped";
      name?: string;
      iconSha256?: string;
    } | null;
    /** Set for a shared project's Chat; its tickets follow the parent project's membership. */
    parentScopeId: string | null;
    authorityGeneration: number;
  } | null> {
    const row = await this.db.selectFrom("collaboration_directory")
      .select(["scope_id", "runtime_id", "owner_id", "kind", "organization_id", "audience", "organization_grant_id",
        "app_id", "app_catalog_id", "app_readiness_id", "app_registration_incarnation", "app_build_id",
        "app_share_revision", "app_state", "app_name", "app_icon_sha256", "parent_scope_id", "authority_generation"])
      .where("scope_id", "=", scopeId)
      .executeTakeFirst();
    return row ? {
      scopeId: row.scope_id,
      runtimeId: row.runtime_id,
      ownerId: row.owner_id,
      kind: row.kind,
      organizationId: row.organization_id ?? null,
      audience: row.audience,
      organizationGrantId: row.organization_grant_id,
      app: row.app_id && row.app_catalog_id && row.app_readiness_id && row.app_registration_incarnation
        && row.app_build_id && row.app_share_revision !== null && row.app_state ? {
          appId: row.app_id,
          catalogId: row.app_catalog_id,
          readinessId: row.app_readiness_id,
          registrationIncarnation: row.app_registration_incarnation,
          buildId: row.app_build_id,
          shareRevision: Number(row.app_share_revision),
          state: row.app_state,
          ...(row.app_name ? { name: row.app_name } : {}),
          ...(row.app_icon_sha256 ? { iconSha256: row.app_icon_sha256 } : {}),
        } : null,
      parentScopeId: row.parent_scope_id ?? null,
      authorityGeneration: Number(row.authority_generation),
    } : null;
  }

  /** Scope + runtime + version confinement, with no thumbnail bytes in directory listings. */
  async getAppThumbnail(scopeId: string, runtimeId: string, sha256: string) {
    const row = await this.db.selectFrom("collaboration_directory")
      .select(["app_icon_bytes", "app_icon_content_type", "app_icon_sha256"])
      .where("scope_id", "=", scopeId).where("runtime_id", "=", runtimeId)
      .where("app_icon_sha256", "=", sha256).where("app_state", "=", "active")
      .where("audience", "=", "current_membership").executeTakeFirst();
    if (!row?.app_icon_bytes) return null;
    return readDirectoryThumbnail({ base64: Buffer.from(row.app_icon_bytes).toString("base64"),
      contentType: row.app_icon_content_type, sha256: row.app_icon_sha256 });
  }

  async getInvitationRoute(actorId: string, invitationId: string): Promise<{
    scopeId: string;
    runtimeId: string;
    ownerId: string;
    kind: CollaborationDirectoryKind;
    authorityGeneration: number;
  } | null> {
    const row = await this.db.selectFrom("collaboration_user_index as user_index")
      .innerJoin("collaboration_directory as directory", "directory.scope_id", "user_index.scope_id")
      .select([
        "directory.scope_id",
        "directory.runtime_id",
        "directory.owner_id",
        "directory.kind",
        "directory.authority_generation",
      ])
      .where("user_index.actor_id", "=", actorId)
      .where("user_index.invitation_id", "=", invitationId)
      .where("user_index.status", "=", "invited")
      .executeTakeFirst();
    return row ? {
      scopeId: row.scope_id,
      runtimeId: row.runtime_id,
      ownerId: row.owner_id,
      kind: row.kind,
      authorityGeneration: Number(row.authority_generation),
    } : null;
  }

  async listScopeActors(scopeId: string): Promise<string[]> {
    const rows = await this.db.selectFrom("collaboration_user_index")
      .select("actor_id")
      .where("scope_id", "=", scopeId)
      .where("status", "!=", "revoked")
      .orderBy("actor_id", "asc")
      .limit(100)
      .execute();
    return rows.map((row) => row.actor_id);
  }

  async getScopeActorStatus(scopeId: string, actorId: string): Promise<"invited" | "accepted" | "revoked" | null> {
    return (await this.getScopeActorEntry(scopeId, actorId))?.status ?? null;
  }

  /** The actor's index row for one scope, with the pending member-grant pointer when there is one. */
  async getScopeActorEntry(scopeId: string, actorId: string): Promise<{
    status: "invited" | "accepted" | "revoked";
    invitationId: string | null;
    grantId: string | null;
  } | null> {
    const row = await this.db.selectFrom("collaboration_user_index")
      .select(["status", "invitation_id", "grant_id"])
      .where("scope_id", "=", scopeId)
      .where("actor_id", "=", actorId)
      .executeTakeFirst();
    return row ? { status: row.status, invitationId: row.invitation_id, grantId: row.grant_id } : null;
  }

  async listForActor(actorId: string): Promise<CollaborationDirectoryEntry[]> {
    const rows = await this.db.selectFrom("collaboration_user_index as user_index")
      .innerJoin("collaboration_directory as directory", "directory.scope_id", "user_index.scope_id")
      .select([
        "directory.scope_id",
        "directory.runtime_id",
        "directory.owner_id",
        "directory.kind",
        "directory.authority_generation",
        "user_index.status",
        "user_index.invitation_id",
      ])
      .where("user_index.actor_id", "=", actorId)
      .where("user_index.status", "!=", "revoked")
      .orderBy("user_index.updated_at", "desc")
      .limit(100)
      .execute();
    return rows.map((row) => ({
      scopeId: row.scope_id,
      runtimeId: row.runtime_id,
      ownerId: row.owner_id,
      kind: row.kind,
      authorityGeneration: Number(row.authority_generation),
      status: row.status,
      ...(row.invitation_id === null ? {} : { invitationId: row.invitation_id }),
    }));
  }

  async cleanupRevokedDirectoryEntries(input: { olderThan: string; limit: number }): Promise<number> {
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100
      || !Number.isFinite(Date.parse(input.olderThan))) {
      throw new PlatformCollaborationRepositoryError("invalid_expiry", "Cleanup boundary is invalid");
    }
    return this.db.transaction().execute(async (trx) => {
      const candidates = await trx.selectFrom("collaboration_user_index")
        .select(["actor_id", "scope_id", "updated_at"])
        .where("status", "=", "revoked")
        .where("updated_at", "<", input.olderThan)
        .orderBy("updated_at", "asc")
        .orderBy("actor_id", "asc")
        .limit(input.limit)
        .execute();
      const scopeIds = candidates.map((row) => row.scope_id).sort()
        .filter((scopeId, index, values) => index === 0 || values[index - 1] !== scopeId);
      if (scopeIds.length === 0) return 0;

      const lockedDirectories = await trx.selectFrom("collaboration_directory")
        .select("scope_id")
        .where("scope_id", "in", scopeIds)
        .orderBy("scope_id", "asc")
        .forUpdate()
        .execute();
      let deletedCount = 0;
      for (const candidate of candidates) {
        if (!lockedDirectories.some((directory) => directory.scope_id === candidate.scope_id)) continue;
        const deleted = await trx.deleteFrom("collaboration_user_index")
          .where("actor_id", "=", candidate.actor_id)
          .where("scope_id", "=", candidate.scope_id)
          .where("status", "=", "revoked")
          .where("updated_at", "=", candidate.updated_at)
          .where("updated_at", "<", input.olderThan)
          .returning("actor_id")
          .executeTakeFirst();
        if (deleted) deletedCount += 1;
      }
      for (const directory of lockedDirectories) {
        const remaining = await trx.selectFrom("collaboration_user_index")
          .select("actor_id")
          .where("scope_id", "=", directory.scope_id)
          .limit(1)
          .executeTakeFirst();
        if (!remaining) {
          await trx.deleteFrom("collaboration_directory")
            .where("scope_id", "=", directory.scope_id)
            .execute();
        }
      }
      return deletedCount;
    });
  }

  async listForActorPage(
    actorId: string,
    status: "invited" | "accepted",
    options: { limit: number; after?: { updatedAt: string; scopeId: string } },
  ): Promise<{
    items: CollaborationDirectoryEntry[];
    nextCursor?: { updatedAt: string; scopeId: string };
  }> {
    const limit = Math.max(1, Math.min(100, Math.trunc(options.limit)));
    let query = this.db.selectFrom("collaboration_user_index as user_index")
      .innerJoin("collaboration_directory as directory", "directory.scope_id", "user_index.scope_id")
      .select([
        "directory.scope_id",
        "directory.runtime_id",
        "directory.owner_id",
        "directory.kind",
        "directory.organization_id",
        "directory.authority_generation",
        "user_index.status",
        "user_index.invitation_id",
        "user_index.grant_id",
        "user_index.updated_at",
      ])
      .where("user_index.actor_id", "=", actorId)
      .where("user_index.status", "=", status);
    if (options.after) {
      query = query.where(({ and, eb, or }) => or([
        eb("user_index.updated_at", "<", options.after!.updatedAt),
        and([
          eb("user_index.updated_at", "=", options.after!.updatedAt),
          eb("directory.scope_id", ">", options.after!.scopeId),
        ]),
      ]));
    }
    const rows = await query.orderBy("user_index.updated_at", "desc")
      .orderBy("directory.scope_id", "asc").limit(limit + 1).execute();
    const page = rows.slice(0, limit);
    const last = rows.length > limit ? page.at(-1) : undefined;
    return {
      items: page.map((row) => ({
        scopeId: row.scope_id,
        runtimeId: row.runtime_id,
        ownerId: row.owner_id,
        kind: row.kind,
        authorityGeneration: Number(row.authority_generation),
        status: row.status,
        ...(row.invitation_id === null ? {} : { invitationId: row.invitation_id }),
        ...(row.grant_id === null ? {} : { grantId: row.grant_id }),
        ...(row.organization_id === null ? {} : { organizationId: row.organization_id }),
      })),
      ...(last ? { nextCursor: { updatedAt: toIso(last.updated_at), scopeId: last.scope_id } } : {}),
    };
  }

  /**
   * Organization-wide shares in the actor's current organizations that the actor has no index row
   * for (never opened, accepted or declined) and does not own. Metadata only; bounded.
   */
  async listOrganizationSharesForActorPage(
    actorId: string,
    organizationIds: readonly string[],
    options: {
      limit: number;
      after?: { updatedAt: string; scopeId: string };
      projectsOnly?: boolean;
      excludeProjectIndexStatus?: "invited" | "accepted";
    },
  ): Promise<{ items: CollaborationOrganizationShareEntry[]; nextCursor?: { updatedAt: string; scopeId: string } }> {
    const organizations = [...new Set(organizationIds)].filter((id) => id.length > 0 && id.length <= 128).slice(0, 100);
    if (organizations.length === 0) return { items: [] };
    const limit = Math.max(1, Math.min(100, Math.trunc(options.limit)));
    let query = this.db.selectFrom("collaboration_directory as directory")
      .select(["directory.scope_id", "directory.runtime_id", "directory.owner_id", "directory.kind", "directory.organization_id", "directory.organization_grant_id", "directory.authority_generation", "directory.updated_at"])
      .where("directory.audience", "=", "organization")
      .where((eb) => options.projectsOnly
        ? eb("directory.kind", "=", "project")
        : eb.or([
          eb("directory.kind", "=", "project"),
          eb("directory.organization_grant_id", "is not", null),
        ]))
      .where("directory.organization_id", "in", organizations)
      .where("directory.owner_id", "!=", actorId)
      .where(({ and, eb, exists, not, or, selectFrom }) => or([
        and([
          eb("directory.kind", "=", "project"),
          ...(options.excludeProjectIndexStatus ? [not(exists(
            selectFrom("collaboration_user_index as project_index").select("project_index.scope_id")
              .whereRef("project_index.scope_id", "=", "directory.scope_id")
              .where("project_index.actor_id", "=", actorId)
              .where("project_index.status", "=", options.excludeProjectIndexStatus),
          ))] : []),
        ]),
        and([
          eb("directory.kind", "!=", "project"),
          not(exists(
            selectFrom("collaboration_user_index as user_index").select("user_index.scope_id")
              .whereRef("user_index.scope_id", "=", "directory.scope_id")
              .where("user_index.actor_id", "=", actorId)
              .where(({ eb, or }) => or([
                eb("directory.kind", "!=", "chat"),
                eb("user_index.locator_generation", "=", eb.ref("directory.authority_generation")),
              ])),
          )),
        ]),
      ]));
    if (options.after) {
      query = query.where(({ and, eb, or }) => or([
        eb("directory.updated_at", "<", options.after!.updatedAt),
        and([
          eb("directory.updated_at", "=", options.after!.updatedAt),
          eb("directory.scope_id", ">", options.after!.scopeId),
        ]),
      ]));
    }
    const rows = await query.orderBy("directory.updated_at", "desc").orderBy("directory.scope_id", "asc")
      .limit(limit + 1).execute();
    const page = rows.slice(0, limit);
    const last = rows.length > limit ? page.at(-1) : undefined;
    return {
      items: page.map((row) => ({
        scopeId: row.scope_id, runtimeId: row.runtime_id, ownerId: row.owner_id, kind: row.kind,
        authorityGeneration: Number(row.authority_generation), organizationId: row.organization_id!,
        ...(row.organization_grant_id ? { grantId: row.organization_grant_id } : {}),
      })),
      ...(last ? { nextCursor: { updatedAt: toIso(last.updated_at), scopeId: last.scope_id } } : {}),
    };
  }

  async listCurrentMembershipAppsForActorPage(
    actorId: string,
    organizationIds: readonly string[],
    options: { limit: number; after?: { updatedAt: string; scopeId: string } },
  ): Promise<{ items: CollaborationCurrentMembershipAppEntry[]; nextCursor?: { updatedAt: string; scopeId: string } }> {
    const organizations = [...new Set(organizationIds)].filter((id) => id.length > 0 && id.length <= 128).slice(0, 100);
    if (organizations.length === 0) return { items: [] };
    const limit = Math.max(1, Math.min(100, Math.trunc(options.limit)));
    let query = this.db.selectFrom("collaboration_directory as directory")
      .select([
        "directory.scope_id", "directory.runtime_id", "directory.owner_id", "directory.organization_id",
        "directory.authority_generation", "directory.app_id", "directory.app_catalog_id",
        "directory.app_readiness_id", "directory.app_registration_incarnation", "directory.app_build_id",
        "directory.app_share_revision", "directory.app_name", "directory.app_icon_sha256", "directory.updated_at",
      ])
      .where("directory.kind", "=", "app")
      .where("directory.audience", "=", "current_membership")
      .where("directory.app_state", "=", "active")
      .where("directory.organization_id", "in", organizations)
      .where("directory.owner_id", "!=", actorId)
      .where("directory.app_id", "is not", null)
      .where("directory.app_catalog_id", "is not", null)
      .where("directory.app_readiness_id", "is not", null)
      .where("directory.app_registration_incarnation", "is not", null)
      .where("directory.app_build_id", "is not", null)
      .where("directory.app_share_revision", "is not", null);
    if (options.after) {
      query = query.where(({ and, eb, or }) => or([
        eb("directory.updated_at", "<", options.after!.updatedAt),
        and([
          eb("directory.updated_at", "=", options.after!.updatedAt),
          eb("directory.scope_id", ">", options.after!.scopeId),
        ]),
      ]));
    }
    const rows = await query.orderBy("directory.updated_at", "desc")
      .orderBy("directory.scope_id", "asc").limit(limit + 1).execute();
    const page = rows.slice(0, limit);
    const last = rows.length > limit ? page.at(-1) : undefined;
    return {
      items: page.map((row) => ({
        scopeId: row.scope_id,
        runtimeId: row.runtime_id,
        ownerId: row.owner_id,
        organizationId: row.organization_id!,
        authorityGeneration: Number(row.authority_generation),
        appId: row.app_id!,
        catalogId: row.app_catalog_id!,
        readinessId: row.app_readiness_id!,
        registrationIncarnation: row.app_registration_incarnation!,
        buildId: row.app_build_id!,
        shareRevision: Number(row.app_share_revision),
        ...(row.app_name ? { name: row.app_name } : {}),
        ...(row.app_icon_sha256 ? { iconSha256: row.app_icon_sha256 } : {}),
      })),
      ...(last ? { nextCursor: { updatedAt: toIso(last.updated_at), scopeId: last.scope_id } } : {}),
    };
  }

  async createConnectionTicket(input: {
    token: string;
    actorId: string;
    scopeId: string;
    purpose: "events" | "terminal";
    expiresAt: string;
  }): Promise<{ ticketId: string; expiresAt: string }> {
    const nowDate = this.now();
    const expiresAt = new Date(input.expiresAt);
    const lifetime = expiresAt.getTime() - nowDate.getTime();
    if (!Number.isFinite(lifetime) || lifetime <= 0 || lifetime > MAX_TICKET_LIFETIME_MS) {
      throw new PlatformCollaborationRepositoryError("invalid_expiry", "Ticket expiry is invalid");
    }
    const now = nowDate.toISOString();
    return this.db.transaction().execute(async (trx) => {
      if (this.admitRuntimeWrite) {
        const route = await trx.selectFrom("collaboration_directory").select(["runtime_id", "owner_id"])
          .where("scope_id", "=", input.scopeId).executeTakeFirst();
        if (!route) throw new PlatformCollaborationRepositoryError("invalid_ticket", "Ticket scope is unavailable");
        await this.admitRuntimeWrite(trx, { runtimeId: route.runtime_id, ownerId: route.owner_id });
        // Retirement may have committed between the unlocked route read and machine lock.
        const current = await trx.selectFrom("collaboration_directory").select(["runtime_id", "owner_id"])
          .where("scope_id", "=", input.scopeId).forShare().executeTakeFirst();
        if (!current || current.runtime_id !== route.runtime_id || current.owner_id !== route.owner_id) {
          throw new PlatformCollaborationRepositoryError("invalid_ticket", "Ticket scope is unavailable");
        }
      }
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${input.actorId}, 0))`.execute(trx);
      await trx.deleteFrom("collaboration_connection_tickets")
        .where("expires_at", "<=", now)
        .execute();
      const outstanding = await trx.selectFrom("collaboration_connection_tickets")
        .select(({ fn }) => fn.countAll<number>().as("count"))
        .where("actor_id", "=", input.actorId)
        .where("consumed_at", "is", null)
        .where("expires_at", ">", now)
        .executeTakeFirstOrThrow();
      if (Number(outstanding.count) >= MAX_OUTSTANDING_TICKETS) {
        throw new PlatformCollaborationRepositoryError("capacity", "Outstanding ticket limit reached");
      }
      const ticketId = randomUUID();
      await trx.insertInto("collaboration_connection_tickets").values({
        token_hash: hashToken(input.token),
        ticket_id: ticketId,
        actor_id: input.actorId,
        scope_id: input.scopeId,
        purpose: input.purpose,
        expires_at: input.expiresAt,
        consumed_at: null,
        created_at: now,
      }).execute();
      return { ticketId, expiresAt: expiresAt.toISOString() };
    });
  }

  async consumeConnectionTicket(input: {
    token: string;
    actorId: string;
    scopeId: string;
    purpose: "events" | "terminal";
  }): Promise<{ ticketId: string }> {
    const consumed = await this.db.updateTable("collaboration_connection_tickets").set({
      consumed_at: this.now().toISOString(),
    }).where("token_hash", "=", hashToken(input.token))
      .where("actor_id", "=", input.actorId)
      .where("scope_id", "=", input.scopeId)
      .where("purpose", "=", input.purpose)
      .where("consumed_at", "is", null)
      .where("expires_at", ">", this.now().toISOString())
      .returning(["ticket_id"])
      .executeTakeFirst();
    if (!consumed) {
      throw new PlatformCollaborationRepositoryError("invalid_ticket", "Ticket is invalid");
    }
    return { ticketId: consumed.ticket_id };
  }
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function jsonb(value: unknown) {
  return sql`${JSON.stringify(value)}::jsonb`;
}

function parseStringArray(value: unknown): string[] {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (!Array.isArray(parsed) || !parsed.every((entry) => typeof entry === "string")) return [];
  return parsed;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
