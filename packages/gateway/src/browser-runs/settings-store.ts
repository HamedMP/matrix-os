import { sql, type Kysely } from "kysely";
import {
  BrowserPreferencesSchema, BrowserSettingsResponseSchema,
  type BrowserPreferences, type BrowserPreferencesSetRequest, type BrowserSettingsResponse,
} from "@matrix-os/contracts/browser-runs";
import { BrowserRunsError } from "./store.js";

const DEFAULTS: BrowserPreferences = {
  defaultRoute: "project", onRouteLost: "ask", allowStreamed: true, agentsCanDrive: true, saveDownloadsTo: "routing", revision: 0,
};

type Row = Record<string, unknown>;

function toPreferences(row: Row | undefined): BrowserPreferences {
  if (!row) return DEFAULTS;
  return BrowserPreferencesSchema.parse({
    defaultRoute: row.default_route, onRouteLost: row.on_route_lost, allowStreamed: row.allow_streamed,
    agentsCanDrive: row.agents_can_drive, saveDownloadsTo: row.save_downloads_to, revision: Number(row.revision),
  });
}

/**
 * Settings › Browser (84.16 tabs, Figma 20.7) in the owner database: the owner's browser preferences (one row,
 * revision-checked in the write itself) and this computer's Agents profile, read-only. Sign-ins come from
 * section 84's agent access row; the profile's size isn't measured (omitted).
 */
export class BrowserSettingsStore {
  constructor(private readonly db: Kysely<any>, private readonly computer: { computerId: string; computerName: string }) {}

  async bootstrap(): Promise<void> {
    await sql`
      CREATE TABLE IF NOT EXISTS browser_preferences (
        id SMALLINT PRIMARY KEY CHECK (id = 1),
        default_route TEXT NOT NULL CHECK (default_route IN ('project', 'this_mac', 'ask')),
        on_route_lost TEXT NOT NULL CHECK (on_route_lost IN ('ask', 'this_mac')),
        allow_streamed BOOLEAN NOT NULL, agents_can_drive BOOLEAN NOT NULL,
        save_downloads_to TEXT NOT NULL CHECK (save_downloads_to IN ('routing', 'this_mac')),
        revision INTEGER NOT NULL CHECK (revision >= 0)
      )`.execute(this.db);
  }

  async get(): Promise<BrowserSettingsResponse> {
    const [prefs, access] = await Promise.all([
      sql<Row>`SELECT * FROM browser_preferences WHERE id = 1`.execute(this.db),
      sql<{ sites: unknown }>`SELECT signed_in_sites AS sites FROM browser_agent_access WHERE computer_id = ${this.computer.computerId}`.execute(this.db),
    ]);
    const raw = access.rows[0]?.sites;
    const sites = typeof raw === "string" ? JSON.parse(raw) as unknown : raw;
    return BrowserSettingsResponseSchema.parse({
      profiles: [{
        computerId: this.computer.computerId, computerName: this.computer.computerName, kind: "cloud", profile: "Agents",
        signIns: Array.isArray(sites) ? sites.length : 0,
      }],
      preferences: toPreferences(prefs.rows[0]),
    });
  }

  /**
   * The owner's change against the revision they saw, checked in the write itself: the first save inserts
   * (revision 0 → 1) and does nothing if a row appeared meanwhile; later saves update only at that revision.
   * Unchanged fields keep the values of that same revision, so a stale screen can't overwrite a newer choice.
   */
  async set(change: BrowserPreferencesSetRequest): Promise<BrowserPreferences> {
    const { baseRevision, ...fields } = change;
    const current = toPreferences((await sql<Row>`SELECT * FROM browser_preferences WHERE id = 1`.execute(this.db)).rows[0]);
    if (current.revision !== baseRevision) throw new BrowserRunsError("conflict");
    const next = { ...current, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) } as BrowserPreferences;
    const rows = baseRevision === 0
      ? await sql<Row>`
          INSERT INTO browser_preferences (id, default_route, on_route_lost, allow_streamed, agents_can_drive, save_downloads_to, revision)
          VALUES (1, ${next.defaultRoute}, ${next.onRouteLost}, ${next.allowStreamed}, ${next.agentsCanDrive}, ${next.saveDownloadsTo}, 1)
          ON CONFLICT (id) DO NOTHING RETURNING *`.execute(this.db)
      : await sql<Row>`
          UPDATE browser_preferences SET default_route = ${next.defaultRoute}, on_route_lost = ${next.onRouteLost},
            allow_streamed = ${next.allowStreamed}, agents_can_drive = ${next.agentsCanDrive}, save_downloads_to = ${next.saveDownloadsTo},
            revision = revision + 1
          WHERE id = 1 AND revision = ${baseRevision}
          RETURNING *`.execute(this.db);
    if (!rows.rows[0]) throw new BrowserRunsError("conflict");
    return toPreferences(rows.rows[0]);
  }
}
