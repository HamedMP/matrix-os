/**
 * Viewer card and access requests for creator-hosted apps (spec 2789
 * R-22..R-25, layer B2; frames L9.2–L9.4, A.2).
 *
 * Principle VII: a creator-hosted share is org-wide or off, never per person.
 * A member without access (the owner stopped sharing) can ask; only the owner
 * reads and decides the requests on their app. No grant rows exist for these
 * apps. A viewer who is not a current member of the owning org, and an unknown
 * app, get the same generic `no_access`.
 *
 * Approving means turning the org audience back on, and that state lives on
 * the owner's computer: `collaboration_directory` here is only what the
 * owner's gateway published. So an approval is recorded as an intent
 * (`approving`), the owner's computer turns the share on with its own
 * revision-checked operation, and the request becomes `approved`, with its
 * audit entry, only in a transaction that sees the directory showing the org
 * audience on. Until then nobody gained access and the owner still sees the
 * request. `approving` ends by settling, by a deny, or with the request's
 * 14-day expiry.
 */
import { randomUUID } from "node:crypto";
import {
  ACCESS_REQUEST_TTL_MS,
  ACCESS_REQUESTS_PER_APP,
  type AccessRequest,
  type AppViewer,
} from "@matrix-os/contracts";
import { sql, type ColumnType, type Kysely, type Selectable } from "kysely";
import { ACTIVE_MEMBERSHIP_STATE, ACTIVE_ORGANIZATION_LIFECYCLE } from "../organizations/database.js";
import { ORGANIZATION_POSITIVE_EVIDENCE_MAX_AGE_MS } from "../organizations/projection.js";
import { recordOrgAudit } from "./audit.js";
import type { OrganizationAccessRequestsTable, TeamOrgDatabase } from "./database.js";
import { TeamOrgError } from "./http.js";

/** The read-only slice of the collaboration directory this service needs. */
interface CollaborationDirectoryReadTable {
  scope_id: string;
  runtime_id: string;
  owner_id: string;
  kind: string;
  organization_id: string | null;
  audience: string | null;
  app_id: string | null;
  app_name: string | null;
  app_state: string | null;
  /** What members can do with the active share, as the owner's gateway published it from readiness. */
  app_access: string | null;
  app_share_revision: ColumnType<string | number | null, never, never>;
  updated_at: ColumnType<Date, never, never>;
}

type AppAccessDatabase = TeamOrgDatabase & { collaboration_directory: CollaborationDirectoryReadTable };
type RequestRow = Selectable<OrganizationAccessRequestsTable>;
/** The same transaction, typed for helpers that only know the team tables. */
const teamTables = (trx: Kysely<AppAccessDatabase>) => trx as unknown as Kysely<TeamOrgDatabase>;

/** Requests that still need the owner: undecided, or approved and waiting for the share to come on. */
const OPEN_STATES = ["pending", "approving"] as const;
/** Platform-initiated activation attempts per approval; approving again re-arms the budget. */
export const ACTIVATION_MAX_ATTEMPTS = 5;
const ACTIVATION_TIMEOUT_MS = 10_000;
const ACTIVATION_RETRY_BATCH = 25;
/** Shares one settle call locks and confirms; the sweeper takes the rest on its next runs. */
const SETTLE_SHARE_BATCH = 50;

/**
 * Locks an app's directory row and reads whether members can open it now. Every writer here takes
 * this lock before any request row (directory first), so a directory event from the owner's gateway
 * lands wholly before or wholly after the request change that depends on it: `FOR SHARE` waits for
 * an event that is committing, reads its result, and holds off the next one until this transaction ends.
 */
async function lockShare(trx: Kysely<AppAccessDatabase>, scopeId: string): Promise<{ open: boolean } | null> {
  const share = await trx.selectFrom("collaboration_directory").select(["app_state", "audience"])
    .where("scope_id", "=", scopeId).where("kind", "=", "app").forShare().executeTakeFirst();
  return share ? { open: share.app_state === "active" && share.audience === "current_membership" } : null;
}

