/**
 * Viewer card and access requests for creator-hosted apps (spec 2789
 * R-22..R-25, layer B2; frames L9.2–L9.4, A.2).
 *
 * Principle VII: a creator-hosted share is org-wide or off, never per person.
 * A member without access (the owner stopped sharing) can ask; the owner (or
 * an org admin) approves by turning the org audience back on in the share
 * dialog, and the decision is recorded here with a revision-checked UPDATE.
 * No grant rows exist for these apps. A viewer who is not a current member of
 * the owning org, and an unknown app, get the same generic `no_access`.
 */
import { randomUUID } from "node:crypto";
import {
  ACCESS_REQUEST_TTL_MS,
  ACCESS_REQUESTS_PER_APP,
  type AccessRequest,
  type AppViewer,
} from "@matrix-os/contracts";
import { sql, type ColumnType, type Kysely, type Selectable } from "kysely";
import type { OrganizationAccessRequestsTable, TeamOrgDatabase } from "./database.js";
import { TeamOrgError } from "./http.js";

/** The read-only slice of the collaboration directory this service needs. */
interface CollaborationDirectoryReadTable {
  scope_id: string;
  owner_id: string;
  kind: string;
  organization_id: string | null;
  audience: string | null;
  app_id: string | null;
  app_name: string | null;
  app_state: string | null;
  app_readiness_id: string | null;
  updated_at: ColumnType<Date, never, never>;
}

type AppAccessDatabase = TeamOrgDatabase & { collaboration_directory: CollaborationDirectoryReadTable };
type RequestRow = Selectable<OrganizationAccessRequestsTable>;

export interface TeamAppAccessDeps {
  db: Kysely<TeamOrgDatabase>;
  /** Projection check with stale-evidence refresh (`OrganizationMembershipProjection.isCurrentMember`). */
  isCurrentMember(input: { organizationId: string; actorId: string }): Promise<boolean>;
  /** Refreshes the org's roles from Clerk; an admin decision must not trust a role up to 60 s old. */
  reconcileOrganization(organizationId: string): Promise<void>;
  resolveNames?(actorIds: readonly string[]): Promise<Map<string, string>>;
  /** swarm-stub: WS-4 InboxSource `access_requests`; called after a new request is stored. */
  notifyAccessRequest?(input: { organizationId: string; requestId: string; ownerId: string }): Promise<void>;
  now?: () => Date;
}

export class TeamAppAccess {
  private readonly db: Kysely<AppAccessDatabase>;
  private readonly now: () => Date;

  constructor(private readonly deps: TeamAppAccessDeps) {
    this.db = deps.db as unknown as Kysely<AppAccessDatabase>;
    this.now = deps.now ?? (() => new Date());
  }

  private async app(scopeId: string) {
    return this.db.selectFrom("collaboration_directory as d")
      .leftJoin("organizations as o", "o.organization_id", "d.organization_id")
      .select(["d.scope_id", "d.owner_id", "d.organization_id", "d.app_id", "d.app_name", "d.app_state", "d.updated_at", "o.name as organization_name"])
      .where("d.scope_id", "=", scopeId).where("d.kind", "=", "app")
      // A stopped share publishes `audience: null` but keeps its organization; it still gets the
      // removal card and requests. Membership of that organization is checked by the caller.
      .where((eb) => eb.or([eb("d.audience", "=", "current_membership"), eb("d.app_state", "=", "stopped")]))
      .executeTakeFirst();
  }

  private async names(actorIds: readonly string[]): Promise<Map<string, string>> {
    if (!this.deps.resolveNames || actorIds.length === 0) return new Map();
    try {
      return await this.deps.resolveNames(actorIds);
    } catch (error: unknown) {
      console.warn("[team] name lookup failed", error instanceof Error ? error.name : "UnknownError");
      return new Map();
    }
  }

  /** The app plus proof the actor may see it at all; anything else is the generic no-access answer. */
  private async visibleApp(actorId: string, scopeId: string) {
    const app = await this.app(scopeId);
    if (!app || !app.organization_id || !app.organization_name) return null;
    if (app.owner_id !== actorId && !(await this.deps.isCurrentMember({ organizationId: app.organization_id, actorId }))) return null;
    return { ...app, organization_id: app.organization_id, organization_name: app.organization_name };
  }

