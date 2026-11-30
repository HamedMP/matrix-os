/** Shared platform factory fixtures: a migrated test platform DB with an owner's main and factory computers. */
import { createFactoryAccess, type FactoryAccess } from "../../../packages/platform/src/factory/access.js";
import { PLATFORM_FEATURE_FLAGS, type ServerFeatureFlags } from "../../../packages/platform/src/feature-flags/server-flags.js";
import { insertUserMachine, type UserMachineProvisioningClass } from "../../../packages/platform/src/db.js";
import { migratePlatformFactorySchema } from "../../../packages/platform/src/factory/database.js";
import { buildFactoryMachineSecrets } from "../../../packages/platform/src/factory/isolation.js";
import { buildPlatformVerificationToken } from "../../../packages/platform/src/platform-token.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "../platform-db-test-helper.js";

export const SECRET = "platform-secret-for-factory-tests";
export const AT = "2026-11-29T10:00:00.000Z";

export interface MachineSpec {
  machineId: string;
  clerkUserId?: string;
  handle?: string;
  runtimeSlot: string;
  provisioningClass?: UserMachineProvisioningClass | "factory";
  status?: string;
  publicIPv4?: string | null;
  epoch?: number;
}

export async function createFactoryPlatformDb() {
  const { db } = await createTestPlatformDb();
  await migratePlatformFactorySchema(db.kysely);
  return db;
}

export async function insertMachine(db: Awaited<ReturnType<typeof createFactoryPlatformDb>>, spec: MachineSpec): Promise<void> {
  await insertUserMachine(db, {
    machineId: spec.machineId,
    clerkUserId: spec.clerkUserId ?? "user_owner",
    handle: spec.handle ?? "alice",
    runtimeSlot: spec.runtimeSlot,
    // The provisioning-class enum gains `factory` with the integrator; the DB CHECK is widened by the factory migration.
    provisioningClass: (spec.provisioningClass ?? "customer") as UserMachineProvisioningClass,
    status: spec.status ?? "running",
    publicIPv4: spec.publicIPv4 === undefined ? "203.0.113.10" : spec.publicIPv4,
    provisionedAt: AT,
    runtimeTokenEpoch: spec.epoch ?? 1,
  });
}

export function runtimeTokenFor(spec: MachineSpec): string {
  return buildFactoryMachineSecrets(
    { handle: spec.handle ?? "alice", machineId: spec.machineId, runtimeSlot: spec.runtimeSlot }, SECRET, spec.epoch ?? 1,
  ).runtimeToken;
}

export function relaySecretFor(spec: MachineSpec): string {
  return buildFactoryMachineSecrets(
    { handle: spec.handle ?? "alice", machineId: spec.machineId, runtimeSlot: spec.runtimeSlot }, SECRET, spec.epoch ?? 1,
  ).relaySecret;
}

export function handleToken(handle = "alice"): string {
  return buildPlatformVerificationToken(handle, SECRET);
}

export function runtimeHeaders(spec: MachineSpec, token: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    "x-matrix-machine-id": spec.machineId,
    "x-matrix-runtime-slot": spec.runtimeSlot,
    "content-type": "application/json",
  };
}

export { destroyTestPlatformDb };

export const MAIN: MachineSpec = { machineId: "m-main", runtimeSlot: "primary", provisioningClass: "customer" };
export const ADA: MachineSpec = { machineId: "m-ada", runtimeSlot: "f-ada", provisioningClass: "factory" };
export const LIN: MachineSpec = { machineId: "m-lin", runtimeSlot: "f-lin", provisioningClass: "factory" };
export const EXTRA: MachineSpec = { machineId: "m-extra", runtimeSlot: "extra", provisioningClass: "customer" };
export const OTHER_OWNER_EMP: MachineSpec = {
  machineId: "m-bob-emp", clerkUserId: "user_bob", handle: "bob", runtimeSlot: "f-bob", provisioningClass: "factory",
};

export const STAGE_DISPATCH = {
  type: "stage.dispatch", stageRunId: "stg_abcdef123456", runId: "run_abcdef123456", threadId: "thr_abcdef123456",
  employeeId: "emp_abcdef123456", factoryId: "matrix-os", factoryVersion: 1, stageId: "implement", stageKind: "implement", attempt: 1,
  role: { id: "engineer", version: 1, content: "---\n---\nBuild." }, harness: "claude", model: "default", accessSource: "own_login",
  repo: "HamedMP/matrix-os", baseRef: "main", branch: null, prNumber: null,
  card: { taskId: "task_1", key: "MOS-41", title: "Fix login", description: "secret card text", url: null, linearIdentifier: null, linearUrl: null },
  threadDigest: "", prior: {}, budgets: { maxStageMinutes: 120, maxCostUsd: 25, maxTurns: 3, stallMinutes: 15 },
  options: { pr: { title: "{type}({scope}): {summary}" } },
} as const;

export const STAGE_EVENT = {
  type: "stage.event", stageRunId: "stg_abcdef123456", runId: "run_abcdef123456", employeeId: "emp_abcdef123456", seq: 1, at: AT,
  event: { kind: "progress", summary: "Writing tests" },
} as const;

/** Factory access through the real flag switch, with a configured flag client that turns `software-factory` on for `allowed`. */
export function flagAccess(allowed: readonly string[]): FactoryAccess {
  const flags: ServerFeatureFlags = {
    configured: true,
    evaluate: async (flag, subject) => (flag === PLATFORM_FEATURE_FLAGS.softwareFactory ? allowed.includes(subject.distinctId) : undefined),
    onFlagChange: () => () => undefined,
    shutdown: async () => undefined,
  };
  return createFactoryAccess({ flags, fallbackOwners: new Set() });
}
