/**
 * WS-11 platform composition (spec 2789 §10). Bootstraps the team-org tables,
 * builds the Team routes over the organization projection that collaboration
 * bootstrap owns, and runs the invite sweeper (expiry, stuck joins, webhook-first
 * email invites, queued Clerk cleanups, access requests, retention). Without the
 * projection (collaboration fail-closed) every Team route answers 503, because
 * missing configuration is not "not found". Shutdown stops the sweeper and waits
 * for every task of an in-flight tick (5 s cap) before the pool owner closes the pool.
 */
import { Hono } from "hono";
import type { Kysely } from "kysely";
import type { ActorResolver } from "../organizations/actor.js";
import { createOrgOwnership, type OrgOwnership } from "../organizations/ownership.js";
import type { PlatformOrganizations } from "../organizations/wiring.js";
import { bootstrapPlatformOrganizationDatabase, type OrganizationPlatformDatabase } from "../organizations/database.js";
import { ClerkOrganizationUpstreamClient } from "../organizations/clerk-resolver.js";
import type { ServerFeatureFlags } from "../feature-flags/server-flags.js";
import { ClerkCleanups } from "./clerk-cleanups.js";
import { bootstrapTeamOrgDatabase, type TeamOrgDatabase } from "./database.js";
import { createTeamOrgGate, type TeamOrgGate } from "./feature-gate.js";
import { clearTeamPlaces, TeamGroups } from "./groups.js";
import { createTeamInviteRoutes } from "./invite-routes.js";
import { TeamInvites, type TeamInviteUpstream } from "./invites.js";
import { TeamAppAccess } from "./app-access.js";
import { createTeamAppAccessRoutes } from "./app-access-routes.js";
import { createTeamJoinRoutes } from "./join-routes.js";
import { TeamJoin, type JoinUpstream } from "./join.js";
import { createTeamMembershipHook, settleAcceptedInvites, settleLinkTeams } from "./membership-hook.js";
import { mirrorClerkInvitation } from "./invitation-mirror.js";
import { createRevokedJoinActions } from "./roster-read.js";
import type { MembershipProjectionHook } from "../organizations/commands.js";
import { purgeTeamRetention } from "./retention.js";
import { createTeamRosterRoutes } from "./roster-routes.js";
import { startTeamSweeper, type TeamSweeper } from "./sweeper.js";
import { appOrigin } from "../origins.js";
import { runtimeSelectionSourceKey } from "../request-admission.js";
import type { TeamMemberProfile } from "./roster-read.js";

export const INVITE_SWEEP_INTERVAL_MS = 10 * 60_000;
const SHUTDOWN_WAIT_MS = 5_000;

export interface TeamOrgComposition {
  routes: Hono;
  gate: TeamOrgGate;
  /** Null while the organization projection is unavailable. */
  orgOwnership: OrgOwnership | null;
  invites: TeamInvites | null;
  groups: TeamGroups | null;
  join: TeamJoin | null;
  cleanups: ClerkCleanups | null;
  membershipHook: MembershipProjectionHook | null;
  appAccess: TeamAppAccess | null;
  shutdown(): Promise<void>;
}

/** Matrix-issued links point to the app shell that serves `/join/<code>`. */
export function resolveAppOrigin(env: Readonly<Record<string, string | undefined>>): string {
  try {
    const url = new URL(appOrigin(env as NodeJS.ProcessEnv));
    return url.protocol === "https:" || url.hostname === "localhost" || url.hostname.endsWith(".localhost") ? url.origin : "https://app.matrix-os.com";
  } catch (error: unknown) {
    if (!(error instanceof TypeError)) throw error;
    return "https://app.matrix-os.com";
  }
}

