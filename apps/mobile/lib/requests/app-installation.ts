import { APP_OS_CALL_PATH, APP_OS_DESCRIBE_OPERATION, AppOsDescriptionSchema } from "@matrix-os/contracts/app-os";
import { combineAbortSignals } from "@matrix-os/contracts/runtime-lifecycle";
import { z } from "zod/v4";
import { untilAborted } from "@/lib/bounded-json-reply";
import { getAppIdentity } from "@/lib/apps";
import { fetchInstalledApps } from "./apps";
import { buildGatewayRequestUrl, createRequestTimeout, fetchAuthenticatedJson, type RequestToken } from "./http";

/** An app opens without the App OS API when its installation takes longer. */
const DEADLINE_MS = 5_000;
const DescribeReplySchema = z.strictObject({ ok: z.literal(true), result: AppOsDescriptionSchema });

/** The installation of an app right now, or undefined when it has none or cannot be read. */
export async function readAppInstallation(token: RequestToken, gatewayUrl: string, app: string, signal?: AbortSignal): Promise<string | undefined> {
  const timeout = createRequestTimeout(DEADLINE_MS);
  const limit = combineAbortSignals(timeout.signal, signal ?? timeout.signal);
  try {
    const reply = await untilAborted(fetchAuthenticatedJson({
      url: buildGatewayRequestUrl(gatewayUrl, APP_OS_CALL_PATH), token, schema: DescribeReplySchema, errorMessage: "App connection unavailable",
      method: "POST", headers: { "Content-Type": "application/json" }, signal: limit.signal,
      body: JSON.stringify({ app, operation: APP_OS_DESCRIBE_OPERATION, input: {} }),
    }), limit.signal);
    return reply.result.installation;
  } catch (error: unknown) {
    console.warn("[app-os] installation unavailable", error instanceof Error ? error.name : "UnknownError");
    return undefined;
  } finally { limit.dispose(); timeout.cancel(); }
}

/**
 * An installation together with its name in the catalog. The name is read
 * between two reads of the installation, so it is that installation's own.
 * Undefined when the two differ: the app was just replaced.
 */
export async function readNamedInstallation(token: RequestToken, gatewayUrl: string, app: string): Promise<{ installation: string; name: string } | undefined> {
  const timeout = createRequestTimeout(DEADLINE_MS);
  try {
    const installation = await readAppInstallation(token, gatewayUrl, app, timeout.signal);
    if (!installation) return undefined;
    const matches = (await untilAborted(fetchInstalledApps(token, gatewayUrl), timeout.signal)).filter((entry) => getAppIdentity(entry) === app);
    if (matches.length !== 1 || await readAppInstallation(token, gatewayUrl, app, timeout.signal) !== installation) return undefined;
    return { installation, name: matches[0].name };
  } catch (error: unknown) {
    console.warn("[app-os] installation name unavailable", error instanceof Error ? error.name : "UnknownError");
    return undefined;
  } finally { timeout.cancel(); }
}
