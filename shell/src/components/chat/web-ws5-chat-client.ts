import { CanonicalChatRunIdSchema } from "@matrix-os/contracts";
import { createWs5ChatClient, type Ws5ChatClient, type Ws5ChatRequest } from "@matrix-os/ui";
import { getGatewayUrl } from "@/lib/gateway";

const WS5_REQUEST_TIMEOUT_MS = 15_000;
const REWIND_REQUEST_TIMEOUT_MS = 30_000;
/** A side question waits for its answer; the gateway allows 90 s of generation, so Web waits a little longer. */
const SIDE_CHAT_ANSWER_TIMEOUT_MS = 100_000;
function timeoutFor(path: string) {
  if (path.endsWith("/side-chat/turns")) return SIDE_CHAT_ANSWER_TIMEOUT_MS;
  if (path.endsWith("/rewind")) return REWIND_REQUEST_TIMEOUT_MS;
  return WS5_REQUEST_TIMEOUT_MS;
}

export class Ws5WebRequestError extends Error {
  constructor(readonly status: number, readonly code?: string, readonly activeRunId?: string) { super("Chat request failed"); this.name = "Ws5WebRequestError"; }
}

/** Keep only the safe code and the rewind confirmation identity. */
async function requestError(response: Response): Promise<Ws5WebRequestError> {
  try {
    const body = await response.json() as { error?: { code?: unknown }; activeRunId?: unknown };
    const value = body.error?.code;
    const code = typeof value === "string" && /^[a-z_]{1,40}$/.test(value) ? value : undefined;
    const run = CanonicalChatRunIdSchema.safeParse(body.activeRunId);
    return new Ws5WebRequestError(response.status, code,
      response.status === 409 && code === "chat_busy" && run.success ? run.data : undefined);
  } catch (error: unknown) {
    console.warn("[chat] Error body unreadable:", error instanceof Error ? error.name : "UnknownError");
    return new Ws5WebRequestError(response.status);
  }
}

/** Same-origin gateway transport for the WS-5 SDK on Web (cookie auth, bounded timeout, status-only errors). */
export function webWs5Request(fetchFn: typeof fetch = fetch, gatewayUrl = getGatewayUrl()): Ws5ChatRequest {
  return async (path, method, body) => {
    const response = await fetchFn(`${gatewayUrl}${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutFor(path)),
    });
    if (!response.ok) throw await requestError(response);
    return response.json();
  };
}

let shared: Ws5ChatClient | null = null;
export function webWs5ChatClient(): Ws5ChatClient {
  shared ??= createWs5ChatClient(webWs5Request());
  return shared;
}
