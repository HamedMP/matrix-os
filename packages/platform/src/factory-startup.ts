/**
 * Platform factory composition (spec 2730 "Platform pieces"): the core routes
 * (relay, GitHub token and webhook, provisioning), the Linear agent and the
 * factory Slack path, each mounted only when its configuration is present.
 * Linear and Slack reach the owner's main computer through the core relay
 * delivery, so they need the relay configured. The caller mounts `routes`
 * before tenant routing, uses `slackRoutes` in place of the company Slack
 * routes (the factory ingress goes first), and calls `close()` on shutdown.
 */
import { Hono } from "hono";
import type { Kysely } from "kysely";
import type { Agent } from "undici";
import type { ClerkAuth } from "./clerk-auth.js";
import type { PlatformCollaborationComposition } from "./collaboration/wiring.js";
import type { CustomerVpsConfig } from "./customer-vps-config.js";
import type { PlatformDB } from "./db.js";
import type { ServerFeatureFlags } from "./feature-flags/server-flags.js";
import { getFactoryCoordinatorMachine } from "./factory/database.js";
import type { FactoryMachineDelivery } from "./factory/delivery.js";
import { FACTORY_PLATFORM_ORIGIN_SLOT } from "./factory/github-webhook.js";
import {
  createOwnerOrganizationMemberLookup, loadFactoryLinearConfig, registerPlatformFactoryLinear, type FactoryLinearDatabase, type LinearActorDirectory,
} from "./factory/linear/index.js";
import { registerPlatformFactory, type PlatformFactory } from "./factory/register.js";
import { authenticateFactoryRuntime, factoryRuntimeHeaders } from "./factory/runtime-auth.js";
import type { LinearPeople } from "./factory/linear/index.js";
import { createFactoryLinkedAccountRoutes, createOrganizationPeopleDirectory, createOwnerOnlyPeopleDirectory } from "./factory/linked-accounts.js";
import { registerPlatformFactorySlack, withFactorySlackIngress, type FactorySlackDatabase } from "./factory/slack/index.js";
import type { FactoryScopeRoute } from "./factory/isolation.js";
import { createJourneyUserResolver } from "./journey-routes.js";
import type { PlatformOrganizations } from "./organizations/wiring.js";
import { fetchDeviceDisplayProfile } from "./provisioning-identity.js";
import type { SlackApi, SlackAppConfig } from "./slack/types.js";
import type { SlackRepository } from "./slack/repository.js";
import type { SubstrateRegistry } from "./substrates/registry.js";
import type { RuntimeUpstream } from "./substrates/types.js";
import { dispatcherForUpstream } from "./substrates/upstream-transport.js";
import { FACTORY_LIMITS, type FactoryRelayMessage } from "@matrix-os/contracts/factory";
import type { Context } from "hono";

export interface PlatformFactoryStartupOptions {
  env: NodeJS.ProcessEnv;
  db: PlatformDB;
  platformJwtSecret: string;
  legacyContainerRoutingEnabled: boolean;
  substrates: SubstrateRegistry;
  clerkAuth?: ClerkAuth;
  collaboration?: PlatformCollaborationComposition;
  customerVpsProxyDispatcher?: Agent;
  customerVps?: { config: CustomerVpsConfig; dispatchJobs(): Promise<unknown> };
  /** The company Slack app and its parsed config (from `bootstrapPlatformSlack`), when it is configured. */
  slack: { routes: Hono<any>; repository?: SlackRepository; api?: SlackApi; config?: SlackAppConfig };
  /** Server-side PostHog flags; `software-factory` decides who may use the factory. */
  flags?: ServerFeatureFlags;
  startCleanup: boolean;
}

export interface PlatformFactoryStartup {
  core: PlatformFactory;
  /** Factory core and Linear routes. */
  routes: Hono<any>;
  /** The company Slack routes, with the factory Slack ingress and routes in front when configured. */
  slackRoutes: Hono<any>;
  close(): Promise<void>;
}

