import type { ColumnType, Generated } from 'kysely';

type Json<T> = ColumnType<T, string, string>;
/** A JSONB column with a database default: an insert may leave it out. */
type JsonWithDefault<T> = ColumnType<T, string | undefined, string>;

export interface StorePublishersTable {
  id: string;
  owner_clerk_id: string | null;
  display_name: string;
  kind: 'person' | 'org' | 'matrix';
  org_id: string | null;
  created_at: string;
}

export interface StoreListingsTable {
  id: string;
  publisher_id: string;
  slug: string;
  kind: Generated<'app' | 'view' | 'theme' | 'rabbit_template'>;
  name: string;
  tagline: string;
  description: string;
  category: string;
  icon: Json<unknown>;
  accent: string | null;
  works_with: Json<unknown>;
  works_with_names: Generated<string>;
  highlights: Json<unknown>;
  first_party: Generated<boolean>;
  visibility: Generated<'public' | 'org' | 'link'>;
  org_id: string | null;
  link_token_hash: string | null;
  status: Generated<'draft' | 'live' | 'removed'>;
  live_version_id: string | null;
  install_count: Generated<number>;
  rating_sum: Generated<number>;
  rating_count: Generated<number>;
  search: ColumnType<string, never, never>;
  revision: Generated<number>;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface StoreListingVersionsTable {
  id: string;
  listing_id: string;
  version: string;
  manifest: Json<unknown>;
  capabilities: Json<unknown>;
  risk: Generated<'low' | 'broad'>;
  min_matrix_version: string | null;
  artifact_sha256: string | null;
  artifact_bytes: number | null;
  signature: string | null;
  signing_key_id: string | null;
  scrub_summary: Json<unknown> | null;
  release_notes: string | null;
  state: Generated<'checks' | 'in_review' | 'live' | 'rejected' | 'withdrawn'>;
  review_required: Generated<boolean>;
  auto_update: Generated<boolean>;
  revision: Generated<number>;
  submitted_at: string;
  decided_at: string | null;
  lease_until: string | null;
}

export interface StoreChecksTable {
  version_id: string;
  check_id: string;
  status: 'passed' | 'failed' | 'skipped';
  detail_code: string;
  ran_at: string;
}

export interface StoreReviewsTable {
  id: string;
  version_id: string;
  reviewer_id: string;
  decision: 'approved' | 'rejected' | 'changes_requested';
  rule_id: string | null;
  message: string;
  created_at: string;
}

export interface StoreRatingsTable {
  listing_id: string;
  user_id: string;
  rating: number;
  review: string | null;
  updated_at: string;
}

/**
 * One row per listing, owner and computer. Delivered (artifact served, install not confirmed):
 * `removed_at = installed_at`. Installed: `removed_at` null. Uninstalled: `removed_at` later than
 * `installed_at`. See ratings-repository.ts.
 */
export interface StoreInstallsTable {
  listing_id: string;
  owner_clerk_id: string;
  machine_id: string;
  version_id: string | null;
  installed_at: string;
  removed_at: string | null;
}

export interface StoreInstallEventsTable {
  id: string;
  listing_id: string;
  version_id: string | null;
  /** StoreInstallSource (contracts); the column's CHECK constraint lists the same six ids. */
  source: 'search' | 'category' | 'made_for_you' | 'link' | 'org' | 'other';
  day: string;
}

export interface OrgStorePoliciesTable { org_id: string; install_policy: Generated<'low_risk_instant' | 'admin_all' | 'anything'>; revision: Generated<number> }
export interface OrgStoreRequestsTable {
  id: string; org_id: string; requester_clerk_id: string; requester_name: Generated<string>; listing_id: string; reason: Generated<string>;
  scopes: Json<unknown>; status: Generated<'pending' | 'approved' | 'declined' | 'expired'>; decided_by: string | null; revision: Generated<number>;
  created_at: string; decided_at: string | null;
  /** The live release when the member asked; null on rows from before approvals were bound to a release. */
  version_id: string | null;
}
/**
 * `version_id` and `scopes`: the release an admin reviewed and every `service.action` it declared.
 * `reviewed_version_id`: set, to that release, only by an admin's decision on a request. A row
 * counts as an approval only while it equals `version_id`; null (a row from before, or one the old
 * toggle created) is no approval.
 */
export interface OrgStoreListingApprovalsTable { org_id: string; listing_id: string; enabled: Generated<boolean>; revision: Generated<number>; version_id: string | null; scopes: JsonWithDefault<unknown>; reviewed_version_id: Generated<string | null> }

/** Quarantined listings (kill list); `seq` is the published list's sequence when this row last changed. */
export interface StoreKillListTable { listing_id: string; quarantined: boolean; reason: Generated<string>; seq: string | number; actor: string; updated_at: string }

type TemplateTimestamp = ColumnType<Date | string, string, string>;
type NullableTemplateTimestamp = ColumnType<Date | string | null, string | null, string | null>;

export interface StoreRabbitTemplateLinksTable {
  slug: string;
  creator_id: string;
  source_machine_id: string;
  source_slot: string;
  client_request_id: string;
  request_fingerprint: string;
  version_sha256: string;
  template_json: string;
  title: string;
  team_id: string | null;
  require_sign_in: boolean;
  created_at: TemplateTimestamp;
  expires_at: NullableTemplateTimestamp;
  revoked_at: NullableTemplateTimestamp;
}

export interface StoreTables {
  store_rabbit_template_links: StoreRabbitTemplateLinksTable;
  store_kill_list: StoreKillListTable;
  org_store_policies: OrgStorePoliciesTable;
  org_store_requests: OrgStoreRequestsTable;
  org_store_listing_approvals: OrgStoreListingApprovalsTable;
  store_publishers: StorePublishersTable;
  store_listings: StoreListingsTable;
  store_listing_versions: StoreListingVersionsTable;
  store_ratings: StoreRatingsTable;
  store_installs: StoreInstallsTable;
  store_install_events: StoreInstallEventsTable;
  store_checks: StoreChecksTable;
  store_reviews: StoreReviewsTable;
}
