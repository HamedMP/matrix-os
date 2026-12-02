import { APP_GRANTS_PATH, AppOsGrantListSchema, AppOsGrantRequestSchema, type AppOsGrantList, type AppOsGrantRequest } from "@matrix-os/contracts/app-os";

/** Each surface sends with its own authenticated client. A refused request must reject. */
export interface AppGrantsTransport {
  request(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<unknown>;
}
export interface AppGrantsClient {
  list(): Promise<AppOsGrantList>;
  grant(request: AppOsGrantRequest): Promise<void>;
  revoke(request: AppOsGrantRequest): Promise<void>;
}

export function createAppGrantsClient(transport: AppGrantsTransport): AppGrantsClient {
  return {
    async list() { return AppOsGrantListSchema.parse(await transport.request("GET", APP_GRANTS_PATH)); },
    async grant(request) { await transport.request("POST", APP_GRANTS_PATH, AppOsGrantRequestSchema.parse(request)); },
    async revoke(request) {
      const { app, scope } = AppOsGrantRequestSchema.parse(request);
      await transport.request("DELETE", `${APP_GRANTS_PATH}/${encodeURIComponent(app)}/${encodeURIComponent(scope)}`);
    },
  };
}