export async function bootstrapPlatformFactory(options: PlatformFactoryStartupOptions): Promise<PlatformFactoryStartup> {
  const log = (message: string) => console.warn(message);
  const routes = new Hono();
  const vpsDispatcher = options.customerVpsProxyDispatcher;
  // Metal computers need the verified TLS server name and CA; VPS computers use the shared VPS dispatcher.
  const fetchUpstream = vpsDispatcher
    ? (url: string, init: RequestInit, upstream: RuntimeUpstream) => fetch(url, {
        ...init, signal: init.signal ?? AbortSignal.timeout(FACTORY_LIMITS.relayWakeTimeoutMs), dispatcher: dispatcherForUpstream(upstream, vpsDispatcher),
      } as RequestInit)
    : undefined;
  const core = registerPlatformFactory(routes, {
    env: options.env, db: options.db, substrates: options.substrates, platformJwtSecret: options.platformJwtSecret,
    legacyContainerRoutingEnabled: options.legacyContainerRoutingEnabled, ...(fetchUpstream ? { fetchUpstream } : {}),
    ...(options.clerkAuth ? { clerkAuth: options.clerkAuth } : {}),
    ...(options.customerVps ? { customerVps: { config: options.customerVps.config, dispatch: async () => { await options.customerVps!.dispatchJobs(); } } } : {}),
    ...(options.flags ? { flags: options.flags } : {}),
    log,
  });
  await core.start();
  const closers: Array<() => Promise<void> | void> = [() => core.shutdown()];
  const platformSecret = core.config.relay?.platformSecret;
  const delivery: FactoryMachineDelivery | null = core.delivery;
  const resolveActor = createJourneyUserResolver({ clerkAuth: options.clerkAuth, syncJwtSecret: options.platformJwtSecret });

  async function mainComputer(c: Context, route: FactoryScopeRoute): Promise<{ ownerId: string } | null> {
    if (!platformSecret) return null;
    const result = await authenticateFactoryRuntime({ db: options.db, platformSecret, route, ...factoryRuntimeHeaders(c) });
    return result.ok && result.role === "coordinator" ? { ownerId: result.machine.clerkUserId } : null;
  }
  async function toOwner(ownerId: string, message: FactoryRelayMessage): Promise<{ status: number }> {
    if (!delivery) return { status: 503 };
    const target = await getFactoryCoordinatorMachine(options.db, ownerId);
    if (!target) return { status: 404 };
    const result = await delivery.deliver(target, message, { originSlot: FACTORY_PLATFORM_ORIGIN_SLOT, wake: true });
    return { status: result.status };
  }
  const organizations = options.collaboration && "organizations" in options.collaboration ? options.collaboration.organizations : undefined;
  const actorDirectory = linearActorDirectory(options.env, organizations);
  const linearConfig = loadFactoryLinearConfig(options.env);
  let linearPeople: LinearPeople | null = null;
  if (linearConfig && delivery) {
    const linear = await registerPlatformFactoryLinear({
      db: options.db.kysely as unknown as Kysely<FactoryLinearDatabase>, config: linearConfig,
      resolveOwner: resolveActor,
      ownerAllowed: (ownerId) => core.access.allowed(ownerId),
      authenticateMainComputer: (c) => mainComputer(c, "linear-activity"),
      relayToMain: ({ ownerId, message }) => toOwner(ownerId, message),
      directory: actorDirectory,
      startCleanup: options.startCleanup,
    });
    routes.route("/", linear.routes);
    linearPeople = linear.people;
    closers.push(() => linear.close());
  } else if (linearConfig) {
    log("[platform-factory] Linear is configured but the relay is not; Linear factory routes are off");
  }
  let slackRoutes = options.slack.routes;
  if (delivery && options.slack.config && options.slack.repository && options.slack.api && organizations) {
    const factorySlack = await registerPlatformFactorySlack({
      db: options.db.kysely as unknown as Kysely<FactorySlackDatabase>, config: options.slack.config,
      slackRepository: options.slack.repository, api: options.slack.api, resolveActor,
      isCurrentMember: (input) => organizations.projection.isCurrentMember(input),
      async requireOrgAdmin(input) {
        if (!(await organizations.projection.isCurrentMember(input))) return false;
        const membership = await organizations.repository.getMembership(input);
        return membership?.state === "active" && membership.role === "org:admin";
      },
      // Phase 1: the binding admin is the factory owner and must be allowed the factory (the software-factory flag).
      authorizeFactoryChannel: async ({ actorId }) => ((await core.access.allowed(actorId)) ? { ownerId: actorId } : null),
      authenticateMainComputer: (c) => mainComputer(c, "slack-post"),
      forwardToOwner: ({ ownerId, message }) => toOwner(ownerId, message),
      avatarOrigin: core.avatarOrigin,
      startCleanup: options.startCleanup,
    });
    slackRoutes = withFactorySlackIngress(options.slack.routes as Hono, factorySlack);
    closers.push(() => factorySlack.close());
  }

  // Control Tower "Linked accounts": Slack links, Linear matches and GitHub permission for the owner's main computer.
  if (platformSecret) {
    const slackRepository = options.slack.repository;
    const slackConfig = options.slack.config;
    const linked = createFactoryLinkedAccountRoutes({
      db: options.db, platformSecret,
      people: organizations
        ? createOrganizationPeopleDirectory({
            listOrganizationIds: async (ownerId) => (await organizations.repository.listOrganizationsForActor(ownerId)).map((row) => row.organization.organizationId),
            isCurrentMember: (input) => organizations.projection.isCurrentMember(input),
            listMembers: (organizationId, page) => organizations.repository.listMembers(organizationId, page),
            listMemberships: (input) => organizations.repository.listActiveMembershipsAmong(input),
            ownerEmail: (ownerId) => actorDirectory.ownerEmail(ownerId),
          }, { log: (message) => log(`[factory-linked-accounts] ${message}`) })
        : createOwnerOnlyPeopleDirectory((ownerId) => actorDirectory.ownerEmail(ownerId), { log: (message) => log(`[factory-linked-accounts] ${message}`) }),
      // Each person's organizations are the owner's checked current organizations they are an active member of.
      slackLinked: slackConfig && slackRepository && organizations
        ? async ({ people }) => slackRepository.linkedActors({
            appId: slackConfig.appId,
            memberships: people.flatMap((person) => person.organizationIds.map((organizationId) => ({ actorId: person.actorId, organizationId }))),
          })
        : null,
      linear: linearPeople,
      github: core.githubPermissions,
      findRepo: (repo) => core.links.findByRepo(repo),
      log,
    });
    routes.route("/", linked.app);
    closers.push(() => linked.limiter.clear());
  }

  return {
    core, routes, slackRoutes,
    async close() {
      for (const close of closers.splice(0).reverse()) {
        try {
          await close();
        } catch (error: unknown) {
          log(`[platform-factory] shutdown step failed: ${error instanceof Error ? error.name : "UnknownError"}`);
        }
      }
    },
  };
}