function requesterIsMember(organizationId: ReturnType<typeof sql>, actorId: ReturnType<typeof sql>) {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM organization_memberships m JOIN organizations o ON o.organization_id = m.organization_id
    WHERE m.organization_id = ${organizationId} AND m.actor_id = ${actorId}
      AND m.state = ${ACTIVE_MEMBERSHIP_STATE} AND o.lifecycle = ${ACTIVE_ORGANIZATION_LIFECYCLE}
  )`;
}

function canSettleRequest(organizationId: ReturnType<typeof sql>, actorId: ReturnType<typeof sql>, verifiedSince: Date) {
  return sql<boolean>`(NOT ${requesterIsMember(organizationId, actorId)} OR EXISTS (
    SELECT 1 FROM organizations o WHERE o.organization_id = ${organizationId} AND o.verified_at >= ${verifiedSince}
  ))`;
}

/** What the platform asks the owner's computer to do for one approval. */
export interface OrgAudienceActivation {
  /** Idempotency key: the same approval is always the same request id. */
  requestId: string;
  scopeId: string;
  ownerId: string;
  runtimeId: string;
  organizationId: string;
  appId: string;
  /** The share revision the platform last saw; the owner's computer refuses a stale one. Null before any revision was published. */
  expectedShareRevision: number | null;
  /** Aborts after 10 s; an implementation must pass it to its network call. */
  signal: AbortSignal;
}

export interface TeamAppAccessDeps {
  db: Kysely<TeamOrgDatabase>;
  /** Projection check with stale-evidence refresh (`OrganizationMembershipProjection.isCurrentMember`). */
  isCurrentMember(input: { organizationId: string; actorId: string }): Promise<boolean>;
  resolveNames?(actorIds: readonly string[]): Promise<Map<string, string>>;
  /** swarm-stub: WS-4 InboxSource `access_requests`; called after a new request is stored. */
  notifyAccessRequest?(input: { organizationId: string; requestId: string; ownerId: string }): Promise<void>;
  /**
   * Asks the owner's computer to turn the org audience on at the share's current revision. Called
   * after the approval intent commits, never inside a transaction, and retried by the sweeper up to
   * ACTIVATION_MAX_ATTEMPTS. Success is not trusted: only the directory row confirms activation.
   * Unwired in production until the gateway has a platform-authenticated activation endpoint; the
   * owner's share dialog turns the share on meanwhile.
   */
  activateOrgAudience?(input: OrgAudienceActivation): Promise<void>;
  /** How long one activation call may take; defaults to 10 s. */
  activationTimeoutMs?: number;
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
      .select(["d.scope_id", "d.runtime_id", "d.owner_id", "d.organization_id", "d.app_id", "d.app_name", "d.app_state", "d.app_access", "d.app_share_revision", "d.updated_at", "o.name as organization_name"])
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

  /**
   * The app plus proof the actor may see it at all; anything else is the generic no-access answer.
   * A caller may send the same UUID in any case. Everything after this lookup (locks, caps, the
   * stored subject, request lookups, answers) uses the row's own `scope_id`, which is lower case.
   */
  private async visibleApp(actorId: string, scopeId: string) {
    const app = await this.app(scopeId);
    if (!app || !app.organization_id || !app.organization_name) return null;
    if (app.owner_id !== actorId && !(await this.deps.isCurrentMember({ organizationId: app.organization_id, actorId }))) return null;
    return { ...app, organization_id: app.organization_id, organization_name: app.organization_name };
  }

  async viewer(actorId: string, requestedScopeId: string): Promise<AppViewer> {
    const app = await this.visibleApp(actorId, requestedScopeId);
    if (!app) return { state: "no_access" };
    const scopeId = app.scope_id;
    const names = await this.names([app.owner_id]);
    const base = {
      scopeId,
      appName: app.app_name ?? app.app_id ?? "App",
      sharedBy: names.get(app.owner_id) ?? "The owner",
      organizationName: app.organization_name,
    };
    // The shared launch route serves an active share to current members of its organization only. An
    // owner outside that (the share is off, or they left the organization) opens it from their Desktop.
    if (app.owner_id === actorId) {
      const launchable = app.app_state === "active" && await this.deps.isCurrentMember({ organizationId: app.organization_id, actorId });
      return launchable
        ? { state: "open", ...base, level: "Owner", openPath: `/shared/app/${scopeId}` }
        : { state: "owner", scopeId, appName: base.appName, organizationName: base.organizationName };
    }
    if (app.app_state === "active") {
      // The level is what the owner's gateway enforces for members: readiness `ready` is full use,
      // `blocked` is read-only. A gateway that has not published it yet gets no level, never "Can use".
      const level = app.app_access === "full" ? "Can use" as const : app.app_access === "read_only" ? "View only" as const : undefined;
      return { state: "open", ...base, ...(level ? { level } : {}), openPath: `/shared/app/${scopeId}` };
    }
    const open = await this.db.selectFrom("organization_access_requests").select(["request_id", "created_at", "state"])
      .where("kind", "=", "app_access").where("subject_ref", "=", scopeId).where("requester_actor_id", "=", actorId)
      .where("state", "in", OPEN_STATES).where("expires_at", ">", this.now())
      .executeTakeFirst();
    return {
      state: "request",
      ...base,
      ...(app.app_state === "stopped" ? { removed: { by: base.sharedBy, at: app.updated_at.toISOString() } } : {}),
      ...(open ? { pendingRequest: { requestId: open.request_id, createdAt: open.created_at.toISOString(), state: open.state === "approving" ? "approving" as const : "pending" as const } } : {}),
    };
  }

  async createRequest(input: { actorId: string; scopeId: string; level: AccessRequest["requestedLevel"]; message?: string }): Promise<AccessRequest> {
    const app = await this.visibleApp(input.actorId, input.scopeId);
    if (!app) throw new TeamOrgError("not_found", "App not found");
    if (app.owner_id === input.actorId) throw new TeamOrgError("invalid", "Invalid request");
    const scopeId = app.scope_id;
    const now = this.now();
    const row = await this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`team-app-requests:${scopeId}`}))`.execute(trx);
      // The share may have come on since the read above. A member who can already open the app has
      // nothing to ask for, and such rows would use up the cap that real requests need later.
      const share = await lockShare(trx, scopeId);
      if (!share) throw new TeamOrgError("not_found", "App not found");
      if (share.open) throw new TeamOrgError("conflict", "You already have access");
      // Overdue requests expire here, not only in the sweeper, so they never block a fresh request.
      await trx.updateTable("organization_access_requests").set({ state: "expired", revision: sql`revision + 1` })
        .where("kind", "=", "app_access").where("subject_ref", "=", scopeId)
        .where("state", "in", OPEN_STATES).where("expires_at", "<=", now).execute();
      // An approval in flight is still this requester's one open request.
      const existing = await trx.selectFrom("organization_access_requests").selectAll()
        .where("kind", "=", "app_access").where("subject_ref", "=", scopeId)
        .where("requester_actor_id", "=", input.actorId).where("state", "in", OPEN_STATES)
        .executeTakeFirst();
      if (existing) return { row: existing, created: false };
      const count = await trx.selectFrom("organization_access_requests").select((eb) => eb.fn.countAll<string>().as("count"))
        .where("kind", "=", "app_access").where("subject_ref", "=", scopeId).where("state", "in", OPEN_STATES)
        .executeTakeFirstOrThrow();
      if (Number(count.count) >= ACCESS_REQUESTS_PER_APP) throw new TeamOrgError("limit", "Too many pending requests");
      const inserted = await trx.insertInto("organization_access_requests").values({
        request_id: randomUUID(),
        organization_id: app.organization_id,
        kind: "app_access",
        subject_ref: scopeId,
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
        .where("kind", "=", "app_access").where("subject_ref", "=", scopeId)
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

  /**
   * A creator-hosted app is its owner's personal app: only the owner reads its requests (they carry
   * the requester's message) and decides them. An org admin is not a decider here (spec 2789 §9 gives
   * admins that role for org-owned apps whose owning group has no `own` holder, which arrives with F1).
   */
  private requireOwner(actorId: string, app: { owner_id: string }) {
    if (app.owner_id !== actorId) throw new TeamOrgError("forbidden", "Forbidden");
  }

  /** The owner's open requests on one app, approvals in flight included. */
  async listRequests(actorId: string, requestedScopeId: string): Promise<AccessRequest[]> {
    const app = await this.visibleApp(actorId, requestedScopeId);
    if (!app) throw new TeamOrgError("not_found", "App not found");
    this.requireOwner(actorId, app);
    const scopeId = app.scope_id;
    await this.settleActivations({ scopeId });
    const rows = await this.db.selectFrom("organization_access_requests").selectAll()
      .where("kind", "=", "app_access").where("subject_ref", "=", scopeId)
      .where("state", "in", OPEN_STATES).where("expires_at", ">", this.now())
      .orderBy("created_at", "desc").limit(ACCESS_REQUESTS_PER_APP)
      .execute();
    return this.toRequests(rows);
  }

  /** Open requests on apps the actor owns, optionally for one app id (the share dialog banner, L9.3). */
  async listForOwner(actorId: string, appId?: string): Promise<AccessRequest[]> {
    await this.settleActivations({ ownerId: actorId });
    let query = this.db.selectFrom("organization_access_requests as r")
      .innerJoin("collaboration_directory as d", (join) => join.onRef(sql`d.scope_id::text`, "=", "r.subject_ref"))
      .selectAll("r")
      .where("r.kind", "=", "app_access").where("r.state", "in", OPEN_STATES).where("r.expires_at", ">", this.now())
      .where("d.owner_id", "=", actorId).where("d.kind", "=", "app");
    if (appId) query = query.where("d.app_id", "=", appId);
    const rows = await query.orderBy("r.created_at", "desc").limit(ACCESS_REQUESTS_PER_APP).execute();
    return this.toRequests(rows as RequestRow[]);
  }

  /**
   * Applies once: the UPDATE carries the open state, the base revision and the expiry. A deny is
   * final. An approve is `approved` when the directory already shows the org audience on (read under
   * a row lock in the same transaction, so a directory event lands wholly before or after the
   * decision); otherwise it is `approving`, and the owner's computer is asked to turn the share on
   * after the commit. Approving an `approving` request again re-arms that request.
   */
  async decide(input: { actorId: string; requestId: string; decision: "approve" | "deny"; revision: number }): Promise<AccessRequest> {
    const request = await this.db.selectFrom("organization_access_requests").selectAll()
      .where("request_id", "=", input.requestId).where("kind", "=", "app_access").executeTakeFirst();
    if (!request) throw new TeamOrgError("not_found", "Request not found");
    const app = await this.visibleApp(input.actorId, request.subject_ref);
    if (!app) throw new TeamOrgError("not_found", "Request not found");
    this.requireOwner(input.actorId, app);
    const member = input.decision === "approve" && request.requester_actor_id !== null
      && await this.deps.isCurrentMember({ organizationId: request.organization_id, actorId: request.requester_actor_id });
    const now = this.now();
    const decided = await this.db.transaction().execute(async (trx) => {
      const share = await lockShare(trx, request.subject_ref);
      await trx.selectFrom("organizations").select("organization_id")
        .where("organization_id", "=", request.organization_id).forShare().execute();
      const state = input.decision === "deny" ? "denied" : share?.open ? "approved" : "approving";
      const nextState = state === "denied" ? state : sql<RequestRow["state"]>`CASE WHEN ${member}
        AND ${requesterIsMember(sql.ref("organization_access_requests.organization_id"), sql.ref("organization_access_requests.requester_actor_id"))}
        THEN ${state} ELSE 'expired' END`;
      const updated = await trx.updateTable("organization_access_requests")
        .set({ state: nextState, decided_by: input.actorId, activation_attempts: 0, revision: sql`revision + 1` })
        .where("request_id", "=", input.requestId).where("state", "in", OPEN_STATES)
        .where("revision", "=", input.revision).where("expires_at", ">", now)
        .returningAll()
        .executeTakeFirst();
      if (!updated) throw new TeamOrgError("conflict", "Changed elsewhere");
      if (updated.state === "approved" || updated.state === "denied") {
        await recordOrgAudit(teamTables(trx), {
          organizationId: updated.organization_id, actorId: input.actorId, subjectRef: updated.subject_ref,
          action: state === "approved" ? "team.access_request.approved" : "team.access_request.denied",
          detail: { requestId: updated.request_id },
        });
      }
      return updated;
    });
    if (decided.state !== "approving") return (await this.toRequests([decided]))[0]!;
    await this.requestActivation({
      requestId: decided.request_id, scopeId: decided.subject_ref, ownerId: app.owner_id, runtimeId: app.runtime_id,
      organizationId: app.organization_id, appId: app.app_id, shareRevision: app.app_share_revision,
    });
    await this.settleActivations({ scopeId: decided.subject_ref });
    const current = await this.db.selectFrom("organization_access_requests").selectAll()
      .where("request_id", "=", decided.request_id).executeTakeFirst();
    return (await this.toRequests([current ?? decided]))[0]!;
  }

  /** One bounded attempt to have the owner's computer turn the share on. Never throws; only the directory confirms. */
  private async requestActivation(target: {
    requestId: string; scopeId: string; ownerId: string; runtimeId: string; organizationId: string | null;
    appId: string | null; shareRevision: string | number | null;
  }): Promise<void> {
    const activate = this.deps.activateOrgAudience;
    if (!activate || !target.appId || !target.organizationId) return;
    try {
      // The attempt is counted before the call, so a crash mid-call still spends it.
      const claimed = await this.db.updateTable("organization_access_requests")
        .set({ activation_attempts: sql`activation_attempts + 1` })
        .where("request_id", "=", target.requestId).where("state", "=", "approving")
        .where("activation_attempts", "<", ACTIVATION_MAX_ATTEMPTS).where("expires_at", ">", this.now())
        .returning("request_id")
        .executeTakeFirst();
      if (!claimed) return;
      const signal = AbortSignal.timeout(this.deps.activationTimeoutMs ?? ACTIVATION_TIMEOUT_MS);
      // The race bounds the wait even for a port that ignores its signal; race() handles both settlements.
      await Promise.race([
        activate({
          requestId: target.requestId, scopeId: target.scopeId, ownerId: target.ownerId, runtimeId: target.runtimeId,
          organizationId: target.organizationId, appId: target.appId,
          expectedShareRevision: target.shareRevision === null ? null : Number(target.shareRevision),
          signal,
        }),
        new Promise<never>((_resolve, reject) => { signal.addEventListener("abort", () => reject(signal.reason), { once: true }); }),
      ]);
    } catch (error: unknown) {
      console.warn("[team] org audience activation failed", error instanceof Error ? error.name : "UnknownError");
    }
  }

  /**
   * Confirms approvals whose share is on. Directory first, as in `decide`: the shares that show the
   * org audience active are locked `FOR SHARE` (waiting for a stop that is committing and dropping
   * the share if it won), and only then are their `approving` requests moved to `approved`, with
   * the audit rows, while the lock still holds the share on. An approval is therefore never recorded
   * after its share stopped. Safe to call from any read; a second call finds nothing left to settle.
   */
  async settleActivations(filter: { scopeId?: string; ownerId?: string } = {}): Promise<number> {
    const now = this.now();
    const verifiedSince = new Date(now.getTime() - ORGANIZATION_POSITIVE_EVIDENCE_MAX_AGE_MS);
    // Refresh at most one known requester per stale organization. The same Clerk snapshot
    // verifies all its members. Network reads stay outside the directory and request locks.
    let stale = this.db.selectFrom("organization_access_requests as r")
      .innerJoin("organizations as o", "o.organization_id", "r.organization_id")
      .innerJoin("collaboration_directory as d", (join) => join.onRef(sql`d.scope_id::text`, "=", "r.subject_ref"))
      .select(["r.organization_id", "r.requester_actor_id"]).distinctOn("r.organization_id")
      .where("r.kind", "=", "app_access").where("r.state", "=", "approving").where("r.expires_at", ">", now)
      .where("d.kind", "=", "app").where("d.app_state", "=", "active").where("d.audience", "=", "current_membership")
      .where((eb) => eb.or([eb("o.verified_at", "is", null), eb("o.verified_at", "<", verifiedSince)]))
      .where(requesterIsMember(sql.ref("r.organization_id"), sql.ref("r.requester_actor_id")));
    if (filter.scopeId) stale = stale.where("d.scope_id", "=", filter.scopeId);
    if (filter.ownerId) stale = stale.where("d.owner_id", "=", filter.ownerId);
    const staleOrganizations = await stale.orderBy("r.organization_id").limit(SETTLE_SHARE_BATCH).execute();
    for (let offset = 0; offset < staleOrganizations.length; offset += 8) {
      await Promise.all(staleOrganizations.slice(offset, offset + 8).map((row) =>
        this.deps.isCurrentMember({ organizationId: row.organization_id, actorId: row.requester_actor_id! })));
    }
    return this.db.transaction().execute(async (trx) => {
      let live = trx.selectFrom("collaboration_directory as d").select(["d.scope_id", "d.owner_id", "d.organization_id"])
        .where("d.kind", "=", "app").where("d.app_state", "=", "active").where("d.audience", "=", "current_membership")
        .where((eb) => eb.exists(eb.selectFrom("organization_access_requests as r").select("r.request_id")
          .where(sql<boolean>`r.subject_ref = d.scope_id::text`)
          .where("r.kind", "=", "app_access").where("r.state", "=", "approving").where("r.expires_at", ">", now)
          .where(canSettleRequest(sql.ref("r.organization_id"), sql.ref("r.requester_actor_id"), verifiedSince))));
      if (filter.scopeId) live = live.where("d.scope_id", "=", filter.scopeId);
      if (filter.ownerId) live = live.where("d.owner_id", "=", filter.ownerId);
      const shares = await live.orderBy("d.scope_id").limit(SETTLE_SHARE_BATCH).forShare().execute();
      if (shares.length === 0) return 0;
      const orgIds = shares.flatMap((share) => share.organization_id ? [share.organization_id] : []);
      if (orgIds.length) await trx.selectFrom("organizations").select("organization_id")
        .where("organization_id", "in", orgIds).orderBy("organization_id").forShare().execute();
      const settled = await trx.updateTable("organization_access_requests")
        .set({ state: sql`CASE WHEN ${requesterIsMember(sql.ref("organization_access_requests.organization_id"), sql.ref("organization_access_requests.requester_actor_id"))}
          THEN 'approved' ELSE 'expired' END`, revision: sql`revision + 1` })
        .where("kind", "=", "app_access").where("state", "=", "approving").where("expires_at", ">", now)
        .where("subject_ref", "in", shares.map((share) => share.scope_id))
        .where(canSettleRequest(sql.ref("organization_access_requests.organization_id"), sql.ref("organization_access_requests.requester_actor_id"), verifiedSince))
        .returning(["request_id", "organization_id", "subject_ref", "decided_by", "state"])
        .execute();
      const approved = settled.filter((row) => row.state === "approved");
      for (const row of approved) {
        // Only the owner approves, so the owner stands in for a row that predates `decided_by`.
        const owner = shares.find((share) => share.scope_id === row.subject_ref)!.owner_id;
        await recordOrgAudit(teamTables(trx), {
          organizationId: row.organization_id, actorId: row.decided_by ?? owner, subjectRef: row.subject_ref,
          action: "team.access_request.approved", detail: { requestId: row.request_id },
        });
      }
      return approved.length;
    });
  }

  /** Sweeper: confirm what the directory already shows, retry activations still inside their budget, then expire. */
  async sweep(): Promise<void> {
    await this.settleActivations();
    await this.db.updateTable("organization_access_requests")
      .set({ state: "expired", revision: sql`revision + 1` })
      .where("state", "=", "approving").where("kind", "=", "app_access")
      .where("request_id", "in", this.db.selectFrom("organization_access_requests as r").select("r.request_id")
        .where("r.kind", "=", "app_access").where("r.state", "=", "approving")
        .where(sql<boolean>`NOT ${requesterIsMember(sql.ref("r.organization_id"), sql.ref("r.requester_actor_id"))}`)
        .orderBy("r.created_at").limit(ACTIVATION_RETRY_BATCH))
      .execute();
    if (this.deps.activateOrgAudience) {
      const rows = await this.db.selectFrom("organization_access_requests as r")
        .innerJoin("collaboration_directory as d", (join) => join.onRef(sql`d.scope_id::text`, "=", "r.subject_ref"))
        .select(["r.request_id", "r.subject_ref", "d.owner_id", "d.runtime_id", "d.organization_id", "d.app_id", "d.app_share_revision"])
        .where("r.kind", "=", "app_access").where("r.state", "=", "approving").where("r.expires_at", ">", this.now())
        .where("r.activation_attempts", "<", ACTIVATION_MAX_ATTEMPTS).where("d.kind", "=", "app")
        .where(requesterIsMember(sql.ref("r.organization_id"), sql.ref("r.requester_actor_id")))
        .orderBy("r.created_at", "asc").limit(ACTIVATION_RETRY_BATCH)
        .execute();
      for (const row of rows) {
        await this.requestActivation({
          requestId: row.request_id, scopeId: row.subject_ref, ownerId: row.owner_id, runtimeId: row.runtime_id,
          organizationId: row.organization_id, appId: row.app_id, shareRevision: row.app_share_revision,
        });
      }
      if (rows.length > 0) await this.settleActivations();
    }
    await this.expireDue();
  }

  /** Requests older than 14 days expire (and new-invite requests after 7), approvals never activated included. */
  async expireDue(): Promise<number> {
    const rows = await this.db.updateTable("organization_access_requests")
      .set({ state: "expired", revision: sql`revision + 1` })
      .where("state", "in", OPEN_STATES).where("expires_at", "<=", this.now())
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
