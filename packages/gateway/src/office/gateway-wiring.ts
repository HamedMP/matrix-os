import type { Context, Hono } from "hono";
import type { Kysely } from "kysely";
import { OFFICE_HOME_BASE_PATH, OFFICE_HOME_BRIDGE_PATH } from "@matrix-os/contracts/office-home";
import { readPrincipalRuntimeConfig, requireRequestPrincipal } from "../request-principal.js";
import { bootstrapOfficeHomeDatabase, type OfficeHomeDb } from "./home/database.js";
import { createOfficeGate, type OfficeFeatureGate } from "./home/gate.js";
import { OfficeHomeRepository } from "./home/repository.js";
import { createOfficeHomeBridgeRoutes, createOfficeHomeRoutes } from "./home/routes.js";
import { OfficeHomeService } from "./home/service.js";
import { createOfficeThumbnailer } from "./home/thumbnail.js";
import type { StudioV2ModuleContext, StudioV2Port } from "../server/studio-v2-startup.js";
import type { LegacyProjectPathAdmission } from "../collaboration/project-path-admission.js";
import { createGatewayAppFileProjectPathAdmission, type createGatewayProjectPathAdmission } from "../server/project-routes.js";
import { closeSharedOfficeEngine } from "./engine-pool.js";
import { createOfficeDocumentRoutes, officeFenceOwnerIds } from "./routes.js";
import type { OfficeEditPublisher } from "./service.js";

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
  /** Receives the committed write after its path lock is released (the office home binds it). */
  onAgentEdit(listener: OfficeEditPublisher): void;
}

/**
 * Builds the gateway's document service at startup. Saves run inside the
 * collaboration project fence for every identity of the gateway's owner,
 * because agent tools call the service in process, with no request principal.
 */
export function createGatewayOfficeDocuments(options: AdmissionOptions): GatewayOfficeDocuments {
  const projectPathAdmission = createGatewayAppFileProjectPathAdmission(options);
  let agentEdit: OfficeEditPublisher | null = null;
  return {
    routes: createOfficeDocumentRoutes({
      homePath: options.homePath,
      onEdited: (path, modifiedAt) => agentEdit?.(path, modifiedAt) ?? Promise.resolve(),
      ...(projectPathAdmission ? { projectPathAdmission, ownerIds: officeFenceOwnerIds() } : {}),
    }),
    projectPathAdmission,
    close: closeSharedOfficeEngine,
    onAgentEdit(listener) { agentEdit = listener; },
  };
}

export interface GatewayOfficeHome {
  /** `/api/office/home/*`, mounted at `OFFICE_HOME_BASE_PATH`. */
  routes: Hono;
  /** `POST /api/bridge/office`, mounted at `OFFICE_HOME_BRIDGE_PATH`. */
  bridgeRoutes: Hono;
  /** Mounts both route sets; call behind the gateway auth middleware. */
  register(app: Hono): void;
  /** Clears the thumbnail cache; call on gateway shutdown. */
  close(): void;
}

/**
 * Builds the office home service at startup, after the owner Postgres is
 * ready: the schema is migrated before the routes mount. Without an owner
 * database (or when migration fails) the routes still mount and answer
 * `unavailable`, so the apps fall back to their shipped start screens.
 */
export async function createGatewayOfficeHome(options: { homePath: string; db: Kysely<any> | null; env?: Readonly<Record<string, string | undefined>>; documents?: Pick<GatewayOfficeDocuments, "onAgentEdit">; featureGate?: () => OfficeFeatureGate | null }): Promise<GatewayOfficeHome> {
  const env = (options.env ?? process.env) as NodeJS.ProcessEnv;
  let service: OfficeHomeService | null = null;
  const thumbnailer = createOfficeThumbnailer({ homePath: options.homePath });
  if (options.db) {
    try {
      const db = options.db as OfficeHomeDb;
      await bootstrapOfficeHomeDatabase(db);
      service = new OfficeHomeService({
        homePath: options.homePath, repository: new OfficeHomeRepository(db),
        thumbnail: thumbnailer,
      });
    } catch (error: unknown) {
      console.error("[office-home] schema unavailable", error instanceof Error ? error.name : "UnknownError");
    }
  }
  const ownerIds = officeFenceOwnerIds(env);
  if (service && options.documents) options.documents.onAgentEdit(agentEditToucher(service, ownerIds[0] ?? null));
  const principalConfig = readPrincipalRuntimeConfig(env);
  const routeOptions = {
    service, homePath: options.homePath, ownerIds,
    resolveOwner: (context: Context) => requireRequestPrincipal(context, principalConfig).userId,
    enabled: createOfficeGate(options.featureGate ?? (() => null), env),
  };
  const routes = createOfficeHomeRoutes(routeOptions);
  const bridgeRoutes = createOfficeHomeBridgeRoutes(routeOptions);
  return {
    routes, bridgeRoutes,
    register(app: Hono) {
      app.route(OFFICE_HOME_BASE_PATH, routes);
      app.route(OFFICE_HOME_BRIDGE_PATH, bridgeRoutes);
    },
    close() { thumbnailer.cache.clear(); },
  };
}

/**
 * Marks a file the agent edited (spec 2788 §5 "agent writes"). Agent tools
 * call the document service in process with no principal, so the row goes
 * under the VPS owner; with no owner id the touch is skipped and logged. The
 * touch is a `save` by the Assistant: it records the edit without moving the
 * file in Recent, because the owner did not open it.
 */
export function agentEditToucher(service: Pick<OfficeHomeService, "touch">, ownerId: string | null): OfficeEditPublisher {
  return async (path, modifiedAt) => {
    const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
    const app = extension === ".docx" ? "docs" : [".xlsx", ".xlsm", ".csv"].includes(extension) ? "sheets" : null;
    if (!app) return;
    if (!ownerId) {
      console.warn("[office-home] agent edit not recorded: no owner id on this gateway");
      return;
    }
    await service.touch(ownerId, { app, path, source: "matrix_home", intent: "save", editedAt: modifiedAt, by: { kind: "agent", label: "Assistant" } });
  };
}

/**
 * WS-10's Studio v2 module (spec 2780 D18): mounts the office home routes and
 * binds agent edits to the home, behind the gateway auth middleware.
 */
/**
 * WS-2's shared gate on the composer (D25); same id and shape as its token.
 * A literal rather than defineStudioV2Port(), so this file takes no value import
 * from the composer that imports it.
 */
export const OFFICE_FEATURE_GATE_PORT: StudioV2Port<OfficeFeatureGate> = { id: "public-api.featureGate" };

export async function startOfficeStudio(ctx: Pick<StudioV2ModuleContext, "app" | "env" | "homePath" | "kysely" | "officeDocuments" | "ports">): Promise<{ close: () => void }> {
  const home = await createGatewayOfficeHome({
    homePath: ctx.homePath, db: ctx.kysely, env: ctx.env, documents: ctx.officeDocuments,
    featureGate: () => ctx.ports.get(OFFICE_FEATURE_GATE_PORT),
  });
  home.register(ctx.app);
  return { close: () => home.close() };
}
