import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

const id = (column: string, prefix: string) => `${column} TEXT NOT NULL CHECK (${column} ~ '^${prefix}_[a-z2-7]{26}$')`;
const jsonArray = (column: string, maxBytes: number) => `jsonb_typeof(${column}) = 'array' AND octet_length(${column}::text) <= ${maxBytes}`;
const jsonObject = (column: string, maxBytes: number) => `jsonb_typeof(${column}) = 'object' AND octet_length(${column}::text) <= ${maxBytes}`;

/** Spec 2790 A1: programmes, their rabbits, participants (identity kept apart from content), events and settings. */
export async function migrateDiscoveryCoreV1(trx: DiscoveryTrx): Promise<void> {
  await sql.raw(`
    CREATE TABLE discovery_programmes (
      ${id("id", "dpg")} PRIMARY KEY,
      owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
      title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
      purpose TEXT NOT NULL CHECK (char_length(purpose) <= 1000),
      teams JSONB NOT NULL CHECK (${jsonArray("teams", 4096)} AND jsonb_array_length(teams) BETWEEN 1 AND 20),
      weeks INTEGER NOT NULL CHECK (weeks BETWEEN 1 AND 26),
      status TEXT NOT NULL CHECK (status IN ('active', 'archived')),
      host_kind TEXT NOT NULL CHECK (host_kind IN ('org_computer', 'creator_computer')),
      host_label TEXT NOT NULL CHECK (char_length(host_label) BETWEEN 1 AND 120),
      created_by TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 128),
      revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
      started_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL
    )
  `).execute(trx);
  await sql`CREATE INDEX idx_discovery_programmes_owner ON discovery_programmes(owner_id, created_at DESC, id DESC)`.execute(trx);

  await sql.raw(`
    CREATE TABLE discovery_programme_rabbits (
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('interviewer', 'analyst', 'writer')),
      name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
      rabbit_id TEXT CHECK (rabbit_id IS NULL OR char_length(rabbit_id) <= 128),
      draft_id TEXT CHECK (draft_id IS NULL OR char_length(draft_id) <= 128),
      hatch TEXT NOT NULL CHECK (hatch IN ('builtin', 'pending', 'hatched', 'failed')),
      status TEXT NOT NULL CHECK (status IN ('idle', 'working', 'needs_you')),
      activity_text TEXT CHECK (activity_text IS NULL OR char_length(activity_text) <= 200),
      activity_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (programme_id, role),
      CHECK ((hatch = 'hatched') = (rabbit_id IS NOT NULL))
    )
  `).execute(trx);

  await sql.raw(`
    CREATE TABLE discovery_participants (
      ${id("id", "dpt")} PRIMARY KEY,
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('member', 'external')),
      actor_id TEXT CHECK (actor_id IS NULL OR char_length(actor_id) <= 128),
      email_hmac TEXT CHECK (email_hmac IS NULL OR email_hmac ~ '^[a-f0-9]{64}$'),
      email_enc TEXT CHECK (email_enc IS NULL OR char_length(email_enc) <= 1024),
      display_name TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 120),
      role_label TEXT NOT NULL CHECK (char_length(role_label) <= 60),
      team_label TEXT NOT NULL CHECK (char_length(team_label) <= 60),
      labels_revision BIGINT NOT NULL DEFAULT 1 CHECK (labels_revision > 0),
      created_at TIMESTAMPTZ NOT NULL,
      CHECK ((kind = 'member') = (actor_id IS NOT NULL)),
      CHECK (kind = 'member' OR email_hmac IS NOT NULL)
    )
  `).execute(trx);
  await sql`CREATE UNIQUE INDEX idx_discovery_participants_actor ON discovery_participants(programme_id, actor_id) WHERE actor_id IS NOT NULL`.execute(trx);
  await sql`CREATE UNIQUE INDEX idx_discovery_participants_email ON discovery_participants(programme_id, email_hmac) WHERE email_hmac IS NOT NULL`.execute(trx);

  await sql.raw(`
    CREATE TABLE discovery_events (
      seq BIGSERIAL PRIMARY KEY,
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type ~ '^[a-z_]{1,32}\\.[a-z_]{1,32}$'),
      payload JSONB NOT NULL CHECK (${jsonObject("payload", 4096)}),
      at TIMESTAMPTZ NOT NULL,
      -- The writing transaction: events are numbered only once no older transaction can still add one.
      tx XID8 NOT NULL DEFAULT pg_current_xact_id(),
      -- The public cursor position, assigned after commit (see events.ts). seq is only insert order.
      cursor_seq BIGINT CHECK (cursor_seq IS NULL OR cursor_seq > 0)
    )
  `).execute(trx);
  await sql`CREATE UNIQUE INDEX idx_discovery_events_cursor ON discovery_events(programme_id, cursor_seq) WHERE cursor_seq IS NOT NULL`.execute(trx);
  await sql`CREATE INDEX idx_discovery_events_unnumbered ON discovery_events(programme_id, tx, seq) WHERE cursor_seq IS NULL`.execute(trx);
  await sql`CREATE INDEX idx_discovery_events_at ON discovery_events(at)`.execute(trx);

  await sql.raw(`
    CREATE TABLE discovery_event_watermarks (
      programme_id TEXT PRIMARY KEY REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      pruned_through BIGINT NOT NULL CHECK (pruned_through >= 0)
    )
  `).execute(trx);

  await sql.raw(`
    CREATE TABLE discovery_settings (
      id SMALLINT NOT NULL CHECK (id = 1),
      owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
      value JSONB NOT NULL CHECK (${jsonObject("value", 16384)}),
      revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
      updated_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (owner_id, id)
    )
  `).execute(trx);
}
