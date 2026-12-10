import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../migration-types.js';

/**
 * Spec 2786 (WS-8) Matrix Store, expand phase S-A1. Timestamps are ISO-8601
 * TEXT, like the other platform tables. Legacy `apps_registry` rows are copied
 * in hidden (`status='removed'`) so unverified listings never surface; the
 * legacy tables are dropped in the contract phase (S-R2).
 */
export async function migrateMatrixStore(db: PlatformMigrationExecutor): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS store_publishers (
      id TEXT PRIMARY KEY,
      owner_clerk_id TEXT UNIQUE,
      display_name TEXT NOT NULL,
      kind TEXT NOT NULL CONSTRAINT store_publishers_kind_check CHECK (kind IN ('person', 'org', 'matrix')),
      org_id TEXT,
      created_at TEXT NOT NULL
    )
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS store_listings (
      id TEXT PRIMARY KEY,
      publisher_id TEXT NOT NULL REFERENCES store_publishers(id),
      slug TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'app' CONSTRAINT store_listings_kind_check CHECK (kind IN ('app', 'view', 'theme', 'rabbit_template')),
      name TEXT NOT NULL,
      tagline TEXT NOT NULL,
      description TEXT NOT NULL,
      category TEXT NOT NULL,
      icon JSONB NOT NULL,
      accent TEXT,
      works_with JSONB NOT NULL DEFAULT '[]'::jsonb,
      works_with_names TEXT NOT NULL DEFAULT '',
      highlights JSONB NOT NULL DEFAULT '[]'::jsonb,
      first_party BOOLEAN NOT NULL DEFAULT false,
      visibility TEXT NOT NULL DEFAULT 'public' CONSTRAINT store_listings_visibility_check CHECK (visibility IN ('public', 'org', 'link')),
      org_id TEXT,
      link_token_hash TEXT,
      status TEXT NOT NULL DEFAULT 'draft' CONSTRAINT store_listings_status_check CHECK (status IN ('draft', 'live', 'removed')),
      live_version_id TEXT,
      install_count INTEGER NOT NULL DEFAULT 0 CONSTRAINT store_listings_install_count_check CHECK (install_count >= 0),
      rating_sum INTEGER NOT NULL DEFAULT 0,
      rating_count INTEGER NOT NULL DEFAULT 0,
      search TSVECTOR GENERATED ALWAYS AS (
        to_tsvector('simple', name || ' ' || tagline || ' ' || description || ' ' || category || ' ' || works_with_names)
      ) STORED,
      revision INTEGER NOT NULL DEFAULT 1,
      published_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (publisher_id, slug)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_store_listings_search ON store_listings USING GIN (search)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_store_listings_browse ON store_listings(status, visibility, category)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_store_listings_top ON store_listings(install_count DESC, id) WHERE status = 'live' AND visibility = 'public'`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_store_listings_new ON store_listings(published_at DESC, id) WHERE status = 'live' AND visibility = 'public'`.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS store_listing_versions (
      id TEXT PRIMARY KEY,
      listing_id TEXT NOT NULL REFERENCES store_listings(id),
      version TEXT NOT NULL,
      manifest JSONB NOT NULL DEFAULT '{}'::jsonb,
      capabilities JSONB NOT NULL DEFAULT '[]'::jsonb,
      risk TEXT NOT NULL DEFAULT 'low' CONSTRAINT store_listing_versions_risk_check CHECK (risk IN ('low', 'broad')),
      min_matrix_version TEXT,
      artifact_sha256 TEXT,
      artifact_bytes INTEGER,
      signature TEXT,
      signing_key_id TEXT,
      scrub_summary JSONB,
      release_notes TEXT,
      state TEXT NOT NULL DEFAULT 'checks' CONSTRAINT store_listing_versions_state_check CHECK (state IN ('checks', 'in_review', 'live', 'rejected', 'withdrawn')),
      review_required BOOLEAN NOT NULL DEFAULT false,
      auto_update BOOLEAN NOT NULL DEFAULT true,
      revision INTEGER NOT NULL DEFAULT 1,
      submitted_at TEXT NOT NULL,
      decided_at TEXT,
      UNIQUE (listing_id, version)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_store_versions_artifact ON store_listing_versions(artifact_sha256)`.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS store_ratings (
      listing_id TEXT NOT NULL REFERENCES store_listings(id),
      user_id TEXT NOT NULL,
      rating INTEGER NOT NULL CONSTRAINT store_ratings_rating_check CHECK (rating BETWEEN 1 AND 5),
      review TEXT CONSTRAINT store_ratings_review_check CHECK (review IS NULL OR length(review) <= 500),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (listing_id, user_id)
    )
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS store_installs (
      listing_id TEXT NOT NULL REFERENCES store_listings(id),
      owner_clerk_id TEXT NOT NULL,
      machine_id TEXT NOT NULL,
      version_id TEXT,
      installed_at TEXT NOT NULL,
      removed_at TEXT,
      PRIMARY KEY (listing_id, owner_clerk_id, machine_id)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_store_installs_owner ON store_installs(owner_clerk_id)`.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS store_install_events (
      id TEXT PRIMARY KEY,
      listing_id TEXT NOT NULL,
      version_id TEXT,
      source TEXT NOT NULL CONSTRAINT store_install_events_source_check CHECK (source IN ('search', 'category', 'made_for_you', 'link', 'org', 'other')),
      day TEXT NOT NULL
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_store_install_events_listing_day ON store_install_events(listing_id, day)`.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS store_checks (
      version_id TEXT NOT NULL REFERENCES store_listing_versions(id),
      check_id TEXT NOT NULL,
      status TEXT NOT NULL CONSTRAINT store_checks_status_check CHECK (status IN ('passed', 'failed', 'skipped')),
      detail_code TEXT NOT NULL DEFAULT '',
      ran_at TEXT NOT NULL,
      PRIMARY KEY (version_id, check_id)
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS store_reviews (
      id TEXT PRIMARY KEY,
      version_id TEXT NOT NULL REFERENCES store_listing_versions(id),
      reviewer_id TEXT NOT NULL,
      decision TEXT NOT NULL CONSTRAINT store_reviews_decision_check CHECK (decision IN ('approved', 'rejected', 'changes_requested')),
      rule_id TEXT,
      message TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    )
  `.execute(db);
  await sql`ALTER TABLE store_listing_versions ADD COLUMN IF NOT EXISTS lease_until TEXT`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_store_versions_state ON store_listing_versions(state, lease_until)`.execute(db);

  // Org store (S-C1/S-C2): per-org install policy, member requests, admin approvals.
  await sql`
    CREATE TABLE IF NOT EXISTS org_store_policies (
      org_id TEXT PRIMARY KEY,
      install_policy TEXT NOT NULL DEFAULT 'low_risk_instant' CONSTRAINT org_store_policies_policy_check CHECK (install_policy IN ('low_risk_instant', 'admin_all', 'anything')),
      revision INTEGER NOT NULL DEFAULT 1
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS org_store_requests (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      requester_clerk_id TEXT NOT NULL,
      requester_name TEXT NOT NULL DEFAULT '',
      listing_id TEXT NOT NULL REFERENCES store_listings(id),
      reason TEXT NOT NULL DEFAULT '' CONSTRAINT org_store_requests_reason_check CHECK (length(reason) <= 280),
      scopes JSONB NOT NULL DEFAULT '[]'::jsonb,
      status TEXT NOT NULL DEFAULT 'pending' CONSTRAINT org_store_requests_status_check CHECK (status IN ('pending', 'approved', 'declined', 'expired')),
      decided_by TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      decided_at TEXT
    )
  `.execute(db);
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_org_store_requests_pending ON org_store_requests(org_id, requester_clerk_id, listing_id) WHERE status = 'pending'`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_org_store_requests_queue ON org_store_requests(org_id, status, created_at)`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS org_store_listing_approvals (
      org_id TEXT NOT NULL,
      listing_id TEXT NOT NULL REFERENCES store_listings(id),
      enabled BOOLEAN NOT NULL DEFAULT true,
      revision INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (org_id, listing_id)
    )
  `.execute(db);
  // An approval is for the release an admin reviewed: that release and the access it declared.
  // A request remembers the release it was made for. Rows from before this have no release and an
  // empty scope set, so they approve nothing that declares access.
  await sql`ALTER TABLE org_store_requests ADD COLUMN IF NOT EXISTS version_id TEXT`.execute(db);
  await sql`ALTER TABLE org_store_listing_approvals ADD COLUMN IF NOT EXISTS version_id TEXT`.execute(db);
  await sql`ALTER TABLE org_store_listing_approvals ADD COLUMN IF NOT EXISTS scopes JSONB NOT NULL DEFAULT '[]'::jsonb`.execute(db);
  // Only an approval an admin gave by deciding a request counts (org-store.ts, reviewedApproval).
  // `reviewed_version_id` is written by that decision alone and equals `version_id` while the row
  // is what was decided. Rows from before it are unreviewed until proven: one is kept only when
  // the org approved a request for the row's release and every scope the row holds was shown on
  // an approved request for that listing. Any other row (the old toggle wrote the live release's
  // scopes with no request) stays unreviewed and lets nobody in; a new request replaces it.
  await sql`ALTER TABLE org_store_listing_approvals ADD COLUMN IF NOT EXISTS reviewed_version_id TEXT`.execute(db);
  await sql`
    UPDATE org_store_listing_approvals a SET reviewed_version_id = a.version_id
    WHERE a.reviewed_version_id IS NULL AND a.version_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM org_store_requests r
        WHERE r.org_id = a.org_id AND r.listing_id = a.listing_id AND r.version_id = a.version_id AND r.status = 'approved'
      )
      AND a.scopes <@ (
        SELECT coalesce(jsonb_agg(shown.scope), '[]'::jsonb)
        FROM org_store_requests r
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r.scopes) = 'array' THEN r.scopes ELSE '[]'::jsonb END) AS shown(scope)
        WHERE r.org_id = a.org_id AND r.listing_id = a.listing_id AND r.status = 'approved'
      )
  `.execute(db);

  // Kill list (spec 2786): quarantined listings, separate from `removed` (account deletion must not
  // stop installed copies). `seq` comes from one sequence, so the published list only moves forward.
  await sql`CREATE SEQUENCE IF NOT EXISTS store_kill_list_seq`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS store_kill_list (
      listing_id TEXT PRIMARY KEY REFERENCES store_listings(id),
      quarantined BOOLEAN NOT NULL,
      reason TEXT NOT NULL DEFAULT '' CONSTRAINT store_kill_list_reason_check CHECK (length(reason) <= 300),
      seq BIGINT NOT NULL,
      actor TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `.execute(db);

  // Migrate: legacy registry rows are hidden, never surfaced unverified.
  await sql`
    INSERT INTO store_publishers (id, owner_clerk_id, display_name, kind, created_at)
    SELECT DISTINCT 'legacy:' || author_id, NULL, 'Legacy publisher', 'person', MIN(created_at) OVER (PARTITION BY author_id)
    FROM apps_registry
    ON CONFLICT (id) DO NOTHING
  `.execute(db);
  await sql`
    INSERT INTO store_listings (id, publisher_id, slug, name, tagline, description, category, icon, status, created_at, updated_at)
    SELECT 'legacy:' || id, 'legacy:' || author_id, left(slug, 48), left(name, 40), left(coalesce(description, name), 100),
      coalesce(description, name), 'work', '{"type":"system","slug":"app"}'::jsonb, 'removed', created_at, updated_at
    FROM apps_registry
    ON CONFLICT DO NOTHING
  `.execute(db);
}
