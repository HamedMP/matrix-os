import { randomUUID } from 'node:crypto';
import {
  Kysely,
  PostgresDialect,
  sql,
  type ColumnType,
  type Generated,
  type Insertable,
  type InsertObject,
  type Selectable,
  type Transaction,
  type Updateable,
} from 'kysely';
import type pg from 'pg';
import { createPostgresPool } from './database/postgres-connections.js';
import { wrapPlatformDb } from './database/transaction-scope.js';
import { runPlatformStartupMigrations } from './database/run-migrations.js';
import { parseStringArray } from './database/json.js';
import { mapUserMachine, type UserMachineProvisioningClass } from './database/user-machine-records.js';
import { z } from 'zod/v4';
import type { FundedAiUpstreamPreferenceValue, SubstrateKind } from '@matrix-os/contracts';
import type {
  BillingEntitlementPlanSlug,
  BillingEntitlementSource,
  BillingEntitlementStatus,
  MatrixBillingInterval,
  MatrixBillingPlanSlug,
} from './billing.js';
import {
  DEFAULT_DEVELOPER_TOOLS,
  parseDeveloperToolsJson,
  serializeDeveloperTools,
  type DeveloperToolId,
} from './developer-tools.js';

const DEFAULT_PLATFORM_DB_URL =
  process.env.PLATFORM_DATABASE_URL ??
  (process.env.POSTGRES_URL ? `${process.env.POSTGRES_URL}/matrixos_platform` : undefined);
type Executor = Kysely<PlatformDatabase> | Transaction<PlatformDatabase>;

interface ContainersTable {
  handle: string;
  clerk_user_id: string;
  container_id: string | null;
  port: number;
  shell_port: number;
  status: string;
  created_at: string;
  last_active: string;
}

