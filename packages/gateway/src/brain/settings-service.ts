import { sql, type Kysely } from "kysely";
import type { BrainSettings } from "@matrix-os/contracts/brain";
import type { BrainDatabase } from "./database.js";
import { BrainError } from "./errors.js";

/** S-3: workers stop within 2 s of a pause. */
export const PAUSE_DRAIN_MS = 2_000;
const MAX_PAUSE_LISTENERS = 32;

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
  private readonly listeners = new Set<(settings: BrainSettings) => void | Promise<void>>();
  private cached: BrainSettings | null = null;

  /** Never let a slow read put back an older state than one already seen (revisions only grow). */
  private remember(settings: BrainSettings): BrainSettings {
    if (!this.cached || settings.revision >= this.cached.revision) this.cached = settings;
    return this.cached;
  }

  constructor(private readonly db: Kysely<BrainDatabase>, private readonly ownerId: string) {}

  async get(): Promise<BrainSettings> {
    await this.db.insertInto("brain_settings").values({ owner_id: this.ownerId }).onConflict((oc) => oc.column("owner_id").doNothing()).execute();
    const row = await this.db.selectFrom("brain_settings").select(["paused_at", "revision"]).where("owner_id", "=", this.ownerId).executeTakeFirstOrThrow();
    return this.remember(toSettings(row));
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
    const committed = toSettings(row);
    this.remember(committed);
    // Listeners get the committed row (not a later read) and are awaited, bounded, so a pause is
    // confirmed only once in-flight indexing has stopped (S-3: within 2 s).
    await Promise.race([
      Promise.allSettled([...this.listeners].map(async (listener) => listener(committed))).then((results) => {
        for (const result of results) {
          if (result.status === "rejected") console.warn("[brain] pause listener failed:", result.reason instanceof Error ? result.reason.name : typeof result.reason);
        }
      }),
      new Promise((done) => setTimeout(done, PAUSE_DRAIN_MS).unref()),
    ]);
    return committed;
  }

  onChange(listener: (settings: BrainSettings) => void | Promise<void>): () => void {
    if (this.listeners.size >= MAX_PAUSE_LISTENERS && !this.listeners.has(listener)) throw new BrainError("capacity");
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
}
