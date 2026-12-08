/** Clerk email invitation mirrors and Matrix-issued invite links. */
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
import { mirrorClerkInvitation } from "./invitation-mirror.js";
import { TeamOrgError } from "./http.js";
import { generateInviteCode, hashInviteCode, inviteLinkLabel, joinUrl } from "./invite-codes.js";

export const EMAIL_INVITE_TTL_MS = 30 * 24 * 60 * 60_000;
/** Closed invites (revoked, expired, used up) shown after the pending ones. */
export const INVITE_HISTORY_LIMIT = 100;
const DAY_MS = 24 * 60 * 60_000;

/** Clerk side of email invites. Implemented by `ClerkOrganizationUpstreamClient`. */
export interface TeamInviteUpstream {
  createInvitation(input: { organizationId: string; emailAddress: string; role: "org:admin" | "org:member"; matrixInviteId: string }): Promise<{ invitationId: string; createdAt?: Date; updatedAt?: Date; expiresAt?: Date }>;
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
    const now = this.now();
    const visible = this.deps.db.selectFrom("organization_invites").selectAll()
      .where("organization_id", "=", organizationId)
      .where((eb) => eb.or([eb("kind", "=", "link"), eb("clerk_invitation_id", "is not", null)]));
    const [pending, history] = await Promise.all([
      visible.where("state", "=", "pending").where("expires_at", ">", now)
        .orderBy("created_at", "desc").limit(TEAM_PENDING_INVITES_PER_ORG).execute(),
      visible.where((eb) => eb.or([eb("state", "<>", "pending"), eb("expires_at", "<=", now)]))
        .orderBy("created_at", "desc").limit(INVITE_HISTORY_LIMIT).execute(),
    ]);
    return this.toInvites([...pending, ...history].sort((a, b) => b.created_at.getTime() - a.created_at.getTime()), organizationSlug);
  }

  /** One invite by id (mutation results never depend on the list's window). */
  async getInvite(organizationId: string, organizationSlug: string, inviteId: string): Promise<OrganizationInvite | null> {
    const row = await this.get(organizationId, inviteId);
    return row && (row.kind === "link" || row.clerk_invitation_id) ? (await this.toInvites([row], organizationSlug))[0]! : null;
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

  async createEmailInvites(input: CreateEmailInvitesInput & {
    organizationId: string; organizationSlug: string; actorId: string;
  }, replaces?: InviteRow): Promise<OrganizationInvite[]> {
    const upstream = this.deps.upstream;
    if (!upstream) throw new TeamOrgError("unavailable", "Invites unavailable");
    await this.requireGroups(input.organizationId, input.groupIds);
    const emails = input.emailAddresses.map((email) => email.trim().toLowerCase());
    const now = this.now();
    const drafts = await this.deps.db.transaction().execute(async (trx) => {
      await lockOrganizationSeats(trx, input.organizationId);
      const reserved = replaces && await trx.selectFrom("organization_invites").select("invite_id")
        .where("organization_id", "=", input.organizationId).where("invite_id", "=", replaces.invite_id)
        .where("state", "=", "pending").where("expires_at", ">", now).executeTakeFirst();
      const extra = reserved ? 0 : emails.length;
      await assertCapacity(trx, input.organizationId, extra, extra, now);
      let duplicates = trx.selectFrom("organization_invites").select("invite_id")
        .where("organization_id", "=", input.organizationId).where("state", "=", "pending")
        .where("expires_at", ">", now).where("email_lower", "in", emails);
      if (replaces) duplicates = duplicates.where("invite_id", "<>", replaces.invite_id);
      if (await duplicates.executeTakeFirst()) throw new TeamOrgError("conflict", "Already invited");
      const rows = emails.map((email) => {
        const code = generateInviteCode();
        return {
          invite_id: randomUUID(), organization_id: input.organizationId, kind: replaces?.kind ?? "email" as const,
          email_lower: email, code_hash: hashInviteCode(code), code_preview: code.slice(0, 4), role: input.role,
          group_ids: [...input.groupIds], max_uses: 1, state: "pending" as const,
          clerk_invitation_id: null, created_by: input.actorId, created_at: now,
          expires_at: new Date(now.getTime() + EMAIL_INVITE_TTL_MS),
        };
      });
      return trx.insertInto("organization_invites").values(rows).returning(["invite_id", "email_lower", "expires_at"]).execute();
    });
    const sent: OrganizationInvite[] = [];
    for (const draft of drafts) {
      const emailAddress = draft.email_lower!;
      try {
        const created = await upstream.createInvitation({
          organizationId: input.organizationId, emailAddress, role: input.role, matrixInviteId: draft.invite_id,
        });
        await mirrorClerkInvitation(this.deps.db, {
          ...created, organizationId: input.organizationId, emailAddress, role: input.role, status: "pending",
          matrixInviteId: draft.invite_id, createdAt: created.createdAt ?? now,
          sourceUpdatedAt: created.updatedAt ?? now, expiresAt: created.expiresAt ?? draft.expires_at,
        }, {
          actorId: input.actorId, subjectRef: draft.invite_id,
          action: replaces ? "team.invite.resent" : "team.invite.created",
        });
        sent.push(await this.mustGetInvite(input.organizationId, input.organizationSlug, draft.invite_id));
      } catch (error: unknown) {
        // Retain the extras for a signed webhook if Clerk accepted the request and its answer was lost.
        // Drafts hold a short reservation only and are invisible to join and invite reads.
        console.warn("[team] Clerk invitation create could not be confirmed", error instanceof Error ? error.name : "UnknownError");
        await this.deps.db.updateTable("organization_invites").set({ expires_at: new Date(now.getTime() + 60_000) })
          .where("invite_id", "=", draft.invite_id).where("clerk_invitation_id", "is", null).execute();
      }
    }
    if (!sent.length) throw new TeamOrgError("unavailable", "Invites unavailable");
    return sent;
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

  async revoke(input: { organizationId: string; inviteId: string; actorId: string }): Promise<{ revision: number }> {
    const previous = await this.get(input.organizationId, input.inviteId);
    if (!previous) throw new TeamOrgError("not_found", "Invite not found");
    if (previous.kind !== "link") {
      if (!previous.clerk_invitation_id) throw new TeamOrgError("not_found", "Invite not found");
      if (previous.state === "pending") {
        await this.deps.db.transaction().execute(async (trx) => {
          await enqueueClerkCleanup(trx, { organizationId: input.organizationId, targetId: previous.clerk_invitation_id!, now: this.now() });
          await recordOrgAudit(trx, { ...input, action: "team.invite.revocation_requested", subjectRef: input.inviteId });
        });
        const result = await this.deps.cleanups?.run({ organizationId: input.organizationId, targetId: previous.clerk_invitation_id });
        if (!result?.done) throw new TeamOrgError("unavailable", "Invite revocation could not be confirmed");
      }
      return { revision: (await this.get(input.organizationId, input.inviteId))?.revision ?? previous.revision };
    }
    return this.deps.db.transaction().execute(async (trx) => {
      const revoked = await trx.updateTable("organization_invites")
        .set({ state: "revoked", revoked_at: this.now(), revision: sql`revision + 1` })
        .where("invite_id", "=", input.inviteId).where("state", "in", ["pending", "exhausted"])
        .returning("revision").executeTakeFirst();
      if (!revoked) return { revision: previous.revision };
      await trx.updateTable("organization_invite_redemptions").set({ state: "denied", updated_at: this.now(), revision: sql`revision + 1` })
        .where("invite_id", "=", input.inviteId).where("state", "=", "awaiting_approval").execute();
      await recordOrgAudit(trx, { ...input, action: "team.invite.revoked", subjectRef: input.inviteId });
      return revoked;
    });
  }

  async undoRevoke(input: { organizationId: string; organizationSlug: string; inviteId: string; revision: number; actorId: string }): Promise<OrganizationInvite> {
    const now = this.now();
    const windowStart = new Date(now.getTime() - TEAM_INVITE_UNDO_WINDOW_MS);
    await this.deps.db.transaction().execute(async (trx) => {
      await lockOrganizationSeats(trx, input.organizationId);
      await assertCapacity(trx, input.organizationId, 1, 0, now);
      const restored = await trx.updateTable("organization_invites")
        .set({ state: "pending", revoked_at: null, revision: sql`revision + 1` })
        .where("organization_id", "=", input.organizationId).where("invite_id", "=", input.inviteId).where("kind", "=", "link")
        .where("state", "=", "revoked").where("revision", "=", input.revision).where("expires_at", ">", now)
        .where("use_count", "=", 0).where("revoked_at", ">=", windowStart).returning("invite_id").executeTakeFirst();
      if (!restored) throw new TeamOrgError("conflict", "Changed elsewhere");
      await recordOrgAudit(trx, { ...input, action: "team.invite.restored", subjectRef: input.inviteId });
    });
    return this.mustGetInvite(input.organizationId, input.organizationSlug, input.inviteId);
  }

  async resend(input: { organizationId: string; organizationSlug: string; inviteId: string; actorId: string }): Promise<OrganizationInvite> {
    const previous = await this.get(input.organizationId, input.inviteId);
    if (!previous || previous.kind === "link" || previous.state === "exhausted") throw new TeamOrgError("not_found", "Invite not found");
    return this.replaceEmail(input, previous);
  }

  /** Settings can resend a WS-11 invite with its teams intact. Other invitations use the legacy Clerk client. */
  async resendByClerkId(input: { organizationId: string; invitationId: string; actorId: string }): Promise<boolean> {
    if (!this.deps.upstream) return false;
    const previous = await this.deps.db.selectFrom("organization_invites").selectAll()
      .where("organization_id", "=", input.organizationId).where("clerk_invitation_id", "=", input.invitationId)
      .where("created_by", "<>", "system:clerk").executeTakeFirst();
    if (!previous) return false;
    await this.replaceEmail({ ...input, organizationSlug: "" }, previous);
    return true;
  }

  private async replaceEmail(input: { organizationId: string; organizationSlug: string; actorId: string }, previous: InviteRow) {
    if (!this.deps.upstream || !previous.email_lower) throw new TeamOrgError("unavailable", "Invites unavailable");
    if (previous.clerk_invitation_id && previous.state === "pending" && previous.expires_at > this.now()) {
      try {
        await this.deps.upstream.revokeInvitation(input.organizationId, previous.clerk_invitation_id);
      } catch (error: unknown) {
        await enqueueClerkCleanup(this.deps.db, { organizationId: input.organizationId, targetId: previous.clerk_invitation_id, now: this.now() });
        throw error;
      }
    }
    const [replacement] = await this.createEmailInvites({
      ...input, emailAddresses: [previous.email_lower], role: previous.role,
      groupIds: [...await this.deps.groups.liveGroupIds(input.organizationId, previous.group_ids)],
    }, previous);
    return replacement!;
  }

  /** Link deadlines are Matrix state. Outdated unsent drafts release their local reservations. */
  async expireDue(): Promise<number> {
    const result = await this.deps.db.updateTable("organization_invites")
      .set({ state: "expired", revision: sql`revision + 1` })
      .where("state", "=", "pending").where("expires_at", "<=", this.now())
      .where((eb) => eb.or([eb("kind", "=", "link"), eb("clerk_invitation_id", "is", null)]))
      .returning("invite_id").execute();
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
 * Call under `lockOrganizationSeats`.
 */
export async function orgSeatsTaken(trx: Kysely<TeamOrgDatabase>, organizationId: string, now: Date): Promise<number> {
  const result = await sql<{ seats: string }>`
    SELECT (
      (SELECT count(*) FROM organization_memberships WHERE organization_id = ${organizationId} AND state = 'active')
      + (SELECT count(*) FROM organization_invites i WHERE i.organization_id = ${organizationId} AND i.email_lower IS NOT NULL AND (
          (i.state = 'pending' AND i.expires_at > ${now})
          OR (i.state = 'exhausted' AND i.clerk_accepted_at IS NOT NULL AND i.accepted_actor_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM organization_invite_redemptions r WHERE r.invite_id = i.invite_id
              AND r.actor_id = i.accepted_actor_id AND r.state = 'joined')
            AND NOT EXISTS (SELECT 1 FROM organization_memberships m WHERE m.organization_id = i.organization_id
              AND m.actor_id = i.accepted_actor_id AND m.clerk_created_at BETWEEN i.created_at AND i.clerk_accepted_at))))
      + (SELECT count(*) FROM organization_invite_redemptions r JOIN organization_invites i ON i.invite_id = r.invite_id
          WHERE i.organization_id = ${organizationId} AND (
            r.state IN ('awaiting_approval', 'awaiting_upstream')
            OR (r.state = 'joined'
              AND NOT EXISTS (SELECT 1 FROM organization_memberships m WHERE m.organization_id = i.organization_id
                AND m.actor_id = r.actor_id AND (m.state = 'active' OR m.updated_at > r.updated_at))
              AND NOT EXISTS (SELECT 1 FROM organizations o WHERE o.organization_id = i.organization_id
                AND o.verified_at > r.updated_at + interval '60 seconds'))))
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
      eb.and([eb("i.state", "=", "pending"), eb("i.expires_at", ">", now)]),
      eb.and([eb("i.state", "=", "exhausted"), eb("i.expires_at", ">", now), eb.exists(eb.selectFrom("organization_invite_redemptions as r").select("r.invite_id")
        .whereRef("r.invite_id", "=", "i.invite_id").where("r.state", "in", ["awaiting_approval", "awaiting_upstream"]))]),
    ])).executeTakeFirstOrThrow();
  if (Number(pending.count) + newInvites > TEAM_PENDING_INVITES_PER_ORG) {
    throw new TeamOrgError("limit", "Too many pending invites. Revoke some first.");
  }
  if (newSeats > 0 && (await orgSeatsTaken(trx, organizationId, now)) + newSeats > TEAM_MAX_MEMBERS) {
    throw new TeamOrgError("limit", `At the ${TEAM_MAX_MEMBERS.toLocaleString("en-US")}-member limit`);
  }
}

function inviteStatus(row: InviteRow, counts: RedemptionCounts, now: Date): TeamInviteStatus {
  if (row.kind !== "link" && counts.joined > 0) return "joined";
  if (row.state === "revoked") return "revoked";
  if (row.state === "exhausted") return row.kind === "link" ? "exhausted" : "joined";
  if (row.state === "expired" || row.expires_at.getTime() <= now.getTime()) return "expired";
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
