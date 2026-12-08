/**
 * Team roster read (spec 2789 R-01..R-03, layer A1).
 *
 * The roster is the platform membership projection, never a second source.
 * The viewer must be a current member; `isCurrentMember` refreshes the
 * organization from Clerk when its positive evidence is older than 60 s, so
 * a removed member never appears on a page served after that refresh. That
 * refresh may call Clerk, so it runs before the read's snapshot, never in it.
 */
import { TEAM_ROSTER_PAGE_LIMIT, TeamActorIdSchema, type TeamRosterPage } from "@matrix-os/contracts";
import type { OrganizationMembershipProjection } from "../organizations/projection.js";
import type { Kysely } from "kysely";
import type { MembershipRecord, PlatformOrganizationRepository } from "../organizations/repository.js";

import type { TeamOrgDatabase } from "./database.js";
import type { JoinUpstream } from "./join.js";
import { recordOrgAudit } from "./audit.js";
import { TeamOrgError } from "./http.js";
import { lockMembershipProjection } from "./membership-hook.js";

export interface TeamMemberProfile {
  displayName?: string | null;
  emailAddress?: string | null;
}

export interface TeamRosterDeps {
  repository: Pick<PlatformOrganizationRepository, "readSnapshot">;
  projection: Pick<OrganizationMembershipProjection, "isCurrentMember">;
  revokedJoins?: ReturnType<typeof createRevokedJoinActions>;
  /** Platform account profiles used when the projection has no Clerk profile yet. */
  resolveMemberProfiles?(actorIds: readonly string[]): Promise<Map<string, TeamMemberProfile>>;
}

export type TeamRosterResult =
  | { kind: "ok"; page: TeamRosterPage }
  | { kind: "not_found" }
  | { kind: "invalid_cursor" };

export function encodeRosterCursor(actorId: string): string {
  return Buffer.from(actorId, "utf8").toString("base64url");
}

export function decodeRosterCursor(cursor: string): string | undefined {
  const decoded = Buffer.from(cursor, "base64url").toString("utf8");
  return TeamActorIdSchema.safeParse(decoded).success ? decoded : undefined;
}

function viewerRole(role: string): "org:admin" | "org:member" {
  return role === "org:admin" ? "org:admin" : "org:member";
}

export async function readTeamRoster(deps: TeamRosterDeps, input: {
  organizationId: string;
  actorId: string;
  limit?: number;
  cursor?: string;
}): Promise<TeamRosterResult> {
  const afterActorId = input.cursor ? decodeRosterCursor(input.cursor) : undefined;
  if (input.cursor && !afterActorId) return { kind: "invalid_cursor" };
  if (!(await deps.projection.isCurrentMember({ organizationId: input.organizationId, actorId: input.actorId }))) {
    return { kind: "not_found" };
  }
  const limit = Math.min(Math.max(input.limit ?? TEAM_ROSTER_PAGE_LIMIT, 1), TEAM_ROSTER_PAGE_LIMIT);
  // One snapshot for the epoch, the viewer's membership, the page and the count: a membership that
  // changes during the read is either wholly in the page and its epoch or wholly absent, so the
  // client's epoch check (restart paging when it moves) never sees newer rows under an older epoch.
  const snapshot = await deps.repository.readSnapshot(async (repository) => {
    const organization = await repository.getOrganization(input.organizationId);
    const viewer = await repository.getMembership({ organizationId: input.organizationId, actorId: input.actorId });
    if (!viewer || viewer.state !== "active" || !organization || organization.lifecycle !== "active") return null;
    const page = await repository.listMembers(input.organizationId, { limit, ...(afterActorId ? { afterActorId } : {}) });
    const counts = await repository.listMemberCounts([input.organizationId]);
    return { organization, viewer, page, memberCount: counts.get(organization.organizationId) ?? page.members.length };
  });
  if (!snapshot) return { kind: "not_found" };
  const { organization, viewer, page } = snapshot;
  const missingProfiles = page.members.filter((member) => !member.displayName || !member.email).map((member) => member.actorId);
  const profiles = missingProfiles.length > 0 && deps.resolveMemberProfiles
    ? await deps.resolveMemberProfiles(missingProfiles)
    : new Map<string, TeamMemberProfile>();
  const flagged = viewer.role === "org:admin" && deps.revokedJoins
    ? await deps.revokedJoins.flagged(organization.organizationId, page.members) : [];
  const observedAt = organization.verifiedAt ?? organization.sourceUpdatedAt;
  return {
    kind: "ok",
    page: {
      organization: {
        organizationId: organization.organizationId,
        name: organization.name,
        memberCount: snapshot.memberCount,
        membershipEpoch: organization.membershipEpoch,
      },
      viewerRole: viewerRole(viewer.role),
      members: page.members.map((member) => {
        const profile = profiles.get(member.actorId);
        const emailAddress = member.email ?? profile?.emailAddress ?? undefined;
        return {
          actorId: member.actorId,
          displayName: member.displayName ?? profile?.displayName ?? member.actorId,
          ...(emailAddress ? { emailAddress } : {}),
          role: viewerRole(member.role),
          ...(member.clerkCreatedAt ? { joinedAt: member.clerkCreatedAt.toISOString() } : {}),
          ...(flagged.includes(member.membershipId) ? { joinedAfterInviteRevoked: {
            label: "Joined after their invite was revoked" as const, membershipId: member.membershipId,
          } } : {}),
        };
      }),
      ...(page.nextActorId ? { nextCursor: encodeRosterCursor(page.nextActorId) } : {}),
      observedAt: observedAt.toISOString(),
    },
  };
}


