/** Matrix link admission and status reads for previously issued email join pages. */
import { randomUUID } from "node:crypto";
import { TEAM_MAX_MEMBERS, type AcceptInviteResult, type InviteLanding, type JoinRequestPage } from "@matrix-os/contracts";
import { sql, type Kysely, type Selectable } from "kysely";
import type { OrganizationInvitesTable, TeamOrgDatabase, TeamRedemptionState } from "./database.js";
import { recordOrgAudit } from "./audit.js";
import { TeamOrgError } from "./http.js";
import { hashInviteCode } from "./invite-codes.js";
import { lockOrganizationSeats, orgSeatsTaken } from "./invites.js";
import { APPROVAL_REQUEST_TTL_MS, listJoinRequests } from "./join-requests.js";
import { lockMembershipProjection, settleLinkTeams } from "./membership-hook.js";
import type { TeamMemberProfile } from "./roster-read.js";

export const UPSTREAM_MAX_ATTEMPTS = 5;
/** A claimed Clerk attempt (10 s timeout) owns its row for this long. */
export const CLAIM_LEASE_MS = 60_000;
export const NEW_INVITE_REQUESTS_PER_HOUR = 3;
const HOUR_MS = 60 * 60_000;
const NEW_INVITE_REQUEST_TTL_MS = 7 * 24 * HOUR_MS;

/** The flag subject for work no person asked for (public landing, sweeper). */
const PLATFORM_SUBJECT = "platform:team-join";

export interface JoinUpstream {
  createMembership(organizationId: string, actorId: string, role: "org:admin" | "org:member"): Promise<{ membershipId: string }>;
  /** The person's current membership, its Clerk id and when Clerk created it, or null. */
  getMembership(organizationId: string, actorId: string): Promise<{ membershipId: string; createdAt: Date | null } | null>;
  listVerifiedEmails(actorId: string): Promise<string[]>;
}

export interface TeamJoinDeps {
  db: Kysely<TeamOrgDatabase>;
  upstream?: JoinUpstream;
  /** `team_invite_links` for a subject. Link invites are refused while it is off. */
  linksEnabled?(subjectId: string): Promise<boolean>;
  now?: () => Date;
  resolveInviterName?(actorId: string): Promise<string | null>;
  /** Display names and emails for the admin join-request queue. */
  resolveProfiles?(actorIds: readonly string[]): Promise<Map<string, TeamMemberProfile>>;
  /** Refreshes the membership projection after Clerk accepted (best effort). */
  reconcileOrganization?(organizationId: string): Promise<void>;
  /** swarm-stub: WS-4 InboxSource (org admins). Called after a new-invite request is stored. */
  notifyNewInviteRequest?(input: { organizationId: string; requestId: string }): Promise<void>;
}

type InviteRow = Selectable<OrganizationInvitesTable>;

/** Rolls a reservation back. `result` is the answer to give, or null to resume the person's existing join. */
class RollbackSignal extends Error {
  constructor(readonly result: AcceptInviteResult | null) {
    super("rollback");
  }
}

