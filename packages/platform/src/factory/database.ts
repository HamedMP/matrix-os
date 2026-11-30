/**
 * Platform factory schema and machine lookups (spec 2730). The platform keeps
 * no factory data: only the `factory` provisioning class on `user_machines`
 * and an idempotency record per hire request. Lookups here select raw columns
 * so they work for every provisioning class, including `factory`.
 */
import { sql, type Kysely, type Transaction } from "kysely";
import type { PlatformDB, PlatformDatabase } from "../db.js";
import { FACTORY_PROVISIONING_CLASS } from "./isolation.js";

export const FACTORY_PLATFORM_MIGRATION_SCOPE = "factory" as const;
export const FACTORY_PLATFORM_MIGRATION_REVISION = { generation: 4, fingerprint: "software-factory-employee-avatars-v4" } as const;
/** Hire requests older than this are pruned; a retry after that window creates a new computer. */
export const FACTORY_REQUEST_RETENTION_DAYS = 30;

type Executor = Kysely<PlatformDatabase> | Transaction<PlatformDatabase>;

/**
 * Widens the provisioning-class CHECK to admit `factory` (NOT VALID, like the
 * original, so a legacy value cannot block startup) and creates the hire
 * request table. Idempotent; safe under the platform migration advisory lock.
 */
export async function migratePlatformFactorySchema(db: Executor): Promise<void> {
  await sql`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'user_machines'::regclass
          AND conname = 'user_machines_provisioning_class_check'
          AND pg_get_constraintdef(oid) LIKE '%factory%'
      ) THEN
        ALTER TABLE user_machines DROP CONSTRAINT IF EXISTS user_machines_provisioning_class_check;
        ALTER TABLE user_machines
          ADD CONSTRAINT user_machines_provisioning_class_check
          CHECK (provisioning_class IN ('customer', 'preview', 'private-preview', 'factory')) NOT VALID;
      END IF;
    END $$
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS factory_computer_requests (
      clerk_user_id TEXT NOT NULL CHECK (char_length(clerk_user_id) BETWEEN 1 AND 128),
      client_request_id TEXT NOT NULL CHECK (char_length(client_request_id) BETWEEN 8 AND 128),
      machine_id TEXT NOT NULL,
      runtime_slot TEXT NOT NULL,
      employee_name TEXT NOT NULL CHECK (char_length(employee_name) BETWEEN 1 AND 60),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (clerk_user_id, client_request_id)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_factory_computer_requests_created ON factory_computer_requests(created_at)`.execute(db);
  // Generation 2: the hire's access source, kept for the machine's lifetime (requests are pruned)
  // so provisioning and recovery decide whether the computer gets the funded-AI runtime token.
  await sql`
    CREATE TABLE IF NOT EXISTS factory_computer_settings (
      machine_id TEXT PRIMARY KEY CHECK (char_length(machine_id) BETWEEN 1 AND 128),
      access_source TEXT NOT NULL CHECK (access_source IN ('matrix_ai', 'own_login')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `.execute(db);
  // Generation 3: which owner each GitHub repo belongs to (replaces MATRIX_FACTORY_GITHUB_SOURCES).
  // A repo routes to exactly one owner, so the lower-cased name is unique across owners too.
  await sql`
    CREATE TABLE IF NOT EXISTS factory_github_repo_links (
      owner_clerk_user_id TEXT NOT NULL CHECK (char_length(owner_clerk_user_id) BETWEEN 1 AND 128),
      repo TEXT NOT NULL CHECK (char_length(repo) BETWEEN 3 AND 140),
      repo_key TEXT NOT NULL CHECK (repo_key = lower(repo)),
      installation_id BIGINT NOT NULL CHECK (installation_id > 0),
      created_by TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 128),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (owner_clerk_user_id, repo_key),
      CONSTRAINT factory_github_repo_links_repo_key_unique UNIQUE (repo_key)
    )
  `.execute(db);
  // Generation 4: AI Employee avatars Slack shows as the post icon. Only the image and an
  // unguessable token live here (no names or run data); the token rotates on every upload.
  await sql`
    CREATE TABLE IF NOT EXISTS factory_employee_avatars (
      owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
      employee_id TEXT NOT NULL CHECK (employee_id ~ '^emp_[A-Za-z0-9_-]{6,64}$'),
      token TEXT NOT NULL CHECK (token ~ '^[A-Za-z0-9_-]{43}$'),
      content_type TEXT NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp')),
      bytes BYTEA NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 524288),
      sha256 TEXT NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (owner_id, employee_id),
      CONSTRAINT factory_employee_avatars_token_unique UNIQUE (token)
    )
  `.execute(db);
}

