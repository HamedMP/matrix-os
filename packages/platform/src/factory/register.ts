/**
 * Mounts the platform core factory routes (spec 2730 "Startup and wiring":
 * factory routes are mounted only when their config is present; otherwise
 * 503 `factory_unavailable` with a one-time log). The integrator calls this
 * from platform startup and passes the returned delivery to the Linear and
 * Slack factory routes, and `shutdown` to the platform close path.
 */
import type { Hono } from "hono";
import { PLATFORM_FACTORY_PATHS } from "@matrix-os/contracts/factory";
import type { ClerkAuth } from "../clerk-auth.js";
import type { CustomerVpsConfig } from "../customer-vps-config.js";
import type { PlatformDB } from "../db.js";
import type { ServerFeatureFlags } from "../feature-flags/server-flags.js";
import { appOrigin } from "../origins.js";
import type { SubstrateRegistry } from "../substrates/registry.js";
import type { RuntimeUpstream } from "../substrates/types.js";
import { createFactoryAccess, type FactoryAccess } from "./access.js";
import { createFactoryAccessRoutes } from "./access-routes.js";
import { createFactoryGithubApp } from "./github-app.js";
import { createFactoryGithubRepoLinkStore, type FactoryGithubRepoLinkStore } from "./github-repo-links.js";
import { createFactoryGithubRepoRoutes } from "./github-repo-routes.js";
import { createFactoryUnavailableResponder, parsePlatformFactoryConfig, type PlatformFactoryConfig } from "./config.js";
import { getFactoryMachineById } from "./database.js";
import { createFactoryMachineDelivery, type FactoryMachineDelivery } from "./delivery.js";
import { createFactoryGithubTokenMinter, createFactoryGithubTokenRoutes } from "./github-token.js";
import { createGithubPermissionResolver, type GithubPermissionResolver } from "./github-permissions.js";
import { createFactoryEmployeeAvatarRoutes, factoryAvatarPublicOrigin } from "./employee-avatars.js";
import { createFactoryGithubWebhookRoutes } from "./github-webhook.js";
import {
  createFactoryMachineEnqueuer, createFactoryOwnerAuthenticator, createFactoryProvisioningRoutes, type FactoryOwnerAuthenticator,
} from "./provisioning.js";
import { createFactoryCoordinatorSecretsRoutes } from "./coordinator-secrets.js";
import { createFactoryRelayRoutes } from "./relay-routes.js";

export interface PlatformFactoryDeps {
  env: NodeJS.ProcessEnv;
  db: PlatformDB;
  substrates: SubstrateRegistry;
  /** Bind to the customer VPS proxy dispatcher (TLS policy) used by session routing. */
  fetchUpstream?: (url: string, init: RequestInit, upstream: RuntimeUpstream) => Promise<Response>;
  clerkAuth?: ClerkAuth;
  platformJwtSecret: string;
  legacyContainerRoutingEnabled: boolean;
  /** Present when customer VPS provisioning is configured; hiring needs it. */
  customerVps?: { config: CustomerVpsConfig; dispatch: (jobId: string) => Promise<void> };
  authenticate?: FactoryOwnerAuthenticator;
  /** Server-side PostHog flags; the `software-factory` flag decides who may use the factory. */
  flags?: ServerFeatureFlags;
  /** Overrides the flag-backed access check (tests). */
  access?: FactoryAccess;
  /** GitHub API fetch (tests). */
  githubFetch?: typeof fetch;
  log?: (message: string) => void;
}

export interface PlatformFactory {
  config: PlatformFactoryConfig;
  /** Shared signed delivery to gateways, or null when the relay is not configured. */
  delivery: FactoryMachineDelivery | null;
  /** Who may use the factory: nobody until it is installed, then the `software-factory` flag (or the dev fallback list without a flags key). */
  access: FactoryAccess;
  links: FactoryGithubRepoLinkStore;
  /** Repo permission lookups through the GitHub App (null without GitHub config). */
  githubPermissions: GithubPermissionResolver | null;
  /** Public origin of employee avatar URLs (Slack `icon_url` must be on it). */
  avatarOrigin: string;
  /** Seeds `MATRIX_FACTORY_GITHUB_SOURCES` links and learns the bot login. Never throws. */
  start(): Promise<void>;
  shutdown(): void;
}

