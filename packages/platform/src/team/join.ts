/**
 * Invite acceptance (spec 2789 R-14..R-17, §11; layer A3).
 *
 * - The code is looked up by its SHA-256 only.
 * - A seat is taken with one conditional UPDATE (`use_count < max_uses AND
 *   state = 'pending'`), in the same transaction as the redemption row, so the
 *   last seat has exactly one winner and a replayed accept takes no second seat.
 * - Clerk is called outside the transaction. If it fails, the redemption stays
 *   `awaiting_upstream`; the sweeper retries 5 times, then marks it `failed` and
 *   returns the seat in one transaction.
 * - Email and FDE invites need a verified Clerk email equal to the invite's.
 */
import { randomUUID } from "node:crypto";
import type { AcceptInviteResult, InviteLanding } from "@matrix-os/contracts";
import { sql, type Kysely, type Selectable } from "kysely";
import type { OrganizationInvitesTable, TeamOrgDatabase, TeamRedemptionState } from "./database.js";
import { recordOrgAudit } from "./audit.js";
import { TeamOrgError } from "./http.js";
import { hashInviteCode } from "./invite-codes.js";
import { FdeEngagements } from "../fde-fleet/engagements.js";
import type { FdeFleetDatabase } from "../fde-fleet/database.js";

export const UPSTREAM_MAX_ATTEMPTS = 5;
/** A claimed Clerk attempt (10 s timeout) owns its row for this long. */
export const CLAIM_LEASE_MS = 60_000;
export const NEW_INVITE_REQUESTS_PER_HOUR = 3;
const HOUR_MS = 60 * 60_000;
const NEW_INVITE_REQUEST_TTL_MS = 7 * 24 * HOUR_MS;

export interface JoinUpstream {
  createMembership(organizationId: string, actorId: string, role: "org:admin" | "org:member"): Promise<void>;
  listVerifiedEmails(actorId: string): Promise<string[]>;
  revokeInvitation(organizationId: string, invitationId: string): Promise<void>;
}

export interface TeamJoinDeps {
  db: Kysely<TeamOrgDatabase>;
  upstream?: JoinUpstream;
  now?: () => Date;
  resolveInviterName?(actorId: string): Promise<string | null>;
  /** Refreshes the membership projection after Clerk accepted (best effort). */
  reconcileOrganization?(organizationId: string): Promise<void>;
  /** swarm-stub: WS-4 InboxSource (org admins). Called after a new-invite request is stored. */
  notifyNewInviteRequest?(input: { organizationId: string; requestId: string }): Promise<void>;
}

type InviteRow = Selectable<OrganizationInvitesTable>;

