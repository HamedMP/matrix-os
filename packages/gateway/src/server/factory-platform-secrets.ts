/**
 * Factory secrets for main computers installed before the factory (spec 2730
 * rollout). Their host env has no MATRIX_FACTORY_RUNTIME_TOKEN /
 * MATRIX_FACTORY_RELAY_SECRET until the host config is re-rendered (the next
 * host update or a recovery writes them). Until then the coordinator asks the
 * platform once at startup (`POST /internal/factory/coordinator-secrets`) with
 * the handle token it already holds, and keeps the answer in memory only.
 *
 * Never on a factory computer, a non-primary slot, a gateway without an
 * explicit `primary` slot, or in local test mode. Any failure leaves the
 * coordinator without relay settings (its routes still answer) and is logged
 * without the token or the response body.
 */
import {
  FACTORY_RUNTIME_HEADERS, FactoryCoordinatorSecretsResponseSchema, PLATFORM_FACTORY_PATHS,
} from "@matrix-os/contracts/factory";
import { resolveFactoryEnv, type FactoryEnv } from "./factory-env.js";

export const FACTORY_SECRETS_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 4 * 1024;
const BEARER_PATTERN = /^[^\s]{16,512}$/;

export interface FactoryStartupEnvOptions {
  fetchImpl?: typeof fetch;
  log?: (message: string) => void;
}

function value(env: NodeJS.ProcessEnv, name: string): string | null {
  const raw = env[name]?.trim();
  return raw ? raw : null;
}

async function readBounded(response: Response): Promise<string | null> {
  if (Number(response.headers.get("content-length") ?? "0") > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    return null;
  }
  const text = await response.text();
  return text.length > MAX_RESPONSE_BYTES ? null : text;
}

/** The per-machine factory secrets for this main computer, or null (logged) when the platform does not give them. */
export async function fetchFactoryCoordinatorSecrets(input: {
  platformUrl: string;
  machineId: string;
  handleToken: string;
  fetchImpl?: typeof fetch;
  log: (message: string) => void;
}): Promise<{ runtimeToken: string; relaySecret: string } | null> {
  const fetchImpl = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(new URL(PLATFORM_FACTORY_PATHS.coordinatorSecrets, input.platformUrl).toString(), {
      method: "POST",
      headers: {
        authorization: `Bearer ${input.handleToken}`,
        [FACTORY_RUNTIME_HEADERS.machineId]: input.machineId,
        [FACTORY_RUNTIME_HEADERS.runtimeSlot]: "primary",
        "content-type": "application/json",
      },
      body: "{}",
      redirect: "error",
      signal: AbortSignal.timeout(FACTORY_SECRETS_TIMEOUT_MS),
    });
  } catch (error: unknown) {
    input.log(`[factory] coordinator secrets unavailable: ${error instanceof Error ? error.name : "unknown"}`);
    return null;
  }
  let text: string | null;
  try {
    text = await readBounded(response);
  } catch (error: unknown) {
    input.log(`[factory] coordinator secrets unreadable: ${error instanceof Error ? error.name : "unknown"}`);
    return null;
  }
  if (!response.ok || text === null) {
    input.log(`[factory] coordinator secrets refused (status ${response.status})`);
    return null;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    input.log("[factory] coordinator secrets answer was not JSON");
    return null;
  }
  const parsed = FactoryCoordinatorSecretsResponseSchema.safeParse(raw);
  if (!parsed.success) {
    input.log("[factory] coordinator secrets answer was not valid");
    return null;
  }
  return { runtimeToken: parsed.data.runtimeToken, relaySecret: parsed.data.relaySecret };
}

/**
 * `resolveFactoryEnv`, plus the startup fetch above for a customer main
 * computer whose host env lacks the factory secrets.
 */
export async function resolveFactoryStartupEnv(
  env: NodeJS.ProcessEnv,
  options: FactoryStartupEnvOptions = {},
): Promise<FactoryEnv> {
  const log = options.log ?? ((message: string) => console.warn(message));
  const resolved = resolveFactoryEnv(env, log);
  if (resolved.role !== "coordinator" || resolved.platform || resolved.localEmployees) return resolved;
  // Only an explicit customer main computer: never a factory computer or a slotless development gateway.
  if (value(env, "MATRIX_PROVISIONING_CLASS") || value(env, "MATRIX_RUNTIME_SLOT") !== "primary") return resolved;
  if (value(env, "MATRIX_FACTORY_RUNTIME_TOKEN") || value(env, "MATRIX_FACTORY_RELAY_SECRET")) return resolved;
  const platformUrl = value(env, "PLATFORM_INTERNAL_URL");
  const machineId = value(env, "MATRIX_MACHINE_ID");
  const handleToken = value(env, "UPGRADE_TOKEN") ?? value(env, "MATRIX_AUTH_TOKEN");
  if (!platformUrl || !machineId || !handleToken || !BEARER_PATTERN.test(handleToken)) return resolved;
  const secrets = await fetchFactoryCoordinatorSecrets({
    platformUrl, machineId, handleToken, log, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  if (!secrets) return resolved;
  return { ...resolved, platform: { platformUrl, machineId, slot: "primary", ...secrets } };
}
