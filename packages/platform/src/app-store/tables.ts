import type { ColumnType } from 'kysely';

/** Kysely shapes for the App Store tables created by `app-store/migration.ts` (spec 2796). */

type Timestamp = ColumnType<Date, Date | string, Date | string>;
type NullableTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;

export type AppStoreEnvironment = 'Production' | 'Sandbox' | 'Xcode' | 'LocalTesting';
export type AppStoreSubscriptionStatus = 'active' | 'billing_retry' | 'grace_period' | 'expired' | 'revoked';
/** `replaced` by the same device's next intent, or `released` once StoreKit proved nothing was bought. */
export type AppStoreIntentStatus = 'open' | 'fulfilled' | 'expired' | 'replaced' | 'released' | 'refused';

export interface AppStoreAccountsTable {
  clerk_user_id: string;
  app_account_token: string;
  created_at: ColumnType<Date, Date | string, never>;
}

export interface AppStorePurchaseIntentsTable {
  intent_id: string;
  clerk_user_id: string;
  kind: 'plan' | 'credit';
  product_id: string;
  plan_slug: string | null;
  region_slug: string | null;
  credit_pack: string | null;
  runtime_slot: ColumnType<string, string | undefined, never>;
  status: ColumnType<AppStoreIntentStatus, AppStoreIntentStatus | undefined, AppStoreIntentStatus>;
  transaction_id: string | null;
  /** The intent this one replaced; giving this one back reopens it while its purchase can still arrive. */
  replaces_intent_id: ColumnType<string | null, string | null | undefined, never>;
  created_at: ColumnType<Date, Date | string, never>;
  expires_at: Timestamp;
  fulfilled_at: NullableTimestamp;
}

export interface AppStoreSubscriptionsTable {
  original_transaction_id: string;
  clerk_user_id: string | null;
  product_id: string;
  plan_slug: string;
  renewal_product_id: string | null;
  status: AppStoreSubscriptionStatus;
  expires_at: NullableTimestamp;
  /** Purchase date of the transaction the state came from; with `expires_at`, it orders states. */
  purchased_at: NullableTimestamp;
  grace_expires_at: NullableTimestamp;
  auto_renew: boolean;
  environment: AppStoreEnvironment;
  region_slug: string | null;
  runtime_slot: ColumnType<string, string | undefined, never>;
  claimed_by: 'purchase' | 'restore';
  app_account_token_synced_at: NullableTimestamp;
  last_signed_at: Timestamp;
  /** The last reconcile attempt, successful or not. */
  reconciled_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  revision: ColumnType<number, number | undefined, number>;
  tombstoned_at: NullableTimestamp;
  created_at: ColumnType<Date, Date | string, never>;
  updated_at: Timestamp;
}

export interface AppStoreTransactionsTable {
  transaction_id: string;
  original_transaction_id: string;
  clerk_user_id: string | null;
  product_id: string;
  kind: 'subscription' | 'credit';
  credit_pack: string | null;
  intent_id: string | null;
  purchase_date: Timestamp;
  revocation_date: NullableTimestamp;
  environment: AppStoreEnvironment;
  outcome: 'fulfilled' | 'credited' | 'revoked' | 'refused';
  credit_reversed_microusd: ColumnType<number, number | undefined, number>;
  credit_reversal_debt_microusd: ColumnType<number, number | undefined, number>;
  /** When Apple signed the newest state stored for this transaction. */
  last_signed_at: NullableTimestamp;
  created_at: ColumnType<Date, Date | string, never>;
  updated_at: Timestamp;
}

export interface AppStoreNotificationsTable {
  notification_uuid: string;
  notification_type: string;
  subtype: string | null;
  original_transaction_id: string | null;
  transaction_id: string | null;
  environment: AppStoreEnvironment;
  signed_date: Timestamp;
  received_at: Timestamp;
  processed_at: NullableTimestamp;
  outcome: 'applied' | 'unclaimed' | 'refused' | 'recorded' | null;
  unclaimed_checked_at: NullableTimestamp;
}

export interface AppStoreJobRunsTable {
  job: 'sweep' | 'reconcile' | 'daily';
  completed_at: NullableTimestamp;
  lease_until: NullableTimestamp;
}

export interface AppStoreRequestWindowsTable {
  clerk_user_id: string;
  route: 'intents' | 'transactions' | 'restore' | 'release';
  window_start: Timestamp;
  request_count: number;
}

export type AppStoreStripeConflictStatus = 'pending' | 'awaiting_settlement' | 'refund_pending' | 'refund_failed' | 'done';

export interface AppStoreStripeConflictsTable {
  stripe_subscription_id: string;
  clerk_user_id: string | null;
  direction: 'stripe_first' | 'apple_first' | 'test_account';
  original_transaction_id: string | null;
  status: AppStoreStripeConflictStatus;
  refund_id: string | null;
  refund_status: 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'canceled' | null;
  refund_round: ColumnType<number, number | undefined, number>;
  machine_id: string | null;
  resize_server_type: string | null;
  resize_status: 'pending' | 'done' | 'failed' | null;
  resize_attempts: ColumnType<number, number | undefined, number>;
  generation: ColumnType<number, number | undefined, number>;
  attempts: ColumnType<number, number | undefined, number>;
  /** Held by the sweep working on the row; only the sweep sets it. */
  lease_until: NullableTimestamp;
  /** When the row is next due; null is due now. */
  next_attempt_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  created_at: ColumnType<Date, Date | string, never>;
  updated_at: Timestamp;
  completed_at: NullableTimestamp;
}

/** The computer an App Store subscription built, and the environment it was bought in (spec 2796). */
export interface AppStoreMachinesTable {
  machine_id: string;
  clerk_user_id: string;
  original_transaction_id: string;
  environment: AppStoreEnvironment;
  created_at: ColumnType<Date, Date | string, never>;
}

/** The App Store tables of `PlatformDatabase`. */
export interface AppStoreTables {
  app_store_accounts: AppStoreAccountsTable;
  app_store_purchase_intents: AppStorePurchaseIntentsTable;
  app_store_subscriptions: AppStoreSubscriptionsTable;
  app_store_transactions: AppStoreTransactionsTable;
  app_store_notifications: AppStoreNotificationsTable;
  app_store_request_windows: AppStoreRequestWindowsTable;
  app_store_job_runs: AppStoreJobRunsTable;
  app_store_stripe_conflicts: AppStoreStripeConflictsTable;
  app_store_machines: AppStoreMachinesTable;
}
