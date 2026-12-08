import { sql, type Kysely } from "kysely";
import type { BrainSettings } from "@matrix-os/contracts/brain";
import type { BrainDatabase } from "./database.js";
import { BrainError } from "./errors.js";

export class BrainSettingsConflict extends BrainError {
  constructor(readonly current: BrainSettings) {
    super("conflict");
  }
}

type Row = { paused_at: Date | null; revision: number };
const toSettings = (row: Row): BrainSettings => ({
  paused: row.paused_at !== null, pausedAt: row.paused_at ? new Date(row.paused_at).toISOString() : null, revision: Number(row.revision),
});

/**
 * Per-owner Brain settings. Pause is one revision-checked UPDATE (`WHERE revision = :base`), so two
 * surfaces can never interleave pause and resume; listeners stop or restart workers after it commits.
 */
export class BrainSettingsService {
  private readonly listeners = new Set<(paused: boolean) => void>();
  private cached: BrainSettings | null = null;

  constructor(private readonly db: Kysely<BrainDatabase>, private readonly ownerId: string) {}

  async get(): Promise<BrainSettings> {
    await this.db.insertInto("brain_settings").values({ owner_id: this.ownerId }).onConflict((oc) => oc.column("owner_id").doNothing()).execute();
    const row = await this.db.selectFrom("brain_settings").select(["paused_at", "revision"]).where("owner_id", "=", this.ownerId).executeTakeFirstOrThrow();
    this.cached = toSettings(row);
    return this.cached;
  }

  /** The last known pause state, for hot paths (the watcher); refreshed by every get/set. */
  isPausedCached(): boolean {
    return this.cached?.paused ?? false;
  }

  async setPaused(paused: boolean, baseRevision: number): Promise<BrainSettings> {
    await this.get();
    const row = await this.db.updateTable("brain_settings")
      .set({ paused_at: paused ? sql`coalesce(paused_at, now())` : null, revision: sql`revision + 1`, updated_at: sql`now()` })
      .where("owner_id", "=", this.ownerId).where("revision", "=", baseRevision)
      .returning(["paused_at", "revision"]).executeTakeFirst();
    if (!row) throw new BrainSettingsConflict(await this.get());
    this.cached = toSettings(row);
    for (const listener of this.listeners) {
      try { listener(paused); } catch (error: unknown) {
        console.warn("[brain] pause listener failed:", error instanceof Error ? error.name : typeof error);
      }
    }
    return this.cached;
  }

  onChange(listener: (paused: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
}
