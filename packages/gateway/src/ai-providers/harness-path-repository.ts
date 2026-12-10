import type { ChatDefaultsWriteTarget, ProviderDiscoveredHarnessId } from "@matrix-os/contracts";
import { ProviderDiscoveredHarnessIdSchema, ProviderHarnessPathInputSchema } from "@matrix-os/contracts";
import { sql, type Kysely } from "kysely";
import { z } from "zod/v4";
import { ProviderSettingsStoreError } from "./provider-settings-errors.js";

const OverridesSchema = z.partialRecord(ProviderDiscoveredHarnessIdSchema, ProviderHarnessPathInputSchema.shape.path.unwrap())
  .refine(overrides => Object.keys(overrides).length <= 23);
export type HarnessPathOverrides = z.infer<typeof OverridesSchema>;
export interface HarnessPathSettings { revision: number; overrides: HarnessPathOverrides }

const StoredSettingsSchema = z.object({ revision: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), overrides: OverridesSchema });

export function createHarnessPathRepository(db: Kysely<any>) {
  let ready: Promise<unknown> | undefined;
  const bootstrap = () => ready ??= db.transaction().execute(async tx => {
    await sql`SELECT pg_advisory_xact_lock(hashtext(current_schema()), hashtext('provider_harness_paths'))`.execute(tx);
    await sql`CREATE TABLE IF NOT EXISTS provider_harness_paths (
      owner_id TEXT NOT NULL, machine_id TEXT NOT NULL, runtime_slot TEXT NOT NULL,
      revision BIGINT NOT NULL DEFAULT 0, overrides JSONB NOT NULL DEFAULT '{}',
      PRIMARY KEY (owner_id, machine_id, runtime_slot)
    )`.execute(tx);
  }).catch((error: unknown) => { ready = undefined; throw error; });

  const select = (scope: ChatDefaultsWriteTarget) => sql<HarnessPathSettings>`SELECT revision, overrides FROM provider_harness_paths
    WHERE owner_id = ${scope.ownerId} AND machine_id = ${scope.machineId} AND runtime_slot = ${scope.runtimeSlot}`;

  return {
    async read(scope: ChatDefaultsWriteTarget): Promise<HarnessPathSettings> {
      await bootstrap();
      const { rows: [row] } = await select(scope).execute(db);
      return row ? StoredSettingsSchema.parse(row) : { revision: 0, overrides: {} };
    },
    async write(scope: ChatDefaultsWriteTarget, id: ProviderDiscoveredHarnessId, path: string | null, baseRevision: number): Promise<HarnessPathSettings> {
      await bootstrap();
      return db.transaction().execute(async tx => {
        await sql`INSERT INTO provider_harness_paths (owner_id, machine_id, runtime_slot)
          VALUES (${scope.ownerId}, ${scope.machineId}, ${scope.runtimeSlot}) ON CONFLICT DO NOTHING`.execute(tx);
        const { rows: [row] } = await sql<HarnessPathSettings>`${select(scope)} FOR UPDATE`.execute(tx);
        const current = StoredSettingsSchema.parse(row);
        if (current.revision !== baseRevision) throw new ProviderSettingsStoreError("revision_conflict", 409, { latestRevision: current.revision });
        const overrides = { ...current.overrides };
        if (path === null) delete overrides[id];
        else overrides[id] = path;
        const parsed = OverridesSchema.safeParse(overrides);
        if (!parsed.success) throw new ProviderSettingsStoreError("invalid_request", 400);
        const revision = current.revision + 1;
        await sql`UPDATE provider_harness_paths SET revision = ${revision}, overrides = ${JSON.stringify(parsed.data)}::jsonb
          WHERE owner_id = ${scope.ownerId} AND machine_id = ${scope.machineId} AND runtime_slot = ${scope.runtimeSlot}`.execute(tx);
        return { revision, overrides: parsed.data };
      });
    },
  };
}
