import { createGuardianTipsClient, type GuardianTipsClient } from "@matrix-os/ui/guardian-tips";

const REQUEST_TIMEOUT_MS = 10_000;

class GuardianTipsRequestError extends Error {
  constructor(readonly status: number) {
    super("Guardian tips request failed");
    this.name = "GuardianTipsRequestError";
  }
}

/** Guardian tips client for the browser shell: the owner's session cookie authenticates each request. */
export function createShellGuardianTipsClient(base: string): GuardianTipsClient {
  async function send<T>(method: "GET" | "POST", path: string, body: unknown, signal: AbortSignal): Promise<T> {
    const response = await fetch(`${base}${path}`, {
      method,
      credentials: "include",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new GuardianTipsRequestError(response.status);
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }
  return createGuardianTipsClient({
    get: (path, signal) => send("GET", path, undefined, signal),
    post: (path, body, signal) => send("POST", path, body, signal),
  });
}
