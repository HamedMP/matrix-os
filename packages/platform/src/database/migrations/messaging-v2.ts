import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../migration-types.js';

/**
 * Spec 2795 messaging v2 (expand only). No foreign key to slack_installations: on a fresh
 * database this runner can run before slack/database.ts creates it. Uninstall and account
 * deletion clean these rows explicitly.
 */
export async function migrateMessagingV2(db: PlatformMigrationExecutor): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS slack_route_settings (
    app_id TEXT NOT NULL,
    team_id TEXT NOT NULL,
    route_dm BOOLEAN NOT NULL DEFAULT FALSE,
    route_bound BOOLEAN NOT NULL DEFAULT FALSE,
    route_unbound BOOLEAN NOT NULL DEFAULT FALSE,
    route_rabbit BOOLEAN NOT NULL DEFAULT FALSE,
    connect_dm BOOLEAN NOT NULL DEFAULT TRUE,
    revision INTEGER NOT NULL CHECK (revision > 0),
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (app_id, team_id)
  )`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS slack_pending_replays (
    event_id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL,
    team_id TEXT NOT NULL,
    slack_user_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    ts TEXT NOT NULL,
    thread_ts TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('mention', 'direct_message')),
    text_cipher TEXT NOT NULL,
    key_id TEXT NOT NULL,
    reason TEXT NOT NULL CHECK (reason IN ('unlinked', 'at_cap')),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_slack_pending_replays_user ON slack_pending_replays(app_id, team_id, slack_user_id, ts)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_slack_pending_replays_expiry ON slack_pending_replays(expires_at)`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS slack_route_notices (
    app_id TEXT NOT NULL,
    team_id TEXT NOT NULL,
    notice_key TEXT NOT NULL,
    sent_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (app_id, team_id, notice_key)
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_slack_route_notices_sent ON slack_route_notices(sent_at)`.execute(db);
  // C1 (R-W3): Matrix-code linking. whatsapp.ts runs earlier in startup, so the table exists;
  // IF EXISTS keeps a database without WhatsApp safe.
  await sql`ALTER TABLE IF EXISTS whatsapp_link_challenges ADD COLUMN IF NOT EXISTS direction TEXT NOT NULL DEFAULT 'inbound_url'`.execute(db);
  await sql`ALTER TABLE IF EXISTS whatsapp_link_challenges ADD COLUMN IF NOT EXISTS declared_sender TEXT`.execute(db);
  // CREATE INDEX has no table-level IF EXISTS: skip it on a database without the WhatsApp tables.
  await sql`DO $$ BEGIN
    IF to_regclass('whatsapp_link_challenges') IS NOT NULL THEN
      CREATE INDEX IF NOT EXISTS idx_messaging_whatsapp_code ON whatsapp_link_challenges(code_hash) WHERE direction = 'matrix_code';
    END IF;
  END $$`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS messaging_rabbit_preferences (
    owner TEXT PRIMARY KEY,
    voice_replies BOOLEAN NOT NULL DEFAULT TRUE,
    message_first BOOLEAN NOT NULL DEFAULT TRUE,
    ask_before_acting BOOLEAN NOT NULL DEFAULT TRUE,
    quiet_start TEXT NOT NULL DEFAULT '22:00',
    quiet_end TEXT NOT NULL DEFAULT '08:00',
    timezone TEXT NOT NULL DEFAULT 'UTC',
    revision INTEGER NOT NULL CHECK (revision > 0),
    updated_at TIMESTAMPTZ NOT NULL
  )`.execute(db);
  // C2 (R-T1, R-T2): the Telegram rabbit. Mirrors the whatsapp_* shapes; sender = Telegram user id.
  await sql`CREATE TABLE IF NOT EXISTS telegram_connections (
    id TEXT NOT NULL UNIQUE,
    owner TEXT PRIMARY KEY,
    telegram_user_id TEXT NOT NULL UNIQUE,
    username TEXT,
    chat_id TEXT,
    machine_id TEXT,
    created_at DOUBLE PRECISION NOT NULL,
    CHECK ((chat_id IS NULL) = (machine_id IS NULL))
  )`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS telegram_link_challenges (
    link_id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    code_hash TEXT NOT NULL UNIQUE,
    telegram_user_id TEXT,
    username TEXT,
    state TEXT NOT NULL CHECK (state IN ('open', 'bound', 'consumed', 'blocked')),
    expires_at DOUBLE PRECISION NOT NULL,
    created_at DOUBLE PRECISION NOT NULL
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_telegram_links_owner ON telegram_link_challenges(owner, state)`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS telegram_jobs (
    id TEXT PRIMARY KEY,
    sequence BIGSERIAL NOT NULL UNIQUE,
    sender TEXT NOT NULL,
    payload TEXT,
    state TEXT NOT NULL CHECK (state IN ('ready','leased','sending','complete','failed','unknown','expired','revoked')),
    attempts INTEGER NOT NULL DEFAULT 0,
    fence TEXT,
    lease_expires_at DOUBLE PRECISION,
    available_at DOUBLE PRECISION NOT NULL,
    expires_at DOUBLE PRECISION NOT NULL,
    created_at DOUBLE PRECISION NOT NULL,
    finished_at DOUBLE PRECISION
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_telegram_jobs_claim ON telegram_jobs(state, available_at, sequence)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_telegram_jobs_sender ON telegram_jobs(sender, sequence)`.execute(db);
  // B2 (R-S4, R-S5): one progress message per request, edited in place; requester-only prompts.
  await sql`CREATE TABLE IF NOT EXISTS slack_progress_messages (
    app_id TEXT NOT NULL,
    team_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    message_ts TEXT,
    state TEXT NOT NULL CHECK (state IN ('posting', 'posted', 'failed')),
    edits INTEGER NOT NULL DEFAULT 0,
    last_edit_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (app_id, team_id, event_id)
  )`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS slack_interaction_prompts (
    token_hash TEXT PRIMARY KEY,
    app_id TEXT NOT NULL,
    team_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    message_ts TEXT,
    requester_slack_user TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('approval', 'opt_in')),
    chat_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    approval_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'deciding', 'decided')),
    decision TEXT CHECK (decision IN ('approve', 'decline', 'opt_in', 'skip')),
    lease_until TIMESTAMPTZ,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    UNIQUE (app_id, team_id, event_id, approval_id)
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_slack_prompts_expiry ON slack_interaction_prompts(expires_at)`.execute(db);
  // B3 (R-S10): per-channel routes beyond project bindings, and route-3 tool grants. A project binding
  // stays in slack_channel_bindings; a route row overrides it only to disable the channel.
  await sql`CREATE TABLE IF NOT EXISTS slack_channel_routes (
    app_id TEXT NOT NULL,
    team_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    route TEXT NOT NULL CHECK (route IN ('org_agent', 'disabled')),
    who_can_ask TEXT NOT NULL DEFAULT 'members' CHECK (who_can_ask IN ('members', 'group')),
    group_id TEXT,
    revision INTEGER NOT NULL CHECK (revision > 0),
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (app_id, team_id, channel_id)
  )`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS slack_channel_grants (
    app_id TEXT NOT NULL,
    team_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    grant_id TEXT NOT NULL,
    access TEXT NOT NULL CHECK (access IN ('read', 'write')),
    granted_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (app_id, team_id, channel_id, grant_id)
  )`.execute(db);
  // C5 (R-W7): single-use approval links. Only the token's SHA-256 is stored; GET never changes state.
  await sql`CREATE TABLE IF NOT EXISTS messaging_approval_links (
    token_hash TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    machine_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    approval_id TEXT NOT NULL,
    action_digest TEXT,
    title TEXT NOT NULL,
    risk TEXT NOT NULL CHECK (risk IN ('low', 'medium', 'high')),
    channel TEXT NOT NULL CHECK (channel IN ('whatsapp', 'telegram')),
    state TEXT NOT NULL CHECK (state IN ('pending', 'submitting', 'decided', 'expired')),
    lease_until TIMESTAMPTZ,
    decided_surface TEXT,
    decision TEXT CHECK (decision IN ('approve', 'decline')),
    revision INTEGER NOT NULL DEFAULT 1,
    expires_at TIMESTAMPTZ NOT NULL,
    decided_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL
  )`.execute(db);
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_messaging_approval_live ON messaging_approval_links(owner, approval_id) WHERE state IN ('pending', 'submitting')`.execute(db);
  await sql`ALTER TABLE messaging_approval_links
    DROP CONSTRAINT IF EXISTS messaging_approval_links_decision_check,
    ADD CONSTRAINT messaging_approval_links_decision_check CHECK (decision IN ('approve', 'decline', 'cancelled', 'expired'))`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_messaging_approval_expiry ON messaging_approval_links(expires_at)`.execute(db);
  // B6 (R-S11): spend per requester. Reserve and settle change an event row and the month row in one transaction.
  await sql`CREATE TABLE IF NOT EXISTS slack_spend_policy (
    org_id TEXT PRIMARY KEY,
    default_cap_microusd BIGINT NOT NULL CHECK (default_cap_microusd >= 0),
    request_ceiling_microusd BIGINT NOT NULL CHECK (request_ceiling_microusd >= 0),
    at_cap_action TEXT NOT NULL DEFAULT 'refuse' CHECK (at_cap_action IN ('refuse', 'ask_admin')),
    revision INTEGER NOT NULL CHECK (revision > 0),
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
  )`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS slack_requester_spend (
    org_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    month TEXT NOT NULL,
    requests INTEGER NOT NULL DEFAULT 0 CHECK (requests >= 0),
    spend_microusd BIGINT NOT NULL DEFAULT 0 CHECK (spend_microusd >= 0),
    reserved_microusd BIGINT NOT NULL DEFAULT 0 CHECK (reserved_microusd >= 0),
    revision INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (org_id, actor_id, month)
  )`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS slack_spend_caps (
    org_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    cap_microusd BIGINT NOT NULL CHECK (cap_microusd >= 0),
    revision INTEGER NOT NULL CHECK (revision > 0),
    updated_by TEXT NOT NULL,
    PRIMARY KEY (org_id, actor_id)
  )`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS slack_spend_events (
    app_id TEXT NOT NULL,
    team_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    org_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    month TEXT NOT NULL,
    reserved_microusd BIGINT NOT NULL,
    microusd BIGINT,
    state TEXT NOT NULL CHECK (state IN ('reserved', 'settled', 'released', 'refused')),
    created_at TIMESTAMPTZ NOT NULL,
    settled_at TIMESTAMPTZ,
    PRIMARY KEY (app_id, team_id, event_id)
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_slack_spend_events_sweep ON slack_spend_events(state, created_at)`.execute(db);
  // C4 (R-W6): pings the rabbit sends first. Encrypted text; (owner, dedupe_key) unique for 7 days.
  await sql`CREATE TABLE IF NOT EXISTS messaging_rabbit_outbox (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('reminder', 'done', 'needs_you')),
    payload_cipher TEXT NOT NULL,
    dedupe_key TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'sent', 'dropped', 'unknown')),
    channel TEXT CHECK (channel IN ('whatsapp', 'telegram')),
    reason TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    available_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    sent_at TIMESTAMPTZ,
    UNIQUE (owner, dedupe_key)
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_messaging_outbox_due ON messaging_rabbit_outbox(state, available_at)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_messaging_outbox_owner_sent ON messaging_rabbit_outbox(owner, sent_at)`.execute(db);
  // Review fix: "unbound" is a stored row too, so every write is revision-checked (no history reset on delete).
  await sql`ALTER TABLE slack_channel_routes DROP CONSTRAINT IF EXISTS slack_channel_routes_route_check`.execute(db);
  await sql`ALTER TABLE slack_channel_routes ADD CONSTRAINT slack_channel_routes_route_check CHECK (route IN ('org_agent', 'disabled', 'unbound'))`.execute(db);
  // Review fix: a cap returned to the org default keeps its row (cap NULL) and its revision history.
  await sql`ALTER TABLE slack_spend_caps ALTER COLUMN cap_microusd DROP NOT NULL`.execute(db);
  // codex P0-4/P1-4/P1-11: a claimed Slack decision is durable relay work. The claim token fences its
  // settlement; the partial index serves the recovery pass over expired claims.
  await sql`ALTER TABLE slack_interaction_prompts ADD COLUMN IF NOT EXISTS claim_token TEXT`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_slack_prompts_deciding ON slack_interaction_prompts(lease_until) WHERE state = 'deciding'`.execute(db);
  // codex P0-3: a replay leases a held Slack message in place (NULL = unleased) and deletes it only after its
  // receipt completes, so a crash mid-replay leaves the row for the next worker.
  await sql`ALTER TABLE slack_pending_replays ADD COLUMN IF NOT EXISTS lease_token TEXT`.execute(db);
  await sql`ALTER TABLE slack_pending_replays ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ`.execute(db);
  // codex run 2 slack: an approval prompt is recoverable before Slack confirms its post (unsent, posting, posted).
  await sql`ALTER TABLE slack_interaction_prompts ADD COLUMN IF NOT EXISTS post_state TEXT
    CHECK (post_state IN ('unsent', 'posting', 'posted'))`.execute(db);
  await sql`ALTER TABLE slack_interaction_prompts ADD COLUMN IF NOT EXISTS post_lease_until TIMESTAMPTZ`.execute(db);
  await sql`ALTER TABLE slack_interaction_prompts ADD COLUMN IF NOT EXISTS allowed_decisions TEXT[]`.execute(db);
  // codex P1 rabbit: each outbox row records which payload key sealed it (NULL = written before key ids),
  // so a rotated key is picked directly and a row no key can open is quarantined instead of retried.
  await sql`ALTER TABLE messaging_rabbit_outbox ADD COLUMN IF NOT EXISTS key_id TEXT`.execute(db);
  // codex run 2 rabbit: Telegram jobs pin their payload key. NULL denotes a pre-rotation row.
  await sql`ALTER TABLE telegram_jobs ADD COLUMN IF NOT EXISTS key_id TEXT`.execute(db);
  // Background approval polling keeps its existing queue slot without holding the sender's inbound FIFO.
  await sql`ALTER TABLE telegram_jobs ADD COLUMN IF NOT EXISTS approval_poll BOOLEAN NOT NULL DEFAULT false`.execute(db);
}
