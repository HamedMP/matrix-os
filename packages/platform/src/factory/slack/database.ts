/**
 * Factory Slack tables (spec 2730 "Slack factory path"). Only control metadata
 * lives here: which channels are factory channels and the 24-hour publish
 * intents that make `POST /internal/factory/slack/post` idempotent. Message text
 * belongs to the owner's main computer and is never stored on the platform.
 */
import { sql, type Kysely } from "kysely";
import { runPlatformMigration } from "../../migration-runner.js";
import type { SlackDatabase } from "../../slack/database.js";

export interface FactorySlackTables {
  slack_factory_channels: {
    app_id: string; team_id: string; channel_id: string; organization_id: string; owner_id: string;
    factory_id: string; enabled: boolean; configured_by: string; updated_at: Date | string;
    /** The installation generation the binding was approved under; any other generation (revoke, reinstall) voids it. */
    installation_generation: number | null;
  };
  slack_factory_posts: {
    owner_id: string; client_message_id: string; digest: string; channel_id: string;
    state: "prepared" | "sent" | "unknown"; message_ts: string | null; updated_at: Date | string; expires_at: Date | string;
  };
}

export type FactorySlackDatabase = SlackDatabase & FactorySlackTables;

/** Self-bootstrapping and idempotent; requires the Slack tables (`bootstrapSlackDatabase`) first. */
export async function bootstrapFactorySlackDatabase(db: Kysely<FactorySlackDatabase>): Promise<void> {
  await runPlatformMigration(db, async (trx) => {
    await sql`CREATE TABLE IF NOT EXISTS slack_factory_channels (
      app_id TEXT NOT NULL, team_id TEXT NOT NULL, channel_id TEXT NOT NULL, organization_id TEXT NOT NULL,
      owner_id TEXT NOT NULL, factory_id TEXT NOT NULL, enabled BOOLEAN NOT NULL DEFAULT TRUE,
      configured_by TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL, installation_generation INTEGER,
      PRIMARY KEY (app_id, team_id, channel_id),
      FOREIGN KEY (app_id, team_id) REFERENCES slack_installations(app_id, team_id)
    )`.execute(trx);
    // A binding without a generation predates this column and never matches an installation: an admin re-approves it.
    await sql`ALTER TABLE slack_factory_channels ADD COLUMN IF NOT EXISTS installation_generation INTEGER`.execute(trx);
    await sql`CREATE INDEX IF NOT EXISTS slack_factory_channels_owner ON slack_factory_channels(app_id, owner_id, channel_id)`.execute(trx);
    await sql`CREATE INDEX IF NOT EXISTS slack_factory_channels_org ON slack_factory_channels(app_id, organization_id)`.execute(trx);
    await sql`CREATE TABLE IF NOT EXISTS slack_factory_posts (
      owner_id TEXT NOT NULL, client_message_id TEXT NOT NULL, digest TEXT NOT NULL, channel_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('prepared','sent','unknown')), message_ts TEXT,
      updated_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (owner_id, client_message_id)
    )`.execute(trx);
    await sql`CREATE INDEX IF NOT EXISTS slack_factory_posts_expiry ON slack_factory_posts(expires_at)`.execute(trx);
  });
}