export function registerPlatformFactory(app: Hono<any>, deps: PlatformFactoryDeps): PlatformFactory {
  const log = deps.log ?? ((message: string) => console.warn(message));
  const config = parsePlatformFactoryConfig(deps.env);
  if (config.invalid.length) log(`[platform-factory] invalid configuration: ${config.invalid.join(", ")}`);
  const unavailable = createFactoryUnavailableResponder(log);
  const cleanups: Array<() => void> = [];
  // Capability AND flag: the factory is installed only when its GitHub app credentials are bound
  // (FACTORY_ENABLED on the deploy). Without them nobody may use it, whatever the flag says.
  const installed = Boolean(config.relay && config.github);
  const flagAccess = deps.access ?? createFactoryAccess({ flags: deps.flags, fallbackOwners: config.fallbackOwners, log });
  const access: FactoryAccess = installed ? flagAccess : { allowed: async () => false };
  const links = createFactoryGithubRepoLinkStore(deps.db, { env: deps.env });
  const avatarOrigin = factoryAvatarPublicOrigin(deps.env);
  const authenticate = deps.authenticate ?? createFactoryOwnerAuthenticator({
    db: deps.db, clerkAuth: deps.clerkAuth, platformJwtSecret: deps.platformJwtSecret,
    legacyContainerRoutingEnabled: deps.legacyContainerRoutingEnabled,
  });
  const githubApp = config.github
    ? createFactoryGithubApp({ config: config.github, ...(deps.githubFetch ? { fetchImpl: deps.githubFetch } : {}), log })
    : null;

  const delivery = config.relay
    ? createFactoryMachineDelivery({
        db: deps.db, platformSecret: config.relay.platformSecret, substrates: deps.substrates, loadMachine: (id) => getFactoryMachineById(deps.db, id),
        ...(deps.fetchUpstream ? { fetchUpstream: deps.fetchUpstream } : {}),
      })
    : null;

  if (config.relay && delivery) {
    const relay = createFactoryRelayRoutes({ db: deps.db, platformSecret: config.relay.platformSecret, delivery });
    cleanups.push(() => relay.limiter.clear());
    app.route("/", relay.app);
    // Rollout: main computers provisioned before the factory fetch their secrets at gateway startup.
    const secrets = createFactoryCoordinatorSecretsRoutes({ db: deps.db, platformSecret: config.relay.platformSecret });
    cleanups.push(() => secrets.limiter.clear());
    app.route("/", secrets.app);
    const accessRoutes = createFactoryAccessRoutes({ db: deps.db, platformSecret: config.relay.platformSecret, access });
    cleanups.push(() => accessRoutes.limiter.clear());
    app.route("/", accessRoutes.app);
    const avatarRoutes = createFactoryEmployeeAvatarRoutes({
      db: deps.db, platformSecret: config.relay.platformSecret, publicOrigin: avatarOrigin, env: deps.env, log,
    });
    cleanups.push(() => avatarRoutes.limiter.clear());
    app.route("/", avatarRoutes.app);
  } else {
    unavailable(app, "relay", [
      PLATFORM_FACTORY_PATHS.relay, PLATFORM_FACTORY_PATHS.coordinatorSecrets, PLATFORM_FACTORY_PATHS.access, PLATFORM_FACTORY_PATHS.employeeAvatar,
    ]);
  }

  let githubPermissions: GithubPermissionResolver | null = null;
  if (config.relay && config.github && githubApp && delivery) {
    const minter = createFactoryGithubTokenMinter({ config: config.github, ...(deps.githubFetch ? { fetchImpl: deps.githubFetch } : {}) });
    cleanups.push(() => minter.clear());
    app.route("/", createFactoryGithubTokenRoutes({
      db: deps.db, platformSecret: config.relay.platformSecret, sources: links, botLogin: () => githubApp.botLogin(), minter,
    }));
    const permissions = createGithubPermissionResolver({
      minter, botLogin: () => githubApp.currentBotLogin(), ...(deps.githubFetch ? { fetchImpl: deps.githubFetch } : {}),
    });
    cleanups.push(() => permissions.clear());
    githubPermissions = permissions;
    app.route("/", createFactoryGithubWebhookRoutes({ db: deps.db, webhookSecret: config.github.webhookSecret, sources: links, delivery, permissions }));
    app.route("/", createFactoryGithubRepoRoutes({
      authenticate, access, github: githubApp, links, appOrigin: appOrigin(deps.env), log, revokeRepoTokens: (repo) => minter.revokeRepo(repo),
    }));
  } else {
    unavailable(app, "github", [
      PLATFORM_FACTORY_PATHS.githubToken, PLATFORM_FACTORY_PATHS.githubWebhook, PLATFORM_FACTORY_PATHS.githubInstallations,
      PLATFORM_FACTORY_PATHS.githubRepos, PLATFORM_FACTORY_PATHS.githubRepo,
    ]);
  }

  if (installed && config.provisioning && deps.customerVps) {
    app.route("/", createFactoryProvisioningRoutes({
      db: deps.db,
      config: config.provisioning,
      access,
      authenticate,
      enqueue: createFactoryMachineEnqueuer({ config: deps.customerVps.config }),
      dispatch: deps.customerVps.dispatch,
    }));
  } else {
    unavailable(app, "provisioning", [PLATFORM_FACTORY_PATHS.computers]);
  }

  return {
    config,
    delivery,
    access,
    links,
    githubPermissions,
    avatarOrigin,
    async start() {
      if (!config.github || !githubApp) return;
      try {
        const seeded = await links.seed(config.github.seedSources, new Date());
        if (seeded > 0) log(`[platform-factory] seeded ${seeded} GitHub repo link(s) from MATRIX_FACTORY_GITHUB_SOURCES`);
      } catch (error: unknown) {
        log(`[platform-factory] GitHub repo link seed failed: ${error instanceof Error ? error.name : "UnknownError"}`);
      }
      try {
        await githubApp.botLogin();
      } catch (error: unknown) {
        log(`[platform-factory] GitHub app slug lookup failed: ${error instanceof Error ? error.name : "UnknownError"}`);
      }
    },
    shutdown() {
      for (const cleanup of cleanups) cleanup();
    },
  };
}
