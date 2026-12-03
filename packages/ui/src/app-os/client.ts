import {
  APP_GRANTS_PATH, AppOsCallReplySchema, AppOsError, AppOsGrantListSchema, AppOsGrantRequestSchema,
  type AppOsGrantList, type AppOsGrantRequest, type AppOsScope,
} from "@matrix-os/contracts/app-os";

/** Each surface sends with its own authenticated client, and resolves with the JSON of the reply. A failed request must reject. */
export interface AppGrantsTransport {
  request(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<unknown>;
}
/** Every method rejects with `AppOsError` when the gateway refuses. */
export interface AppGrantsClient {
  list(): Promise<AppOsGrantList>;
  grant(request: AppOsGrantRequest): Promise<void>;
  revoke(request: { app: string; scope: AppOsScope }): Promise<void>;
  /** Calls back after each grant this client saved. Returns how to stop. */
  onGranted(listener: () => void): () => void;
}

/** The oldest listener goes when there are more. */
const MAX_LISTENERS = 16;

export function createAppGrantsClient(transport: AppGrantsTransport): AppGrantsClient {
  const listeners = new Set<() => void>();
  /** The gateway answers a refusal with HTTP 200, so the status alone proves nothing. */
  async function send(...request: Parameters<AppGrantsTransport["request"]>): Promise<unknown> {
    const reply = AppOsCallReplySchema.parse(await transport.request(...request));
    if (!reply.ok) throw new AppOsError(reply.error.code, reply.error.scope);
    return reply.result;
  }
  return {
    async list() { return AppOsGrantListSchema.parse(await send("GET", APP_GRANTS_PATH)); },
    async grant(request) {
      await send("POST", APP_GRANTS_PATH, AppOsGrantRequestSchema.parse(request));
      for (const listener of [...listeners]) listener();
    },
    onGranted(listener) {
      listeners.add(listener);
      if (listeners.size > MAX_LISTENERS) listeners.delete(listeners.values().next().value!);
      return () => { listeners.delete(listener); };
    },
    async revoke({ app, scope }) {
      await send("DELETE", `${APP_GRANTS_PATH}/${encodeURIComponent(app)}/${encodeURIComponent(scope)}`);
    },
  };
}