export function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 1)}•••@${domain}`;
}

export class TeamJoin {
  private readonly now: () => Date;
  constructor(private readonly deps: TeamJoinDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  private async findByCode(code: string) {
    return this.deps.db.selectFrom("organization_invites as i")
      .innerJoin("organizations as o", "o.organization_id", "i.organization_id")
      .selectAll("i")
      .select(["o.name as organization_name", "o.lifecycle as organization_lifecycle"])
      .where("i.code_hash", "=", hashInviteCode(code))
      .where((eb) => eb.or([eb("i.kind", "=", "link"), eb("i.clerk_invitation_id", "is not", null)]))
      .executeTakeFirst();
  }

  private live(invite: InviteRow): boolean {
    return invite.state === "pending" && invite.expires_at.getTime() > this.now().getTime();
  }

  /** Fails closed: a flag lookup that throws counts as off. */
  private async linksOn(subjectId: string): Promise<boolean> {
    if (!this.deps.linksEnabled) return true;
    try {
      return await this.deps.linksEnabled(subjectId);
    } catch (error: unknown) {
      console.warn("[team] invite link flag lookup failed", error instanceof Error ? error.name : "UnknownError");
      return false;
    }
  }

  /** The link gate, applied once the code is known to be a link (email invites never reach it). */
  private async requireLinks(invite: InviteRow, subjectId: string): Promise<void> {
    if (invite.kind === "link" && !(await this.linksOn(subjectId))) throw new TeamOrgError("unavailable", "unavailable");
  }

  async landing(code: string): Promise<InviteLanding> {
    const invite = await this.findByCode(code);
    if (!invite || invite.organization_lifecycle !== "active") return { state: "invalid" };
    await this.requireLinks(invite, PLATFORM_SUBJECT);
    if (invite.state === "expired" || (invite.state === "pending" && !this.live(invite))) {
      return { state: "expired", organizationName: invite.organization_name };
    }
    if (invite.state !== "pending") return { state: "invalid" };
    const inviterName = await this.deps.resolveInviterName?.(invite.created_by).catch((error: unknown) => {
      console.warn("[team] inviter lookup failed", error instanceof Error ? error.name : "UnknownError");
      return null;
    });
    return {
      state: "valid",
      kind: invite.kind,
      organizationName: invite.organization_name,
      ...(inviterName ? { inviterName: inviterName.slice(0, 200) } : {}),
      role: invite.role,
      ...(invite.email_lower ? { maskedEmail: maskEmail(invite.email_lower) } : {}),
      requiresApproval: invite.require_approval,
    };
  }

  async accept(code: string, actorId: string): Promise<AcceptInviteResult> {
    const invite = await this.findByCode(code);
    if (!invite || invite.organization_lifecycle !== "active") return { status: "invalid" };
    await this.requireLinks(invite, actorId);
    const organizationName = invite.organization_name;
    if (invite.kind !== "link") return this.acceptEmail(invite, actorId, organizationName);
    const projected = await this.deps.db.selectFrom("organization_memberships").select("membership_id")
      .where("organization_id", "=", invite.organization_id).where("actor_id", "=", actorId).where("state", "=", "active")
      .executeTakeFirst();
    const existing = await this.redemption(invite.invite_id, actorId);
    if (projected) {
      // The projection can trail Clerk: a removal whose webhook or reconcile has not arrived still
      // shows as active here. So Clerk is asked (one bounded call, outside any transaction) before the
      // person counts as a member, and the join stands on the membership Clerk names, not the stored id.
      const member = await this.currentMembership(invite.organization_id, actorId);
      if (member === "unknown") return { status: "pending", organizationName };
      if (member) {
        if (existing?.state === "joined" && existing.membership_id !== member.membershipId) return { status: "invalid" };
        if (existing?.state === "awaiting_upstream") return this.completeUpstream(invite, actorId, organizationName);
        if (invite.state === "revoked" && existing?.state !== "joined") return { status: "invalid" };
        return { status: "joined", organizationId: invite.organization_id, organizationName };
      }
      // Clerk no longer has them. From here they are the non-member they are: a finished join has
      // ended, and a waiting or new one goes through Clerk like anyone else's.
      if (existing?.state === "joined") return { status: "invalid" };
    }
    // A finished join is "joined" only while Clerk still has the membership it stands on.
    if (existing?.state === "joined") return this.stillJoined(invite, actorId, existing.membership_id, organizationName);
    if (existing && existing.state !== "failed") return this.resumeExisting(invite, actorId, existing.state, organizationName);
    // A failed join may be tried again by the same person, but only on an invite that is still live.
    const retry = existing?.state === "failed";
    if (!this.live(invite)) return { status: retry ? "failed" : "invalid" };
    // An approval an admin already gave (`decided_by`) is not asked for again on a retry.
    const initial = invite.require_approval && !existing?.decided_by ? "awaiting_approval" as const : "awaiting_upstream" as const;
    const refused = await this.reserve(invite, actorId, initial, retry, organizationName);
    if (refused) return refused;
    const current = await this.redemption(invite.invite_id, actorId);
    return this.resumeExisting(invite, actorId, current?.state ?? initial, organizationName);
  }

  private async acceptEmail(invite: InviteRow, actorId: string, organizationName: string): Promise<AcceptInviteResult> {
    if (invite.revoked_at) return { status: "invalid" };
    if (invite.state === "exhausted" && invite.accepted_actor_id === actorId) {
      return this.stillJoined(invite, actorId, (await this.redemption(invite.invite_id, actorId))?.membership_id ?? null, organizationName);
    }
    if (!this.live(invite)) return { status: "invalid" };
    if (!this.deps.upstream) throw new TeamOrgError("unavailable", "Invites unavailable");
    const emails = await this.deps.upstream.listVerifiedEmails(actorId);
    return invite.email_lower && emails.includes(invite.email_lower)
      ? { status: "pending", organizationName } : { status: "email_mismatch" };
  }

  /** Clerk's membership of the person now, null when there is none, or "unknown" when Clerk cannot be asked. Never throws. */
  private async currentMembership(organizationId: string, actorId: string): Promise<{ membershipId: string } | null | "unknown"> {
    if (!this.deps.upstream) return "unknown";
    try {
      return await this.deps.upstream.getMembership(organizationId, actorId);
    } catch (error: unknown) {
      console.warn("[team] membership lookup for an accept failed", error instanceof Error ? error.name : "UnknownError");
      return "unknown";
    }
  }

  /** A replayed accept of a finished join: Clerk is asked whether that very membership is still there. */
  private async stillJoined(invite: InviteRow, actorId: string, membershipId: string | null, organizationName: string): Promise<AcceptInviteResult> {
    const current = await this.currentMembership(invite.organization_id, actorId);
    if (current === "unknown") return { status: "pending", organizationName };
    if (current && (!membershipId || current.membershipId === membershipId)) return { status: "joined", organizationId: invite.organization_id, organizationName };
    return { status: "invalid" };
  }

  /**
   * One transaction under the org seat lock: the invite seat, then the redemption row (new, or a
   * failed one taken up again with a fresh attempt budget). Returns the answer to give when the
   * reservation was refused, otherwise null. `retry` only chooses that answer for an invite with no seat left.
   */
  private async reserve(invite: InviteRow, actorId: string, state: "awaiting_approval" | "awaiting_upstream", retry: boolean, organizationName: string): Promise<AcceptInviteResult | null> {
    const now = this.now();
    try {
      await this.deps.db.transaction().execute(async (trx) => {
        await lockOrganizationSeats(trx, invite.organization_id);
        if ((await orgSeatsTaken(trx, invite.organization_id, now)) >= TEAM_MAX_MEMBERS) {
          throw new RollbackSignal({ status: "invalid" });
        }
        const seat = await trx.updateTable("organization_invites")
          .set({
            use_count: sql`use_count + 1`,
            state: sql`CASE WHEN use_count + 1 >= max_uses THEN 'exhausted' ELSE state END`,
            revision: sql`revision + 1`,
          })
          .where("invite_id", "=", invite.invite_id).where("state", "=", "pending")
          .where("expires_at", ">", now).where(sql<boolean>`use_count < max_uses`)
          .returning("use_count")
          .executeTakeFirst();
        const taken = seat && await trx.insertInto("organization_invite_redemptions")
          .values({ invite_id: invite.invite_id, actor_id: actorId, state, created_at: now, updated_at: now })
          .onConflict((conflict) => conflict.columns(["invite_id", "actor_id"])
            .doUpdateSet({ state, attempts: 0, created_at: now, updated_at: now, revision: sql`organization_invite_redemptions.revision + 1` })
            .where("organization_invite_redemptions.state", "=", "failed"))
          .returning("actor_id").executeTakeFirst();
        if (taken) return;
        // Nothing reserved. A concurrent accept by the same person may already hold their seat:
        // then the seat taken here is rolled back and the caller resumes that join.
        const mine = await trx.selectFrom("organization_invite_redemptions").select("state")
          .where("invite_id", "=", invite.invite_id).where("actor_id", "=", actorId).executeTakeFirst();
        throw new RollbackSignal(mine && mine.state !== "failed" ? null : { status: retry ? "failed" : "invalid" });
      });
    } catch (error: unknown) {
      if (error instanceof RollbackSignal) return error.result;
      throw error;
    }
    return null;
  }

  private async resumeExisting(invite: InviteRow, actorId: string, state: TeamRedemptionState, organizationName: string): Promise<AcceptInviteResult> {
    if (state === "joined") return { status: "joined", organizationId: invite.organization_id, organizationName };
    if (state === "awaiting_approval") return { status: "awaiting_approval", organizationName };
    if (state === "awaiting_upstream") return this.completeUpstream(invite, actorId, organizationName);
    if (state === "failed") return { status: "failed" };
    return { status: "invalid" };
  }

  /** Claims one attempt, then reads or writes Clerk outside the seat transaction. */
  private async completeUpstream(invite: InviteRow, actorId: string, organizationName: string): Promise<AcceptInviteResult> {
    if (!this.deps.upstream || invite.kind !== "link") return { status: "pending", organizationName };
    const now = this.now();
    const leaseStart = new Date(now.getTime() - CLAIM_LEASE_MS);
    const claimed = await this.deps.db.transaction().execute(async (trx) => {
      await lockOrganizationSeats(trx, invite.organization_id);
      const current = await trx.selectFrom("organization_invites").select(["state", "expires_at"])
        .where("invite_id", "=", invite.invite_id).forUpdate().executeTakeFirstOrThrow();
      const mayCreate = (current.state === "pending" || current.state === "exhausted") && current.expires_at > now;
      const row = await trx.updateTable("organization_invite_redemptions")
        .set({ attempts: sql`attempts + 1`, updated_at: now })
        .where("invite_id", "=", invite.invite_id).where("actor_id", "=", actorId).where("state", "=", "awaiting_upstream")
        .where((eb) => eb.or([eb("attempts", "=", 0), eb("updated_at", "<=", leaseStart)]))
        .where((eb) => eb.not(eb.exists(eb.selectFrom("organization_invite_redemptions as r")
          .innerJoin("organization_invites as i", "i.invite_id", "r.invite_id").select("r.invite_id")
          .where("i.organization_id", "=", invite.organization_id).where("r.actor_id", "=", actorId)
          .where("r.invite_id", "<>", invite.invite_id).where("r.state", "=", "awaiting_upstream")
          .where("r.attempts", ">", 0).where("r.updated_at", ">", leaseStart))))
        .returning("attempts").executeTakeFirst();
      return row && { attempts: Number(row.attempts), mayCreate };
    });
    if (!claimed) return { status: "pending", organizationName };
    const canWrite = claimed.mayCreate && claimed.attempts <= UPSTREAM_MAX_ATTEMPTS;
    const existing = await this.currentMembership(invite.organization_id, actorId);
    if (existing === "unknown") return { status: "pending", organizationName };
    let membership = existing;
    let creationConfirmed = false;
    if (!membership && canWrite) {
      try {
        membership = await this.deps.upstream.createMembership(invite.organization_id, actorId, invite.role);
        creationConfirmed = true;
      } catch (error: unknown) {
        console.warn("[team] Clerk membership creation could not be confirmed", error instanceof Error ? error.name : "UnknownError");
        const recovered = await this.currentMembership(invite.organization_id, actorId);
        if (!recovered) return { status: "pending", organizationName };
        if (recovered === "unknown") return { status: "pending", organizationName };
        membership = recovered;
      }
    }
    if (membership) await this.deps.reconcileOrganization?.(invite.organization_id).catch((error: unknown) => {
      console.warn("[team] projection refresh after join failed", error instanceof Error ? error.name : "UnknownError");
    });
    const outcome = await this.finishJoin(invite, actorId, claimed.attempts, membership?.membershipId ?? null, creationConfirmed);
    if (outcome !== "joined") return outcome === "failed" ? { status: "failed" } : { status: "pending", organizationName };
    return { status: "joined", organizationId: invite.organization_id, organizationName };
  }

  private async finishJoin(invite: InviteRow, actorId: string, attempt: number, membershipId: string | null, creationConfirmed: boolean) {
    const now = this.now();
    return this.deps.db.transaction().execute(async (trx) => {
      await lockOrganizationSeats(trx, invite.organization_id);
      await lockMembershipProjection(trx, invite.organization_id);
      const current = await trx.selectFrom("organization_invites").select("state")
        .where("invite_id", "=", invite.invite_id).forUpdate().executeTakeFirstOrThrow();
      const teamsPending = creationConfirmed && invite.group_ids.length > 0 && current.state !== "revoked";
      const settled = await trx.updateTable("organization_invite_redemptions")
        .set({ state: membershipId ? "joined" : "failed", membership_id: membershipId, link_creation_confirmed: creationConfirmed,
          teams_pending: teamsPending, updated_at: now, revision: sql`revision + 1` })
        .where("invite_id", "=", invite.invite_id).where("actor_id", "=", actorId)
        .where("state", "=", "awaiting_upstream").where("attempts", "=", attempt)
        .returning("state").executeTakeFirst();
      if (!settled) return "pending" as const;
      if (!membershipId) await returnSeat(trx, invite.invite_id, now);
      if (teamsPending) await settleLinkTeams(trx, { organizationId: invite.organization_id, actorId });
      return membershipId ? "joined" as const : "failed" as const;
    });
  }

  private async redemption(inviteId: string, actorId: string) {
    return this.deps.db.selectFrom("organization_invite_redemptions").select(["state", "attempts", "decided_by", "membership_id"])
      .where("invite_id", "=", inviteId).where("actor_id", "=", actorId).executeTakeFirst();
  }

  /** People waiting on approval links, for admins (independent of the capped invite list). */
  async joinRequests(input: { organizationId: string; organizationSlug: string; limit: number; cursor?: string }): Promise<JoinRequestPage> {
    return listJoinRequests({ db: this.deps.db, ...(this.deps.resolveProfiles ? { resolveProfiles: this.deps.resolveProfiles } : {}) }, { ...input, now: this.now() });
  }

  /**
   * Admin decision on a link join waiting for approval. It applies once, only at the revision the
   * admin read from the queue, and only within APPROVAL_REQUEST_TTL_MS of the request (all three
   * checked in the UPDATE itself). Deny returns the seat.
   */
  async decide(input: { organizationId: string; inviteId: string; actorId: string; revision: number; decision: "approve" | "deny"; decidedBy: string }): Promise<AcceptInviteResult> {
    const invite = await this.deps.db.selectFrom("organization_invites as i")
      .innerJoin("organizations as o", "o.organization_id", "i.organization_id")
      .selectAll("i").select("o.name as organization_name")
      .where("i.invite_id", "=", input.inviteId).where("i.organization_id", "=", input.organizationId)
      .executeTakeFirst();
    if (!invite) throw new TeamOrgError("not_found", "Invite not found");
    const decided = await this.deps.db.transaction().execute(async (trx) => {
      // Same lock order as revoke: the invite row before its redemptions (no deny/revoke deadlock).
      await lockInviteRow(trx, input.inviteId);
      const row = await trx.updateTable("organization_invite_redemptions")
        .set({ state: input.decision === "approve" ? "awaiting_upstream" : "denied", decided_by: input.decidedBy, updated_at: this.now(), revision: sql`revision + 1` })
        .where("invite_id", "=", input.inviteId).where("actor_id", "=", input.actorId).where("state", "=", "awaiting_approval")
        .where("revision", "=", input.revision)
        .where("updated_at", ">", new Date(this.now().getTime() - APPROVAL_REQUEST_TTL_MS))
        .returning("state")
        .executeTakeFirst();
      if (row && input.decision === "deny") await returnSeat(trx, input.inviteId, this.now());
      if (row) {
        await recordOrgAudit(trx, {
          organizationId: input.organizationId, actorId: input.decidedBy,
          action: input.decision === "approve" ? "team.join.approved" : "team.join.denied",
          subjectRef: input.inviteId, detail: { applicant: input.actorId },
        });
      }
      return row;
    });
    if (!decided) throw new TeamOrgError("conflict", "Changed elsewhere");
    if (input.decision === "deny") return { status: "invalid" };
    return this.completeUpstream(invite, input.actorId, invite.organization_name);
  }

  /**
   * Sweeper: a link join nobody decided within APPROVAL_REQUEST_TTL_MS ends. One transaction per
   * request, under the invite row lock a decision and a revoke also take: the request fails, its
   * invite seat goes back, and with the request gone its place in the organization is free. A
   * decision and this expiry cannot both apply (each checks the waiting state and the deadline in
   * its own UPDATE). The person may ask again while the link is live.
   */
  async expireApprovals(limit = 50): Promise<number> {
    const deadline = new Date(this.now().getTime() - APPROVAL_REQUEST_TTL_MS);
    const overdue = await this.deps.db.selectFrom("organization_invite_redemptions as r")
      .innerJoin("organization_invites as i", "i.invite_id", "r.invite_id")
      .select(["r.invite_id", "r.actor_id", "i.organization_id"])
      .where("r.state", "=", "awaiting_approval").where("r.updated_at", "<=", deadline)
      .orderBy("r.updated_at").limit(limit).execute();
    return sweepEach(overdue, "approval expiry", (row) => this.deps.db.transaction().execute(async (trx) => {
      await lockInviteRow(trx, row.invite_id);
      const expired = await trx.updateTable("organization_invite_redemptions")
        .set({ state: "failed", updated_at: this.now(), revision: sql`revision + 1` })
        .where("invite_id", "=", row.invite_id).where("actor_id", "=", row.actor_id)
        .where("state", "=", "awaiting_approval").where("updated_at", "<=", deadline)
        .returning("actor_id").executeTakeFirst();
      if (!expired) return false;
      await returnSeat(trx, row.invite_id, this.now());
      await recordOrgAudit(trx, {
        organizationId: row.organization_id, actorKind: "system", actorId: PLATFORM_SUBJECT,
        action: "team.join.expired", subjectRef: row.invite_id, detail: { applicant: row.actor_id },
      });
      return true;
    }));
  }

  /** Claimable rows only. A parked link does not consume a batch slot while links are off. */
  async retryAwaitingUpstream(limit = 50): Promise<{ retried: number; failed: number }> {
    const now = this.now();
    const leaseStart = new Date(now.getTime() - CLAIM_LEASE_MS);
    let waiting = this.deps.db.selectFrom("organization_invite_redemptions as r")
      .innerJoin("organization_invites as i", "i.invite_id", "r.invite_id")
      .innerJoin("organizations as o", "o.organization_id", "i.organization_id")
      .selectAll("i").select(["r.actor_id", "o.name as organization_name"])
      .where("r.state", "=", "awaiting_upstream").where("i.kind", "=", "link")
      .where((eb) => eb.or([eb("r.attempts", "=", 0), eb("r.updated_at", "<=", leaseStart)]))
      .where((eb) => eb.not(eb.exists(eb.selectFrom("organization_invite_redemptions as other")
        .innerJoin("organization_invites as oi", "oi.invite_id", "other.invite_id").select("other.invite_id")
        .whereRef("oi.organization_id", "=", "i.organization_id").whereRef("other.actor_id", "=", "r.actor_id")
        .whereRef("other.invite_id", "<>", "r.invite_id").where("other.state", "=", "awaiting_upstream")
        .where("other.attempts", ">", 0).where("other.updated_at", ">", leaseStart))));
    if (!(await this.linksOn(PLATFORM_SUBJECT))) {
      waiting = waiting.where((eb) => eb.or([eb("i.state", "=", "revoked"), eb("i.expires_at", "<=", now), eb("r.attempts", ">=", UPSTREAM_MAX_ATTEMPTS)]));
    }
    let failed = 0;
    const retried = await sweepEach(await waiting.orderBy("r.updated_at").limit(limit).execute(), "stuck join", async (row) => {
      const result = await this.completeUpstream(row, row.actor_id, row.organization_name);
      if (result.status === "failed") failed += 1;
      return true;
    });
    return { retried: retried - failed, failed };
  }

  /** Public "Request a new invite": always accepted; at most 3 stored per hour per email and per code. */
  async requestNew(code: string, email: string): Promise<void> {
    const invite = await this.findByCode(code);
    if (!invite) return;
    const since = new Date(this.now().getTime() - HOUR_MS);
    const requesterEmail = email.trim().toLowerCase();
    const requestId = randomUUID();
    const inserted = await this.deps.db.transaction().execute(async (trx) => {
      // Both caps are read and written under their own locks, taken in a fixed order (email, then code).
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`team-new-invite:email:${requesterEmail}`}))`.execute(trx);
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`team-new-invite:code:${invite.invite_id}`}))`.execute(trx);
      const [byEmail, byCode] = await Promise.all([
        trx.selectFrom("organization_access_requests").select((eb) => eb.fn.countAll<string>().as("count"))
          .where("kind", "=", "new_invite").where("requester_email", "=", requesterEmail).where("created_at", ">=", since).executeTakeFirstOrThrow(),
        trx.selectFrom("organization_access_requests").select((eb) => eb.fn.countAll<string>().as("count"))
          .where("kind", "=", "new_invite").where("subject_ref", "=", invite.invite_id).where("created_at", ">=", since).executeTakeFirstOrThrow(),
      ]);
      if (Number(byEmail.count) >= NEW_INVITE_REQUESTS_PER_HOUR || Number(byCode.count) >= NEW_INVITE_REQUESTS_PER_HOUR) return undefined;
      return trx.insertInto("organization_access_requests").values({
        request_id: requestId,
        organization_id: invite.organization_id,
        kind: "new_invite",
        subject_ref: invite.invite_id,
        requester_email: requesterEmail,
        requester_actor_id: null,
        requested_level: null,
        message: null,
        state: "pending",
        expires_at: new Date(this.now().getTime() + NEW_INVITE_REQUEST_TTL_MS),
        decided_by: null,
        created_at: this.now(),
      }).onConflict((conflict) => conflict.doNothing()).returning("request_id").executeTakeFirst();
    });
    if (inserted) {
      await this.deps.notifyNewInviteRequest?.({ organizationId: invite.organization_id, requestId }).catch((error: unknown) => {
        console.warn("[team] new-invite request notification failed", error instanceof Error ? error.name : "UnknownError");
      });
    }
  }
}

/** Runs a sweep step per row and counts the rows it changed. One bad row is logged and skipped; it never stops the rest. */
async function sweepEach<Row>(rows: Row[], what: string, step: (row: Row) => Promise<boolean>): Promise<number> {
  let count = 0;
  for (const row of rows) {
    try {
      if (await step(row)) count += 1;
    } catch (error: unknown) {
      console.warn(`[team] ${what} sweep failed for one row`, error instanceof Error ? error.name : "UnknownError");
    }
  }
  return count;
}

/** Takes the invite row lock first, matching revoke's order (invite, then redemptions). */
async function lockInviteRow(trx: Kysely<TeamOrgDatabase>, inviteId: string) {
  await trx.selectFrom("organization_invites").select("invite_id").where("invite_id", "=", inviteId).forUpdate().execute();
}

/** Gives a reserved seat back while keeping revoked and expired links closed. */
async function returnSeat(trx: Kysely<TeamOrgDatabase>, inviteId: string, now: Date) {
  await trx.updateTable("organization_invites")
    .set({
      use_count: sql`greatest(use_count - 1, 0)`,
      state: sql`CASE WHEN state = 'exhausted' AND expires_at > ${now} THEN 'pending' ELSE state END`,
      revision: sql`revision + 1`,
    })
    .where("invite_id", "=", inviteId)
    .execute();
}
