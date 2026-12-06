import type { ColumnType, Generated } from 'kysely';

type Timestamp = ColumnType<Date, Date | string, Date | string>;
type NullableTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;

export interface FleetAdminGrantsTable {
  clerk_user_id: string;
  role: 'viewer' | 'operator' | 'billing' | 'owner';
  granted_by: string;
  granted_at: Timestamp;
  revoked_at: NullableTimestamp;
  revoked_by: string | null;
}

export interface FleetAdminAppBuildsTable {
  owner_clerk_user_id: string;
  app_id: string;
  build_id: string;
  approved_by: string;
  approved_at: Timestamp;
  revoked_at: NullableTimestamp;
  revoked_by: string | null;
}

export type FleetAdminActionStatus = 'prepared' | 'executing' | 'succeeded' | 'failed' | 'refused' | 'expired';

export interface FleetAdminActionsTable {
  action_id: string;
  actor_clerk_user_id: string;
  actor_role: string;
  idempotency_key: string | null;
  type: string;
  target_kind: 'machine' | 'user' | 'grant' | 'app_build';
  target_id: string;
  target_owner_clerk_user_id: string | null;
  app_context: ColumnType<unknown, string, string>;
  reason_code: string;
  reason: string;
  params: ColumnType<unknown, string, string>;
  params_hash: string;
  summary: ColumnType<unknown, string, string>;
  amount_minor: ColumnType<string | null, number | bigint | null | undefined, number | bigint | null>;
  currency: string | null;
  status: FleetAdminActionStatus;
  result_code: string | null;
  external_ref: string | null;
  expires_at: Timestamp;
  lease_until: NullableTimestamp;
  attempts: Generated<number>;
  created_at: Timestamp;
  updated_at: Timestamp;
  completed_at: NullableTimestamp;
  redacted_at: NullableTimestamp;
}

export interface FleetAdminActionEventsTable {
  event_id: Generated<string>;
  action_id: string;
  actor_clerk_user_id: string;
  type: string;
  target_id: string;
  target_owner_clerk_user_id: string | null;
  status: FleetAdminActionStatus;
  result_code: string | null;
  external_ref: string | null;
  at: Timestamp;
  redacted_at: NullableTimestamp;
}

export interface FleetAdminDetailViewsTable {
  id: Generated<string>;
  actor_clerk_user_id: string;
  machine_id: string;
  target_owner_clerk_user_id: string | null;
  panel: 'clerk' | 'stripe' | 'posthog';
  at: Timestamp;
}

export interface FleetHostSamplesTable {
  metal_host_id: string;
  sampled_at: Timestamp;
  cpu_percent: number | null;
  load1: number | null;
  mem_total_mib: number | null;
  mem_available_mib: number | null;
  pool_free_bytes: ColumnType<string | null, number | null, number | null>;
  thin_data_percent: number | null;
  thin_meta_percent: number | null;
  running_vms: number;
  suspended_vms: number;
}

export interface FleetVmSamplesTable {
  machine_id: string;
  metal_host_id: string;
  sampled_at: Timestamp;
  state: string;
  actual_mib: number | null;
  available_mib: number | null;
  psi_some10: number | null;
}
