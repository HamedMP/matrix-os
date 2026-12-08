import { sql, type ColumnType, type Generated } from 'kysely';
import type { PlatformMigrationExecutor } from '../migration-types.js';

/**
 * Spec 2793 (Studio v2 WS-16, ENG-772): launch and growth tables. Every table
 * is new (expand); the one exception is `metal_hosts.region`, added nullable
 * and backfilled to the seeded region. Contract (NOT NULL) waits a release.
 * Account deletion erases every owner row (account-deletion/cleanup-data.ts).
 */
export async function migrateGrowth(db: PlatformMigrationExecutor): Promise<void> {
  // Free-plan regions. `eu-de` is seeded from the current env cap by the
  // regions repository at startup, so a fresh database needs no env here.
  await sql`
    CREATE TABLE IF NOT EXISTS growth_free_regions (
      region_id TEXT PRIMARY KEY CHECK (region_id ~ '^[a-z]{2}-[a-z0-9-]{1,30}$'),
      label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 64),
      cap INTEGER NOT NULL CHECK (cap >= 0 AND cap <= 1000000),
      open BOOLEAN NOT NULL DEFAULT true,
      invite_mode TEXT NOT NULL DEFAULT 'auto' CHECK (invite_mode IN ('fixed', 'auto')),
      invites_per_day INTEGER NOT NULL DEFAULT 0 CHECK (invites_per_day >= 0 AND invites_per_day <= 1000),
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
      updated_by TEXT NOT NULL DEFAULT 'system' CHECK (updated_by ~ '^[A-Za-z0-9._@:-]{1,128}$'),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`ALTER TABLE metal_hosts ADD COLUMN IF NOT EXISTS region TEXT`.execute(db);
  await sql`UPDATE metal_hosts SET region = 'eu-de' WHERE region IS NULL`.execute(db);

  // One active entry per owner and region; `seq` orders the queue. No plain
  // email is stored: the HMAC only detects repeat sign-ups (R-AB-1), and the
  // sender reads the address from Clerk at send time.
  await sql`
    CREATE TABLE IF NOT EXISTS growth_waitlist_entries (
      id UUID PRIMARY KEY,
      region_id TEXT NOT NULL REFERENCES growth_free_regions(region_id),
      clerk_user_id TEXT NOT NULL CHECK (clerk_user_id ~ '^user_[A-Za-z0-9_-]{1,150}$'),
      email_hmac TEXT NOT NULL CHECK (email_hmac ~ '^[a-f0-9]{64}$'),
      use_case TEXT NOT NULL CHECK (use_case IN ('coding', 'automation', 'personal_assistant', 'team', 'other')),
      seq BIGSERIAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'waiting'
        CHECK (status IN ('waiting', 'invited', 'claimed', 'expired', 'removed')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      invited_at TIMESTAMPTZ,
      claimed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS growth_waitlist_entries_active_owner
    ON growth_waitlist_entries (region_id, clerk_user_id) WHERE status IN ('waiting', 'invited')
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS growth_waitlist_entries_queue
    ON growth_waitlist_entries (region_id, seq) WHERE status = 'waiting'
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS growth_waitlist_entries_claims
    ON growth_waitlist_entries (region_id, claimed_at) WHERE claimed_at IS NOT NULL
  `.execute(db);
  // Early growth builds indexed only the owner. Replace that index once so
  // account export can page by owner and id on upgraded databases as well.
  await sql`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_index
        WHERE indexrelid = to_regclass('growth_waitlist_entries_owner') AND indnkeyatts = 1) THEN
        DROP INDEX growth_waitlist_entries_owner;
      END IF;
    END $$
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS growth_waitlist_entries_owner
    ON growth_waitlist_entries (clerk_user_id, id)
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS growth_waitlist_rejoin_positions (
      clerk_user_id TEXT NOT NULL CHECK (clerk_user_id ~ '^user_[A-Za-z0-9_-]{1,150}$'),
      region_id TEXT NOT NULL REFERENCES growth_free_regions(region_id),
      seq BIGINT NOT NULL,
      PRIMARY KEY (clerk_user_id, region_id)
    )
  `.execute(db);

  // A2: 48 h holds. A hold counts against its region's cap until it is
  // claimed (and the owner is admitted) or released. Only the sha256 of the
  // claim token is stored; invite retries reuse the same token generation.
  await sql`
    INSERT INTO growth_waitlist_rejoin_positions (clerk_user_id, region_id, seq)
    SELECT clerk_user_id, region_id, MAX(seq) FROM growth_waitlist_entries
    WHERE status = 'expired' GROUP BY clerk_user_id, region_id
    ON CONFLICT (clerk_user_id, region_id) DO UPDATE
    SET seq = GREATEST(growth_waitlist_rejoin_positions.seq, excluded.seq)
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS growth_waitlist_holds (
      id UUID PRIMARY KEY,
      entry_id UUID NOT NULL REFERENCES growth_waitlist_entries(id) ON DELETE CASCADE,
      region_id TEXT NOT NULL REFERENCES growth_free_regions(region_id),
      clerk_user_id TEXT NOT NULL CHECK (clerk_user_id ~ '^user_[A-Za-z0-9_-]{1,150}$'),
      token_hash TEXT UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
      expires_at TIMESTAMPTZ NOT NULL,
      claimed_at TIMESTAMPTZ,
      released_at TIMESTAMPTZ,
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  // Preview databases used a boolean to mark which hold created an invite.
  await sql`ALTER TABLE growth_waitlist_holds ADD COLUMN IF NOT EXISTS created_invite BOOLEAN NOT NULL DEFAULT false`.execute(db);
  await sql`ALTER TABLE free_tier_invites ADD COLUMN IF NOT EXISTS growth_invite_id UUID UNIQUE`.execute(db);
  await sql`ALTER TABLE growth_waitlist_holds ADD COLUMN IF NOT EXISTS growth_invite_id UUID`.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS growth_waitlist_holds_invite
    ON growth_waitlist_holds (growth_invite_id) WHERE released_at IS NULL
  `.execute(db);
  await sql`
    WITH migrated AS (
      UPDATE free_tier_invites i SET growth_invite_id = gen_random_uuid()
      WHERE i.growth_invite_id IS NULL AND i.invited_by IN ('growth-pacer', 'growth-operator')
        AND EXISTS (SELECT 1 FROM growth_waitlist_holds h WHERE h.clerk_user_id = i.clerk_user_id AND h.created_invite)
      RETURNING i.clerk_user_id, i.growth_invite_id
    )
    UPDATE growth_waitlist_holds h SET growth_invite_id = migrated.growth_invite_id
    FROM migrated WHERE h.clerk_user_id = migrated.clerk_user_id AND h.released_at IS NULL
  `.execute(db);
  await sql`UPDATE growth_waitlist_holds SET created_invite = false WHERE created_invite`.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS growth_waitlist_holds_open_entry
    ON growth_waitlist_holds (entry_id) WHERE released_at IS NULL
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS growth_waitlist_holds_active
    ON growth_waitlist_holds (region_id, expires_at) WHERE released_at IS NULL
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS growth_waitlist_holds_region_created
    ON growth_waitlist_holds (region_id, created_at)
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS growth_waitlist_holds_owner ON growth_waitlist_holds (clerk_user_id)
  `.execute(db);

  // Durable outbox for invite emails: at most 5 attempts; delivered rows are
  // deleted after 30 days. No address is stored; the sender reads it from
  // Clerk at send time.
  await sql`
    CREATE TABLE IF NOT EXISTS growth_outbox (
      id UUID PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('waitlist_invite', 'hold_expiring')),
      hold_id UUID NOT NULL REFERENCES growth_waitlist_holds(id) ON DELETE CASCADE,
      clerk_user_id TEXT NOT NULL CHECK (clerk_user_id ~ '^user_[A-Za-z0-9_-]{1,150}$'),
      generation INTEGER NOT NULL DEFAULT 1 CHECK (generation >= 1),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 5),
      next_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      sent_at TIMESTAMPTZ,
      failed_at TIMESTAMPTZ,
      last_error_code TEXT CHECK (last_error_code ~ '^[a-z_]{1,64}$'),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (hold_id, kind)
    )
  `.execute(db);
  // Expand: each delivery attempt owns its row through a lease token.
  await sql`ALTER TABLE growth_outbox ADD COLUMN IF NOT EXISTS lease_token UUID`.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS growth_outbox_due
    ON growth_outbox (next_at) WHERE sent_at IS NULL AND failed_at IS NULL
  `.execute(db);
  await migrateGrowthCampaigns(db);
  // B1 (R-ACT-3): one row per owner and milestone; `first_at` never moves.
  await sql`
    CREATE TABLE IF NOT EXISTS growth_owner_milestones (
      clerk_user_id TEXT NOT NULL CHECK (clerk_user_id ~ '^user_[A-Za-z0-9_-]{1,150}$'),
      milestone TEXT NOT NULL CHECK (milestone IN ('computer_ready', 'agent_started', 'agent_task_completed', 'activated',
        'active_day', 'week2_return', 'run_shared', 'referral_signup', 'chats_imported')),
      first_at TIMESTAMPTZ NOT NULL,
      last_at TIMESTAMPTZ NOT NULL,
      count INTEGER NOT NULL DEFAULT 1 CHECK (count >= 1),
      harness TEXT CHECK (harness IN ('opencode', 'claude', 'codex', 'pi', 'hermes', 'antigravity', 'other')),
      first_duration_seconds INTEGER CHECK (first_duration_seconds IS NULL OR first_duration_seconds >= 0),
      PRIMARY KEY (clerk_user_id, milestone)
    )
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS growth_owner_milestones_first ON growth_owner_milestones (milestone, first_at)
  `.execute(db);
  // A retried report (lost response) gets the saved answer back instead of being counted again.
  await sql`
    CREATE TABLE IF NOT EXISTS growth_milestone_receipts (
      clerk_user_id TEXT NOT NULL CHECK (clerk_user_id ~ '^user_[A-Za-z0-9_-]{1,150}$'),
      milestone TEXT NOT NULL CHECK (milestone ~ '^[a-z0-9_]{1,40}$'),
      run_ref TEXT NOT NULL CHECK (run_ref ~ '^[A-Za-z0-9_-]{1,64}$'),
      first_time BOOLEAN NOT NULL,
      activated BOOLEAN NOT NULL,
      count INTEGER NOT NULL CHECK (count >= 1),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (clerk_user_id, milestone, run_ref)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS growth_milestone_receipts_created ON growth_milestone_receipts (created_at)`.execute(db);
  // C1 (R-SHR-3): published run snapshots live on the platform, so viewing
  // never wakes the owner's computer. At most 64 KiB each, 50 active per owner.
  await sql`
    CREATE TABLE IF NOT EXISTS growth_run_shares (
      id TEXT PRIMARY KEY CHECK (id ~ '^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?-[A-Za-z0-9]{10}$'),
      clerk_user_id TEXT NOT NULL CHECK (clerk_user_id ~ '^user_[A-Za-z0-9_-]{1,150}$'),
      snapshot JSONB NOT NULL CHECK (octet_length(snapshot::text) <= 65536),
      show_name BOOLEAN NOT NULL DEFAULT false,
      byline_name TEXT CHECK (byline_name IS NULL OR length(byline_name) <= 64),
      ref_code TEXT CHECK (ref_code IS NULL OR ref_code ~ '^[a-z0-9]{3,12}-[A-Za-z0-9]{3}$'),
      indexable BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      revoked_at TIMESTAMPTZ,
      view_count INTEGER NOT NULL DEFAULT 0 CHECK (view_count >= 0)
    )
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS growth_run_shares_owner_active ON growth_run_shares (clerk_user_id, created_at)
    WHERE revoked_at IS NULL
  `.execute(db);
  // C2 (R-REF-1..4): one code per owner; one referral per referee.
  await sql`
    CREATE TABLE IF NOT EXISTS growth_referral_codes (
      code TEXT PRIMARY KEY CHECK (code ~ '^[a-z0-9]{3,12}-[A-Za-z0-9]{3}$'),
      clerk_user_id TEXT NOT NULL UNIQUE CHECK (clerk_user_id ~ '^user_[A-Za-z0-9_-]{1,150}$'),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS growth_referrals (
      referee_clerk_user_id TEXT PRIMARY KEY CHECK (referee_clerk_user_id ~ '^user_[A-Za-z0-9_-]{1,150}$'),
      code TEXT NOT NULL,
      referrer_clerk_user_id TEXT NOT NULL CHECK (referrer_clerk_user_id ~ '^user_[A-Za-z0-9_-]{1,150}$'),
      signed_up_at TIMESTAMPTZ NOT NULL,
      computer_ready_at TIMESTAMPTZ,
      activated_at TIMESTAMPTZ,
      friend_reward_state TEXT NOT NULL DEFAULT 'pending'
        CHECK (friend_reward_state IN ('pending', 'granted', 'rejected')),
      referrer_reward_state TEXT NOT NULL DEFAULT 'pending'
        CHECK (referrer_reward_state IN ('pending', 'granted', 'rejected')),
      reject_reason TEXT CHECK (reject_reason IS NULL OR reject_reason ~ '^[a-z_]{1,64}$'),
      CHECK (referee_clerk_user_id <> referrer_clerk_user_id)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS growth_referrals_referrer ON growth_referrals (referrer_clerk_user_id)`.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS growth_referrals_pending ON growth_referrals (signed_up_at)
    WHERE friend_reward_state = 'pending' OR referrer_reward_state = 'pending'
  `.execute(db);
  // E2 (R-GM-2): one active public Gmail grant per owner.
  await sql`
    CREATE TABLE IF NOT EXISTS growth_gmail_grants (
      clerk_user_id TEXT PRIMARY KEY CHECK (clerk_user_id ~ '^user_[A-Za-z0-9_-]{1,150}$'),
      granted_at TIMESTAMPTZ NOT NULL
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS growth_milestone_analytics_outbox (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clerk_user_id TEXT NOT NULL CHECK (clerk_user_id ~ '^user_[A-Za-z0-9_-]{1,150}$'),
      event TEXT NOT NULL CHECK (event IN ('matrix_agent_started', 'matrix_agent_task_completed', 'matrix_activated', 'matrix_week2_return')),
      properties JSONB NOT NULL,
      occurred_at TIMESTAMPTZ NOT NULL,
      next_at TIMESTAMPTZ NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      lease_token UUID
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS growth_milestone_analytics_due ON growth_milestone_analytics_outbox (next_at, id)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS growth_milestone_analytics_owner ON growth_milestone_analytics_outbox (clerk_user_id)`.execute(db);
}

/**
 * A3 (ENG-275, R-CR-1..4): Postgres owns promotion campaigns. A claim row, the
 * guarded counter update and the ledger grant commit in one transaction, and
 * the CHECKs make over-granting impossible even for a buggy caller.
 */
async function migrateGrowthCampaigns(db: PlatformMigrationExecutor): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS ai_funded_promotion_campaigns (
      campaign_id TEXT PRIMARY KEY CHECK (campaign_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
      audience TEXT NOT NULL CHECK (audience IN ('free', 'paid', 'referral')),
      amount_microusd BIGINT NOT NULL CHECK (amount_microusd > 0 AND amount_microusd <= 1000000000),
      budget_microusd BIGINT NOT NULL CHECK (budget_microusd >= 0),
      max_claims INTEGER NOT NULL CHECK (max_claims >= 0),
      claimed_count INTEGER NOT NULL DEFAULT 0 CHECK (claimed_count >= 0),
      claimed_microusd BIGINT NOT NULL DEFAULT 0 CHECK (claimed_microusd >= 0),
      state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'paused', 'ended')),
      valid_from TIMESTAMPTZ NOT NULL DEFAULT now(),
      valid_until TIMESTAMPTZ,
      credit_ttl_days INTEGER CHECK (credit_ttl_days IS NULL OR (credit_ttl_days >= 1 AND credit_ttl_days <= 3650)),
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
      updated_by TEXT NOT NULL DEFAULT 'system' CHECK (updated_by ~ '^[A-Za-z0-9._@:-]{1,128}$'),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT ai_funded_promotion_campaigns_budget CHECK (claimed_microusd <= budget_microusd),
      CONSTRAINT ai_funded_promotion_campaigns_claims CHECK (claimed_count <= max_claims)
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS ai_funded_promotion_claims (
      campaign_id TEXT NOT NULL REFERENCES ai_funded_promotion_campaigns(campaign_id),
      clerk_user_id TEXT NOT NULL CHECK (clerk_user_id ~ '^user_[A-Za-z0-9_-]{1,150}$'),
      reason_key TEXT NOT NULL DEFAULT '' CHECK (reason_key ~ '^[A-Za-z0-9_-]{0,160}$'),
      ledger_entry_id TEXT NOT NULL UNIQUE,
      amount_microusd BIGINT NOT NULL CHECK (amount_microusd > 0),
      claimed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (campaign_id, clerk_user_id, reason_key)
    )
  `.execute(db);
  await sql`
    ALTER TABLE ai_funded_promotion_campaigns ADD COLUMN IF NOT EXISTS history_backfilled BOOLEAN NOT NULL DEFAULT false
  `.execute(db);
  // Match the legacy funded promotion parser, including punctuation and safe integer amounts.
  await sql`
    ALTER TABLE ai_funded_promotion_campaigns
      ADD COLUMN IF NOT EXISTS credit_expires_at TIMESTAMPTZ,
      DROP CONSTRAINT IF EXISTS ai_funded_promotion_campaigns_campaign_id_check,
      DROP CONSTRAINT IF EXISTS ai_funded_promotion_campaigns_amount_microusd_check,
      ADD CONSTRAINT ai_funded_promotion_campaigns_campaign_id_check CHECK (campaign_id ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
      ADD CONSTRAINT ai_funded_promotion_campaigns_amount_microusd_check CHECK (amount_microusd BETWEEN 1 AND 9007199254740991)
  `.execute(db);
  // An older backfill could leave a claim for a deleted grant. Erase those
  // claims before adding the FK, while preserving the campaign's totals.
  await sql`
    DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'ai_funded_promotion_claims'::regclass
          AND conname = 'ai_funded_promotion_claims_ledger_entry_id_fkey'
      ) THEN
        DELETE FROM ai_funded_promotion_claims c
        WHERE NOT EXISTS (SELECT 1 FROM ai_funded_credit_ledger l WHERE l.entry_id = c.ledger_entry_id);
        ALTER TABLE ai_funded_promotion_claims ADD CONSTRAINT ai_funded_promotion_claims_ledger_entry_id_fkey
          FOREIGN KEY (ledger_entry_id) REFERENCES ai_funded_credit_ledger(entry_id) ON DELETE CASCADE;
      END IF;
    END $$
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS ai_funded_promotion_claims_owner ON ai_funded_promotion_claims (clerk_user_id, claimed_at)
  `.execute(db);
  // Singleton free AI policy. A null cap keeps today's behaviour (Q1): no
  // per-owner daily cap and the daily allowance unchanged.
  await sql`
    CREATE TABLE IF NOT EXISTS growth_free_ai_policy (
      policy_id TEXT PRIMARY KEY CHECK (policy_id = 'default'),
      daily_owner_cap_microusd BIGINT CHECK (daily_owner_cap_microusd IS NULL OR daily_owner_cap_microusd >= 0),
      starter_campaign_id TEXT REFERENCES ai_funded_promotion_campaigns(campaign_id),
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
      updated_by TEXT NOT NULL DEFAULT 'system' CHECK (updated_by ~ '^[A-Za-z0-9._@:-]{1,128}$'),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`INSERT INTO growth_free_ai_policy (policy_id) VALUES ('default') ON CONFLICT (policy_id) DO NOTHING`.execute(db);
}

export interface GrowthFreeRegionsTable {
  region_id: string;
  label: string;
  cap: number;
  open: ColumnType<boolean, boolean | undefined, boolean>;
  invite_mode: ColumnType<'fixed' | 'auto', 'fixed' | 'auto' | undefined, 'fixed' | 'auto'>;
  invites_per_day: ColumnType<number, number | undefined, number>;
  revision: ColumnType<number, number | undefined, number>;
  updated_by: ColumnType<string, string | undefined, string>;
  updated_at: ColumnType<string, string | undefined, string>;
}

export interface GrowthWaitlistEntriesTable {
  id: string;
  region_id: string;
  clerk_user_id: string;
  email_hmac: string;
  use_case: string;
  seq: Generated<string>;
  status: ColumnType<string, string | undefined, string>;
  created_at: ColumnType<string, string | undefined, never>;
  invited_at: ColumnType<string | null, string | null | undefined, string | null>;
  claimed_at: ColumnType<string | null, string | null | undefined, string | null>;
  updated_at: ColumnType<string, string | undefined, string>;
}

export interface GrowthWaitlistRejoinPositionsTable {
  clerk_user_id: string;
  region_id: string;
  seq: string;
}

export interface GrowthWaitlistHoldsTable {
  id: string;
  entry_id: string;
  region_id: string;
  clerk_user_id: string;
  token_hash: string | null;
  expires_at: string;
  claimed_at: string | null;
  released_at: string | null;
  revision: ColumnType<number, number | undefined, number>;
  growth_invite_id: ColumnType<string | null, string | null | undefined, string | null>;
  created_at: ColumnType<string, string | undefined, never>;
}

export interface GrowthOutboxTable {
  id: string;
  kind: 'waitlist_invite' | 'hold_expiring';
  hold_id: string;
  clerk_user_id: string;
  generation: ColumnType<number, number | undefined, number>;
  attempts: ColumnType<number, number | undefined, number>;
  next_at: ColumnType<string, string | undefined, string>;
  sent_at: string | null;
  failed_at: string | null;
  last_error_code: string | null;
  lease_token: ColumnType<string | null, string | null | undefined, string | null>;
  created_at: ColumnType<string, string | undefined, never>;
}

export interface GrowthMilestoneAnalyticsOutboxTable {
  id: ColumnType<string, string | undefined, never>;
  clerk_user_id: string;
  event: import('../../growth/milestone-analytics.js').MilestoneAnalyticsEvent;
  properties: Record<string, string | number | boolean>;
  occurred_at: string;
  next_at: string;
  attempts: ColumnType<number, number | undefined, number>;
  lease_token: ColumnType<string | null, string | null | undefined, string | null>;
}

export interface AiFundedPromotionCampaignsTable {
  campaign_id: string;
  audience: 'free' | 'paid' | 'referral';
  amount_microusd: ColumnType<string, number, number>;
  budget_microusd: ColumnType<string, number, number>;
  max_claims: number;
  claimed_count: ColumnType<number, number | undefined, number>;
  claimed_microusd: ColumnType<string, number | undefined, number>;
  state: ColumnType<'active' | 'paused' | 'ended', 'active' | 'paused' | 'ended' | undefined, 'active' | 'paused' | 'ended'>;
  history_backfilled: ColumnType<boolean, boolean | undefined, boolean>;
  valid_from: ColumnType<string, string | undefined, string>;
  valid_until: string | null;
  credit_ttl_days: number | null;
  credit_expires_at: ColumnType<string | null, string | null | undefined, never>;
  revision: ColumnType<number, number | undefined, number>;
  updated_by: ColumnType<string, string | undefined, string>;
  created_at: ColumnType<string, string | undefined, never>;
  updated_at: ColumnType<string, string | undefined, string>;
}

export interface AiFundedPromotionClaimsTable {
  campaign_id: string;
  clerk_user_id: string;
  reason_key: ColumnType<string, string | undefined, never>;
  ledger_entry_id: string;
  amount_microusd: ColumnType<string, number, never>;
  claimed_at: ColumnType<string, string | undefined, never>;
}

export interface GrowthFreeAiPolicyTable {
  policy_id: string;
  daily_owner_cap_microusd: ColumnType<string | null, number | null | undefined, number | null>;
  starter_campaign_id: string | null;
  revision: ColumnType<number, number | undefined, number>;
  updated_by: ColumnType<string, string | undefined, string>;
  updated_at: ColumnType<string, string | undefined, string>;
}

export interface GrowthOwnerMilestonesTable {
  clerk_user_id: string;
  milestone: string;
  first_at: string;
  last_at: string;
  count: ColumnType<number, number | undefined, number>;
  harness: string | null;
  first_duration_seconds: number | null;
}

export interface GrowthRunSharesTable {
  id: string;
  clerk_user_id: string;
  snapshot: unknown;
  show_name: ColumnType<boolean, boolean | undefined, boolean>;
  byline_name: string | null;
  ref_code: string | null;
  indexable: ColumnType<boolean, boolean | undefined, boolean>;
  created_at: ColumnType<string, string | undefined, never>;
  revoked_at: string | null;
  view_count: ColumnType<number, number | undefined, number>;
}

export interface GrowthReferralCodesTable {
  code: string;
  clerk_user_id: string;
  created_at: ColumnType<string, string | undefined, never>;
}

export interface GrowthReferralsTable {
  referee_clerk_user_id: string;
  code: string;
  referrer_clerk_user_id: string;
  signed_up_at: string;
  computer_ready_at: string | null;
  activated_at: string | null;
  friend_reward_state: ColumnType<string, string | undefined, string>;
  referrer_reward_state: ColumnType<string, string | undefined, string>;
  reject_reason: string | null;
}

export interface GrowthMilestoneReceiptsTable {
  clerk_user_id: string;
  milestone: string;
  run_ref: string;
  first_time: boolean;
  activated: boolean;
  count: number;
  created_at: ColumnType<string, string | undefined, never>;
}

export interface GrowthGmailGrantsTable {
  clerk_user_id: string;
  granted_at: ColumnType<string, string, never>;
}