export async function createTeamOrg(options: {
  env: NodeJS.ProcessEnv;
  flags?: ServerFeatureFlags;
  db?: Kysely<TeamOrgDatabase>;
  /** With `setMembershipHook` (the real composition), Clerk's membership webhook settles email invites. */
  organizations?: Pick<PlatformOrganizations, "repository" | "projection"> & Partial<Pick<PlatformOrganizations, "setMembershipHook" | "setInvitationSync">>;
  resolveActor: ActorResolver;
  resolveMemberProfiles?(actorIds: readonly string[]): Promise<Map<string, TeamMemberProfile>>;
  inviteUpstream?: TeamInviteUpstream;
  joinUpstream?: JoinUpstream;
  removeMember?(organizationId: string, actorId: string): Promise<void>;
  startTimers?: boolean;
  now?: () => Date;
}): Promise<TeamOrgComposition> {
  const gate = createTeamOrgGate({ env: options.env, ...(options.flags ? { flags: options.flags } : {}) });
  const routes = new Hono();
  const organizations = options.organizations;
  const access = {
    repository: organizations?.repository ?? unavailableRepository,
    projection: organizations?.projection ?? { isCurrentMember: async () => false, reconcile: unavailable },
  };
  const clerk = options.env.CLERK_SECRET_KEY
    ? new ClerkOrganizationUpstreamClient({ secretKey: options.env.CLERK_SECRET_KEY, now: options.now })
    : undefined;
  const joinUpstream = options.joinUpstream ?? clerk;
  const removeMember = options.removeMember ?? (clerk && ((orgId: string, actorId: string) => clerk.removeMember(orgId, actorId)));
  routes.route("/", createTeamRosterRoutes({
    gate,
    resolveActor: options.resolveActor,
    // Without a Clerk upstream the projection can't verify anyone: that is missing configuration (503),
    // never "not a member" (404), which would make the client clear a loaded roster.
    available: Boolean(organizations) && organizations?.projection.describe?.().upstream !== false,
    ...access,
    ...(options.db && joinUpstream ? {
      revokedJoins: createRevokedJoinActions({ db: options.db, upstream: joinUpstream, removeMember }),
    } : {}),
    ...(options.resolveMemberProfiles ? { resolveMemberProfiles: options.resolveMemberProfiles } : {}),
  }));

  let groups: TeamGroups | null = null;
  let invites: TeamInvites | null = null;
  let join: TeamJoin | null = null;
  let cleanups: ClerkCleanups | null = null;
  let membershipHook: MembershipProjectionHook | null = null;
  let appAccess: TeamAppAccess | null = null;
  if (options.db) {
    if (!organizations) await bootstrapPlatformOrganizationDatabase(options.db as unknown as Kysely<OrganizationPlatformDatabase>);
    await bootstrapTeamOrgDatabase(options.db);
    const now = options.now ?? (() => new Date());
    groups = new TeamGroups(options.db, now);
    // A membership that ends takes the person's team places with it, in the transaction that ends it.
    organizations?.repository.setMembershipEndedHook((executor, ended) => clearTeamPlaces(executor as unknown as Kysely<TeamOrgDatabase>, ended));
    const upstream = options.inviteUpstream ?? clerk;
    const db = options.db;
    cleanups = new ClerkCleanups({ db, now, upstream });
    membershipHook = createTeamMembershipHook();
    organizations?.setMembershipHook?.(membershipHook);
    const inviteService = new TeamInvites({ db, groups, cleanups, appOrigin: resolveAppOrigin(options.env), now, upstream });
    invites = inviteService;
    organizations?.setInvitationSync?.({
      apply: (event) => mirrorClerkInvitation(db, event),
      create: async (input) => {
        if (!(await gate.isEnabled("studio_v2_team_org", input.actorId))) return false;
        await inviteService.createEmailInvites({ ...input, organizationSlug: "", groupIds: [] });
        return true;
      },
      resend: (input) => inviteService.resendByClerkId(input),
    });
    const resolveProfiles = options.resolveMemberProfiles;
    join = new TeamJoin({
      db: options.db,
      now,
      linksEnabled: (subjectId: string) => gate.isEnabled("team_invite_links", subjectId),
      ...(joinUpstream ? { upstream: joinUpstream } : {}),
      ...(resolveProfiles ? { resolveProfiles } : {}),
      ...(resolveProfiles ? { resolveInviterName: async (actorId: string) => (await resolveProfiles([actorId])).get(actorId)?.displayName ?? null } : {}),
      ...(organizations ? { reconcileOrganization: async (organizationId: string) => { await organizations.projection.reconcile(organizationId); } } : {}),
    });
    appAccess = new TeamAppAccess({
      db: options.db,
      now,
      isCurrentMember: (input) => access.projection.isCurrentMember(input),
      ...(resolveProfiles ? { resolveNames: async (actorIds: readonly string[]) => new Map([...(await resolveProfiles(actorIds)).entries()]
        .flatMap(([actorId, profile]) => (profile.displayName ? [[actorId, profile.displayName] as const] : []))) } : {}),
    });
    routes.route("/", createTeamAppAccessRoutes({ gate, resolveActor: options.resolveActor, available: Boolean(organizations), access: appAccess }));
    routes.route("/", createTeamJoinRoutes({
      gate,
      resolveActor: options.resolveActor,
      available: Boolean(organizations),
      join,
      sourceKey: (c) => runtimeSelectionSourceKey(c, options.env.EDGE_ROUTER_SECRET),
      ...access,
    }));
    routes.route("/", createTeamInviteRoutes({
      gate,
      resolveActor: options.resolveActor,
      available: Boolean(organizations),
      groups,
      invites,
      ...access,
    }));
  }

  let sweeper: TeamSweeper | undefined;
  // The four services are built together under `options.db`, so the guard only narrows their types.
  if (options.startTimers && options.db && invites && join && cleanups && appAccess) {
    const [db, expiring, joiner, cleaner, requests, now] = [options.db, invites, join, cleanups, appAccess, options.now ?? (() => new Date())];
    sweeper = startTeamSweeper({
      intervalMs: INVITE_SWEEP_INTERVAL_MS,
      shutdownWaitMs: SHUTDOWN_WAIT_MS,
      tasks: [
        ["invite-expiry", () => expiring.expireDue()],
        ["join-retry", () => joiner.retryAwaitingUpstream()],
        ["approval-expiry", () => joiner.expireApprovals()],
        ["email-invite-settle", () => db.transaction().execute((trx) => settleAcceptedInvites(trx))],
        ["link-team-settle", () => db.transaction().execute((trx) => settleLinkTeams(trx))],
        ["clerk-cleanups", () => cleaner.run()],
        ["access-requests", () => requests.sweep()],
        ["retention", () => purgeTeamRetention(db, { now: now() })],
      ],
    });
  }

  return {
    routes,
    gate,
    orgOwnership: organizations ? createOrgOwnership(organizations.repository) : null,
    invites,
    groups,
    join,
    cleanups,
    membershipHook,
    appAccess,
    async shutdown() {
      await sweeper?.stop();
      sweeper = undefined;
    },
  };
}

const unavailable = async (): Promise<never> => {
  throw new Error("Organization projection unavailable");
};

const unavailableRepository = {
  getMembership: unavailable,
  getOrganization: unavailable,
  readSnapshot: unavailable,
};
