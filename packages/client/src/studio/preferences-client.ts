import {
  CliPreferencesSchema, KeybindingsPreferencesSchema, McpApprovalsPreferencesSchema, StudioPreferenceChanges,
} from "@matrix-os/contracts/lifecycle";

export interface RevisionedPreference<T> {
  load(signal?: AbortSignal): Promise<T & { revision: number }>;
  save(body: { baseRevision: number; changes: Partial<T> }): Promise<T & { revision: number }>;
}

const SCHEMAS = {
  cli: CliPreferencesSchema,
  "mcp-approvals": McpApprovalsPreferencesSchema,
  keybindings: KeybindingsPreferencesSchema,
} as const;
export type StudioPreferenceResource = keyof typeof SCHEMAS;
type Value<R extends StudioPreferenceResource> = ReturnType<(typeof SCHEMAS)[R]["parse"]>;

/** A JSON transport to the owner's Main gateway: resolves the parsed body, or throws with the HTTP status. */
export type MainGatewayJson = (path: string, init: { method: "GET" | "PUT"; body?: unknown; signal?: AbortSignal }) => Promise<unknown>;

/**
 * WS-15 f6ac8ae4ff owner preferences on the Main gateway: GET/PUT /api/studio/{cli,mcp-approvals,keybindings}.
 * Replies and writes are checked with WS-15's schemas.
 */
export function studioPreferenceClient<R extends StudioPreferenceResource>(json: MainGatewayJson, resource: R): RevisionedPreference<Omit<Value<R>, "revision">> {
  const path = `/api/studio/${resource}`;
  const parse = (body: unknown) => SCHEMAS[resource].parse(body) as Value<R>;
  return {
    load: async (signal) => parse(await json(path, { method: "GET", signal })),
    save: async (body) => parse(await json(path, { method: "PUT", body: StudioPreferenceChanges[resource].parse(body) })),
  } as RevisionedPreference<Omit<Value<R>, "revision">>;
}

/** A same-origin fetch to a gateway base path (Web: the owner's primary inventory gatewayPath). */
export function fetchMainGatewayJson(base: string): MainGatewayJson {
  return async (path, init) => {
    const response = await fetch(`${base}${path}`, {
      method: init.method, credentials: "same-origin", redirect: "error", cache: "no-store",
      signal: init.signal ?? AbortSignal.timeout(10_000),
      ...(init.body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(init.body) }),
    });
    if (!response.ok) throw Object.assign(new Error("studio preference request failed"), { status: response.status });
    return response.json();
  };
}
