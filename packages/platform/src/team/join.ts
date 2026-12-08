/**
 * Invite acceptance (spec 2789 R-14..R-17, §11; layer A3).
 *
 * - The code is looked up by its SHA-256 only.
 * - A seat is taken with one conditional UPDATE (`use_count < max_uses AND
 *   state = 'pending'`), in the same transaction as the redemption row, so the
 *   last seat has exactly one winner and a replayed accept takes no second seat.
 * - Clerk is called outside the transaction. If it fails, the redemption stays
 *   `awaiting_upstream`; the sweeper retries 5 times, then marks it `failed` and
 *   returns the seat in one transaction. The same person may then accept again
 *   while the invite is live: the seat is retaken and the attempts start over.
 * - Email and FDE invites need a verified Clerk email equal to the invite's.
 * - Taking a seat also takes a place in the organization, under the org lock
 *   shared with invite creation (`lockOrganizationSeats`), so links cannot pass
 *   TEAM_MAX_MEMBERS. Lock order on every path: org lock, invite row, redemptions.
 * - After Clerk answers, `finishJoin` decides in one transaction whether the
 *   join stands. If the invite was revoked meanwhile it does not: no teams, the
 *   seat goes back, and a membership this join created is queued for removal
 *   (`clerk-cleanups.ts`). A membership Clerk says already existed is never removed.
 * - A join can also end without knowing what Clerk did (the answer was lost, or
 *   the process stopped before `finishJoin`). The first claim records its time
 *   and whether the projection already showed a member; when such a join fails,
 *   an uncertain admission is quarantined for review.
 * - Clerk is asked for one join per person and organization at a time (the claim refuses a second
 *   one), so a join that ends can always queue its own cleanup without touching another join's call.
 * - A person the projection shows as a member is confirmed with Clerk before accept answers
 *   "joined" or finishes a waiting join on that membership.
 * - A link join waiting for an admin ends after 7 days (`expireApprovals`), returning its seat.
 * - Link invites need `team_invite_links`; email invites only the parent flag.
 */
import { randomUUID } from "node:crypto";
import { TEAM_MAX_MEMBERS, type AcceptInviteResult, type InviteLanding, type JoinRequestPage } from "@matrix-os/contracts";
import { sql, type Kysely, type Selectable } from "kysely";
import type { OrganizationInvitesTable, TeamOrgDatabase, TeamRedemptionState } from "./database.js";
import { recordOrgAudit } from "./audit.js";
import { enqueueClerkCleanup, type ClerkCleanups } from "./clerk-cleanups.js";
import { TeamOrgError } from "./http.js";
import { hashInviteCode } from "./invite-codes.js";
import { lockOrganizationSeats, orgSeatsTaken } from "./invites.js";
import { APPROVAL_REQUEST_TTL_MS, listJoinRequests } from "./join-requests.js";
import { lockMembershipProjection, membershipIsQuarantined } from "./membership-reviews.js";
import type { TeamMemberProfile } from "./roster-read.js";
import { FdeEngagements } from "../fde-fleet/engagements.js";
import type { FdeFleetDatabase } from "../fde-fleet/database.js";

export const UPSTREAM_MAX_ATTEMPTS = 5;
/** A claimed Clerk attempt (10 s timeout) owns its row for this long. */
export const CLAIM_LEASE_MS = 60_000;
export const NEW_INVITE_REQUESTS_PER_HOUR = 3;
const HOUR_MS = 60 * 60_000;
const NEW_INVITE_REQUEST_TTL_MS = 7 * 24 * HOUR_MS;

/** The flag subject for work no person asked for (public landing, sweeper). */
const PLATFORM_SUBJECT = "platform:team-join";

export interface JoinUpstream {
  /**
   * `created` is false when the membership already existed; only a created one may be undone.
   * `membershipId` is Clerk's id of that one membership; the join and any removal are tied to it.
   */
  createMembership(organizationId: string, actorId: string, role: "org:admin" | "org:member"): Promise<{ created: boolean; membershipId: string }>;
  /** Undoes a created membership (run from the cleanup queue); an already missing one is success. */
  removeMembership(organizationId: string, actorId: string): Promise<void>;
  /** The person's current membership, its Clerk id and when Clerk created it, or null. */
  getMembership(organizationId: string, actorId: string): Promise<{ membershipId: string; createdAt: Date | null } | null>;
  listVerifiedEmails(actorId: string): Promise<string[]>;
}

