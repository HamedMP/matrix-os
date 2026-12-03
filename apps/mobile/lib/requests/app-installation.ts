import { APP_OS_CALL_PATH, APP_OS_DESCRIBE_OPERATION, AppOsDescriptionSchema, type AppOsDescription } from "@matrix-os/contracts/app-os";
import { combineAbortSignals } from "@matrix-os/contracts/runtime-lifecycle";
import { z } from "zod/v4";
import { untilAborted } from "@/lib/bounded-json-reply";
import { buildGatewayRequestUrl, createRequestTimeout, fetchAuthenticatedJson, type RequestToken } from "./http";

/** An app opens without the App OS API when its installation takes longer. */
const DEADLINE_MS = 5_000;
const DescribeReplySchema = z.strictObject({ ok: z.literal(true), result: AppOsDescriptionSchema });

/** The installation of an app right now with its name, from one reply, or undefined when it cannot be read. */
export async function readAppInstallation(token: RequestToken, gatewayUrl: string, app: string, signal?: AbortSignal): Promise<AppOsDescription | undefined> {
  const timeout = createRequestTimeout(DEADLINE_MS);
  const limit = combineAbortSignals(timeout.signal, signal ?? timeout.signal);
  try {
    const reply = await untilAborted(fetchAuthenticatedJson({
      url: buildGatewayRequestUrl(gatewayUrl, APP_OS_CALL_PATH), token, schema: DescribeReplySchema, errorMessage: "App connection unavailable",
      method: "POST", headers: { "Content-Type": "application/json" }, signal: limit.signal,
      body: JSON.stringify({ app, operation: APP_OS_DESCRIBE_OPERATION, input: {} }),
    }), limit.signal);
    return reply.result;
  } catch (error: unknown) {
    console.warn("[app-os] installation unavailable", error instanceof Error ? error.name : "UnknownError");
    return undefined;
  } finally { limit.dispose(); timeout.cancel(); }
}
