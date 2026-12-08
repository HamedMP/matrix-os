import { createWs5ChatClient, type Ws5ChatClient, type Ws5ChatRequest } from "@matrix-os/ui";
import { getGatewayUrl } from "@/lib/gateway";

const WS5_REQUEST_TIMEOUT_MS = 15_000;
/** A side question waits for its answer; the gateway allows 90 s of generation, so Web waits a little longer. */
const SIDE_CHAT_ANSWER_TIMEOUT_MS = 100_000;
const timeoutFor = (path: string) => (/\/side-chat\/turns$/.test(path) ? SIDE_CHAT_ANSWER_TIMEOUT_MS : WS5_REQUEST_TIMEOUT_MS);

export class Ws5WebRequestError extends Error {
  constructor(readonly status: number, readonly code?: string) { super("Chat request failed"); this.name = "Ws5WebRequestError"; }
}

/** Only a short machine code is kept from an error body; messages and details are dropped. */
async function errorCode(response: Response): Promise<string | undefined> {
  try {
    const body = await response.json() as { error?: { code?: unknown } };
    const code = body.error?.code;
    return typeof code === "string" && /^[a-z_]{1,40}$/.test(code) ? code : undefined;
  } catch (error: unknown) {
    console.warn("[chat] Error body unreadable:", error instanceof Error ? error.name : "UnknownError");
    return undefined;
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
    if (!response.ok) throw new Ws5WebRequestError(response.status, await errorCode(response));
    return response.json();
  };
}

let shared: Ws5ChatClient | null = null;
export function webWs5ChatClient(): Ws5ChatClient {
  shared ??= createWs5ChatClient(webWs5Request());
  return shared;
}