const OWNER_EMAIL_TTL_MS = 10 * 60 * 1000;
const OWNER_EMAIL_CACHE_MAX = 64;

/**
 * Linear authors map to Matrix users through the owner's Clerk email (for the
 * owner) and the owner's organization members' emails (for teammates).
 */
function linearActorDirectory(
  env: NodeJS.ProcessEnv,
  organizations: Pick<PlatformOrganizations, "repository" | "projection"> | undefined,
): LinearActorDirectory {
  const ownerEmails = new Map<string, { email: string | null; expiresAt: number }>();
  const memberForEmail = organizations
    ? createOwnerOrganizationMemberLookup({
        listOrganizationIds: async (ownerId) => (await organizations.repository.listOrganizationsForActor(ownerId)).map((row) => row.organization.organizationId),
        findMembersByEmail: (input) => organizations.repository.findActiveMembersByEmail(input),
        isCurrentMember: (input) => organizations.projection.isCurrentMember(input),
      })
    : async () => null;
  return {
    async ownerEmail(ownerId) {
      const cached = ownerEmails.get(ownerId);
      if (cached && cached.expiresAt > Date.now()) return cached.email;
      ownerEmails.delete(ownerId);
      const email = (await fetchDeviceDisplayProfile(ownerId, env))?.email?.toLowerCase() ?? null;
      ownerEmails.set(ownerId, { email, expiresAt: Date.now() + OWNER_EMAIL_TTL_MS });
      while (ownerEmails.size > OWNER_EMAIL_CACHE_MAX) ownerEmails.delete(ownerEmails.keys().next().value!);
      return email;
    },
    memberForEmail,
  };
}
