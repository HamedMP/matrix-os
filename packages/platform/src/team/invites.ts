/**
 * Organization invites (spec 2789 R-11..R-13, R-17; layer A2).
 *
 * Email invites: rows are written in one transaction (cap checks, partial
 * unique pending email), then each Clerk invitation is created outside the
 * transaction with `redirect_url` = the join page. A Clerk failure leaves the
 * row pending with no Clerk id; the list shows it as "Not sent" and Resend
 * retries. Link invites never touch Clerk until acceptance (A3).
 *
 * Revoke takes effect at once (security first). Undo restores the same row
 * within TEAM_INVITE_UNDO_WINDOW_MS, revision-checked and only if unused.
 *
 * A Clerk invitation that must be revoked (revoke, resend, a late send) is
 * queued in the same transaction as the Matrix change and retried until Clerk
 * accepts it (`clerk-cleanups.ts`), so a Clerk outage never leaves it live.
 *
 * `lockOrganizationSeats` is the one org-level lock for every step that takes a
 * place in the organization: creating or restoring an invite here and
 * redeeming one in `join.ts`. Lock order: this lock, the invite row, redemptions.
 */
import { randomUUID } from "node:crypto";
import {
  TEAM_INVITE_UNDO_WINDOW_MS,
  TEAM_MAX_MEMBERS,
  TEAM_PENDING_INVITES_PER_ORG,
  type CreateEmailInvitesInput,
  type CreateInviteLinkInput,
  type OrganizationInvite,
  type TeamInviteStatus,
} from "@matrix-os/contracts";
import { sql, type Kysely, type Selectable } from "kysely";
import type { OrganizationInvitesTable, TeamOrgDatabase } from "./database.js";
import type { TeamGroups } from "./groups.js";
import { recordOrgAudit } from "./audit.js";
import { enqueueClerkCleanup, type ClerkCleanups } from "./clerk-cleanups.js";
import { lockMembershipProjection, queueMembershipReview } from "./membership-reviews.js";
import { TeamOrgError } from "./http.js";
import { generateInviteCode, hashInviteCode, inviteLinkLabel, joinUrl } from "./invite-codes.js";

export const EMAIL_INVITE_TTL_MS = 30 * 24 * 60 * 60_000;
/** Closed invites (revoked, expired, used up) shown after the pending ones. */
export const INVITE_HISTORY_LIMIT = 100;
const DAY_MS = 24 * 60 * 60_000;

/** Clerk side of email invites. Implemented by `ClerkOrganizationUpstreamClient`. */
export interface TeamInviteUpstream {
  createInvitation(input: { organizationId: string; emailAddress: string; role: "org:admin" | "org:member"; redirectUrl: string }): Promise<{ invitationId: string }>;
  revokeInvitation(organizationId: string, invitationId: string): Promise<void>;
}

type InviteRow = Selectable<OrganizationInvitesTable>;
interface RedemptionCounts { joined: number; waiting: number }

export interface TeamInvitesDeps {
  db: Kysely<TeamOrgDatabase>;
  groups: Pick<TeamGroups, "liveGroupIds">;
  upstream?: TeamInviteUpstream;
  /** Sends queued Clerk revokes right after the commit that queued them; the sweeper retries. */
  cleanups?: Pick<ClerkCleanups, "run">;
  appOrigin: string;
  now?: () => Date;
}