/** The columns the factory routes need, for any provisioning class. */
export interface FactoryMachineRow {
  machineId: string;
  clerkUserId: string;
  handle: string;
  runtimeSlot: string;
  runtimeTokenEpoch: number;
  provisioningClass: string;
  status: string;
  activationState: string;
  substrate: string;
  generation: number;
  publicIPv4: string | null;
  recoveryOldServerId: number | null;
  recoveryOldPublicIPv4: string | null;
  metalHostId: string | null; metalVmId: string | null; // metal placement, needed to route a metal-hosted machine
}

const MACHINE_COLUMNS = [
  "machine_id", "clerk_user_id", "handle", "runtime_slot", "runtime_token_epoch", "provisioning_class", "status",
  "activation_state", "substrate", "generation", "public_ipv4", "recovery_old_server_id", "recovery_old_public_ipv4", "metal_host_id", "metal_vm_id",
] as const;

function mapRow(row: Record<(typeof MACHINE_COLUMNS)[number], unknown>): FactoryMachineRow {
  return {
    machineId: String(row.machine_id),
    clerkUserId: String(row.clerk_user_id),
    handle: String(row.handle),
    runtimeSlot: String(row.runtime_slot),
    runtimeTokenEpoch: Number(row.runtime_token_epoch),
    provisioningClass: String(row.provisioning_class),
    status: String(row.status),
    activationState: String(row.activation_state ?? "authorized"),
    substrate: String(row.substrate),
    generation: Number(row.generation),
    publicIPv4: (row.public_ipv4 as string | null) ?? null,
    recoveryOldServerId: row.recovery_old_server_id === null || row.recovery_old_server_id === undefined ? null : Number(row.recovery_old_server_id),
    recoveryOldPublicIPv4: (row.recovery_old_public_ipv4 as string | null) ?? null,
    metalHostId: (row.metal_host_id as string | null) ?? null, metalVmId: (row.metal_vm_id as string | null) ?? null,
  };
}

function machines(db: PlatformDB) {
  return db.executor.selectFrom("user_machines").select([...MACHINE_COLUMNS]).where("deleted_at", "is", null);
}

/** A non-deleted machine by id. */
export async function getFactoryMachineById(db: PlatformDB, machineId: string): Promise<FactoryMachineRow | undefined> {
  await db.ready;
  const row = await machines(db).where("machine_id", "=", machineId).executeTakeFirst();
  return row ? mapRow(row) : undefined;
}

/** The owner's non-deleted machine in one runtime slot (unique per owner). */
export async function getFactoryMachineBySlot(db: PlatformDB, clerkUserId: string, runtimeSlot: string): Promise<FactoryMachineRow | undefined> {
  await db.ready;
  const row = await machines(db).where("clerk_user_id", "=", clerkUserId).where("runtime_slot", "=", runtimeSlot).executeTakeFirst();
  return row ? mapRow(row) : undefined;
}

/** The owner's customer main computer, which runs the coordinator. */
export async function getFactoryCoordinatorMachine(db: PlatformDB, clerkUserId: string): Promise<FactoryMachineRow | undefined> {
  await db.ready;
  const row = await machines(db)
    .where("clerk_user_id", "=", clerkUserId)
    .where("runtime_slot", "=", "primary")
    .where("provisioning_class", "=", "customer")
    .executeTakeFirst();
  return row ? mapRow(row) : undefined;
}

/** Non-deleted factory computers the owner holds; counted against the factory computer limit. */
export async function countFactoryComputers(db: PlatformDB, clerkUserId: string): Promise<number> {
  await db.ready;
  const row = await db.executor.selectFrom("user_machines")
    .select(sql<string>`count(*)`.as("count"))
    .where("clerk_user_id", "=", clerkUserId)
    .where("provisioning_class", "=", FACTORY_PROVISIONING_CLASS)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  return Number(row?.count ?? 0);
}

