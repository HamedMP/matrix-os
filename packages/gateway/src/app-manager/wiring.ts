/** Gateway composition for Settings > Apps (spec 2712, layer 1). */
import type { ServerMessage } from "../server/types.js";
import type { AppCatalogStateRepository } from "./catalog-state-repository.js";
import { AppManagerService, type AppSharePort } from "./service.js";

export interface OwnerAppManagerInput {
  homePath: string;
  repository: AppCatalogStateRepository | null;
  /** Live share service; undefined until collaborative app readiness is enabled. */
  shares: () => AppSharePort | undefined;
  collaborationConfigured: boolean;
  broadcast(message: ServerMessage): void;
  /** Lets lazy provisioning recreate a schema if an app with the same slug returns. */
  forgetProvisionedAppSlug(storageSlug: string): void;
}

export function createOwnerAppManager(input: OwnerAppManagerInput): AppManagerService | null {
  if (!input.repository) return null;
  return new AppManagerService({
    homePath: input.homePath,
    repository: input.repository,
    shares: () => {
      const service = input.shares();
      if (service) return { kind: "ready", service };
      return input.collaborationConfigured ? { kind: "unavailable" } : { kind: "none" };
    },
    onCatalogChanged: ({ slug, change }) => input.broadcast({ type: "apps:catalog-changed", slug, change }),
    onDeleted: input.forgetProvisionedAppSlug,
  });
}

/** The owner principal Settings > Apps accepts, matching the gateway's other owner-only routes. */
export function resolveAppManagerOwnerId(env: NodeJS.ProcessEnv = process.env): string | null {
  const configured = env.MATRIX_USER_ID ?? env.MATRIX_CLERK_USER_ID;
  if (configured) return configured;
  return !env.MATRIX_AUTH_TOKEN && env.NODE_ENV !== "production" ? "default" : null;
}
