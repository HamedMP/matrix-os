import type { Context, Hono } from "hono";
import type { Kysely } from "kysely";
import { OFFICE_HOME_BASE_PATH, OFFICE_HOME_BRIDGE_PATH } from "@matrix-os/contracts/office-home";
import { readPrincipalRuntimeConfig, requireRequestPrincipal } from "../request-principal.js";
import { bootstrapOfficeHomeDatabase, type OfficeHomeDb } from "./home/database.js";
import { officeHomeEnabled } from "./home/gate.js";
import { OfficeHomeRepository } from "./home/repository.js";
import { createOfficeHomeBridgeRoutes, createOfficeHomeRoutes } from "./home/routes.js";
import { OfficeHomeService } from "./home/service.js";
import type { LegacyProjectPathAdmission } from "../collaboration/project-path-admission.js";
import { createGatewayAppFileProjectPathAdmission, type createGatewayProjectPathAdmission } from "../server/project-routes.js";
import { closeSharedOfficeEngine } from "./engine-pool.js";
import { createOfficeDocumentRoutes, officeFenceOwnerIds } from "./routes.js";

type AdmissionOptions = Parameters<typeof createGatewayProjectPathAdmission>[0];

export interface GatewayOfficeDocuments {
  /** One document service for the kernel tools and the `/api/office` routes: one per-path lock. */
  routes: Hono;
  /**
   * The project write fence for document saves, undefined without a
   * collaboration database. The app file bridge takes the same instance. It
   * matches paths without synchronous filesystem calls; the saves themselves
   * resolve paths asynchronously inside the held admission.
   */
  projectPathAdmission: LegacyProjectPathAdmission | undefined;
  /** Ends the document engine threads. Call on gateway shutdown; never rejects. */
  close(): Promise<void>;
}

/**
 * Builds the gateway's document service at startup. Saves run inside the
 * collaboration project fence for every identity of the gateway's owner,
 * because agent tools call the service in process, with no request principal.
 */
export function createGatewayOfficeDocuments(options: AdmissionOptions): GatewayOfficeDocuments {
  const projectPathAdmission = createGatewayAppFileProjectPathAdmission(options);
  return {
    routes: createOfficeDocumentRoutes({
      homePath: options.homePath,
      ...(projectPathAdmission ? { projectPathAdmission, ownerIds: officeFenceOwnerIds() } : {}),
    }),
    projectPathAdmission,
    close: closeSharedOfficeEngine,
  };
}

export interface GatewayOfficeHome {
  /** `/api/office/home/*`, mounted at `OFFICE_HOME_BASE_PATH`. */
  routes: Hono;
  /** `POST /api/bridge/office`, mounted at `OFFICE_HOME_BRIDGE_PATH`. */
  bridgeRoutes: Hono;
  /** Mounts both route sets; call behind the gateway auth middleware. */
  register(app: Hono): void;
}

/**
 * Builds the office home service at startup, after the owner Postgres is
 * ready: the schema is migrated before the routes mount. Without an owner
 * database (or when migration fails) the routes still mount and answer
 * `unavailable`, so the apps fall back to their shipped start screens.
 */
export async function createGatewayOfficeHome(options: { homePath: string; db: Kysely<any> | null; env?: NodeJS.ProcessEnv }): Promise<GatewayOfficeHome> {
  const env = options.env ?? process.env;
  let service: OfficeHomeService | null = null;
  if (options.db) {
    try {
      const db = options.db as OfficeHomeDb;
      await bootstrapOfficeHomeDatabase(db);
      service = new OfficeHomeService({ homePath: options.homePath, repository: new OfficeHomeRepository(db) });
    } catch (error: unknown) {
      console.error("[office-home] schema unavailable", error instanceof Error ? error.name : "UnknownError");
    }
  }
  const principalConfig = readPrincipalRuntimeConfig(env);
  const routeOptions = {
    service, homePath: options.homePath, ownerIds: officeFenceOwnerIds(env),
    resolveOwner: (context: Context) => requireRequestPrincipal(context, principalConfig).userId,
    enabled: () => officeHomeEnabled(env),
  };
  const routes = createOfficeHomeRoutes(routeOptions);
  const bridgeRoutes = createOfficeHomeBridgeRoutes(routeOptions);
  return {
    routes, bridgeRoutes,
    register(app) {
      app.route(OFFICE_HOME_BASE_PATH, routes);
      app.route(OFFICE_HOME_BRIDGE_PATH, bridgeRoutes);
    },
  };
}