export interface FactoryComputerRequestRow {
  machineId: string;
  runtimeSlot: string;
}

type RequestTableDb = {
  factory_computer_requests: {
    clerk_user_id: string; client_request_id: string; machine_id: string; runtime_slot: string; employee_name: string; created_at: string;
  };
  factory_computer_settings: { machine_id: string; access_source: FactoryComputerAccessSource; created_at: string };
};

export type FactoryComputerAccessSource = "matrix_ai" | "own_login";

function requests(db: PlatformDB): Kysely<RequestTableDb> {
  return db.executor as unknown as Kysely<RequestTableDb>;
}

export async function findFactoryComputerRequest(
  db: PlatformDB,
  clerkUserId: string,
  clientRequestId: string,
): Promise<FactoryComputerRequestRow | undefined> {
  await db.ready;
  const row = await requests(db).selectFrom("factory_computer_requests")
    .select(["machine_id", "runtime_slot"])
    .where("clerk_user_id", "=", clerkUserId)
    .where("client_request_id", "=", clientRequestId)
    .executeTakeFirst();
  return row ? { machineId: row.machine_id, runtimeSlot: row.runtime_slot } : undefined;
}

/** Records a hire request; false when the same (owner, request id) already exists. */
export async function insertFactoryComputerRequest(db: PlatformDB, input: {
  clerkUserId: string; clientRequestId: string; machineId: string; runtimeSlot: string; employeeName: string; now: string;
}): Promise<boolean> {
  await db.ready;
  const inserted = await requests(db).insertInto("factory_computer_requests").values({
    clerk_user_id: input.clerkUserId,
    client_request_id: input.clientRequestId,
    machine_id: input.machineId,
    runtime_slot: input.runtimeSlot,
    employee_name: input.employeeName,
    created_at: input.now,
  }).onConflict((oc) => oc.columns(["clerk_user_id", "client_request_id"]).doNothing()).returning("machine_id").executeTakeFirst();
  return Boolean(inserted);
}

/** Records the hire's access source for a new factory computer (inside the hire transaction). */
export async function insertFactoryComputerSettings(db: PlatformDB, input: {
  machineId: string; accessSource: FactoryComputerAccessSource; now: string;
}): Promise<void> {
  await db.ready;
  await requests(db).insertInto("factory_computer_settings").values({
    machine_id: input.machineId, access_source: input.accessSource, created_at: input.now,
  }).onConflict((oc) => oc.column("machine_id").doNothing()).execute();
}

/**
 * The extra `buildHostConfig` input for a machine: a factory computer's
 * recorded access source (own login when none is recorded, so the funded-AI
 * runtime token is withheld by default); nothing for other classes.
 */
export async function factoryHostConfigInput(
  db: PlatformDB,
  machine: { machineId: string; provisioningClass: string },
): Promise<{ factoryAccessSource?: FactoryComputerAccessSource }> {
  if (machine.provisioningClass !== FACTORY_PROVISIONING_CLASS) return {};
  await db.ready;
  const row = await requests(db).selectFrom("factory_computer_settings").select("access_source")
    .where("machine_id", "=", machine.machineId).executeTakeFirst();
  return { factoryAccessSource: row?.access_source === "matrix_ai" ? "matrix_ai" : "own_login" };
}

export async function pruneFactoryComputerRequests(db: PlatformDB, now: Date): Promise<void> {
  await db.ready;
  const cutoff = new Date(now.getTime() - FACTORY_REQUEST_RETENTION_DAYS * 86_400_000).toISOString();
  await requests(db).deleteFrom("factory_computer_requests").where("created_at", "<", cutoff).execute();
}

/**
 * True when another non-deleted, non-factory computer shares `handle`. Such a
 * computer holds the same handle-wide token, so that token cannot prove which
 * machine is calling.
 */
export async function handleTokenIsShared(db: PlatformDB, handle: string, machineId: string): Promise<boolean> {
  await db.ready;
  const row = await db.executor.selectFrom("user_machines").select("machine_id")
    .where("handle", "=", handle)
    .where("machine_id", "<>", machineId)
    .where("provisioning_class", "<>", FACTORY_PROVISIONING_CLASS)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  return Boolean(row);
}