export interface TeamJoinDeps {
  db: Kysely<TeamOrgDatabase>;
  upstream?: JoinUpstream;
  /** Sends queued Clerk cleanups right after the commit that queued them; the sweeper retries. */
  cleanups?: Pick<ClerkCleanups, "run">;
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
    if (await membershipIsQuarantined(this.deps.db, { organizationId: invite.organization_id, actorId })) {
      return invite.state === "revoked" ? { status: "invalid" } : { status: "pending", organizationName };
    }
    const projected = await this.deps.db.selectFrom("organization_memberships").select("membership_id")
      .where("organization_id", "=", invite.organization_id).where("actor_id", "=", actorId).where("state", "=", "active").where("quarantined", "=", false)
      .executeTakeFirst();
    const existing = await this.redemption(invite.invite_id, actorId);
    if (projected) {
      // The projection can trail Clerk: a removal whose webhook or reconcile has not arrived still
      // shows as active here. So Clerk is asked (one bounded call, outside any transaction) before the
      // person counts as a member, and the join stands on the membership Clerk names, not the stored id.
      const member = await this.currentMembership(invite.organization_id, actorId);
      if (member === "unknown") return { status: "pending", organizationName };
      if (await membershipIsQuarantined(this.deps.db, { organizationId: invite.organization_id, actorId })) return { status: "pending", organizationName };
      if (member) {
        // Finish a join that was only waiting on Clerk, and say so if it does not stand. A join
        // waiting for an admin stays waiting, so its teams are never applied without approval.
        if (existing?.state === "awaiting_upstream") {
          const outcome = await this.finishJoin(invite, actorId, { created: false, membershipId: member.membershipId });
          if (outcome !== "joined") return outcome === "wait" ? { status: "pending", organizationName } : { status: "invalid" };
        }
        // Clerk's own invitation flow made the membership before Matrix saw the join (webhook first):
        // record it against the invite once, so the invite ends Joined and its teams are applied.
        else if (!existing && invite.kind !== "link" && this.live(invite)) await this.settleMember(invite, actorId, member.membershipId);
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
    if (invite.kind !== "link" && !(await this.holdsInviteEmail(invite, actorId))) return { status: "email_mismatch" };
    // An approval an admin already gave (`decided_by`) is not asked for again on a retry.
    const initial = invite.kind === "link" && invite.require_approval && !existing?.decided_by ? "awaiting_approval" as const : "awaiting_upstream" as const;
    const refused = await this.reserve(invite, actorId, initial, retry, organizationName);
    if (refused) return refused;
    const current = await this.redemption(invite.invite_id, actorId);
    return this.resumeExisting(invite, actorId, current?.state ?? initial, organizationName);
  }

  private async holdsInviteEmail(invite: InviteRow, actorId: string): Promise<boolean> {
    if (!this.deps.upstream) throw new TeamOrgError("unavailable", "Invites unavailable");
    const emails = await this.deps.upstream.listVerifiedEmails(actorId);
    return Boolean(invite.email_lower) && emails.includes(invite.email_lower!);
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
    if (await membershipIsQuarantined(this.deps.db, { organizationId: invite.organization_id, actorId })) return { status: "pending", organizationName };
    if (current && (!membershipId || current.membershipId === membershipId)) return { status: "joined", organizationId: invite.organization_id, organizationName };
    return { status: "invalid" };
  }

  /**
   * A member whose verified email is the invite's (Clerk's own flow joined them and the webhook did
   * not settle it): records the join against the invite, once. A failed email lookup only delays
   * it; the sweeper tries again.
   */
  private async settleMember(invite: InviteRow, actorId: string, membershipId: string): Promise<boolean> {
    try {
      if (!this.deps.upstream || !(await this.holdsInviteEmail(invite, actorId))) return false;
    } catch (error: unknown) {
      console.warn("[team] email lookup for a joined member failed", error instanceof Error ? error.name : "UnknownError");
      return false;
    }
    return this.deps.db.transaction().execute(async (trx) => {
      await lockMembershipProjection(trx, invite.organization_id);
      return recordEmailInviteJoin(trx, {
        organizationId: invite.organization_id, actorId, membershipId, emails: [invite.email_lower!], now: this.now(),
      });
    });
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
        // A removal still owed to Clerk would delete the membership this join relies on.
        if (await membershipIsQuarantined(trx, { organizationId: invite.organization_id, actorId })) throw new RollbackSignal({ status: "pending", organizationName });
        // An email invite already holds its place (pending invites count); a link takes a new one.
        if (invite.kind === "link" && (await orgSeatsTaken(trx, invite.organization_id)) >= TEAM_MAX_MEMBERS) {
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
            // A new try: its own attempt budget, first claim and request time (the failed try settled its Clerk side).
            .doUpdateSet({ state, attempts: 0, first_claimed_at: null, member_at_first_claim: null, created_at: now, updated_at: now, revision: sql`organization_invite_redemptions.revision + 1` })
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

  /** Clerk membership, outside any transaction; then `finishJoin` decides whether the join stands. */
  private async completeUpstream(invite: InviteRow, actorId: string, organizationName: string): Promise<AcceptInviteResult> {
    if (!this.deps.upstream) return { status: "pending", organizationName };
    // Claim one attempt before calling Clerk: only while attempts remain, the invite is not revoked, and
    // no other caller claimed it within the lease. The sweeper never fails a row inside its lease, so a
    // seat cannot be returned while a Clerk call for it may still succeed. The first claim also records
    // its time and whether the projection already shows the person as a member; later claims keep both
    // (COALESCE), so a join that fails without knowing what Clerk did can still tell its own membership.
    //
    // One admission at a time per person and organization: a claim is also refused while a removal of
    // the person's membership is still owed to Clerk, and while another join of theirs here has
    // claimed and not ended. Claims for one person run one after another (advisory lock), and both
    // facts are read by the claiming statement itself, so two of a person's joins never have Clerk
    // calls open together. That is what lets a join that ends always queue its own cleanup.
    const now = this.now();
    const leaseStart = new Date(now.getTime() - CLAIM_LEASE_MS);
    const claimed = await this.deps.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`team-join-admission:${invite.organization_id}:${actorId}`}))`.execute(trx);
      await lockMembershipProjection(trx, invite.organization_id);
      if (await membershipIsQuarantined(trx, { organizationId: invite.organization_id, actorId })) return undefined;
      return trx.updateTable("organization_invite_redemptions")
        .set({
          attempts: sql`attempts + 1`,
          updated_at: now,
          first_claimed_at: sql`COALESCE(first_claimed_at, ${now})`,
          member_at_first_claim: sql`COALESCE(member_at_first_claim, EXISTS (
            SELECT 1 FROM organization_memberships m
            WHERE m.organization_id = ${invite.organization_id} AND m.actor_id = ${actorId} AND m.state = 'active'))`,
        })
        .where("invite_id", "=", invite.invite_id).where("actor_id", "=", actorId).where("state", "=", "awaiting_upstream")
        .where("attempts", "<", UPSTREAM_MAX_ATTEMPTS)
        .where((eb) => eb.or([eb("attempts", "=", 0), eb("updated_at", "<=", leaseStart)]))
        .where((eb) => eb.exists(eb.selectFrom("organization_invites").select("invite_id")
          .where("invite_id", "=", invite.invite_id).where("state", "<>", "revoked")))
        // Of two joins that had both claimed before this rule, the earlier first claim goes on.
        .where(sql<boolean>`NOT EXISTS (
          SELECT 1 FROM organization_invite_redemptions o JOIN organization_invites oi ON oi.invite_id = o.invite_id
          WHERE oi.organization_id = ${invite.organization_id} AND o.actor_id = ${actorId} AND o.invite_id <> organization_invite_redemptions.invite_id
            AND o.state = 'awaiting_upstream' AND o.attempts > 0
            AND (organization_invite_redemptions.first_claimed_at IS NULL
              OR (o.first_claimed_at, o.invite_id) < (organization_invite_redemptions.first_claimed_at, organization_invite_redemptions.invite_id)))`)
        .returning("attempts")
        .executeTakeFirst();
    });
    if (!claimed) return { status: "pending", organizationName };
    let answer: { created: boolean; membershipId: string };
    try {
      answer = await this.deps.upstream.createMembership(invite.organization_id, actorId, invite.role);
    } catch (error: unknown) {
      console.warn("[team] Clerk membership failed", error instanceof Error ? error.name : "UnknownError");
      return { status: "pending", organizationName };
    }
    const outcome = await this.finishJoin(invite, actorId, answer);
    if (outcome === "wait") return { status: "pending", organizationName };
    if (outcome === "ended") return { status: "invalid" };
    await this.deps.reconcileOrganization?.(invite.organization_id).catch((error: unknown) => {
      console.warn("[team] projection refresh after join failed", error instanceof Error ? error.name : "UnknownError");
    });
    return { status: "joined", organizationId: invite.organization_id, organizationName };
  }

  /**
   * Runs after Clerk has the membership (`created`: this join's own call made it). One transaction,
   * under the org lock and the invite row lock that revoke also takes, decides whether the join
   * stands. It stands only while the redemption still waits on Clerk and the invite is not revoked:
   * then it is joined on that one membership (its Clerk id is stored) and the invite's teams are
   * applied. Otherwise nothing is applied, the seat goes back, and a membership this join created
   * is queued for removal by its id. "wait": a removal of this person's membership is still owed
   * to Clerk, so the join stays waiting and is retried after it.
   */
  private async finishJoin(invite: InviteRow, actorId: string, answer: { created: boolean; membershipId: string }): Promise<"joined" | "ended" | "wait"> {
    const now = this.now();
    const outcome = await this.deps.db.transaction().execute(async (trx) => {
      await lockOrganizationSeats(trx, invite.organization_id);
      await lockMembershipProjection(trx, invite.organization_id);
      const current = await trx.selectFrom("organization_invites").select("state").where("invite_id", "=", invite.invite_id).forUpdate().executeTakeFirst();
      const row = await trx.selectFrom("organization_invite_redemptions").select(["state", "first_claimed_at", "member_at_first_claim"])
        .where("invite_id", "=", invite.invite_id).where("actor_id", "=", actorId).forUpdate().executeTakeFirst();
      const quarantined = await membershipIsQuarantined(trx, { organizationId: invite.organization_id, actorId });
      if (row?.state === "joined") return quarantined ? "wait" as const : "joined" as const;
      const waiting = row?.state === "awaiting_upstream";
      if (waiting && current && current.state !== "revoked") {
        if (quarantined) return "wait" as const;
        if (!row.first_claimed_at && await trx.selectFrom("organization_invite_redemptions as r")
          .innerJoin("organization_invites as i", "i.invite_id", "r.invite_id").select("r.invite_id")
          .where("i.organization_id", "=", invite.organization_id).where("r.actor_id", "=", actorId)
          .where("r.invite_id", "<>", invite.invite_id).where("r.state", "=", "awaiting_upstream")
          .where("r.first_claimed_at", "is not", null).where("r.member_at_first_claim", "=", false).limit(1).executeTakeFirst()) return "wait" as const;
        await trx.updateTable("organization_invite_redemptions").set({ state: "joined", membership_id: answer.membershipId, updated_at: now, revision: sql`revision + 1` })
          .where("invite_id", "=", invite.invite_id).where("actor_id", "=", actorId).execute();
        await startFdeEngagement(trx, invite, actorId);
        await applyInviteTeams(trx, invite, actorId, answer.membershipId, now);
        // The person joined through Matrix; Clerk's own emailed invitation must not stay usable.
        if (invite.kind !== "link" && invite.clerk_invitation_id) {
          await enqueueClerkCleanup(trx, { organizationId: invite.organization_id, kind: "revoke_invitation", targetId: invite.clerk_invitation_id, inviteId: invite.invite_id, now });
        }
        return "joined" as const;
      }
      if (waiting) {
        await trx.updateTable("organization_invite_redemptions").set({ state: "failed", updated_at: now, revision: sql`revision + 1` })
          .where("invite_id", "=", invite.invite_id).where("actor_id", "=", actorId).execute();
        // The invite is revoked, so the returned seat never reopens it.
        await returnSeat(trx, invite.invite_id, false);
      }
      // A creation response gives exact provenance. An earlier lost response leaves only an
      // uncertain claim, which also needs quarantine.
      if (answer.created) await queueMembershipRemoval(trx, invite, actorId, { certain: true, membershipId: answer.membershipId }, now);
      else if (row && waiting) await queueMembershipRemoval(trx, invite, actorId, { certain: false, firstClaimedAt: row.first_claimed_at, memberAtFirstClaim: row.member_at_first_claim }, now);
      return "ended" as const;
    });
    await this.deps.cleanups?.run({ organizationId: invite.organization_id });
    return outcome;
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
   * Fallback for a membership webhook that never arrived (the webhook itself settles the invite,
   * `membership-hook.ts`): an active member whose projected email equals a pending email invite's.
   * Records the join, uses the invite up and applies its teams, once. Runs in the sweeper.
   */
  async settleProjectedEmailInvites(limit = 50): Promise<number> {
    const rows = await this.deps.db.selectFrom("organization_invites as i")
      .innerJoin("organization_memberships as m", (join) => join.onRef("m.organization_id", "=", "i.organization_id")
        .on("m.state", "=", "active").on("m.quarantined", "=", false))
      .selectAll("i").select("m.actor_id")
      .where("i.state", "=", "pending").where("i.kind", "<>", "link").where("i.expires_at", ">", this.now())
      .where(sql<boolean>`lower(m.email) = i.email_lower`)
      .limit(limit).execute();
    let settled = 0;
    for (const row of rows) {
      try {
        // The projection only finds candidates; Clerk confirms the membership and the verified address.
        const member = await this.currentMembership(row.organization_id, row.actor_id);
        if (member && member !== "unknown" && await this.settleMember(row, row.actor_id, member.membershipId)) settled += 1;
      } catch (error: unknown) {
        console.warn("[team] settling a projected email invite failed", error instanceof Error ? error.name : "UnknownError");
      }
    }
    return settled;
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
    const decided = await withSeatReturn(this.deps.db, async (trx, reopen) => {
      // Same lock order as revoke: the invite row before its redemptions (no deny/revoke deadlock).
      await lockInviteRow(trx, input.inviteId);
      const row = await trx.updateTable("organization_invite_redemptions")
        .set({ state: input.decision === "approve" ? "awaiting_upstream" : "denied", decided_by: input.decidedBy, updated_at: this.now(), revision: sql`revision + 1` })
        .where("invite_id", "=", input.inviteId).where("actor_id", "=", input.actorId).where("state", "=", "awaiting_approval")
        .where("revision", "=", input.revision)
        .where("updated_at", ">", new Date(this.now().getTime() - APPROVAL_REQUEST_TTL_MS))
        .returning("state")
        .executeTakeFirst();
      if (row && input.decision === "deny") await returnSeat(trx, input.inviteId, reopen);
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
    return sweepEach(overdue, "approval expiry", (row) => withSeatReturn(this.deps.db, async (trx, reopen) => {
      await lockInviteRow(trx, row.invite_id);
      const expired = await trx.updateTable("organization_invite_redemptions")
        .set({ state: "failed", updated_at: this.now(), revision: sql`revision + 1` })
        .where("invite_id", "=", row.invite_id).where("actor_id", "=", row.actor_id)
        .where("state", "=", "awaiting_approval").where("updated_at", "<=", deadline)
        .returning("actor_id").executeTakeFirst();
      if (!expired) return false;
      await returnSeat(trx, row.invite_id, reopen);
      await recordOrgAudit(trx, {
        organizationId: row.organization_id, actorKind: "system", actorId: PLATFORM_SUBJECT,
        action: "team.join.expired", subjectRef: row.invite_id, detail: { applicant: row.actor_id },
      });
      return true;
    }));
  }

  /**
   * Sweeper, in two passes so neither holds the other back. (1) Joins that must end (out of
   * attempts, or their invite was revoked) and whose last claim's lease is over are failed and
   * their seats returned. (2) Joins that may be retried now are retried, oldest first; while invite
   * links are off, link joins are left out of that query, so they cannot fill the batch.
   */
  async retryAwaitingUpstream(limit = 50): Promise<{ retried: number; failed: number }> {
    const leaseStart = new Date(this.now().getTime() - CLAIM_LEASE_MS);
    const waiting = () => this.deps.db.selectFrom("organization_invite_redemptions as r")
      .innerJoin("organization_invites as i", "i.invite_id", "r.invite_id")
      .innerJoin("organizations as o", "o.organization_id", "i.organization_id")
      .selectAll("i").select(["r.actor_id", "o.name as organization_name"])
      .where("r.state", "=", "awaiting_upstream").orderBy("r.updated_at").limit(limit);
    const each = <Row>(rows: Row[], step: (row: Row) => Promise<boolean>) => sweepEach(rows, "stuck join", step);
    const ending = await waiting().where("r.updated_at", "<=", leaseStart)
      .where((eb) => eb.or([eb("r.attempts", ">=", UPSTREAM_MAX_ATTEMPTS), eb("i.state", "=", "revoked")])).execute();
    const failed = await each(ending, async (row) => {
      const marked = await withSeatReturn(this.deps.db, async (trx, reopen) => {
        await lockMembershipProjection(trx, row.organization_id);
        await lockInviteRow(trx, row.invite_id);
        const updated = await trx.updateTable("organization_invite_redemptions")
          .set({ state: "failed", updated_at: this.now(), revision: sql`revision + 1` })
          .where("invite_id", "=", row.invite_id).where("actor_id", "=", row.actor_id).where("state", "=", "awaiting_upstream")
          .where("updated_at", "<=", leaseStart)
          .returning(["first_claimed_at", "member_at_first_claim"]).executeTakeFirst();
        if (!updated) return false;
        await returnSeat(trx, row.invite_id, reopen);
        // The join ends without knowing what its claimed Clerk calls did (a lost answer, or a stop
        // before the completion transaction). Its first claim is enough to start a review.
        await queueMembershipRemoval(trx, row, row.actor_id, { certain: false, firstClaimedAt: updated.first_claimed_at, memberAtFirstClaim: updated.member_at_first_claim }, this.now());
        return true;
      });
      if (marked) await this.deps.cleanups?.run({ organizationId: row.organization_id });
      return marked;
    });
    let due = waiting().where("r.attempts", "<", UPSTREAM_MAX_ATTEMPTS).where("i.state", "<>", "revoked")
      .where((eb) => eb.or([eb("r.attempts", "=", 0), eb("r.updated_at", "<=", leaseStart)]));
    if (!(await this.linksOn(PLATFORM_SUBJECT))) due = due.where("i.kind", "<>", "link");
    const retried = await each(await due.execute(), async (row) => {
      await this.completeUpstream(row, row.actor_id, row.organization_name);
      return true;
    });
    return { retried, failed };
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

/** An FDE invite starts the engagement in the same transaction as the join (spec 2789 D1). Safe to repeat. */
async function startFdeEngagement(trx: Kysely<TeamOrgDatabase>, invite: InviteRow, actorId: string) {
  if (invite.kind !== "fde") return;
  await FdeEngagements.recordJoin(trx as unknown as Kysely<FdeFleetDatabase>, { organizationId: invite.organization_id, fdeActorId: actorId });
}

/**
 * A failed join's cleanup obligation is durable even if another redemption is waiting.
 * A creation response supplies the exact id. For a lost response, a claim made before the
 * person had a projected membership is enough to quarantine, with provenance left unknown.
 */
async function queueMembershipRemoval(
  trx: Kysely<TeamOrgDatabase>,
  invite: Pick<InviteRow, "invite_id" | "organization_id">,
  actorId: string,
  evidence: { certain: true; membershipId: string } | { certain: false; firstClaimedAt: Date | null; memberAtFirstClaim: boolean | null },
  now: Date,
) {
  if (!evidence.certain && (!evidence.firstClaimedAt || evidence.memberAtFirstClaim !== false)) return;
  await enqueueClerkCleanup(trx, {
    organizationId: invite.organization_id, kind: "remove_membership", targetId: actorId, inviteId: invite.invite_id, now,
    ...(evidence.certain ? { membershipId: evidence.membershipId } : { createdSince: evidence.firstClaimedAt! }),
  });
}

/**
 * A person Clerk already made a member, who holds a live email invite to one of `emails` (their
 * verified addresses): in the caller's transaction the invite is used up, the join is recorded on
 * that membership and the invite's teams are applied. Returns whether such an invite was found.
 * Safe to repeat: a second call finds no pending invite.
 */
export async function recordEmailInviteJoin(trx: Kysely<TeamOrgDatabase>, input: { organizationId: string; actorId: string; membershipId: string; emails: readonly string[]; now: Date }): Promise<boolean> {
  if (input.emails.length === 0) return false;
  if (await membershipIsQuarantined(trx, input)) return false;
  const invite = await trx.selectFrom("organization_invites").selectAll()
    .where("organization_id", "=", input.organizationId).where("kind", "<>", "link").where("state", "=", "pending")
    .where("expires_at", ">", input.now).where("email_lower", "in", [...input.emails])
    .orderBy("created_at").limit(1).forUpdate().executeTakeFirst();
  if (!invite) return false;
  const recorded = await trx.insertInto("organization_invite_redemptions")
    .values({ invite_id: invite.invite_id, actor_id: input.actorId, state: "joined", membership_id: input.membershipId, created_at: input.now, updated_at: input.now })
    .onConflict((conflict) => conflict.columns(["invite_id", "actor_id"])
      .doUpdateSet({ state: "joined", membership_id: input.membershipId, updated_at: input.now, revision: sql`organization_invite_redemptions.revision + 1` })
      .where("organization_invite_redemptions.state", "=", "failed"))
    .returning("actor_id").executeTakeFirst();
  // No row: the person's own accept is already under way on this invite and will finish it.
  if (!recorded) return true;
  await trx.updateTable("organization_invites")
    .set({ use_count: sql`use_count + 1`, state: sql`CASE WHEN use_count + 1 >= max_uses THEN 'exhausted' ELSE state END`, revision: sql`revision + 1` })
    .where("invite_id", "=", invite.invite_id).execute();
  await startFdeEngagement(trx, invite, input.actorId);
  await applyInviteTeams(trx, invite, input.actorId, input.membershipId, input.now);
  return true;
}

/**
 * Adds the person to the invite's teams that still exist. Safe to repeat. The live team rows are
 * locked in id order first, as the direct add path does, so a team deleted at the same moment
 * either still gets the member before its delete clears them, or is seen as deleted.
 */
async function applyInviteTeams(trx: Kysely<TeamOrgDatabase>, invite: InviteRow, actorId: string, membershipId: string, now: Date) {
  if (invite.group_ids.length === 0) return;
  const live = await trx.selectFrom("organization_groups").select("group_id")
    .where("organization_id", "=", invite.organization_id).where("deleted_at", "is", null).where("group_id", "in", invite.group_ids)
    .orderBy("group_id").forUpdate().execute();
  if (live.length === 0) return;
  await trx.insertInto("organization_group_members")
    .values(live.map((group) => ({ group_id: group.group_id, actor_id: actorId, membership_id: membershipId, added_by: invite.created_by, added_at: now })))
    .onConflict((conflict) => conflict.columns(["group_id", "actor_id"])
      .doUpdateSet({ membership_id: membershipId, added_by: invite.created_by, added_at: now })
      .where(sql<boolean>`organization_group_members.membership_id IS DISTINCT FROM EXCLUDED.membership_id`))
    .execute();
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

/**
 * Gives a seat back. A used-up invite reopens only if it is in date and no replacement for the same
 * email is pending; with `reopen: false` it stays closed (used after a concurrent replacement won).
 */
async function returnSeat(trx: Kysely<TeamOrgDatabase>, inviteId: string, reopen = true) {
  await trx.updateTable("organization_invites")
    .set({
      use_count: sql`greatest(use_count - 1, 0)`,
      state: reopen
        ? sql`CASE WHEN state = 'exhausted' AND expires_at > now() AND NOT EXISTS (
            SELECT 1 FROM organization_invites other
            WHERE other.organization_id = organization_invites.organization_id AND other.state = 'pending'
              AND other.email_lower = organization_invites.email_lower AND other.invite_id <> organization_invites.invite_id
          ) THEN 'pending' ELSE state END`
        : sql`state`,
      revision: sql`revision + 1`,
    })
    .where("invite_id", "=", inviteId)
    .execute();
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "23505";
}

/** Runs a seat-returning step; if a replacement invite took the email meanwhile, repeats it with the invite kept closed. */
async function withSeatReturn<T>(db: Kysely<TeamOrgDatabase>, step: (trx: Kysely<TeamOrgDatabase>, reopen: boolean) => Promise<T>): Promise<T> {
  try {
    return await db.transaction().execute((trx) => step(trx, true));
  } catch (error: unknown) {
    if (!isUniqueViolation(error)) throw error;
    return db.transaction().execute((trx) => step(trx, false));
  }
}