class RollbackSignal extends Error {
  constructor(readonly result: AcceptInviteResult) {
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

  async landing(code: string): Promise<InviteLanding> {
    const invite = await this.findByCode(code);
    if (!invite || invite.organization_lifecycle !== "active") return { state: "invalid" };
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
    const organizationName = invite.organization_name;
    const member = await this.deps.db.selectFrom("organization_memberships").select("actor_id")
      .where("organization_id", "=", invite.organization_id).where("actor_id", "=", actorId).where("state", "=", "active")
      .executeTakeFirst();
    const existing = await this.redemption(invite.invite_id, actorId);
    if (member) {
      // Already a member (Clerk agrees): finish a join that was only waiting on Clerk. A join waiting for
      // an admin stays waiting, so its teams are never applied without approval.
      if (existing?.state === "awaiting_upstream") await this.markJoined(invite, actorId);
      return { status: "joined", organizationId: invite.organization_id, organizationName };
    }
    if (existing) return this.resumeExisting(invite, actorId, existing.state, organizationName);
    if (!this.live(invite)) return { status: "invalid" };
    if (invite.kind !== "link") {
      if (!this.deps.upstream) throw new TeamOrgError("unavailable", "Invites unavailable");
      const emails = await this.deps.upstream.listVerifiedEmails(actorId);
      if (!invite.email_lower || !emails.includes(invite.email_lower)) return { status: "email_mismatch" };
    }
    const initial: TeamRedemptionState = invite.kind === "link" && invite.require_approval ? "awaiting_approval" : "awaiting_upstream";
    try {
      await this.deps.db.transaction().execute(async (trx) => {
        const inserted = await trx.insertInto("organization_invite_redemptions")
          .values({ invite_id: invite.invite_id, actor_id: actorId, state: initial, created_at: this.now(), updated_at: this.now() })
          .onConflict((conflict) => conflict.columns(["invite_id", "actor_id"]).doNothing())
          .returning("actor_id")
          .executeTakeFirst();
        // A concurrent accept by the same actor already took the seat.
        if (!inserted) return;
        const seat = await trx.updateTable("organization_invites")
          .set({
            use_count: sql`use_count + 1`,
            state: sql`CASE WHEN use_count + 1 >= max_uses THEN 'exhausted' ELSE state END`,
            revision: sql`revision + 1`,
          })
          .where("invite_id", "=", invite.invite_id).where("state", "=", "pending")
          .where("expires_at", ">", this.now()).where(sql<boolean>`use_count < max_uses`)
          .returning("use_count")
          .executeTakeFirst();
        if (!seat) throw new RollbackSignal({ status: "invalid" });
      });
    } catch (error: unknown) {
      if (error instanceof RollbackSignal) return error.result;
      throw error;
    }
    const current = await this.redemption(invite.invite_id, actorId);
    return this.resumeExisting(invite, actorId, current?.state ?? initial, organizationName);
  }

  private async resumeExisting(invite: InviteRow, actorId: string, state: TeamRedemptionState, organizationName: string): Promise<AcceptInviteResult> {
    if (state === "joined") return { status: "joined", organizationId: invite.organization_id, organizationName };
    if (state === "awaiting_approval") return { status: "awaiting_approval", organizationName };
    if (state === "awaiting_upstream") return this.completeUpstream(invite, actorId, organizationName);
    if (state === "failed") return { status: "failed" };
    return { status: "invalid" };
  }

  /** Clerk membership, outside any transaction; then joined + invite groups in one transaction. */
  private async completeUpstream(invite: InviteRow, actorId: string, organizationName: string): Promise<AcceptInviteResult> {
    if (!this.deps.upstream) return { status: "pending", organizationName };
    // Claim one attempt before calling Clerk: only while attempts remain, the invite is not revoked, and
    // no other caller claimed it within the lease. The sweeper never fails a row inside its lease, so a
    // seat cannot be returned while a Clerk call for it may still succeed.
    const leaseStart = new Date(this.now().getTime() - CLAIM_LEASE_MS);
    const claimed = await this.deps.db.updateTable("organization_invite_redemptions")
      .set({ attempts: sql`attempts + 1`, updated_at: this.now() })
      .where("invite_id", "=", invite.invite_id).where("actor_id", "=", actorId).where("state", "=", "awaiting_upstream")
      .where("attempts", "<", UPSTREAM_MAX_ATTEMPTS)
      .where((eb) => eb.or([eb("attempts", "=", 0), eb("updated_at", "<=", leaseStart)]))
      .where((eb) => eb.exists(eb.selectFrom("organization_invites").select("invite_id")
        .where("invite_id", "=", invite.invite_id).where("state", "<>", "revoked")))
      .returning("attempts")
      .executeTakeFirst();
    if (!claimed) return { status: "pending", organizationName };
    try {
      await this.deps.upstream.createMembership(invite.organization_id, actorId, invite.role);
    } catch (error: unknown) {
      console.warn("[team] Clerk membership failed", error instanceof Error ? error.name : "UnknownError");
      return { status: "pending", organizationName };
    }
    await this.markJoined(invite, actorId);
    if (invite.kind !== "link" && invite.clerk_invitation_id) {
      await this.deps.upstream.revokeInvitation(invite.organization_id, invite.clerk_invitation_id).catch((error: unknown) => {
        console.warn("[team] Clerk invitation cleanup failed", error instanceof Error ? error.name : "UnknownError");
      });
    }
    await this.deps.reconcileOrganization?.(invite.organization_id).catch((error: unknown) => {
      console.warn("[team] projection refresh after join failed", error instanceof Error ? error.name : "UnknownError");
    });
    return { status: "joined", organizationId: invite.organization_id, organizationName };
  }

  private async markJoined(invite: InviteRow, actorId: string) {
    await this.deps.db.transaction().execute(async (trx) => {
      await trx.updateTable("organization_invite_redemptions")
        .set({ state: "joined", updated_at: this.now() })
        .where("invite_id", "=", invite.invite_id).where("actor_id", "=", actorId)
        .where("state", "in", ["awaiting_upstream", "awaiting_approval"])
        .execute();
      // An FDE invite starts the engagement in the same transaction as the join (spec 2789 D1).
      if (invite.kind === "fde") {
        await FdeEngagements.recordJoin(trx as unknown as Kysely<FdeFleetDatabase>, { organizationId: invite.organization_id, fdeActorId: actorId });
      }
      if (invite.group_ids.length === 0) return;
      const live = await trx.selectFrom("organization_groups").select("group_id")
        .where("organization_id", "=", invite.organization_id).where("deleted_at", "is", null).where("group_id", "in", invite.group_ids)
        .execute();
      if (live.length === 0) return;
      await trx.insertInto("organization_group_members")
        .values(live.map((group) => ({ group_id: group.group_id, actor_id: actorId, added_by: invite.created_by, added_at: this.now() })))
        .onConflict((conflict) => conflict.columns(["group_id", "actor_id"]).doNothing())
        .execute();
    });
  }

  private async redemption(inviteId: string, actorId: string) {
    return this.deps.db.selectFrom("organization_invite_redemptions").select(["state", "attempts"])
      .where("invite_id", "=", inviteId).where("actor_id", "=", actorId).executeTakeFirst();
  }

  /** Admin decision on a link join waiting for approval; applies once. Deny returns the seat. */
  async decide(input: { organizationId: string; inviteId: string; actorId: string; decision: "approve" | "deny"; decidedBy: string }): Promise<AcceptInviteResult> {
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
        .set({ state: input.decision === "approve" ? "awaiting_upstream" : "denied", decided_by: input.decidedBy, updated_at: this.now() })
        .where("invite_id", "=", input.inviteId).where("actor_id", "=", input.actorId).where("state", "=", "awaiting_approval")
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

  /** Sweeper: retries Clerk for stuck redemptions; after 5 attempts fails them and returns the seat. */
  async retryAwaitingUpstream(limit = 50): Promise<{ retried: number; failed: number }> {
    const stuck = await this.deps.db.selectFrom("organization_invite_redemptions as r")
      .innerJoin("organization_invites as i", "i.invite_id", "r.invite_id")
      .innerJoin("organizations as o", "o.organization_id", "i.organization_id")
      .selectAll("i").select(["r.actor_id", "r.attempts", "o.name as organization_name"])
      .where("r.state", "=", "awaiting_upstream")
      .orderBy("r.updated_at")
      .limit(limit)
      .execute();
    let retried = 0;
    let failed = 0;
    for (const row of stuck) {
      // One bad row is logged and skipped; it never stops the rest of the sweep.
      try {
        if (Number(row.attempts) >= UPSTREAM_MAX_ATTEMPTS || row.state === "revoked") {
          const leaseStart = new Date(this.now().getTime() - CLAIM_LEASE_MS);
          const marked = await withSeatReturn(this.deps.db, async (trx, reopen) => {
            await lockInviteRow(trx, row.invite_id);
            const updated = await trx.updateTable("organization_invite_redemptions")
              .set({ state: "failed", updated_at: this.now() })
              .where("invite_id", "=", row.invite_id).where("actor_id", "=", row.actor_id).where("state", "=", "awaiting_upstream")
              .where("updated_at", "<=", leaseStart)
              .returning("actor_id").executeTakeFirst();
            if (updated) await returnSeat(trx, row.invite_id, reopen);
            return Boolean(updated);
          });
          if (marked) failed += 1;
          continue;
        }
        await this.completeUpstream(row, row.actor_id, row.organization_name);
        retried += 1;
      } catch (error: unknown) {
        console.warn("[team] stuck join sweep failed for one row", error instanceof Error ? error.name : "UnknownError");
      }
    }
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
