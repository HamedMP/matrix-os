import type { Kysely } from "kysely";
import { registerComputeNodeOperations } from "../compute-nodes/operations.js";
import { createComputeNodesService, type ComputeNodesService } from "../compute-nodes/service.js";
import { bootstrapComputeNodesDatabase, ComputeNodesStore, type ComputeNodesDatabase } from "../compute-nodes/store.js";
import { registerSetupImportOperations } from "../setup-import/operations.js";
import { createSetupImportService, type SetupImportService } from "../setup-import/service.js";
import { bootstrapSetupImportDatabase, SetupImportStore, type SetupImportDatabase } from "../setup-import/store.js";
import type { StudioV2ModuleContext } from "./studio-v2-startup.js";

/** Retries a failed lazy start at most this often, so a down database is not hammered per request. */
const RETRY_MS = 30_000;

function lazy<T>(create: () => Promise<T>): () => Promise<T | null> {
  let pending: Promise<T> | null = null;
  let failedAt = 0;
  return async () => {
    if (!pending) {
      if (Date.now() - failedAt < RETRY_MS) return null;
      pending = create();
    }
    try {
      return await pending;
    } catch (error: unknown) {
      console.warn("[compute-import] start failed:", error instanceof Error ? error.name : "unknown_error");
      pending = null;
      failedAt = Date.now();
      return null;
    }
  };
}

/**
 * Spec 2798 on the gateway: `computeNodes.*` and `setupImport.*` App OS operations over the owner's
 * Postgres. Tables are created on first use, so a missing database answers `unavailable` instead of
 * failing gateway startup. Both are gated by their own Studio v2 flag inside the handlers.
 */
export async function startComputeImportStudio(ctx: StudioV2ModuleContext) {
  const db = ctx.ownerKysely ?? ctx.kysely;
  const computeNodes = lazy<ComputeNodesService>(async () => {
    if (!db) throw new Error("owner database missing");
    const typed = db as Kysely<ComputeNodesDatabase>;
    await bootstrapComputeNodesDatabase(typed);
    return createComputeNodesService(new ComputeNodesStore(typed), { installerSha256: ctx.env.MATRIX_NODE_INSTALLER_SHA256 });
  });
  let setupService: SetupImportService | null = null;
  const setupImport = lazy<SetupImportService>(async () => {
    if (!db) throw new Error("owner database missing");
    const typed = db as Kysely<SetupImportDatabase>;
    await bootstrapSetupImportDatabase(typed);
    setupService = createSetupImportService({ store: new SetupImportStore(typed), scanHome: ctx.env.HOME || ctx.homePath, matrixHome: ctx.homePath });
    return setupService;
  });
  registerComputeNodeOperations({ service: computeNodes, ownerIds: ctx.ownerIds, env: ctx.env });
  registerSetupImportOperations({ service: setupImport, ownerIds: ctx.ownerIds, env: ctx.env });
  return { close: async () => { await setupService?.close(); } };
}