  async viewer(actorId: string, scopeId: string): Promise<AppViewer> {
    const app = await this.visibleApp(actorId, scopeId);
    if (!app) return { state: "no_access" };
    const names = await this.names([app.owner_id]);
    const base = {
      scopeId,
      appName: app.app_name ?? app.app_id ?? "App",
      sharedBy: names.get(app.owner_id) ?? "The owner",
      organizationName: app.organization_name,
    };
    // The shared launch route only serves an active share; otherwise the owner opens it from their Desktop.
    if (app.owner_id === actorId) {
      return app.app_state === "active"
        ? { state: "open", ...base, level: "Owner", openPath: `/shared/app/${scopeId}` }
        : { state: "owner", scopeId, appName: base.appName, organizationName: base.organizationName };
    }
    if (app.app_state === "active") return { state: "open", ...base, level: "Can use", openPath: `/shared/app/${scopeId}` };
    const pending = await this.db.selectFrom("organization_access_requests").select(["request_id", "created_at"])
      .where("kind", "=", "app_access").where("subject_ref", "=", scopeId).where("requester_actor_id", "=", actorId)
      .where("state", "=", "pending").where("expires_at", ">", this.now())
      .executeTakeFirst();
    return {
      state: "request",
      ...base,
      ...(app.app_state === "stopped" ? { removed: { by: base.sharedBy, at: app.updated_at.toISOString() } } : {}),
      ...(pending ? { pendingRequest: { requestId: pending.request_id, createdAt: pending.created_at.toISOString() } } : {}),
    };
  }