interface UsersTable {
  id: string;
  clerk_id: string;
  handle: string;
  display_name: string;
  email: string;
  container_id: string;
  container_version: string | null;
  plan: string;
  status: string;
  pipedream_external_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface UserMachinesTable {
  machine_id: string;
  clerk_user_id: string;
  handle: string;
  runtime_slot: string;
  runtime_token_epoch: Generated<number>;
  provisioning_class: string;
  access_clerk_user_ids: string[];
  source_pr: number | null;
  confirmed_bundle_version: string | null;
  developer_tools: string;
  hetzner_server_id: number | null;
  public_ipv4: string | null;
  public_ipv6: string | null;
  status: string;
  image_version: string | null;
  source_snapshot_id: string | null;
  source_base_generation: string | null;
  target_bundle_version: string | null;
  target_bundle_sha256: string | null;
  recovery_create_action_id: number | null;
  recovery_encrypted_payload: string | null;
  recovery_old_server_id: number | null;
  recovery_old_public_ipv4: string | null;
  server_type: string | null;
  location: string | null;
  registration_token_hash: string | null;
  registration_token_expires_at: string | null;
  provisioned_at: string;
  last_seen_at: string | null;
  deleted_at: string | null;
  failure_code: string | null;
  failure_at: string | null;
  resize_started_at: string | null;
  resize_target_server_type: string | null;
  attempt: number;
  activation_state: Generated<string>;
  prebilling_intent_id: Generated<string | null>;
  activation_authorized_at: Generated<string | null>;
  substrate: Generated<string>;
  generation: Generated<number>;
  substrate_ref: Generated<string | null>;
  private_address: Generated<string | null>;
  last_activity_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  started_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  metal_host_id: Generated<string | null>;
  metal_vm_id: Generated<string | null>;
  next_wake_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  awake_since: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  idle_guard_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  sleep_checked_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  wake_failures: Generated<number>;
  tls_spki_sha256: Generated<string | null>;
  tls_spki_next_sha256: Generated<string | null>;
  tls_pin_updated_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
}

export interface AiFundedGlobalPolicyTable {
  policy_id: string;
  default_upstream: Generated<FundedAiUpstreamPreferenceValue>;
  enabled: boolean;
  allowed_model_ids: string;
  revision: number;
  updated_at: string;
}

export interface AiFundedGlobalUpstreamAuditTable {
  revision: number;
  previous_upstream: FundedAiUpstreamPreferenceValue;
  selected_upstream: FundedAiUpstreamPreferenceValue;
  created_at: string;
}

export interface AiFundedUpstreamPreferencesTable {
  owner_id: string;
  selected_upstream: "cloudflare" | "aws_bedrock";
  revision: number;
  updated_at: string;
}

export interface AiFundedUpstreamPreferenceAuditTable {
  event_id: string;
  owner_id: string;
  actor_owner_id: string;
  previous_upstream: "cloudflare" | "aws_bedrock";
  selected_upstream: "cloudflare" | "aws_bedrock";
  previous_revision: number;
  revision: number;
  created_at: string;
}

export interface AiFundedRuntimePoliciesTable {
  machine_id: string;
  owner_id: string;
  runtime_slot: string;
  enabled: boolean;
  allowed_model_ids: string;
  uses_free_model_default: Generated<boolean>;
  monthly_budget_microusd: number;
  expires_at: string | null;
  next_issue_at: string;
  next_background_issue_at: Generated<string>;
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface AiRuntimeCredentialsTable {
  token_id: string;
  token_hash: string;
  owner_id: string;
  machine_id: string;
  runtime_slot: string;
  audience: string;
  scope: string;
  issued_at: string;
  expires_at: string;
  revoked_at: string | null;
  request_class: Generated<"interactive" | "background">;
  runtime_token_epoch: Generated<number>;
}

export interface PreviewRuntimeAllocationsTable {
  machine_id: string;
  owner_id: string;
  runtime_slot: string;
  runtime_token_epoch: number;
  ai_budget_microusd: number;
  ai_request_limit: number;
  ai_requests_used: number;
  speech_request_limit: number;
  speech_requests_used: number;
  max_concurrency: number;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface AiFundedPriorityClaimsTable {
  owner_id: string;
  machine_id: string;
  runtime_slot: string;
  claim_key: Generated<string>;
  billing_mode: "usage" | "hold";
  created_at: string;
  expires_at: string;
}

export interface AiFundedUsageReservationsTable {
  /** The free plan funded this reservation (spec 2691), recorded at creation. */
  free_funded: Generated<boolean>;
  terminal_outcome: Generated<string | null>;
  charge_waiver: Generated<string | null>;
  customer_charge_release: Generated<string | null>;
  execution_admission_release: Generated<string | null>;
  execution_recovery_slot: Generated<0 | 1>;
  reservation_id: string;
  request_id: string;
  payload_hash: string;
  authorization_response: string;
  settlement_response: string | null;
  finalization_mode: string | null;
  manual_review_evidence_ref: string | null;
  manual_review_actor: string | null;
  manual_reviewed_at: string | null;
  start_response: string | null;
  release_response: string | null;
  release_reason: string | null;
  token_id: string;
  owner_id: string;
  machine_id: string;
  runtime_slot: string;
  model_id: string;
  reserved_microusd: number;
  promotional_reserved_microusd: number | null;
  addon_reserved_microusd: number | null;
  actual_microusd: number | null;
  selected_upstream: "cloudflare_anthropic" | "cloudflare_workers_ai" | "aws_bedrock" | null;
  upstream: Generated<string | null>;
  route_id: Generated<string | null>;
  resolved_model: string | null;
  inference_profile: Generated<string | null>;
  region: Generated<string | null>;
  pricing_version: string | null;
  provider_request_id: Generated<string | null>;
  period_start: string;
  status: string;
  created_at: string;
  started_at: string | null;
  expires_at: string;
  settled_at: string | null;
  released_at: string | null;
}

export interface AiFundedReservationPromotionalAllocationsTable {
  reservation_id: string;
  grant_entry_id: string;
  amount_microusd: number;
  created_at: string;
}

export interface AiFundedRuntimeBalancesTable {
  machine_id: string;
  owner_id: string;
  runtime_slot: string;
  credit_balance_microusd: number;
  promotional_balance_microusd: number;
  addon_balance_microusd: number;
  reserved_microusd: number;
  funding_shortfall_microusd: number;
  month_period_start: string;
  month_spent_microusd: number;
  month_reserved_microusd: number;
  updated_at: string;
}

export interface AiFundedCreditLedgerTable {
  entry_id: string;
  owner_id: string;
  machine_id: string;
  runtime_slot: string;
  kind: string;
  amount_microusd: number;
  source_reference: string;
  reservation_id: string | null;
  period_start: string | null;
  expires_at: string | null;
  created_at: string;
}

export interface AiFundedPromotionalGrantBalancesTable {
  grant_entry_id: string;
  owner_id: string;
  machine_id: string;
  runtime_slot: string;
  remaining_microusd: number;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
  revision: number;
}

export interface SpeechOperationsTable {
  owner_id: string;
  machine_id: string;
  runtime_slot: string;
  operation_id: string;
  source_kind: string | null;
  content_fingerprint: string | null;
  policy_revision: string | null;
  adapter_id: string | null;
  model_id: string | null;
  funding_reservation_id: string | null;
  execution_state: string;
  cancellation_requested: boolean;
  tombstone: boolean;
  dispatch_claimed_at: string | null;
  safe_outcome_code: string | null;
  audio_duration_ms: number | null;
  reserved_microusd: number | null;
  actual_microusd: number | null;
  created_at: string;
  updated_at: string;
  expires_at: string;
}

export interface SpeechRuntimeAllowancesTable {
  machine_id: string;
  owner_id: string;
  runtime_slot: string;
  enabled: boolean;
  monthly_budget_microusd: number;
  monthly_promotional_credit_microusd: number;
  period_start: string;
  period_spent_microusd: number;
  period_reserved_microusd: number;
  created_at: string;
  updated_at: string;
}

export interface AiCreditCheckoutClaimsTable {
  request_id: string;
  owner_id: string;
  machine_id: string;
  runtime_slot: string;
  package_id: string;
  stripe_price_id: string;
  amount_microusd: number;
  amount_cents: number;
  currency: string;
  automatic_tax: boolean;
  idempotency_key: string;
  stripe_session_id: string | null;
  checkout_url: string | null;
  payment_intent_id: string | null;
  charge_id: string | null;
  status: string;
  granted_microusd: number;
  reversed_microusd: number;
  reversal_debt_microusd: number;
  refunded_at: string | null;
  dispute_status: string;
  created_at: string;
  updated_at: string;
  expires_at: string;
}

export interface AiFundedCreditRestrictionsTable {
  machine_id: string;
  owner_id: string;
  runtime_slot: string;
  debt_microusd: number;
  frozen: boolean;
  updated_at: string;
}

export interface ProvisioningJobsTable {
  job_id: string;
  machine_id: string;
  status: string;
  attempts: number;
  available_at: string;
  claimed_at: string | null;
  lease_expires_at: string | null;
  encrypted_payload: string | null;
  last_error_code: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  target_bundle_version: string | null;
  target_bundle_sha256: string | null;
  image_source: string;
  snapshot_id: string | null;
  snapshot_lease_id: string | null;
  snapshot_create_intent_id: Generated<string | null>;
  activation_step: string;
  provider_create_action_id: number | null;
  fallback_reason: string | null;
  authorization_basis: Generated<string>;
  prebilling_intent_id: Generated<string | null>;
}

export interface HostBundleReleasesTable {
  version: string;
  channel: string | null;
  git_commit: string;
  git_ref: string | null;
  snapshot_eligible: boolean;
  snapshot_eligibility_source: string;
  build_time: string;
  bundle_key: string;
  checksum_key: string | null;
  incremental_manifest_key: string | null;
  incremental_manifest_sha256: string | null;
  sha256: string;
  size: number;
  severity: string;
  update_type: string;
  changelog: string | null;
  created_at: string;
  source_pr: number | null;
  source_author: string | null;
  /** Base images this bundle supports; legacy releases default to Ubuntu 24.04 only. */
  supported_images: Generated<string[]>;
}

export interface HostBundleChannelsTable {
  channel: string;
  version: string;
  updated_at: string;
}

interface HostBundleReleaseChannelsTable {
  channel: string;
  version: string;
  promoted_at: string;
}

export interface GoldenSnapshotsTable {
  snapshot_id: string;
  bundle_version: string;
  bundle_sha256: string;
  source_git_commit: string;
  compatibility_key: string;
  provider: string;
  architecture: string;
  region: string;
  base_image: string;
  base_generation: string;
  boot_mode: string;
  activation_abi: string;
  minimum_disk_gb: number;
  test_mode: boolean;
  image_generation: number;
  state: string;
  provider_image_id: number | null;
  provider_image_status: string | null;
  image_disk_gb: number | null;
  image_architecture: string | null;
  validation_summary: unknown | null;
  failure_code: string | null;
  ready_at: string | null;
  quarantined_at: string | null;
  retiring_at: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
  revision: number;
}

export interface GoldenSnapshotBuildsTable {
  build_id: string;
  snapshot_id: string;
  phase: string;
  status: string;
  attempts: number;
  available_at: string;
  claimed_at: string | null;
  lease_expires_at: string | null;
  callback_phase: string | null;
  callback_token_hash: string | null;
  callback_expires_at: string | null;
  callback_event_id: string | null;
  callback_payload_sha256: string | null;
  callback_outcome: unknown | null;
  builder_machine_id_sha256: string | null;
  builder_ssh_host_key_sha256: string | null;
  validation_clone_ordinal: number;
  first_validation_machine_id_sha256: string | null;
  first_validation_ssh_host_key_sha256: string | null;
  provider_builder_id: number | null;
  provider_builder_action_id: number | null;
  provider_snapshot_action_id: number | null;
  provider_validation_id: number | null;
  provider_validation_action_id: number | null;
  pending_operation: string | null;
  last_error_code: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface GoldenSnapshotLeasesTable {
  lease_id: string;
  snapshot_id: string;
  machine_id: string;
  purpose: string;
  target_bundle_version: string;
  created_at: string;
  expires_at: string;
  released_at: string | null;
}

export interface GoldenSnapshotCallbackReceiptsTable {
  build_id: string;
  event_id: string;
  callback_phase: string;
  token_sha256: string | null;
  payload_sha256: string;
  outcome: unknown;
  created_at: string;
  expires_at: string;
}

export interface GoldenSnapshotCreateIntentsTable {
  intent_id: string;
  snapshot_id: string;
  lease_id: string;
  machine_id: string;
  purpose: string;
  rollout_generation: number;
  state: string;
  provider_create_action_id: number | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface GoldenSnapshotRolloutControlsTable {
  compatibility_key: string;
  enabled: boolean;
  percentage: number;
  generation: number;
  updated_at: string;
}

export interface GoldenSnapshotRevokedBaseGenerationsTable {
  base_generation: string;
  reason: string;
  revoked_at: string;
  updated_at: string;
}

export interface GoldenSnapshotCleanupTable {
  cleanup_id: string;
  snapshot_id: string | null;
  build_id: string | null;
  resource_type: string;
  provider_resource_id: number;
  provenance_key: string;
  reason: string;
  status: string;
  attempts: number;
  next_attempt_at: string;
  lease_expires_at: string | null;
  last_error_code: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface GoldenSnapshotAuditEventsTable {
  event_id: string;
  snapshot_id: string | null;
  build_id: string | null;
  cleanup_id: string | null;
  event_type: string;
  actor_type: string;
  actor_id_hash: string | null;
  from_state: string | null;
  to_state: string | null;
  reason: string | null;
  created_at: string;
}

export interface ProviderDeletionQueueTable {
  id: string;
  provider_server_id: number;
  reason: string;
  machine_id: string | null;
  handle: string | null;
  attempts: number;
  next_attempt_at: string;
  created_at: string;
  last_error: string | null;
  completed_at: string | null;
}

export interface BillingCustomersTable {
  clerk_user_id: string;
  stripe_customer_id: string;
  created_at: string;
  updated_at: string;
}

export interface BillingEntitlementsTable {
  clerk_user_id: string;
  source: string;
  plan_slug: string;
  status: string;
  max_runtime_slots: number;
  included_runtime_slots: number;
  addon_runtime_slots: number;
  default_server_type: string;
  allowed_server_types: string;
  stripe_subscription_id: string | null;
  stripe_price_id: string | null;
  billing_interval: string | null;
  grace_period_ends_at: string | null;
  trial_started_at: string | null;
  trial_ends_at: string | null;
  trial_converted_at: string | null;
  first_trial_payment_failed_at: string | null;
  effective_from: string;
  effective_until: string | null;
  updated_at: string;
}

export interface BillingSubscriptionsTable {
  stripe_subscription_id: string;
  stripe_customer_id: string;
  clerk_user_id: string;
  runtime_slot: string;
  plan_slug: string;
  stripe_price_id: string;
  billing_interval: string | null;
  price_unit_amount_minor: number | null;
  price_currency: string | null;
  price_interval_count: number | null;
  price_quantity: number | null;
  status: string;
  current_period_end: string | null;
  grace_period_ends_at: string | null;
  trial_started_at: string | null;
  trial_ends_at: string | null;
  trial_converted_at: string | null;
  first_trial_payment_failed_at: string | null;
  latest_event_created_at: string;
  latest_event_id: string;
  latest_invoice_event_created_at: string | null;
  latest_invoice_event_id: string | null;
  updated_at: string;
}

export interface BillingEntitlementOverridesTable {
  id: string;
  clerk_user_id: string;
  plan_slug: string;
  status: string;
  max_runtime_slots: number;
  included_runtime_slots: number;
  addon_runtime_slots: number;
  default_server_type: string;
  allowed_server_types: string;
  reason: string;
  created_by: string;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface BillingWebhookEventsTable {
  stripe_event_id: string;
  event_type: string;
  created_at_from_stripe: string;
  processed_at: string;
  status: string;
  error_code: string | null;
}

interface BillingRuntimeActionsTable {
  id: string;
  machine_id: string;
  stripe_subscription_id: string;
  action: string;
  reason: string;
  status: string;
  execute_after: string;
  attempts: number;
  claimed_at: string | null;
  lease_expires_at: string | null;
  cancel_requested_at: string | null;
  last_error_code: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

interface PortAssignmentsTable {
  port: number;
  handle: string | null;
}

interface DeviceCodesTable {
  device_code: string;
  user_code: string;
  clerk_user_id: string | null;
  runtime_slot: string | null;
  runtime_handle: string | null;
  expires_at: number;
  last_polled_at: number | null;
  created_at: number;
  trusted_native_client_id?: string | null;
  approved_via_clerk?: boolean | null;
  /** Spec 2792 LC-2 (lifecycle migration); null on codes from older clients. */
  client_kind?: string | null;
  client_label?: string | null;
  client_host_label?: string | null;
  request_ip_prefix?: string | null;
  denied_at?: number | null;
}

interface MatrixUsersTable {
  handle: string;
  human_matrix_id: string;
  ai_matrix_id: string;
  human_access_token: string;
  ai_access_token: string;
  created_at: string;
}

interface AppsRegistryTable {
  id: string;
  name: string;
  slug: string;
  author_id: string;
  description: string | null;
  category: string | null;
  tags: string | null;
  version: string | null;
  source_url: string | null;
  manifest: string | null;
  screenshots: string | null;
  installs: number;
  rating: number;
  ratings_count: number;
  forks_count: number;
  is_public: boolean;
  created_at: string;
  updated_at: string;
}

interface AppRatingsTable {
  app_id: string;
  user_id: string;
  rating: number;
  review: string | null;
  created_at: string;
}

interface AppInstallsTable {
  app_id: string;
  user_id: string;
  installed_at: string;
}

interface SocialPostsTable {
  id: string;
  author_id: string;
  content: string;
  type: string;
  media_urls: string | null;
  app_ref: string | null;
  likes_count: number;
  comments_count: number;
  created_at: string;
}

interface SocialCommentsTable {
  id: string;
  post_id: string;
  author_id: string;
  content: string;
  created_at: string;
}

interface SocialLikesTable {
  post_id: string;
  user_id: string;
  created_at: string;
}

interface SocialFollowsTable {
  follower_id: string;
  following_id: string;
  following_type: string;
  created_at: string;
}

export interface BillingCheckoutAttemptsTable {
  id: string;
  clerk_user_id: string;
  stripe_session_id: string | null;
  checkout_url: string | null;
  runtime_slot: string;
  plan_slug: string | null;
  billing_interval: string | null;
  region_slug: string | null;
  server_type: string | null;
  trial_period_days: number | null;
  developer_tools: string;
  status: string;
  created_at: string;
  resolved_at: string | null;
}

export interface PrebillingProvisioningIntentsTable {
  id: string;
  checkout_attempt_id: string;
  clerk_user_id: string;
  runtime_slot: string;
  plan_slug: string;
  billing_interval: string;
  server_type: string;
  region_slug: string;
  developer_tools: string;
  state: string;
  revision: number;
  machine_id: string | null;
  stripe_session_id: string | null;
  stripe_session_expires_at: string | null;
  lease_expires_at: string | null;
  reserved_hourly_cost_micros: number;
  cleanup_claimed_at: string | null;
  cleanup_lease_expires_at: string | null;
  ready_at: string | null;
  payment_confirmed_at: string | null;
  authorized_at: string | null;
  cleaned_at: string | null;
  last_error_code: string | null;
  created_at: string;
  updated_at: string;
}

interface BillingTrialAccountsTable {
  clerk_user_id: string;
  trial_checkout_attempt_id: string | null;
  consumed_at: string | null;
  updated_at: string;
}

export interface OnboardingFirstRunTable {
  clerk_user_id: string;
  completed_at: string;
  goal: string | null;
  steps: string;
  source: string;
}

interface OnboardingJourneyEventsTable {
  id: string;
  clerk_user_id: string;
  from_phase: string | null;
  to_phase: string;
  detail: string | null;
  at: string;
}

export interface AccountDeletionJobsTable {
  accounting_summary: Generated<Record<string, number | string> | null>;
  owner_hash: string;
  status: 'scheduled' | 'processing' | 'completed' | 'cancelled';
  encrypted_context: string | null;
  due_at: string;
  next_attempt_at: string;
  next_step: number;
  billing_stopped: boolean;
  attempts: number;
  lease_token: string | null;
  lease_expires_at: string | null;
  last_error_code: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

import type { GooglePurchaseTable, GoogleCheckoutAttributionTable } from './billing/google-tracking-migration.js';

import type { StoreTables } from './store/tables.js';

export interface PlatformDatabase extends StoreTables {
  preview_pairs: import('./preview-pair/types.js').PreviewPairsTable;
  preview_pair_fixtures: import('./preview-pair/types.js').PreviewPairFixturesTable;
  preview_pair_generations: import('./preview-pair/types.js').PreviewPairGenerationsTable;
  preview_pair_members: import('./preview-pair/types.js').PreviewPairMembersTable;
  preview_pair_cloud_intents: import('./preview-pair/types.js').PreviewPairCloudIntentsTable;
  billing_google_purchases: GooglePurchaseTable;
  billing_google_checkout_attribution: GoogleCheckoutAttributionTable;
  preview_drive_grants: PreviewDriveGrantsTable;
  public_sites: import('./sites/types.js').SitesTable;
  public_site_versions: import('./sites/types.js').SiteVersionsTable;
  public_site_aliases: import('./sites/types.js').SiteAliasesTable;
  public_site_access_links: import('./sites/types.js').SiteAccessLinksTable;
  public_site_email_invitations: import('./sites/types.js').SiteEmailInvitationsTable;
  public_site_viewer_grants: import('./sites/types.js').SiteViewerGrantsTable;
  public_site_viewer_sessions: import('./sites/types.js').SiteViewerSessionsTable;
  public_site_invitation_deliveries: import('./sites/types.js').SiteInvitationDeliveriesTable;
  public_site_access_audit_events: import('./sites/types.js').SiteAccessAuditEventsTable;
  public_site_recipient_lifecycle: import('./sites/types.js').SiteRecipientLifecycleTable;
  public_site_clerk_session_terminations: import('./sites/types.js').SiteClerkSessionTerminationsTable;
  account_deletion_jobs: AccountDeletionJobsTable;
  users: UsersTable;
  containers: ContainersTable;
  user_machines: UserMachinesTable;
  metal_hosts: import('./database/migrations/metal-hosts.js').MetalHostsTable;
  metal_vm_deletions: import('./database/migrations/metal-hosts.js').MetalVmDeletionsTable;
  free_tier_invites: import('./free-tier/invites.js').FreeTierInvitesTable;
  free_tier_admission_refusals: import('./free-tier/admission-refusals.js').FreeTierAdmissionRefusalsTable;
  billing_free_owner_compensations: import('./free-tier/free-owner-compensation.js').FreeOwnerCompensationsTable;
  workspace_hosts: { clerk_user_id: string; machine_id: string };
  owned_machine_links: import('./owned-machines/types.js').OwnedMachineLinksTable;
  owned_machine_enrollments: import('./owned-machines/types.js').OwnedMachineEnrollmentsTable;
  ai_funded_global_policy: AiFundedGlobalPolicyTable;
  ai_funded_global_upstream_audit: AiFundedGlobalUpstreamAuditTable;
  ai_funded_upstream_preferences: AiFundedUpstreamPreferencesTable;
  ai_funded_upstream_preference_audit: AiFundedUpstreamPreferenceAuditTable;
  ai_funded_runtime_policies: AiFundedRuntimePoliciesTable;
  ai_runtime_credentials: AiRuntimeCredentialsTable;
  preview_runtime_allocations: PreviewRuntimeAllocationsTable;
  ai_funded_priority_claims: AiFundedPriorityClaimsTable;
  ai_funded_usage_reservations: AiFundedUsageReservationsTable;
  ai_funded_reservation_promotional_allocations: AiFundedReservationPromotionalAllocationsTable;
  ai_funded_credit_ledger: AiFundedCreditLedgerTable;
  ai_funded_promotional_grant_balances: AiFundedPromotionalGrantBalancesTable;
  ai_funded_runtime_balances: AiFundedRuntimeBalancesTable;
  speech_operations: SpeechOperationsTable;
  speech_runtime_allowances: SpeechRuntimeAllowancesTable;
  ai_credit_checkout_claims: AiCreditCheckoutClaimsTable;
  ai_funded_credit_restrictions: AiFundedCreditRestrictionsTable;
  provisioning_jobs: ProvisioningJobsTable;
  billing_checkout_attempts: BillingCheckoutAttemptsTable;
  prebilling_provisioning_intents: PrebillingProvisioningIntentsTable;
  billing_trial_accounts: BillingTrialAccountsTable;
  onboarding_first_run: OnboardingFirstRunTable;
  onboarding_journey_events: OnboardingJourneyEventsTable;
  onboarding_guardian_state: import('./database/migrations/onboarding-guardian.js').OnboardingGuardianStateTable;
  onboarding_stall_rules: import('./database/migrations/onboarding-guardian.js').OnboardingStallRulesTable;
  onboarding_guardian_incidents: import('./database/migrations/onboarding-guardian.js').OnboardingGuardianIncidentsTable;
  onboarding_guardian_messages: import('./database/migrations/onboarding-guardian.js').OnboardingGuardianMessagesTable;
  growth_free_regions: import('./database/migrations/growth.js').GrowthFreeRegionsTable;
  growth_waitlist_entries: import('./database/migrations/growth.js').GrowthWaitlistEntriesTable;
  growth_waitlist_rejoin_positions: import('./database/migrations/growth.js').GrowthWaitlistRejoinPositionsTable;
  growth_waitlist_holds: import('./database/migrations/growth.js').GrowthWaitlistHoldsTable;
  growth_outbox: import('./database/migrations/growth.js').GrowthOutboxTable;
  growth_gmail_grants: import('./database/migrations/growth.js').GrowthGmailGrantsTable;
  ai_funded_promotion_campaigns: import('./database/migrations/growth.js').AiFundedPromotionCampaignsTable;
  ai_funded_promotion_claims: import('./database/migrations/growth.js').AiFundedPromotionClaimsTable;
  growth_free_ai_policy: import('./database/migrations/growth.js').GrowthFreeAiPolicyTable;
  growth_owner_milestones: import('./database/migrations/growth.js').GrowthOwnerMilestonesTable;
  growth_milestone_receipts: import('./database/migrations/growth.js').GrowthMilestoneReceiptsTable;
  growth_milestone_analytics_outbox: import('./database/migrations/growth.js').GrowthMilestoneAnalyticsOutboxTable;
  growth_run_shares: import('./database/migrations/growth.js').GrowthRunSharesTable;
  academy_public_certificates: import('./academy/migration.js').AcademyPublicCertificatesTable;
  academy_org_assignments: import('./academy/migration.js').AcademyOrgAssignmentsTable;
  academy_org_assignees: import('./academy/migration.js').AcademyOrgAssigneesTable;
  academy_org_settings: import('./academy/migration.js').AcademyOrgSettingsTable;
  growth_referral_codes: import('./database/migrations/growth.js').GrowthReferralCodesTable;
  growth_referrals: import('./database/migrations/growth.js').GrowthReferralsTable;
  host_bundle_releases: HostBundleReleasesTable;
  host_bundle_channels: HostBundleChannelsTable;
  host_bundle_release_channels: HostBundleReleaseChannelsTable;
  golden_snapshots: GoldenSnapshotsTable;
  golden_snapshot_builds: GoldenSnapshotBuildsTable;
  golden_snapshot_callback_receipts: GoldenSnapshotCallbackReceiptsTable;
  golden_snapshot_create_intents: GoldenSnapshotCreateIntentsTable;
  golden_snapshot_rollout_controls: GoldenSnapshotRolloutControlsTable;
  golden_snapshot_leases: GoldenSnapshotLeasesTable;
  golden_snapshot_revoked_base_generations: GoldenSnapshotRevokedBaseGenerationsTable;
  golden_snapshot_cleanup: GoldenSnapshotCleanupTable;
  golden_snapshot_audit_events: GoldenSnapshotAuditEventsTable;
  provider_deletion_queue: ProviderDeletionQueueTable;
  billing_customers: BillingCustomersTable;
  billing_subscriptions: BillingSubscriptionsTable;
  billing_entitlements: BillingEntitlementsTable;
  billing_entitlement_overrides: BillingEntitlementOverridesTable;
  billing_webhook_events: BillingWebhookEventsTable;
  billing_runtime_actions: BillingRuntimeActionsTable;
  port_assignments: PortAssignmentsTable;
  device_codes: DeviceCodesTable;
  matrix_users: MatrixUsersTable;
  apps_registry: AppsRegistryTable;
  app_ratings: AppRatingsTable;
  app_installs: AppInstallsTable;
  social_posts: SocialPostsTable;
  social_comments: SocialCommentsTable;
  social_likes: SocialLikesTable;
  social_follows: SocialFollowsTable;
}

export interface PreviewDriveGrantsTable {
  token_hash: string;
  kind: 'run' | 'action';
  proof_nonce_hash: string;
  run_token_hash: string | null;
  handle: string;
  actor_id: string;
  chat_id: string;
  turn_id: string;
  run_id: string;
  client_request_id: string;
  body_digest: string;
  action_digest: string | null;
  account_label: string | null;
  connection_id: string | null;
  provider_account_id: string | null;
  max_results: number | null;
  expires_at: string;
  consumed_at: string | null;
}

export interface PlatformDB {
  kysely: Kysely<PlatformDatabase>;
  executor: Executor;
  ready: Promise<void>;
  transaction<T>(fn: (trx: PlatformDB) => Promise<T>): Promise<T>;
  destroy(): Promise<void>;
}

export interface ContainerRecord {
  handle: string;
  clerkUserId: string;
  containerId: string | null;
  port: number;
  shellPort: number;
  status: string;
  createdAt: string;
  lastActive: string;
}

export interface NewContainer {
  handle: string;
  clerkUserId: string;
  containerId: string | null;
  port: number;
  shellPort: number;
  status: string;
  createdAt?: string;
  lastActive?: string;
}

export interface PlatformUserRecord {
  id: string;
  clerkId: string;
  handle: string;
  displayName: string;
  email: string;
  containerId: string;
  containerVersion: string | null;
  plan: string;
  status: string;
  pipedreamExternalId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PlatformHandleConflict {
  source: 'users' | 'containers' | 'user_machines';
  clerkUserId: string;
}

export interface NewPlatformUser {
  clerkId: string;
  handle: string;
  displayName: string;
  email: string;
  containerId: string;
  containerVersion?: string | null;
  plan?: string;
  status?: string;
  pipedreamExternalId?: string | null;
}

export interface UserMachineRecord {
  machineId: string;
  clerkUserId: string;
  handle: string;
  runtimeSlot: string;
  runtimeTokenEpoch: number;
  provisioningClass: UserMachineProvisioningClass;
  accessClerkUserIds: string[];
  /** PR whose bundle a Private Preview runs; null for every other class. */
  sourcePr: number | null;
  /** The only release a Private Preview's update base serves; null for every other class. */
  confirmedBundleVersion: string | null;
  developerTools: DeveloperToolId[];
  hetznerServerId: number | null;
  publicIPv4: string | null;
  publicIPv6: string | null;
  status: string;
  imageVersion: string | null;
  sourceSnapshotId: string | null;
  sourceBaseGeneration: string | null;
  targetBundleVersion: string | null;
  targetBundleSha256: string | null;
  recoveryCreateActionId: number | null;
  recoveryEncryptedPayload: string | null;
  recoveryOldServerId: number | null;
  recoveryOldPublicIPv4: string | null;
  serverType: string | null;
  location: string | null;
  registrationTokenHash: string | null;
  registrationTokenExpiresAt: string | null;
  provisionedAt: string;
  lastSeenAt: string | null;
  deletedAt: string | null;
  failureCode: string | null;
  failureAt: string | null;
  resizeStartedAt: string | null;
  resizeTargetServerType: string | null;
  attempt: number;
  activationState: 'awaiting_billing' | 'authorized';
  prebillingIntentId: string | null;
  activationAuthorizedAt: string | null;
  substrate: SubstrateKind;
  /** Bumped whenever the runtime's compute is replaced. */
  generation: number;
  substrateRef: string | null;
  privateAddress: string | null;
  lastActivityAt: string | null;
  startedAt: string | null;
  /** Metal substrate host (metal_hosts.id); null for every other substrate. */
  metalHostId: string | null;
  /** hostd VM id on that host; null until the VM is created. */
  metalVmId: string | null;
  /** Metal sleep: when the sleeper must wake this sleeping runtime; null when nothing is scheduled. */
  nextWakeAt: string | null;
  /** Metal sleep: when the runtime last became running. */
  awakeSince: string | null;
  /** Metal sleep: when the 6 h idle guard last suspended a runtime that still reported work. */
  idleGuardAt: string | null;
}

export type BillingCheckoutAttemptStatus = 'creating' | 'open' | 'paid' | 'expired' | 'abandoned';
export interface BillingCheckoutAttemptRecord {
  id: string;
  clerkUserId: string;
  stripeSessionId: string | null;
  checkoutUrl: string | null;
  runtimeSlot: string;
  planSlug: MatrixBillingPlanSlug | null;
  billingInterval: MatrixBillingInterval | null;
  regionSlug: string | null;
  serverType: string | null;
  trialPeriodDays: number | null;
  status: BillingCheckoutAttemptStatus;
  developerTools: DeveloperToolId[];
  createdAt: string;
  resolvedAt: string | null;
}

export interface OnboardingFirstRunRecord {
  clerkUserId: string;
  completedAt: string;
  goal: string | null;
  steps: Record<string, unknown>;
  source: string;
}

export interface NewOnboardingFirstRun {
  clerkUserId: string;
  completedAt: string;
  goal?: string | null;
  steps?: Record<string, unknown>;
  source: string;
}

export interface OnboardingJourneyEventRecord {
  id: string;
  clerkUserId: string;
  fromPhase: string | null;
  toPhase: string;
  detail: string | null;
  at: string;
}

export interface HostBundleReleaseRecord {
  version: string;
  channel: string | null;
  gitCommit: string;
  gitRef: string | null;
  snapshotEligible: boolean;
  buildTime: string;
  bundleKey: string;
  checksumKey: string | null;
  incrementalManifestKey: string | null;
  incrementalManifestSha256: string | null;
  sha256: string;
  size: number;
  severity: string;
  updateType: string;
  changelog: string | null;
  createdAt: string;
  /** Same-repository PR that produced this bundle (spec 537); null for other releases. */
  sourcePr: number | null;
  sourceAuthor: string | null;
  /** Clean base images this bundle supports, sorted. */
  supportedImages: string[];
}

export interface NewHostBundleRelease {
  version: string;
  channel?: string | null;
  gitCommit: string;
  gitRef?: string | null;
  snapshotEligible?: boolean;
  buildTime: string;
  bundleKey: string;
  checksumKey?: string | null;
  incrementalManifestKey?: string | null;
  incrementalManifestSha256?: string | null;
  sha256: string;
  size: number;
  severity?: string;
  updateType?: string;
  changelog?: string | null;
  createdAt?: string;
  sourcePr?: number | null;
  sourceAuthor?: string | null;
  /** Omitted: keep the recorded images, or Ubuntu 24.04 only for a new release. */
  supportedImages?: readonly string[];
}

export interface HostBundleChannelRecord {
  channel: string;
  version: string;
  updatedAt: string;
}

export interface ProviderDeletionQueueRecord {
  id: string;
  providerServerId: number;
  reason: string;
  machineId: string | null;
  handle: string | null;
  attempts: number;
  nextAttemptAt: string;
  createdAt: string;
  lastError: string | null;
  completedAt: string | null;
}

export interface BillingCustomerRecord {
  clerkUserId: string;
  stripeCustomerId: string;
  createdAt: string;
  updatedAt: string;
}

export interface NewBillingCustomer {
  clerkUserId: string;
  stripeCustomerId: string;
  createdAt: string;
  updatedAt: string;
}

export interface BillingEntitlementRecord {
  clerkUserId: string;
  source: BillingEntitlementSource;
  planSlug: BillingEntitlementPlanSlug;
  status: BillingEntitlementStatus;
  maxRuntimeSlots: number;
  includedRuntimeSlots: number;
  addonRuntimeSlots: number;
  defaultServerType: string;
  allowedServerTypes: string[];
  stripeSubscriptionId: string | null;
  stripePriceId: string | null;
  billingInterval: MatrixBillingInterval | null;
  gracePeriodEndsAt: string | null;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  trialConvertedAt: string | null;
  firstTrialPaymentFailedAt: string | null;
  effectiveFrom: string;
  effectiveUntil: string | null;
  updatedAt: string;
}

export interface BillingSubscriptionRecord {
  stripeSubscriptionId: string;
  stripeCustomerId: string;
  clerkUserId: string;
  runtimeSlot: string;
  planSlug: MatrixBillingPlanSlug;
  stripePriceId: string;
  billingInterval: MatrixBillingInterval | null;
  priceUnitAmountMinor: number | null;
  priceCurrency: string | null;
  priceIntervalCount: number | null;
  priceQuantity: number | null;
  status: BillingEntitlementStatus;
  currentPeriodEnd: string | null;
  gracePeriodEndsAt: string | null;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  trialConvertedAt: string | null;
  firstTrialPaymentFailedAt: string | null;
  latestEventCreatedAt: string;
  latestEventId: string;
  updatedAt: string;
}

export type NewBillingSubscription = Omit<
  BillingSubscriptionRecord,
  | 'billingInterval'
  | 'priceUnitAmountMinor'
  | 'priceCurrency'
  | 'priceIntervalCount'
  | 'priceQuantity'
  | 'trialStartedAt'
  | 'trialEndsAt'
  | 'trialConvertedAt'
  | 'firstTrialPaymentFailedAt'
> & {
  billingInterval: MatrixBillingInterval;
  priceUnitAmountMinor?: number | null;
  priceCurrency?: string | null;
  priceIntervalCount?: number | null;
  priceQuantity?: number | null;
  trialStartedAt?: string | null;
  trialEndsAt?: string | null;
  trialConvertedAt?: string | null;
  firstTrialPaymentFailedAt?: string | null;
};

export type NewBillingEntitlement = Omit<
  BillingEntitlementRecord,
  | 'billingInterval'
  | 'trialStartedAt'
  | 'trialEndsAt'
  | 'trialConvertedAt'
  | 'firstTrialPaymentFailedAt'
> & {
  billingInterval?: MatrixBillingInterval | null;
  trialStartedAt?: string | null;
  trialEndsAt?: string | null;
  trialConvertedAt?: string | null;
  firstTrialPaymentFailedAt?: string | null;
};

export interface BillingEntitlementOverrideRecord {
  id: string;
  clerkUserId: string;
  planSlug: MatrixBillingPlanSlug | 'internal';
  status: 'active';
  maxRuntimeSlots: number;
  includedRuntimeSlots: number;
  addonRuntimeSlots: number;
  defaultServerType: string;
  allowedServerTypes: string[];
  reason: string;
  createdBy: string;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export type NewBillingEntitlementOverride = BillingEntitlementOverrideRecord;

export interface BillingEntitlementStateRecord {
  entitlement?: BillingEntitlementRecord;
  override?: BillingEntitlementOverrideRecord;
}

export interface BillingWebhookEventRecord {
  stripeEventId: string;
  eventType: string;
  createdAtFromStripe: string;
  processedAt: string;
  status: string;
  errorCode: string | null;
}

export type NewBillingWebhookEvent = BillingWebhookEventRecord;

export {
  cancelOutstandingBillingRuntimeActions,
  cancelQueuedBillingRuntimeActions,
  claimBillingRuntimeAction,
  completeBillingRuntimeAction,
  enqueueBillingRuntimeAction,
  finalizeBillingRuntimeAction,
  isBillingRuntimeActionRunnable,
  listBillingRuntimeActions,
  listDispatchableBillingRuntimeActions,
  listDispatchableBillingRuntimeActionsForMachine,
  retryBillingRuntimeAction,
} from './billing-runtime-action-store.js';
export type {
  BillingRuntimeAction,
  BillingRuntimeActionRecord,
  BillingRuntimeActionStatus,
} from './billing-runtime-action-store.js';

export interface NewUserMachine {
  machineId: string;
  clerkUserId: string;
  handle: string;
  runtimeSlot?: string;
  runtimeTokenEpoch?: number;
  provisioningClass?: UserMachineProvisioningClass;
  accessClerkUserIds?: string[];
  sourcePr?: number | null;
  confirmedBundleVersion?: string | null;
  developerTools?: DeveloperToolId[];
  hetznerServerId?: number | null;
  publicIPv4?: string | null;
  publicIPv6?: string | null;
  status: string;
  imageVersion?: string | null;
  sourceSnapshotId?: string | null;
  sourceBaseGeneration?: string | null;
  targetBundleVersion?: string | null;
  targetBundleSha256?: string | null;
  recoveryCreateActionId?: number | null;
  recoveryEncryptedPayload?: string | null;
  recoveryOldServerId?: number | null;
  recoveryOldPublicIPv4?: string | null;
  serverType?: string | null;
  location?: string | null;
  registrationTokenHash?: string | null;
  registrationTokenExpiresAt?: string | null;
  provisionedAt: string;
  lastSeenAt?: string | null;
  deletedAt?: string | null;
  failureCode?: string | null;
  failureAt?: string | null;
  resizeStartedAt?: string | null;
  resizeTargetServerType?: string | null;
  attempt?: number;
  activationState?: 'awaiting_billing' | 'authorized';
  prebillingIntentId?: string | null;
  activationAuthorizedAt?: string | null;
  substrate?: SubstrateKind;
  generation?: number;
  substrateRef?: string | null;
  privateAddress?: string | null;
  lastActivityAt?: string | null;
  startedAt?: string | null;
  metalHostId?: string | null;
  metalVmId?: string | null;
  nextWakeAt?: string | null;
  awakeSince?: string | null;
  idleGuardAt?: string | null;
}

export interface NewProviderDeletionQueueRecord {
  id: string;
  providerServerId: number;
  reason: string;
  machineId?: string | null;
  handle?: string | null;
  attempts?: number;
  nextAttemptAt: string;
  createdAt: string;
  lastError?: string | null;
  completedAt?: string | null;
}

export function createPlatformDb(opts: string | { dialect: unknown } = DEFAULT_PLATFORM_DB_URL ?? ''): PlatformDB {
  if (typeof opts === 'string' && !opts) {
    throw new Error('Platform Postgres URL is required: set PLATFORM_DATABASE_URL or POSTGRES_URL');
  }

  let pool: pg.Pool | null = null;
  const kysely = typeof opts === 'string'
    ? (() => {
        pool = createPostgresPool({ connectionString: opts, max: 10 }, 'platform-db');
        return new Kysely<PlatformDatabase>({ dialect: new PostgresDialect({ pool }) });
      })()
    : new Kysely<PlatformDatabase>({ dialect: opts.dialect as never });

  const ready = runPlatformStartupMigrations(kysely);
  return wrapPlatformDb(kysely, kysely, ready, async () => {
    await kysely.destroy();
    try {
      await pool?.end();
    } catch (err: unknown) {
      if (!(err instanceof Error && err.message === 'Called end on pool more than once')) {
        throw err;
      }
    }
  });
}

let singleton: PlatformDB | undefined;

export function getDb(dbUrl?: string): PlatformDB {
  if (!singleton) {
    singleton = createPlatformDb(dbUrl ?? DEFAULT_PLATFORM_DB_URL);
  }
  return singleton;
}

export async function resetDb(): Promise<void> {
  if (singleton) {
    await singleton.destroy();
    singleton = undefined;
  }
}

export async function runInPlatformTransaction<T>(
  db: PlatformDB,
  fn: (trx: PlatformDB) => Promise<T>,
): Promise<T> {
  return db.transaction(fn);
}

export async function runBillingWebhookTransaction<T>(
  db: PlatformDB,
  fn: (trx: PlatformDB) => Promise<T>,
): Promise<T> {
  return db.transaction(fn);
}

function mapContainer(row: ContainersTable): ContainerRecord {
  return {
    handle: row.handle,
    clerkUserId: row.clerk_user_id,
    containerId: row.container_id,
    port: row.port,
    shellPort: row.shell_port,
    status: row.status,
    createdAt: row.created_at,
    lastActive: row.last_active,
  };
}

function toContainerRow(record: NewContainer): ContainersTable {
  const now = new Date().toISOString();
  return {
    handle: record.handle,
    clerk_user_id: record.clerkUserId,
    container_id: record.containerId,
    port: record.port,
    shell_port: record.shellPort,
    status: record.status,
    created_at: record.createdAt ?? now,
    last_active: record.lastActive ?? now,
  };
}

function mapPlatformUser(row: UsersTable): PlatformUserRecord {
  return {
    id: row.id,
    clerkId: row.clerk_id,
    handle: row.handle,
    displayName: row.display_name,
    email: row.email,
    containerId: row.container_id,
    containerVersion: row.container_version,
    plan: row.plan,
    status: row.status,
    pipedreamExternalId: row.pipedream_external_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toPlatformUserRow(record: NewPlatformUser): InsertObject<PlatformDatabase, 'users'> {
  return {
    id: randomUUID(),
    clerk_id: record.clerkId,
    handle: record.handle,
    display_name: record.displayName,
    email: record.email,
    container_id: record.containerId,
    container_version: record.containerVersion ?? null,
    plan: record.plan ?? 'free',
    status: record.status ?? 'active',
    pipedream_external_id: record.pipedreamExternalId ?? null,
    created_at: sql`now()`,
    updated_at: sql`now()`,
  };
}

export async function insertContainer(db: PlatformDB, record: NewContainer): Promise<void> {
  await db.ready;
  await db.executor.insertInto('containers').values(toContainerRow(record)).execute();
}

export async function getContainer(db: PlatformDB, handle: string): Promise<ContainerRecord | undefined> {
  await db.ready;
  const row = await db.executor.selectFrom('containers').selectAll().where('handle', '=', handle).executeTakeFirst();
  return row ? mapContainer(row) : undefined;
}

export async function getContainerByClerkId(db: PlatformDB, clerkUserId: string): Promise<ContainerRecord | undefined> {
  await db.ready;
  const row = await db.executor
    .selectFrom('containers')
    .selectAll()
    .where('clerk_user_id', '=', clerkUserId)
    .executeTakeFirst();
  return row ? mapContainer(row) : undefined;
}

export async function updateContainerStatus(
  db: PlatformDB,
  handle: string,
  status: string,
  containerId?: string,
): Promise<void> {
  await db.ready;
  const values: Partial<ContainersTable> = { status };
  if (containerId !== undefined) values.container_id = containerId;
  await db.executor.updateTable('containers').set(values).where('handle', '=', handle).execute();
}

export async function updateLastActive(db: PlatformDB, handle: string): Promise<void> {
  await db.ready;
  await db.executor
    .updateTable('containers')
    .set({ last_active: new Date().toISOString() })
    .where('handle', '=', handle)
    .execute();
}

export async function listContainers(db: PlatformDB, status?: string): Promise<ContainerRecord[]> {
  await db.ready;
  let query = db.executor.selectFrom('containers').selectAll();
  if (status) query = query.where('status', '=', status);
  const rows = await query
    .orderBy('created_at', 'desc')
    .orderBy('handle', 'desc')
    .execute();
  return rows.map(mapContainer);
}

export async function deleteContainer(db: PlatformDB, handle: string): Promise<void> {
  await db.ready;
  await db.executor.deleteFrom('containers').where('handle', '=', handle).execute();
}

export async function ensurePlatformUser(
  db: PlatformDB,
  record: NewPlatformUser,
): Promise<PlatformUserRecord> {
  await db.ready;
  const row = await db.executor
    .insertInto('users')
    .values(toPlatformUserRow(record))
    .onConflict((oc) => oc.column('clerk_id').doUpdateSet({
      handle: sql`users.handle`,
      display_name: record.displayName,
      email: record.email,
      container_id: sql`
        CASE
          WHEN users.container_id LIKE 'clerk:%' AND EXCLUDED.container_id NOT LIKE 'clerk:%'
            THEN EXCLUDED.container_id
          WHEN EXCLUDED.container_id LIKE 'clerk:%' AND users.container_id NOT LIKE 'clerk:%'
            THEN users.container_id
          ELSE EXCLUDED.container_id
        END
      `,
      container_version: sql`COALESCE(EXCLUDED.container_version, users.container_version)`,
      plan: record.plan ?? 'free',
      status: record.status ?? 'active',
      pipedream_external_id: sql`COALESCE(users.pipedream_external_id, EXCLUDED.pipedream_external_id)`,
      updated_at: sql`now()`,
    }))
    .returningAll()
    .executeTakeFirstOrThrow();
  return mapPlatformUser(row);
}

export async function getPlatformHandleConflict(
  db: PlatformDB,
  handle: string,
  clerkUserId: string,
): Promise<PlatformHandleConflict | undefined> {
  await db.ready;
  const platformUser = await db.executor
    .selectFrom('users')
    .select('clerk_id')
    .where('handle', '=', handle)
    .where('clerk_id', '!=', clerkUserId)
    .executeTakeFirst();
  if (platformUser) {
    return { source: 'users', clerkUserId: platformUser.clerk_id };
  }

  const activeMachine = await db.executor
    .selectFrom('user_machines')
    .select('clerk_user_id')
    .where('handle', '=', handle)
    .where('deleted_at', 'is', null)
    .where('clerk_user_id', '!=', clerkUserId)
    .executeTakeFirst();
  if (activeMachine) {
    return { source: 'user_machines', clerkUserId: activeMachine.clerk_user_id };
  }

  const ownedActiveMachine = await db.executor
    .selectFrom('user_machines')
    .select('machine_id')
    .where('handle', '=', handle)
    .where('deleted_at', 'is', null)
    .where('clerk_user_id', '=', clerkUserId)
    .executeTakeFirst();
  if (ownedActiveMachine) {
    return undefined;
  }

  const legacyContainer = await db.executor
    .selectFrom('containers')
    .select('clerk_user_id')
    .where('handle', '=', handle)
    .where('clerk_user_id', '!=', clerkUserId)
    .executeTakeFirst();
  if (legacyContainer) {
    return { source: 'containers', clerkUserId: legacyContainer.clerk_user_id };
  }

  return undefined;
}

export async function isPlatformHandleAvailableForClerkUser(
  db: PlatformDB,
  handle: string,
  clerkUserId: string,
): Promise<boolean> {
  return !(await getPlatformHandleConflict(db, handle, clerkUserId));
}

export async function getPlatformUserByClerkId(
  db: PlatformDB,
  clerkId: string,
): Promise<PlatformUserRecord | undefined> {
  await db.ready;
  const row = await db.executor
    .selectFrom('users')
    .selectAll()
    .where('clerk_id', '=', clerkId)
    .executeTakeFirst();
  return row ? mapPlatformUser(row) : undefined;
}

export async function listPlatformUsersByClerkIds(
  db: PlatformDB,
  clerkIds: readonly string[],
): Promise<PlatformUserRecord[]> {
  if (clerkIds.length === 0) return [];
  await db.ready;
  const rows = await db.executor
    .selectFrom('users')
    .selectAll()
    .where('clerk_id', 'in', [...new Set(clerkIds)])
    .execute();
  return rows.map(mapPlatformUser);
}

export async function getPlatformUserByHandle(
  db: PlatformDB,
  handle: string,
): Promise<PlatformUserRecord | undefined> {
  await db.ready;
  const row = await db.executor
    .selectFrom('users')
    .selectAll()
    .where('handle', '=', handle)
    .executeTakeFirst();
  return row ? mapPlatformUser(row) : undefined;
}

export async function listActivePlatformUsersByNormalizedHandle(
  db: PlatformDB,
  normalizedHandle: string,
): Promise<PlatformUserRecord[]> {
  await db.ready;
  const rows = await db.executor
    .selectFrom('users')
    .selectAll()
    .where('handle', '=', normalizedHandle)
    .where('status', '=', 'active')
    .limit(2)
    .execute();
  return rows.map(mapPlatformUser);
}

export { getOnboardingFirstRun, upsertOnboardingFirstRun, insertOnboardingFirstRunIfAbsent, listRunningMachinesMissingFirstRun, getLatestJourneyEvent, appendJourneyEvent, appendJourneyTransition } from './database/onboarding.js';
export {
  ensureGuardianState, getGuardianState, recordGuardianMilestone, setGuardianMuted, reserveGuardianMessage,
  insertGuardianIncident, listGuardianIncidentsAfter, listActiveGuardianUsers, getActivePreVpsMessage,
  dismissGuardianMessage, purgeExpiredGuardianRows,
} from './database/onboarding-guardian.js';
export type {
  GuardianStateRecord, GuardianReserveResult, GuardianIncidentRecord, NewGuardianIncident, GuardianMessageRecord,
  GuardianPage, GuardianSurface, GuardianMilestone,
} from './database/onboarding-guardian.js';

export async function allocatePort(db: PlatformDB, basePort: number, handle: string): Promise<number> {
  await db.ready;
  for (let attempt = 0; attempt < 32; attempt++) {
    const existing = await db.executor
      .selectFrom('port_assignments')
      .select('port')
      .where('handle', '=', handle)
      .executeTakeFirst();
    if (existing) return existing.port;

    const result = await db.executor
      .selectFrom('port_assignments')
      .select((eb) => eb.fn.max<number>('port').as('max_port'))
      .executeTakeFirst();
    const nextPort = result?.max_port ? Number(result.max_port) + 1 : basePort;
    const inserted = await db.executor
      .insertInto('port_assignments')
      .values({ port: nextPort, handle })
      .onConflict((oc) => oc.doNothing())
      .returning('port')
      .executeTakeFirst();
    if (inserted) return inserted.port;
  }
  throw new Error('Unable to allocate platform port after concurrent retries');
}

export async function releasePort(db: PlatformDB, handle: string): Promise<void> {
  await db.ready;
  await db.executor.deleteFrom('port_assignments').where('handle', '=', handle).execute();
}

// S01 / T007: focused database modules; db.ts remains the composition and export entrypoint.
export {
  UserMachineProvisioningClassSchema,
  parseNullableProviderActionId,
} from './database/user-machine-records.js';
export type { UserMachineProvisioningClass } from './database/user-machine-records.js';
export {
  lockUserMachineProvisioning,
  insertUserMachine,
  getUserMachine,
  getActiveUserMachineByClerkId,
  accessibleUserMachinePredicate,
  getAccessibleActiveUserMachineByClerkId,
  getActiveUserMachineByHandle,
  getRunningUserMachineByHandle,
  getRunningUserMachineForBearer,
  getRunningUserMachineByClerkId,
  getAccessibleRunningUserMachineByClerkId,
  getAccessibleRunningUserMachineByClerkIdForUpdate,
  getRunningUserMachineByClerkIdForUpdate,
  listUserMachines,
  listActiveUserMachinesByClerkId,
  listAccessibleActiveUserMachinesByClerkId,
  listNonDeletedUserMachinesByClerkId,
  updateUserMachine,
  listRunningUserMachines,
  iterateRunningUserMachinePages,
  listAllUserMachines,
  listStaleUserMachines,
} from './database/user-machines.js';
export {
  claimRunningUserMachineResize,
  completeUserMachineResize,
  claimRunningUserMachineBillingSuspend,
  completeUserMachineBillingSuspend,
  claimSuspendedUserMachineBillingResume,
  completeUserMachineBillingResume,
  listStaleResizingUserMachines,
  completeUserMachineRegistration,
  claimUserMachineRecovery,
  retireUserMachine,
  claimUserMachineDelete,
  softDeleteUserMachine,
  insertProviderDeletion,
  listPendingProviderDeletions,
  markProviderDeletionCompleted,
  markProviderDeletionFailed,
} from './database/user-machine-lifecycle.js';
export {
  HostBundleReleaseConflictError,
  upsertHostBundleRelease,
  getHostBundleRelease,
  getLatestHostBundleReleaseForPr,
  listHostBundleReleases,
  promoteHostBundleChannel,
  promoteHostBundleChannelInTransaction,
  registerHostBundleRelease,
  getHostBundleChannel,
  getHostBundleReleaseByChannel,
} from './database/host-bundles.js';
export {
  upsertBillingCustomer,
  insertBillingCustomerIfAbsent,
  getBillingCustomerByClerkUserId,
  getBillingCustomerByStripeCustomerId,
  hasBillingSubscriptionHistory,
  upsertBillingSubscription,
  persistBillingSubscriptionPriceSnapshot,
  getBillingSubscription,
  getBillingSubscriptionByStripeId,
  projectTrialInvoiceEvent,
  listCurrentBillingSubscriptions,
} from './database/billing.js';
export type { TrialInvoiceEventProjectionResult } from './database/billing.js';
export {
  upsertBillingEntitlement,
  getBillingEntitlement,
  upsertBillingOverride,
  getBillingOverride,
  getBillingEntitlementState,
  revokeBillingOverride,
  insertBillingWebhookEvent,
  getBillingWebhookEvent,
} from './database/billing-entitlements.js';
export {
  insertCheckoutAttempt,
  claimCheckoutAttempt,
  claimCardTrialCheckoutAttempt,
  isCardTrialOfferEligible,
  consumeCardTrial,
  finalizeCheckoutAttempt,
  abandonCreatingCheckoutAttempt,
  getLatestCheckoutAttempt,
  getActiveCheckoutAttempt,
  getSettlingCheckoutAttempt,
  resolveCheckoutAttempt,
  sweepStaleCheckoutAttempts,
} from './database/checkout-attempts.js';
export type { BillingCheckoutClaimInput } from './database/checkout-attempts.js';
