import { hostname } from "node:os";
import type { Hono } from "hono";
import type { Kysely } from "kysely";
import type { BrainDatabase } from "../brain/database.js";
import { BrainEventBus } from "../brain/events.js";
import { readBrainFlags, type BrainFlagReader } from "../brain/flags.js";
import { bootstrapBrainDatabase } from "../brain/migrations.js";
import { createBrainRoutes, type BrainRuntime } from "../brain/vault-routes.js";
import { VaultService } from "../brain/vault-service.js";

export interface StartBrainOptions {
  app: Hono;
  homePath: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the owner pool is shared across many schemas
  db: Kysely<any> | null;
  ownerIds: readonly string[];
  env?: NodeJS.ProcessEnv;
  flags?: BrainFlagReader;
}

export interface BrainHandle {
  runtime: BrainRuntime | null;
  close(): Promise<void>;
}

/**
 * Starts Brain and mounts `/api/brain`. A failure in any step logs the cause and leaves the routes
 * answering 503 `unavailable`; it never blocks gateway start. Shutdown drains event subscribers;
 * the gateway's pool owner closes the database afterwards.
 */
export async function startBrain(options: StartBrainOptions): Promise<BrainHandle> {
  const env = options.env ?? process.env;
  const flags = options.flags ?? readBrainFlags(env);
  let runtime: BrainRuntime | null = null;
  try {
    if (!options.db) throw new Error("owner database is not configured");
    const db = options.db as Kysely<BrainDatabase>;
    await bootstrapBrainDatabase(db);
    const events = new BrainEventBus({ db });
    const ownerId = options.ownerIds[0];
    const vault = new VaultService({
      homePath: options.homePath,
      onChange: (change) => {
        if (!ownerId) return;
        void events.append(ownerId, { type: "brain.note.changed", payload: change }).catch((error: unknown) => {
          console.warn("[brain] note event failed:", error instanceof Error ? error.name : typeof error);
        });
      },
    });
    const swept = await vault.sweepTemps();
    if (swept > 0) console.info(`[brain] removed ${swept} stray note temp files`);
    runtime = { vault, events };
  } catch (error: unknown) {
    console.warn("[brain] startup failed; Brain routes answer unavailable:", error instanceof Error ? error.message : typeof error);
  }
  const started = runtime;
  options.app.route("/api/brain", createBrainRoutes({
    runtime: () => started, flags, ownerIds: options.ownerIds,
    computerName: () => env.MATRIX_COMPUTER_NAME ?? env.MATRIX_HANDLE ?? hostname(),
  }));
  return {
    runtime: started,
    async close() { started?.events.close(); },
  };
}