export function createRevokedJoinActions(options: {
  db: Kysely<TeamOrgDatabase>;
  upstream: Pick<JoinUpstream, "getMembership">;
  removeMember?: (organizationId: string, actorId: string) => Promise<void>;
}) {
  const { db, upstream, removeMember } = options;
  async function matches(organizationId: string, member: Pick<MembershipRecord, "actorId" | "membershipId" | "clerkCreatedAt">) {
    const createdAt = member.clerkCreatedAt;
    if (!createdAt) return false;
    const linked = await db.selectFrom("organization_invites as i").select("i.invite_id")
      .where("i.organization_id", "=", organizationId).where("i.revoked_at", "<", createdAt)
      .where((eb) => eb.or([
        // A Clerk acceptance is evidence for the accepting actor and the membership born in that invitation's lifetime.
        eb.and([eb("i.clerk_invitation_id", "is not", null), eb("i.accepted_actor_id", "=", member.actorId),
          eb("i.created_at", "<=", createdAt), eb("i.clerk_accepted_at", ">=", createdAt)]),
        eb.exists(eb.selectFrom("organization_invite_redemptions as r").select("r.invite_id")
          .whereRef("r.invite_id", "=", "i.invite_id").where("r.actor_id", "=", member.actorId)
          .where("r.membership_id", "=", member.membershipId).where("r.state", "=", "joined")
          .where("r.link_creation_confirmed", "=", true)),
      ])).limit(1).executeTakeFirst();
    return Boolean(linked);
  }

  return {
    async flagged(organizationId: string, members: readonly MembershipRecord[]) {
      const flagged: string[] = [];
      const earliest = await db.selectFrom("organization_invites").select("revoked_at")
        .where("organization_id", "=", organizationId).where("revoked_at", "is not", null)
        .orderBy("revoked_at").limit(1).executeTakeFirst();
      if (!earliest?.revoked_at) return flagged;
      const candidates = members.filter((member) => member.clerkCreatedAt && member.clerkCreatedAt > earliest.revoked_at!);
      for (let offset = 0; offset < candidates.length; offset += 8) {
        const batch = await Promise.allSettled(candidates.slice(offset, offset + 8).map(async (member) =>
          await matches(organizationId, member) ? member.membershipId : null));
        for (const result of batch) {
          if (result.status === "rejected") console.warn("[team] revoked join lookup failed", result.reason instanceof Error ? result.reason.name : "UnknownError");
          else if (result.value) flagged.push(result.value);
        }
      }
      return flagged;
    },

    async remove(input: { organizationId: string; actorId: string; targetActorId: string; membershipId: string }) {
      if (!removeMember) throw new TeamOrgError("unavailable", "Organizations unavailable");
      if (input.actorId === input.targetActorId) throw new TeamOrgError("conflict", "Another admin must remove you");
      const current = await upstream.getMembership(input.organizationId, input.targetActorId);
      if (!current) return;
      if (current.membershipId !== input.membershipId) throw new TeamOrgError("conflict", "Changed elsewhere");
      if (!await matches(input.organizationId, {
        actorId: input.targetActorId, membershipId: current.membershipId, clerkCreatedAt: current.createdAt,
      })) throw new TeamOrgError("conflict", "Changed elsewhere");

      await db.transaction().execute(async (trx) => {
        await lockMembershipProjection(trx, input.organizationId);
        const members = await trx.selectFrom("organization_memberships").select(["actor_id", "membership_id", "role"])
          .where("organization_id", "=", input.organizationId).where("actor_id", "in", [input.actorId, input.targetActorId])
          .where("state", "=", "active").execute();
        // A separate active admin must remain even when the target is also an admin.
        if (!members.some((member) => member.actor_id === input.actorId && member.role === "org:admin")) {
          throw new TeamOrgError("forbidden", "Forbidden");
        }
        const target = members.find((member) => member.actor_id === input.targetActorId);
        if (target?.membership_id !== input.membershipId) throw new TeamOrgError("conflict", "Changed elsewhere");
        const logged = await trx.selectFrom("organization_audit").select("entry_id")
          .where("organization_id", "=", input.organizationId).where("subject_ref", "=", input.membershipId)
          .where("action", "=", "team.member.removal_requested").limit(1).executeTakeFirst();
        if (!logged) await recordOrgAudit(trx, {
          organizationId: input.organizationId, actorId: input.actorId, action: "team.member.removal_requested",
          subjectRef: input.membershipId, detail: { member: input.targetActorId },
        });
      });
      // Clerk addresses the DELETE by actor. Repeat the ID check immediately before calling it.
      const latest = await upstream.getMembership(input.organizationId, input.targetActorId);
      if (!latest) return;
      if (latest.membershipId !== input.membershipId) throw new TeamOrgError("conflict", "Changed elsewhere");
      await removeMember(input.organizationId, input.targetActorId);
    },
  };
}