  async createRequest(input: { actorId: string; scopeId: string; level: AccessRequest["requestedLevel"]; message?: string }): Promise<AccessRequest> {
    const app = await this.visibleApp(input.actorId, input.scopeId);
    if (!app) throw new TeamOrgError("not_found", "App not found");
    if (app.owner_id === input.actorId) throw new TeamOrgError("invalid", "Invalid request");
    const now = this.now();
    const row = await this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`team-app-requests:${input.scopeId}`}))`.execute(trx);
      // Overdue requests expire here, not only in the sweeper, so they never block a fresh request.
      await trx.updateTable("organization_access_requests").set({ state: "expired", revision: sql`revision + 1` })
        .where("kind", "=", "app_access").where("subject_ref", "=", input.scopeId)
        .where("state", "=", "pending").where("expires_at", "<=", now).execute();
      const existing = await trx.selectFrom("organization_access_requests").selectAll()
        .where("kind", "=", "app_access").where("subject_ref", "=", input.scopeId)
        .where("requester_actor_id", "=", input.actorId).where("state", "=", "pending")
        .executeTakeFirst();
      if (existing) return { row: existing, created: false };
      const count = await trx.selectFrom("organization_access_requests").select((eb) => eb.fn.countAll<string>().as("count"))
        .where("kind", "=", "app_access").where("subject_ref", "=", input.scopeId).where("state", "=", "pending")
        .executeTakeFirstOrThrow();
      if (Number(count.count) >= ACCESS_REQUESTS_PER_APP) throw new TeamOrgError("limit", "Too many pending requests");
      const inserted = await trx.insertInto("organization_access_requests").values({
        request_id: randomUUID(),
        organization_id: app.organization_id,
        kind: "app_access",
        subject_ref: input.scopeId,
        requester_actor_id: input.actorId,
        requester_email: null,
        requested_level: input.level,
        message: input.message?.trim() || null,
        state: "pending",
        expires_at: new Date(now.getTime() + ACCESS_REQUEST_TTL_MS),
        decided_by: null,
        created_at: now,
      }).onConflict((conflict) => conflict.doNothing()).returningAll().executeTakeFirst();
      if (inserted) return { row: inserted, created: true };
      // The pending-request unique index already holds this requester's request: return it.
      const winner = await trx.selectFrom("organization_access_requests").selectAll()
        .where("kind", "=", "app_access").where("subject_ref", "=", input.scopeId)
        .where("requester_actor_id", "=", input.actorId).where("state", "=", "pending")
        .executeTakeFirstOrThrow();
      return { row: winner, created: false };
    });
    if (row.created) {
      await this.deps.notifyAccessRequest?.({ organizationId: app.organization_id, requestId: row.row.request_id, ownerId: app.owner_id }).catch((error: unknown) => {
        console.warn("[team] access request notification failed", error instanceof Error ? error.name : "UnknownError");
      });
    }
    return (await this.toRequests([row.row]))[0]!;
  }

  /** Who may decide: the app owner, or an org admin of the owning org (spec 2789 §9). */
  private async requireDecider(actorId: string, app: { owner_id: string; organization_id: string }) {
    if (app.owner_id === actorId) return;
    // Same as requireOrgAdmin: reconcile first, so a just-demoted admin is refused at once. A failed
    // refresh throws (503); it never falls back to the stored role.
    await this.deps.reconcileOrganization(app.organization_id);
    const admin = await this.db.selectFrom("organization_memberships").select("actor_id")
      .where("organization_id", "=", app.organization_id).where("actor_id", "=", actorId)
      .where("state", "=", "active").where("role", "=", "org:admin")
      .executeTakeFirst();
    if (!admin || !(await this.deps.isCurrentMember({ organizationId: app.organization_id, actorId }))) {
      throw new TeamOrgError("forbidden", "Forbidden");
    }
  }

  async listRequests(actorId: string, scopeId: string): Promise<AccessRequest[]> {
    const app = await this.visibleApp(actorId, scopeId);
    if (!app) throw new TeamOrgError("not_found", "App not found");
    await this.requireDecider(actorId, app);
    const rows = await this.db.selectFrom("organization_access_requests").selectAll()
      .where("kind", "=", "app_access").where("subject_ref", "=", scopeId)
      .where("state", "=", "pending").where("expires_at", ">", this.now())
      .orderBy("created_at", "desc").limit(ACCESS_REQUESTS_PER_APP)
      .execute();
    return this.toRequests(rows);
  }

  /** Pending requests on apps the actor owns, optionally for one app id (the share dialog banner, L9.3). */
  async listForOwner(actorId: string, appId?: string): Promise<AccessRequest[]> {
    let query = this.db.selectFrom("organization_access_requests as r")
      .innerJoin("collaboration_directory as d", (join) => join.onRef(sql`d.scope_id::text`, "=", "r.subject_ref"))
      .selectAll("r")
      .where("r.kind", "=", "app_access").where("r.state", "=", "pending").where("r.expires_at", ">", this.now())
      .where("d.owner_id", "=", actorId).where("d.kind", "=", "app");
    if (appId) query = query.where("d.app_id", "=", appId);
    const rows = await query.orderBy("r.created_at", "desc").limit(ACCESS_REQUESTS_PER_APP).execute();
    return this.toRequests(rows as RequestRow[]);
  }

  /** Applies once: the UPDATE carries the pending state, the base revision and the expiry. */
  async decide(input: { actorId: string; requestId: string; decision: "approve" | "deny"; revision: number }): Promise<AccessRequest> {
    const request = await this.db.selectFrom("organization_access_requests").selectAll()
      .where("request_id", "=", input.requestId).where("kind", "=", "app_access").executeTakeFirst();
    if (!request) throw new TeamOrgError("not_found", "Request not found");
    const app = await this.visibleApp(input.actorId, request.subject_ref);
    if (!app) throw new TeamOrgError("not_found", "Request not found");
    await this.requireDecider(input.actorId, app);
    const updated = await this.db.updateTable("organization_access_requests")
      .set({ state: input.decision === "approve" ? "approved" : "denied", decided_by: input.actorId, revision: sql`revision + 1` })
      .where("request_id", "=", input.requestId).where("state", "=", "pending")
      .where("revision", "=", input.revision).where("expires_at", ">", this.now())
      .returningAll()
      .executeTakeFirst();
    if (!updated) throw new TeamOrgError("conflict", "Changed elsewhere");
    return (await this.toRequests([updated]))[0]!;
  }

  /** Sweeper: requests older than 14 days expire (and new-invite requests after 7). */
  async expireDue(): Promise<number> {
    const rows = await this.db.updateTable("organization_access_requests")
      .set({ state: "expired", revision: sql`revision + 1` })
      .where("state", "=", "pending").where("expires_at", "<=", this.now())
      .returning("request_id")
      .execute();
    return rows.length;
  }

  private async toRequests(rows: RequestRow[]): Promise<AccessRequest[]> {
    const names = await this.names([...new Set(rows.map((row) => row.requester_actor_id).filter((id): id is string => Boolean(id)))]);
    return rows.filter((row) => row.requester_actor_id).map((row) => ({
      requestId: row.request_id,
      scopeId: row.subject_ref,
      requester: { actorId: row.requester_actor_id!, displayName: names.get(row.requester_actor_id!) ?? "A member" },
      requestedLevel: (row.requested_level ?? "use") as AccessRequest["requestedLevel"],
      grantableLevel: "use",
      ...(row.message ? { message: row.message } : {}),
      state: row.state,
      createdAt: row.created_at.toISOString(),
      expiresAt: row.expires_at.toISOString(),
      revision: Number(row.revision),
    }));
  }
}
