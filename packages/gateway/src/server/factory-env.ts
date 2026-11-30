/**
 * Which factory role this gateway plays (spec 2730 "Integration wiring",
 * "Local test mode"), decided once at startup from the environment:
 *
 * - `coordinator`: the owner's primary computer (runtime slot `primary`, or a
 *   development gateway without a slot). Optional `localEmployees` runs local
 *   runners in-process when `MATRIX_FACTORY_LOCAL_EMPLOYEES=1` is allowed.
 * - `runner`: a factory computer (`MATRIX_PROVISIONING_CLASS=factory`).
 * - `off`: any other computer, which takes no part in the factory.
 *
 * Local test mode runs on a development gateway (`MATRIX_FACTORY_LOCAL_EMPLOYEES=1`)
 * and on disposable preview computers, where it is on by default: the platform
 * writes `MATRIX_PREVIEW_RUNTIME=true` into host.env only for the `preview` and
 * `private-preview` classes, so no extra setting is needed there
 * (`MATRIX_FACTORY_LOCAL_EMPLOYEES=0` turns it off). It is refused on customer
 * and factory computers: the gateway refuses to start (`assertFactoryStartupEnv`
 * runs before anything else in `main.ts`), so a misconfigured computer never
 * runs half-configured.
 */
import { MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";

export interface FactoryPlatformEnv {
  platformUrl: string;
  runtimeToken: string;
  machineId: string;
  slot: string;
}

export type FactoryEnv =
  | {
      role: "coordinator";
      slot: string;
      /** Signed delivery and relay through the platform; null without factory secrets (routes still answer). */
      platform: (FactoryPlatformEnv & { relaySecret: string }) | null;
      localEmployees: { devGithubToken: string | null } | null;
    }
  | { role: "runner"; slot: string; platform: FactoryPlatformEnv & { relaySecret: string } }
  | { role: "off"; reason: "not_primary" | "runner_unconfigured" };

function value(env: NodeJS.ProcessEnv, name: string): string | null {
  const raw = env[name]?.trim();
  return raw ? raw : null;
}

/** `MATRIX_FACTORY_LOCAL_EMPLOYEES=1` on a production gateway or a customer computer. */
export class FactoryLocalModeRefusedError extends Error {
  constructor() {
    super("MATRIX_FACTORY_LOCAL_EMPLOYEES=1 is refused on production gateways and customer computers; unset it and restart the gateway.");
    this.name = "FactoryLocalModeRefusedError";
  }
}

const PREVIEW_CLASSES: ReadonlySet<string> = new Set(["preview", "private-preview"]);

/**
 * A disposable preview computer: an explicit preview class, or the platform's
 * preview marker on a computer that names no other class. Customer and factory
 * computers never count, even with the marker.
 */
export function isPreviewComputer(env: NodeJS.ProcessEnv): boolean {
  const provisioningClass = value(env, "MATRIX_PROVISIONING_CLASS");
  if (provisioningClass) return PREVIEW_CLASSES.has(provisioningClass);
  return value(env, "MATRIX_PREVIEW_RUNTIME") === "true";
}

function localEmployeesRequested(env: NodeJS.ProcessEnv): boolean {
  const flag = value(env, "MATRIX_FACTORY_LOCAL_EMPLOYEES");
  if (flag === "1") return true;
  // On by default on preview computers; `0` turns it off.
  return flag !== "0" && isPreviewComputer(env);
}

/** Throw before the gateway starts when local test mode is set where it is not allowed. */
export function assertFactoryStartupEnv(env: NodeJS.ProcessEnv): void {
  if (localEmployeesRequested(env) && !localEmployeesAllowed(env)) throw new FactoryLocalModeRefusedError();
}

/** True on a development gateway (not production, no customer handle or class) or a preview computer. */
export function localEmployeesAllowed(env: NodeJS.ProcessEnv): boolean {
  if (isPreviewComputer(env)) return true;
  return env.NODE_ENV !== "production" && !value(env, "MATRIX_HANDLE") && !value(env, "MATRIX_PROVISIONING_CLASS");
}

export function resolveFactoryEnv(env: NodeJS.ProcessEnv, log: (message: string) => void = console.warn): FactoryEnv {
  assertFactoryStartupEnv(env);
  const rawSlot = value(env, "MATRIX_RUNTIME_SLOT");
  const slot = rawSlot && MatrixComputerRuntimeSlotSchema.safeParse(rawSlot).success ? rawSlot : null;
  const machineId = value(env, "MATRIX_MACHINE_ID");
  const platformUrl = value(env, "PLATFORM_INTERNAL_URL");
  const runtimeToken = value(env, "MATRIX_FACTORY_RUNTIME_TOKEN");
  const relaySecret = value(env, "MATRIX_FACTORY_RELAY_SECRET");
  const platform = slot && machineId && platformUrl && runtimeToken && relaySecret
    ? { platformUrl, runtimeToken, machineId, slot, relaySecret }
    : null;

  if (value(env, "MATRIX_PROVISIONING_CLASS") === "factory") {
    if (!platform) {
      log("[factory] factory computer without relay settings; the runner is off");
      return { role: "off", reason: "runner_unconfigured" };
    }
    return { role: "runner", slot: platform.slot, platform };
  }
  const localEmployees = localEmployeesRequested(env) ? { devGithubToken: value(env, "MATRIX_FACTORY_DEV_GITHUB_TOKEN") } : null;
  // A preview computer's slot is its preview name; in local test mode it is the coordinator whatever the slot.
  if (rawSlot && rawSlot !== "primary" && !(localEmployees && isPreviewComputer(env))) return { role: "off", reason: "not_primary" };
  return { role: "coordinator", slot: slot ?? "primary", platform: localEmployees ? null : platform, localEmployees };
}
