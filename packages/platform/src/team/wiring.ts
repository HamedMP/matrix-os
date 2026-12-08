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
import { TeamAppAccess, type TeamAppAccessDeps } from "./app-access.js";
import { createTeamAppAccessRoutes } from "./app-access-routes.js";
import { createTeamJoinRoutes } from "./join-routes.js";
import { createShareLinkRoutes } from "./share-link-routes.js";
import { TeamJoin, type JoinUpstream } from "./join.js";
import { createTeamMembershipHook, sweepUnresolvedRevokes } from "./membership-hook.js";
import { MembershipReviews } from "./membership-reviews.js";
import type { MembershipProjectionHook } from "../organizations/commands.js";
import { purgeTeamRetention } from "./retention.js";
import { createTeamRosterRoutes } from "./roster-routes.js";
import { createOrgUsageRoutes } from "./org-usage-routes.js";
import { TeamOrgError } from "./http.js";
import { startTeamSweeper, type TeamSweeper } from "./sweeper.js";
import { appOrigin } from "../origins.js";
import { runtimeSelectionSourceKey } from "../request-admission.js";
import { bootstrapFdeFleetDatabase, type FdeFleetDatabase } from "../fde-fleet/database.js";
import { FdeEngagements } from "../fde-fleet/engagements.js";
import { createFdeRoutes } from "../fde-fleet/routes.js";
import { createFleetRoutes } from "../fde-fleet/fleet-routes.js";
import { FleetQuotesAndBatches } from "../fde-fleet/quotes-batches.js";
import { FleetTemplates } from "../fde-fleet/templates.js";
import { OrganizationPayers, type OrganizationPayerBilling } from "../fde-fleet/payer.js";
import { createPayerRoutes } from "../fde-fleet/payer-routes.js";
import { FdeHandovers, type HandoverIntegrations, type HandoverMachines } from "../fde-fleet/handover.js";
import { createHandoverRoutes, type StepUpResolver } from "../fde-fleet/handover-routes.js";
import { OrganizationBillingAccounts, type OrgBillingStripe } from "../org-billing/accounts.js";
import { bootstrapOrgBillingDatabase, type OrgBillingDatabase } from "../org-billing/database.js";
import { createOrgBillingRoutes } from "../org-billing/routes.js";
import { handleOrgBillingEvent, matchOrgBillingEvent, type OrgBillingEvent } from "../org-billing/webhook.js";
import type { StripeWebhookEvent } from "../billing/stripe-client.js";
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
  handovers: FdeHandovers | null;
  orgBilling: OrganizationBillingAccounts | null;
  /** For the shared Stripe webhook handler: org events (R1 discriminator) are handled here, never by per-user branches. */
  orgBillingWebhook: { match(event: StripeWebhookEvent): Promise<OrgBillingEvent | null>; handle(event: OrgBillingEvent): Promise<void> } | null;
  shutdown(): Promise<void>;
}

