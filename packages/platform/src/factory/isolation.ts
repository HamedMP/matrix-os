/**
 * Factory computer isolation (spec 2730 "Employee computer isolation"). A
 * factory computer is a `user_machines` row of provisioning class `factory`.
 * It never receives the owner's handle-wide token: its platform bearer and
 * its envelope key are per machine, derived from (handle, machineId,
 * runtimeSlot, runtime_token_epoch), so rotating the epoch revokes both.
 */
import {
  buildPlatformFactoryRelaySecret,
  buildPlatformFactoryRuntimeToken,
  buildPlatformVerificationToken,
} from "../platform-token.js";

export const FACTORY_PROVISIONING_CLASS = "factory" as const;

export interface FactoryMachineIdentity {
  handle: string;
  machineId: string;
  runtimeSlot: string;
}

export interface FactoryMachineSecrets {
  /** Platform bearer for relay, GitHub token and lifecycle (written as UPGRADE_TOKEN / MATRIX_AUTH_TOKEN). */
  runtimeToken: string;
  /** HMAC key for delivery envelopes addressed to this machine (MATRIX_FACTORY_RELAY_SECRET). */
  relaySecret: string;
}

export function buildFactoryMachineSecrets(
  identity: FactoryMachineIdentity,
  platformSecret: string,
  epoch: number,
): FactoryMachineSecrets {
  if (!platformSecret) throw new Error("Platform secret is required for factory machine secrets");
  return {
    runtimeToken: buildPlatformFactoryRuntimeToken(identity, platformSecret, epoch),
    relaySecret: buildPlatformFactoryRelaySecret(identity, platformSecret, epoch),
  };
}

export interface FactoryMachineClass {
  provisioningClass: string;
  runtimeSlot: string;
}

export function isFactoryMachine(machine: { provisioningClass: string }): boolean {
  return machine.provisioningClass === FACTORY_PROVISIONING_CLASS;
}

/**
 * `coordinator` = the owner's customer main computer; `employee` = a factory
 * computer; null = any other computer, which takes no part in the factory.
 */
export function factoryComputerRole(machine: FactoryMachineClass): "coordinator" | "employee" | null {
  if (isFactoryMachine(machine)) return "employee";
  if (machine.provisioningClass === "customer" && machine.runtimeSlot === "primary") return "coordinator";
  return null;
}

export type FactoryScopeRoute =
  | "relay"
  | "github-token"
  | "lifecycle"
  | "linear-activity"
  | "slack-post"
  | "slack-react"
  | "integrations"
  | "sync-handle"
  | "coordinator-secrets"
  | "access"
  | "employee-avatars"
  | "linked-accounts";

const EMPLOYEE_ROUTES: ReadonlySet<FactoryScopeRoute> = new Set(["relay", "github-token", "lifecycle"]);
const COORDINATOR_ROUTES: ReadonlySet<FactoryScopeRoute> = new Set([
  "relay", "github-token", "lifecycle", "linear-activity", "slack-post", "slack-react", "integrations", "sync-handle",
  "coordinator-secrets", "access", "employee-avatars", "linked-accounts",
]);

/** True when `machine` may call the platform route group `route` (spec "Platform scope"). */
export function assertFactoryScope(route: FactoryScopeRoute, machine: FactoryMachineClass): boolean {
  const role = factoryComputerRole(machine);
  if (role === "employee") return EMPLOYEE_ROUTES.has(route);
  if (role === "coordinator") return COORDINATOR_ROUTES.has(route);
  return false;
}

/** Indentation of the host.env block inside the cloud-init `write_files` entry. */
const HOST_ENV_INDENT = "      ";

/**
 * Whole host.env lines for the `{{factoryEnv}}` placeholder: the per-machine
 * factory runtime token and relay secret on factory computers (plus the class
 * marker) and on a customer main computer (the coordinator relays with its
 * own token and verifies its employees' envelopes); nothing for other classes.
 */
export function factoryHostEnv(
  provisioningClass: string | undefined,
  identity: FactoryMachineIdentity,
  platformSecret: string,
  epoch: number,
): string {
  const role = factoryComputerRole({ provisioningClass: provisioningClass ?? "customer", runtimeSlot: identity.runtimeSlot });
  if (!role) return "";
  const { relaySecret, runtimeToken } = buildFactoryMachineSecrets(identity, platformSecret, epoch);
  const secrets = [`MATRIX_FACTORY_RUNTIME_TOKEN=${runtimeToken}`, `MATRIX_FACTORY_RELAY_SECRET=${relaySecret}`];
  const lines = role === "employee" ? [`MATRIX_PROVISIONING_CLASS=${FACTORY_PROVISIONING_CLASS}`, ...secrets] : secrets;
  return lines.join(`\n${HOST_ENV_INDENT}`);
}

/**
 * The bearer the platform presents to a machine's gateway (session routing,
 * relay delivery, lifecycle). It equals that machine's MATRIX_AUTH_TOKEN: the
 * per-machine runtime token on factory computers, the handle token elsewhere.
 */
export function upstreamBearerForMachine(
  machine: FactoryMachineIdentity & { provisioningClass: string; runtimeTokenEpoch: number },
  platformSecret: string,
): string {
  return isFactoryMachine(machine)
    ? buildFactoryMachineSecrets(machine, platformSecret, machine.runtimeTokenEpoch).runtimeToken
    : buildPlatformVerificationToken(machine.handle, platformSecret);
}
