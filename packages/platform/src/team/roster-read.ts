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
import type { PlatformOrganizationRepository } from "../organizations/repository.js";

export interface TeamMemberProfile {
  displayName?: string | null;
  emailAddress?: string | null;
}

export interface TeamRosterDeps {
  repository: Pick<PlatformOrganizationRepository, "readSnapshot">;
  projection: Pick<OrganizationMembershipProjection, "isCurrentMember">;
  /** Platform account profiles used when the projection has no Clerk profile yet. */
  resolveMemberProfiles?(actorIds: readonly string[]): Promise<Map<string, TeamMemberProfile>>;
  /** FDE labels (D1): actor -> home org name, or null for plain "FDE". */
  fdeLabels?(organizationId: string, actorIds: readonly string[]): Promise<Map<string, string | null>>;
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
  const fdeLabels = deps.fdeLabels ? await deps.fdeLabels(input.organizationId, page.members.map((member) => member.actorId)) : new Map<string, string | null>();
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
          ...(fdeLabels.has(member.actorId) ? { fde: fdeLabels.get(member.actorId) ? { homeOrganizationName: fdeLabels.get(member.actorId)! } : {} } : {}),
        };
      }),
      ...(page.nextActorId ? { nextCursor: encodeRosterCursor(page.nextActorId) } : {}),
      observedAt: observedAt.toISOString(),
    },
  };
}