/**
 * Where join links and Clerk's emailed redirect point: the app shell (`appOrigin()`), which serves
 * `/join/<code>`. PLATFORM_PUBLIC_URL is the API host and is never used here. Anything that is not
 * https (or localhost in development) falls back to the production app.
 */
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
  organizations?: Pick<PlatformOrganizations, "repository" | "projection"> & Partial<Pick<PlatformOrganizations, "setMembershipHook">>;
  resolveActor: ActorResolver;
  resolveMemberProfiles?(actorIds: readonly string[]): Promise<Map<string, TeamMemberProfile>>;
  inviteUpstream?: TeamInviteUpstream;
  joinUpstream?: JoinUpstream;
  /** WS-15 `billing.setOrganizationPayer`; until it is wired, payer requests wait and approval answers 503. */
  payerBilling?: OrganizationPayerBilling;
  /** Fresh sign-in (≤ 10 min) for handover; absent means every handover is refused. */
  resolveStepUp?: StepUpResolver;
  handoverIntegrations?: HandoverIntegrations;
  handoverMachines?: HandoverMachines;
  /** Stripe for org billing; the startup passes it only with a test-mode key (no live charges). */
  orgBillingStripe?: OrgBillingStripe;
  /** Platform-to-home activation of an approved org share; unwired until the gateway offers the endpoint. */
  activateOrgAudience?: TeamAppAccessDeps["activateOrgAudience"];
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
  let engagements: FdeEngagements | null = null;
  let orders: FleetQuotesAndBatches | null = null;
  let handovers: FdeHandovers | null = null;
  let orgBilling: OrganizationBillingAccounts | null = null;
  routes.route("/", createTeamRosterRoutes({
    gate,
    resolveActor: options.resolveActor,
    available: Boolean(organizations),
    ...access,
    ...(options.resolveMemberProfiles ? { resolveMemberProfiles: options.resolveMemberProfiles } : {}),
    fdeLabels: async (organizationId, actorIds) => engagements ? engagements.labels(organizationId, actorIds) : new Map(),
  }));

  let groups: TeamGroups | null = null;
  let invites: TeamInvites | null = null;
  let join: TeamJoin | null = null;
  let cleanups: ClerkCleanups | null = null;
  let membershipHook: MembershipProjectionHook | null = null;
  let sweepRevokes: (() => Promise<number>) | undefined;
  let appAccess: TeamAppAccess | null = null;
  if (options.db) {
    if (!organizations) await bootstrapPlatformOrganizationDatabase(options.db as unknown as Kysely<OrganizationPlatformDatabase>);
    await bootstrapTeamOrgDatabase(options.db);
    const resolveProfiles = options.resolveMemberProfiles;
    await bootstrapFdeFleetDatabase(options.db as unknown as Kysely<FdeFleetDatabase>);
    engagements = new FdeEngagements(options.db as unknown as Kysely<FdeFleetDatabase>);
    routes.route("/", createFdeRoutes({ gate, resolveActor: options.resolveActor, engagements }));
    const fleetDb = options.db as unknown as Kysely<FdeFleetDatabase>;
    const templates = new FleetTemplates(fleetDb);
    // Org billing is set up below; the check reads it at Provision time (R4).
    orders = new FleetQuotesAndBatches({
      db: fleetDb, templates, ...(options.now ? { now: options.now } : {}),
      ...(options.orgBillingStripe ? { requirePayerReady: async (organizationId: string) => {
        const payer = await fleetDb.selectFrom("organization_payers").select(["payer_kind", "payer_organization_id"]).where("organization_id", "=", organizationId).executeTakeFirst();
        if (!orgBilling) throw new TeamOrgError("unavailable", "Billing is unavailable. Try again.");
        await orgBilling.requireActive(payer?.payer_kind === "fde_org" && payer.payer_organization_id ? payer.payer_organization_id : organizationId);
      } } : {}),
    });
    routes.route("/", createFleetRoutes({
      gate, resolveActor: options.resolveActor, db: fleetDb, templates, orders, ...access,
      ...(options.now ? { now: options.now } : {}),
      ...(resolveProfiles ? { resolveNames: async (actorIds: readonly string[]) => new Map([...(await resolveProfiles(actorIds)).entries()]
        .flatMap(([actorId, profile]) => (profile.displayName ? [[actorId, profile.displayName] as const] : []))) } : {}),
    }));
    if (options.orgBillingStripe) {
      const billingDb = options.db as unknown as Kysely<OrgBillingDatabase>;
      await bootstrapOrgBillingDatabase(billingDb);
      orgBilling = new OrganizationBillingAccounts({ db: billingDb, stripe: options.orgBillingStripe, appOrigin: resolveAppOrigin(options.env) });
      routes.route("/", createOrgBillingRoutes({
        gate, resolveActor: options.resolveActor, db: billingDb, accounts: orgBilling, ...access,
        ...(options.resolveStepUp ? { resolveStepUp: options.resolveStepUp } : {}),
      }));
    }
    const payerBilling = options.payerBilling ?? orgBilling?.payerBilling();
    const payers = new OrganizationPayers({
      db: fleetDb,
      ...(payerBilling ? { billing: payerBilling } : {}),
      ...(options.now ? { now: options.now } : {}),
      ...(resolveProfiles ? { resolveNames: async (actorIds: readonly string[]) => new Map([...(await resolveProfiles(actorIds)).entries()]
        .flatMap(([actorId, profile]) => (profile.displayName ? [[actorId, profile.displayName] as const] : []))) } : {}),
    });
    routes.route("/", createPayerRoutes({ gate, resolveActor: options.resolveActor, db: fleetDb, payers, projection: access.projection }));
    handovers = new FdeHandovers({
      db: fleetDb,
      ...(options.handoverIntegrations ? { integrations: options.handoverIntegrations } : {}),
      ...(options.handoverMachines ? { machines: options.handoverMachines } : {}),
      ...(options.now ? { now: options.now } : {}),
      ...(resolveProfiles ? { resolveNames: async (actorIds: readonly string[]) => new Map([...(await resolveProfiles(actorIds)).entries()]
        .flatMap(([actorId, profile]) => (profile.displayName ? [[actorId, profile.displayName] as const] : []))) } : {}),
    });
    routes.route("/", createHandoverRoutes({
      gate, resolveActor: options.resolveActor, db: fleetDb, handovers, projection: access.projection,
      ...(options.resolveStepUp ? { resolveStepUp: options.resolveStepUp } : {}),
      ...(options.now ? { now: options.now } : {}),
    }));
    routes.route("/", createOrgUsageRoutes({
      gate, resolveActor: options.resolveActor, db: options.db, ...access,
      ...(options.now ? { now: options.now } : {}),
      ...(resolveProfiles ? { resolveNames: async (actorIds: readonly string[]) => new Map([...(await resolveProfiles(actorIds)).entries()]
        .flatMap(([actorId, profile]) => (profile.displayName ? [[actorId, profile.displayName] as const] : []))) } : {}),
    }));
    routes.route("/", createShareLinkRoutes({ gate, resolveActor: options.resolveActor, db: options.db }));
    const now = options.now ?? (() => new Date());
    groups = new TeamGroups(options.db, now);
    // A membership that ends takes the person's team places with it, in the transaction that ends it.
    organizations?.repository.setMembershipEndedHook((executor, ended) => clearTeamPlaces(executor as unknown as Kysely<TeamOrgDatabase>, ended));
    const clerk = options.env.CLERK_SECRET_KEY ? new ClerkOrganizationUpstreamClient({ secretKey: options.env.CLERK_SECRET_KEY, now }) : undefined;
    const upstream = options.inviteUpstream ?? clerk;
    const joinUpstream = options.joinUpstream ?? clerk;
    cleanups = new ClerkCleanups({
      db: options.db,
      now,
      upstream: {
        ...(upstream ? { revokeInvitation: (organizationId: string, invitationId: string) => upstream.revokeInvitation(organizationId, invitationId) } : {}),
        ...(joinUpstream ? {
          getMembership: (organizationId: string, actorId: string) => joinUpstream.getMembership(organizationId, actorId),
        } : {}),
      },
    });
    const reconciliation = { db: options.db, cleanups, now, ...(joinUpstream ? { upstream: joinUpstream } : {}) };
    const teamMembershipHook = createTeamMembershipHook(reconciliation);
    membershipHook = teamMembershipHook;
    organizations?.setMembershipHook?.(membershipHook);
    organizations?.repository.setMembershipReconcileHook(teamMembershipHook.prepareReconcile);
    sweepRevokes = () => sweepUnresolvedRevokes({ ...reconciliation, ...(organizations ? { reconcile: (id: string) => organizations.projection.reconcile(id) } : {}) });
    invites = new TeamInvites({ db: options.db, groups, cleanups, appOrigin: resolveAppOrigin(options.env), now, ...(upstream ? { upstream } : {}) });
    join = new TeamJoin({
      db: options.db,
      now,
      cleanups,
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
      ...(options.activateOrgAudience ? { activateOrgAudience: options.activateOrgAudience } : {}),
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
      membershipReviews: new MembershipReviews({ db: options.db, now, ...(joinUpstream ? { upstream: joinUpstream } : {}) }),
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
        ["email-invite-settle", () => joiner.settleProjectedEmailInvites()],
        ["clerk-cleanups", () => cleaner.run()],
        ["unresolved-revokes", async () => sweepRevokes?.()],
        ["access-requests", () => requests.sweep()],
        ["fleet-quote-expiry", async () => orders?.expireQuotes()],
        ["handover-resume", async () => handovers?.resumeStalled()],
        ["handover-readonly-expiry", async () => handovers?.endExpiredReadonly()],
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
    handovers,
    orgBilling,
    orgBillingWebhook: orgBilling && options.db ? (() => {
      const accounts = orgBilling;
      const billingDb = options.db as unknown as Kysely<OrgBillingDatabase>;
      return { match: (event: StripeWebhookEvent) => matchOrgBillingEvent(billingDb, event), handle: (event: OrgBillingEvent) => handleOrgBillingEvent(accounts, event) };
    })() : null,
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