export class TeamInvites {
  private readonly now: () => Date;
  constructor(private readonly deps: TeamInvitesDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * Every pending invite (capped by TEAM_PENDING_INVITES_PER_ORG, so all stay reachable) plus the
   * most recent INVITE_HISTORY_LIMIT closed ones for context.
   */
  async list(organizationId: string, organizationSlug: string): Promise<OrganizationInvite[]> {
    const [pending, history] = await Promise.all([
      this.deps.db.selectFrom("organization_invites").selectAll()
        .where("organization_id", "=", organizationId).where("state", "=", "pending")
        .orderBy("created_at", "desc").limit(TEAM_PENDING_INVITES_PER_ORG).execute(),
      this.deps.db.selectFrom("organization_invites").selectAll()
        .where("organization_id", "=", organizationId).where("state", "<>", "pending")
        .orderBy("created_at", "desc").limit(INVITE_HISTORY_LIMIT).execute(),
    ]);
    return this.toInvites([...pending, ...history].sort((a, b) => b.created_at.getTime() - a.created_at.getTime()), organizationSlug);
  }

  /** One invite by id (mutation results never depend on the list's window). */
  async getInvite(organizationId: string, organizationSlug: string, inviteId: string): Promise<OrganizationInvite | null> {
    const row = await this.get(organizationId, inviteId);
    return row ? (await this.toInvites([row], organizationSlug))[0]! : null;
  }

  private async toInvites(rows: InviteRow[], organizationSlug: string): Promise<OrganizationInvite[]> {
    const counts = await this.redemptionCounts(rows.map((row) => row.invite_id));
    const now = this.now();
    return rows.map((row) => toInvite(row, counts.get(row.invite_id) ?? { joined: 0, waiting: 0 }, organizationSlug, now));
  }

  private async mustGetInvite(organizationId: string, organizationSlug: string, inviteId: string): Promise<OrganizationInvite> {
    const invite = await this.getInvite(organizationId, organizationSlug, inviteId);
    if (!invite) throw new TeamOrgError("unavailable", "Invites unavailable");
    return invite;
  }

  async createEmailInvites(input: CreateEmailInvitesInput & { organizationId: string; organizationSlug: string; actorId: string }): Promise<OrganizationInvite[]> {
    if (!this.deps.upstream) throw new TeamOrgError("unavailable", "Invites unavailable");
    await this.requireGroups(input.organizationId, input.groupIds);
    const emails = input.emailAddresses.map((email) => email.trim().toLowerCase());
    const now = this.now();
    const created = await this.deps.db.transaction().execute(async (trx) => {
      await lockOrganizationSeats(trx, input.organizationId);
      await assertCapacity(trx, input.organizationId, emails.length, emails.length, now);
      const existingMembers = await trx.selectFrom("organization_memberships").select("email")
        .where("organization_id", "=", input.organizationId).where("state", "=", "active").where("quarantined", "=", false)
        .where(sql`lower(email)`, "in", emails).execute();
      if (existingMembers.length > 0) throw new TeamOrgError("conflict", "Already a member");
      const rows = emails.map((email) => {
        const code = generateInviteCode();
        return {
          code,
          row: {
            invite_id: randomUUID(),
            organization_id: input.organizationId,
            kind: input.kind === "fde" ? "fde" as const : "email" as const,
            email_lower: email,
            code_hash: hashInviteCode(code),
            code_preview: code.slice(0, 4),
            // An FDE always joins as a member; the engagement, not the role, grants fleet rights.
            role: input.kind === "fde" ? "org:member" as const : input.role,
            group_ids: [...input.groupIds],
            max_uses: 1,
            state: "pending" as const,
            created_by: input.actorId,
            created_at: now,
            expires_at: new Date(now.getTime() + EMAIL_INVITE_TTL_MS),
          },
        };
      });
      try {
        await trx.insertInto("organization_invites").values(rows.map((entry) => entry.row)).execute();
        for (const entry of rows) {
          await recordOrgAudit(trx, { organizationId: input.organizationId, actorId: input.actorId, action: "team.invite.created", subjectRef: entry.row.invite_id, detail: { role: entry.row.role, groups: input.groupIds.length } });
        }
      } catch (error: unknown) {
        if (isUniqueViolation(error)) throw new TeamOrgError("conflict", "Already invited");
        throw error;
      }
      return rows;
    });
    // Clerk calls run outside the transaction; each one is independent.
    for (const entry of created) await this.deliver(entry.row.invite_id, input.organizationId, entry.row.email_lower, entry.row.role, entry.code);
    return Promise.all(created.map((entry) => this.mustGetInvite(input.organizationId, input.organizationSlug, entry.row.invite_id)));
  }

  async createLink(input: CreateInviteLinkInput & { organizationId: string; organizationSlug: string; actorId: string }): Promise<{ invite: OrganizationInvite; url: string }> {
    await this.requireGroups(input.organizationId, input.groupIds);
    const now = this.now();
    const code = generateInviteCode();
    const inviteId = randomUUID();
    await this.deps.db.transaction().execute(async (trx) => {
      await lockOrganizationSeats(trx, input.organizationId);
      await assertCapacity(trx, input.organizationId, 1, 0, now);
      await trx.insertInto("organization_invites").values({
        invite_id: inviteId,
        organization_id: input.organizationId,
        kind: "link",
        email_lower: null,
        code_hash: hashInviteCode(code),
        code_preview: code.slice(0, 4),
        role: input.role,
        group_ids: [...input.groupIds],
        require_approval: input.requireApproval,
        max_uses: input.maxUses,
        state: "pending",
        created_by: input.actorId,
        created_at: now,
        expires_at: new Date(now.getTime() + input.expiresInDays * DAY_MS),
      }).execute();
      await recordOrgAudit(trx, { organizationId: input.organizationId, actorId: input.actorId, action: "team.invite_link.created", subjectRef: inviteId, detail: { role: input.role, maxUses: input.maxUses, requireApproval: input.requireApproval, expiresInDays: input.expiresInDays } });
    });
    return { invite: await this.mustGetInvite(input.organizationId, input.organizationSlug, inviteId), url: joinUrl(this.deps.appOrigin, code) };
  }

  /** Revokes at once. Returns the new revision for Undo. A second revoke is a no-op. */
  async revoke(input: { organizationId: string; inviteId: string; actorId: string }): Promise<{ revision: number }> {
    const row = await this.deps.db.transaction().execute(async (trx) => {
      await lockMembershipProjection(trx, input.organizationId);
      // Lock order on every path that touches both: the invite row first, then its redemptions.
      const revoked = await trx.updateTable("organization_invites")
        .set({ state: "revoked", revoked_at: this.now(), revision: sql`revision + 1` })
        .where("invite_id", "=", input.inviteId).where("organization_id", "=", input.organizationId).where("state", "in", ["pending", "exhausted"])
        .returning(["revision", "clerk_invitation_id"])
        .executeTakeFirst();
      // Joins still waiting on an admin end with the invite. A join whose Clerk call is open is ended
      // when that call answers (join.ts `finishJoin` reads this state under the row lock); one that
      // never claimed is failed by the sweeper (claims refuse a revoked invite).
      if (revoked) {
        const projected = await trx.selectFrom("organization_invite_redemptions as r")
          .innerJoin("organization_memberships as m", (join) => join.onRef("m.actor_id", "=", "r.actor_id").on("m.organization_id", "=", input.organizationId))
          .select("r.actor_id").where("r.invite_id", "=", input.inviteId).where("r.state", "=", "awaiting_upstream")
          .where("r.member_at_first_claim", "=", false).where("m.state", "=", "active").execute();
        for (const { actor_id: actorId } of projected) {
          await queueMembershipReview(trx, { ...input, actorId, now: this.now(), needsReview: true });
        }
        await trx.updateTable("organization_invite_redemptions").set({ state: "denied", updated_at: this.now(), revision: sql`revision + 1` })
          .where("invite_id", "=", input.inviteId).where("state", "=", "awaiting_approval").execute();
        if (revoked.clerk_invitation_id) {
          await enqueueClerkCleanup(trx, { organizationId: input.organizationId, kind: "revoke_invitation", targetId: revoked.clerk_invitation_id, inviteId: input.inviteId, now: this.now() });
        }
        await recordOrgAudit(trx, { organizationId: input.organizationId, actorId: input.actorId, action: "team.invite.revoked", subjectRef: input.inviteId });
      }
      return revoked;
    });
    // Also on a repeated revoke: a Clerk revoke that failed earlier is tried again now.
    await this.deps.cleanups?.run({ organizationId: input.organizationId });
    if (row) return { revision: Number(row.revision) };
    const existing = await this.get(input.organizationId, input.inviteId);
    if (!existing) throw new TeamOrgError("not_found", "Invite not found");
    return { revision: Number(existing.revision) };
  }

  /** Flips the same invite back to pending, once, inside the undo window and only if unused. */
  async undoRevoke(input: { organizationId: string; organizationSlug: string; inviteId: string; revision: number; actorId: string }): Promise<OrganizationInvite> {
    const windowStart = new Date(this.now().getTime() - TEAM_INVITE_UNDO_WINDOW_MS);
    // An email invite's Clerk copy was revoked, so it gets a fresh code and a fresh Clerk
    // invitation; a link keeps its code because people already hold it.
    const freshCode = generateInviteCode();
    let row: InviteRow | undefined;
    try {
      row = await this.deps.db.transaction().execute(async (trx) => {
        // Restoring adds a pending invite (and an email seat): same lock and caps as creating one.
        await lockOrganizationSeats(trx, input.organizationId);
        const target = await trx.selectFrom("organization_invites").select("kind")
          .where("invite_id", "=", input.inviteId).where("organization_id", "=", input.organizationId).executeTakeFirst();
        if (!target) return undefined;
        await assertCapacity(trx, input.organizationId, 1, target.kind === "link" ? 0 : 1, this.now());
        return trx.updateTable("organization_invites")
        .set({
          state: "pending",
          revoked_at: null,
          revision: sql`revision + 1`,
          code_hash: sql`CASE WHEN kind = 'link' THEN code_hash ELSE ${hashInviteCode(freshCode)}::bytea END`,
          code_preview: sql`CASE WHEN kind = 'link' THEN code_preview ELSE ${freshCode.slice(0, 4)} END`,
          clerk_invitation_id: sql`CASE WHEN kind = 'link' THEN clerk_invitation_id ELSE NULL END`,
        })
        .where("invite_id", "=", input.inviteId).where("organization_id", "=", input.organizationId)
        .where("state", "=", "revoked").where("revision", "=", input.revision)
        .where("use_count", "=", 0).where("revoked_at", ">=", windowStart)
        .returningAll()
        .executeTakeFirst()
        .then(async (restored) => {
          if (restored) await recordOrgAudit(trx, { organizationId: input.organizationId, actorId: input.actorId, action: "team.invite.restored", subjectRef: input.inviteId });
          return restored;
        });
      });
    } catch (error: unknown) {
      // Another pending invite for the same email appeared in the meantime.
      if (isUniqueViolation(error)) throw new TeamOrgError("conflict", "Changed elsewhere");
      throw error;
    }
    if (!row) throw new TeamOrgError("conflict", "Changed elsewhere");
    if (row.kind !== "link" && row.email_lower) {
      await this.deliver(row.invite_id, input.organizationId, row.email_lower, row.role, freshCode);
    }
    return this.mustGetInvite(input.organizationId, input.organizationSlug, row.invite_id);
  }

  /** Email invites: expire the old row and issue a fresh one with a new code in one transaction. */
  async resend(input: { organizationId: string; organizationSlug: string; inviteId: string; actorId: string }): Promise<OrganizationInvite> {
    const now = this.now();
    const code = generateInviteCode();
    const replacementId = randomUUID();
    const previous = await this.deps.db.transaction().execute(async (trx) => {
      await lockOrganizationSeats(trx, input.organizationId);
      const before = await trx.selectFrom("organization_invites").select("state")
        .where("invite_id", "=", input.inviteId).where("organization_id", "=", input.organizationId).executeTakeFirst();
      // Replacing a pending invite keeps the count; resending an expired one adds a pending invite and a seat.
      if (before && before.state !== "pending") await assertCapacity(trx, input.organizationId, 1, 1, now);
      const old = await trx.updateTable("organization_invites")
        .set({ state: "expired", revision: sql`revision + 1` })
        .where("invite_id", "=", input.inviteId).where("organization_id", "=", input.organizationId)
        .where("kind", "in", ["email", "fde"]).where("state", "in", ["pending", "expired"])
        .returningAll().executeTakeFirst();
      if (!old || !old.email_lower) throw new TeamOrgError("not_found", "Invite not found");
      try {
        await trx.insertInto("organization_invites").values({
          invite_id: replacementId,
          organization_id: input.organizationId,
          kind: old.kind,
          email_lower: old.email_lower,
          code_hash: hashInviteCode(code),
          code_preview: code.slice(0, 4),
          role: old.role,
          group_ids: old.group_ids,
          max_uses: 1,
          state: "pending",
          created_by: input.actorId,
          created_at: now,
          expires_at: new Date(now.getTime() + EMAIL_INVITE_TTL_MS),
        }).execute();
      } catch (error: unknown) {
        if (isUniqueViolation(error)) throw new TeamOrgError("conflict", "Already invited");
        throw error;
      }
      if (old.clerk_invitation_id) {
        await enqueueClerkCleanup(trx, { organizationId: input.organizationId, kind: "revoke_invitation", targetId: old.clerk_invitation_id, inviteId: input.inviteId, now });
      }
      await recordOrgAudit(trx, { organizationId: input.organizationId, actorId: input.actorId, action: "team.invite.resent", subjectRef: replacementId, detail: { replaces: input.inviteId } });
      return old;
    });
    await this.deps.cleanups?.run({ organizationId: input.organizationId });
    await this.deliver(replacementId, input.organizationId, previous.email_lower!, previous.role, code);
    return this.mustGetInvite(input.organizationId, input.organizationSlug, replacementId);
  }

  /** Expiry sweeper (every 10 min): pending rows past their expiry become expired. */
  async expireDue(): Promise<number> {
    const result = await this.deps.db.updateTable("organization_invites")
      .set({ state: "expired", revision: sql`revision + 1` })
      .where("state", "=", "pending").where("expires_at", "<", this.now())
      .returning("invite_id")
      .execute();
    return result.length;
  }

  private async get(organizationId: string, inviteId: string) {
    return this.deps.db.selectFrom("organization_invites").selectAll()
      .where("invite_id", "=", inviteId).where("organization_id", "=", organizationId).executeTakeFirst();
  }

  private async requireGroups(organizationId: string, groupIds: readonly string[]) {
    const live = await this.deps.groups.liveGroupIds(organizationId, groupIds);
    if (groupIds.some((groupId) => !live.has(groupId))) throw new TeamOrgError("invalid", "Team not found");
  }

  /** Creates the Clerk invitation for one email row; Clerk emails the join link carrying the code. */
  private async deliver(inviteId: string, organizationId: string, email: string, role: "org:admin" | "org:member", code: string) {
    if (!this.deps.upstream) return;
    try {
      const redirectUrl = joinUrl(this.deps.appOrigin, code);
      const { invitationId } = await this.deps.upstream.createInvitation({ organizationId, emailAddress: email, role, redirectUrl });
      const late = await this.deps.db.transaction().execute(async (trx) => {
        const saved = await trx.updateTable("organization_invites")
          .set({ clerk_invitation_id: invitationId })
          .where("invite_id", "=", inviteId).where("code_hash", "=", hashInviteCode(code))
          .returning("state").executeTakeFirst();
        if (saved?.state === "pending") return false;
        // Keep the association even when a resend or undo already changed the current delivery.
        await enqueueClerkCleanup(trx, { organizationId, kind: "revoke_invitation", targetId: invitationId, inviteId, now: this.now() });
        return true;
      });
      if (late) await this.deps.cleanups?.run({ organizationId });
    } catch (error: unknown) {
      // Acceptable orphan: the row stays pending without a Clerk id and shows "Not sent · Resend".
      console.warn("[team] Clerk invitation failed", error instanceof Error ? error.name : "UnknownError");
    }
  }

  private async redemptionCounts(inviteIds: readonly string[]): Promise<Map<string, RedemptionCounts>> {
    const counts = new Map<string, RedemptionCounts>();
    if (inviteIds.length === 0) return counts;
    const rows = await this.deps.db.selectFrom("organization_invite_redemptions")
      .select(["invite_id", "state", (eb) => eb.fn.countAll<string>().as("count")])
      .where("invite_id", "in", [...inviteIds])
      .where("state", "in", ["joined", "awaiting_approval"])
      .groupBy(["invite_id", "state"])
      .execute();
    for (const row of rows) {
      const entry = counts.get(row.invite_id) ?? { joined: 0, waiting: 0 };
      if (row.state === "joined") entry.joined += Number(row.count);
      else entry.waiting += Number(row.count);
      counts.set(row.invite_id, entry);
    }
    return counts;
  }
}

/** Serializes, per organization, every step that takes a place in it, so the member and pending caps hold. */
export async function lockOrganizationSeats(trx: Kysely<TeamOrgDatabase>, organizationId: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtext(${`team-invites:${organizationId}`}))`.execute(trx);
}

/**
 * Places taken in an organization: active members, pending email invites, and joins on the way
 * (waiting for an admin or for Clerk, or joined and not yet in the membership projection).
 * A joined person keeps their place until the projection shows them (then they count as a member)
 * or shows that the membership ended: their row changed after the join, or Clerk's full member
 * list was verified well after the join without them. An older `removed` row of a returning
 * member is neither, so it frees nothing.
 * A join that ended while Clerk may still hold a membership it made keeps its place too: the
 * review (`organization_clerk_cleanups`) counts until Clerk confirms absence or an admin resolves
 * it. A projected Clerk membership counts toward capacity while quarantined. A review does not
 * add a second seat next to that membership or a redemption already holding one.
 * Call under `lockOrganizationSeats`.
 */
export async function orgSeatsTaken(trx: Kysely<TeamOrgDatabase>, organizationId: string): Promise<number> {
  const result = await sql<{ seats: string }>`
    SELECT (
      (SELECT count(*) FROM organization_memberships WHERE organization_id = ${organizationId} AND state = 'active')
      + (SELECT count(*) FROM organization_invites WHERE organization_id = ${organizationId} AND state = 'pending' AND email_lower IS NOT NULL)
      + (SELECT count(*) FROM organization_invite_redemptions r JOIN organization_invites i ON i.invite_id = r.invite_id
          WHERE i.organization_id = ${organizationId} AND (
            r.state IN ('awaiting_approval', 'awaiting_upstream')
            OR (r.state = 'joined'
              AND NOT EXISTS (SELECT 1 FROM organization_memberships m WHERE m.organization_id = i.organization_id
                AND m.actor_id = r.actor_id AND (m.state = 'active' OR m.updated_at > r.updated_at))
              AND NOT EXISTS (SELECT 1 FROM organizations o WHERE o.organization_id = i.organization_id
                AND o.verified_at > r.updated_at + interval '60 seconds'))))
      + (SELECT count(DISTINCT c.target_id) FROM organization_clerk_cleanups c
          WHERE c.organization_id = ${organizationId} AND c.kind = 'remove_membership' AND c.review_resolution IS NULL
            AND NOT EXISTS (SELECT 1 FROM organization_memberships m WHERE m.organization_id = c.organization_id
              AND m.actor_id = c.target_id AND m.state = 'active')
            AND NOT EXISTS (SELECT 1 FROM organization_invite_redemptions r JOIN organization_invites i ON i.invite_id = r.invite_id
              WHERE i.organization_id = c.organization_id AND r.actor_id = c.target_id AND r.state IN ('awaiting_approval', 'awaiting_upstream')))
    ) AS seats
  `.execute(trx);
  return Number(result.rows[0]?.seats ?? 0);
}

async function assertCapacity(trx: Kysely<TeamOrgDatabase>, organizationId: string, newInvites: number, newSeats: number, now: Date) {
  // A used-up invite that a returned seat can reopen (someone on it still waits for an admin or for
  // Clerk) counts as pending, so reopening it never takes the list past its cap.
  const pending = await trx.selectFrom("organization_invites as i").select((eb) => eb.fn.countAll<string>().as("count"))
    .where("i.organization_id", "=", organizationId)
    .where((eb) => eb.or([
      eb("i.state", "=", "pending"),
      eb.and([eb("i.state", "=", "exhausted"), eb("i.expires_at", ">", now), eb.exists(eb.selectFrom("organization_invite_redemptions as r").select("r.invite_id")
        .whereRef("r.invite_id", "=", "i.invite_id").where("r.state", "in", ["awaiting_approval", "awaiting_upstream"]))]),
    ])).executeTakeFirstOrThrow();
  if (Number(pending.count) + newInvites > TEAM_PENDING_INVITES_PER_ORG) {
    throw new TeamOrgError("limit", "Too many pending invites. Revoke some first.");
  }
  if (newSeats > 0 && (await orgSeatsTaken(trx, organizationId)) + newSeats > TEAM_MAX_MEMBERS) {
    throw new TeamOrgError("limit", `At the ${TEAM_MAX_MEMBERS.toLocaleString("en-US")}-member limit`);
  }
}

function inviteStatus(row: InviteRow, counts: RedemptionCounts, now: Date): TeamInviteStatus {
  if (row.kind !== "link" && counts.joined > 0) return "joined";
  if (row.state === "revoked") return "revoked";
  if (row.state === "exhausted") return "exhausted";
  if (row.state === "expired" || row.expires_at.getTime() <= now.getTime()) return "expired";
  if (counts.waiting > 0 && row.kind !== "link") return "waiting_for_approval";
  if (row.kind !== "link" && !row.clerk_invitation_id) return "not_sent";
  return "pending";
}

function toInvite(row: InviteRow, counts: RedemptionCounts, organizationSlug: string, now: Date): OrganizationInvite {
  const base = {
    inviteId: row.invite_id,
    role: row.role,
    groupIds: row.group_ids,
    status: inviteStatus(row, counts, now),
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    revision: Number(row.revision),
  };
  if (row.kind === "link") {
    return {
      ...base,
      kind: "link",
      label: inviteLinkLabel(organizationSlug, row.code_preview),
      uses: Number(row.use_count),
      maxUses: Number(row.max_uses),
      waitingForApproval: counts.waiting,
      requireApproval: row.require_approval,
    };
  }
  return { ...base, kind: row.kind, emailAddress: row.email_lower! };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "23505";
}
