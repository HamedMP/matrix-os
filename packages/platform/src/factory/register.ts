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
import type { SubstrateRegistry } from "../substrates/registry.js";
import type { RuntimeUpstream } from "../substrates/types.js";
import { createFactoryUnavailableResponder, parsePlatformFactoryConfig, type PlatformFactoryConfig } from "./config.js";
import { getFactoryMachineById } from "./database.js";
import { createFactoryMachineDelivery, type FactoryMachineDelivery } from "./delivery.js";
import { createFactoryGithubTokenMinter, createFactoryGithubTokenRoutes } from "./github-token.js";
import { createGithubPermissionResolver } from "./github-permissions.js";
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
  log?: (message: string) => void;
}

export interface PlatformFactory {
  config: PlatformFactoryConfig;
  /** Shared signed delivery to gateways, or null when the relay is not configured. */
  delivery: FactoryMachineDelivery | null;
  shutdown(): void;
}

export function registerPlatformFactory(app: Hono<any>, deps: PlatformFactoryDeps): PlatformFactory {
  const log = deps.log ?? ((message: string) => console.warn(message));
  const config = parsePlatformFactoryConfig(deps.env);
  if (config.invalid.length) log(`[platform-factory] invalid configuration: ${config.invalid.join(", ")}`);
  const unavailable = createFactoryUnavailableResponder(log);
  const cleanups: Array<() => void> = [];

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
  } else {
    unavailable(app, "relay", [PLATFORM_FACTORY_PATHS.relay, PLATFORM_FACTORY_PATHS.coordinatorSecrets]);
  }

  if (config.relay && config.github && delivery) {
    const minter = createFactoryGithubTokenMinter({ config: config.github });
    cleanups.push(() => minter.clear());
    app.route("/", createFactoryGithubTokenRoutes({ db: deps.db, platformSecret: config.relay.platformSecret, github: config.github, minter }));
    const permissions = createGithubPermissionResolver({ minter, botLogin: config.github.botLogin });
    cleanups.push(() => permissions.clear());
    app.route("/", createFactoryGithubWebhookRoutes({ db: deps.db, github: config.github, delivery, permissions }));
  } else {
    unavailable(app, "github", [PLATFORM_FACTORY_PATHS.githubToken, PLATFORM_FACTORY_PATHS.githubWebhook]);
  }

  if (config.provisioning && deps.customerVps) {
    app.route("/", createFactoryProvisioningRoutes({
      db: deps.db,
      config: config.provisioning,
      authenticate: deps.authenticate ?? createFactoryOwnerAuthenticator({
        db: deps.db, clerkAuth: deps.clerkAuth, platformJwtSecret: deps.platformJwtSecret,
        legacyContainerRoutingEnabled: deps.legacyContainerRoutingEnabled,
      }),
      enqueue: createFactoryMachineEnqueuer({ config: deps.customerVps.config }),
      dispatch: deps.customerVps.dispatch,
    }));
  } else {
    unavailable(app, "provisioning", [PLATFORM_FACTORY_PATHS.computers]);
  }

  return {
    config,
    delivery,
    shutdown() {
      for (const cleanup of cleanups) cleanup();
    },
  };
}
