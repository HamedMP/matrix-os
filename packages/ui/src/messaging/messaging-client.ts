import {
  RabbitConnectionStatusSchema, RabbitLinkStartSchema, type RabbitChannel, SlackRouteSettingsSchema, SlackWorkspaceListSchema,
  type RabbitConnectionStatus, type RabbitLinkStart, type SlackRouteSettings, type SlackRouteSettingsUpdate, type SlackWorkspaceSummary,
} from "@matrix-os/contracts";

/**
 * swarm-stub: `messaging.*` from @matrix-os/client (WS-2; WS-13 owns `packages/client/src/messaging/**`).
 * Same operation names as spec 2795 so the swap is mechanical. Each surface supplies a transport
 * bound to its signed-in platform session; responses are parsed with the contract schemas.
 */
export class MessagingRequestError extends Error {
  constructor(readonly status: number) {
    super(`Messaging request failed (${status})`);
    this.name = "MessagingRequestError";
  }
}

export interface MessagingTransport {
  get(path: string): Promise<unknown>;
  put(path: string, body: unknown): Promise<unknown>;
  post(path: string, body: unknown): Promise<unknown>;
  /** Resolves on 204. */
  delete(path: string): Promise<void>;
}

export type SlackRoutesUpdateResult = { status: "ok"; settings: SlackRouteSettings } | { status: "conflict"; current: SlackRouteSettings };

export interface MessagingClient {
  slack: {
    workspaces(): Promise<SlackWorkspaceSummary[]>;
    routes: {
      get(teamId: string): Promise<SlackRouteSettings>;
      update(teamId: string, input: SlackRouteSettingsUpdate): Promise<SlackRoutesUpdateResult>;
    };
  };
  rabbit: {
    status(channel: RabbitChannel): Promise<RabbitConnectionStatus>;
    /** WhatsApp needs the declared phone number; Telegram links through a deep link. */
    link(channel: RabbitChannel, input?: { phone: string }): Promise<RabbitLinkStart>;
    /** Telegram (R-T2): the owner confirms the account that pressed Start. */
    confirm(channel: "telegram", linkId: string): Promise<void>;
    unlink(channel: RabbitChannel): Promise<void>;
  };
}

const TEAM = /^T[A-Z0-9]{2,63}$/;
function teamPath(teamId: string, suffix: string): string {
  if (!TEAM.test(teamId)) throw new MessagingRequestError(422);
  return `/api/slack/workspaces/${teamId}${suffix}`;
}

export function createMessagingClient(transport: MessagingTransport): MessagingClient {
  const routesGet = async (teamId: string) => SlackRouteSettingsSchema.parse(await transport.get(teamPath(teamId, "/routes")));
  return {
    rabbit: {
      async status(channel) { return RabbitConnectionStatusSchema.parse(await transport.get(`/api/messaging/rabbit/${channel}`)); },
      async link(channel, input) { return RabbitLinkStartSchema.parse(await transport.post(`/api/messaging/rabbit/${channel}/link`, input ?? {})); },
      async confirm(channel, linkId) {
        if (!/^[0-9a-f-]{36}$/i.test(linkId)) throw new MessagingRequestError(422);
        await transport.post(`/api/messaging/rabbit/${channel}/link/${linkId}/confirm`, {});
      },
      async unlink(channel) { await transport.delete(`/api/messaging/rabbit/${channel}/connection`); },
    },
    slack: {
      async workspaces() { return SlackWorkspaceListSchema.parse(await transport.get("/api/slack/workspaces")).workspaces; },
      routes: {
        get: routesGet,
        async update(teamId, input) {
          try {
            return { status: "ok", settings: SlackRouteSettingsSchema.parse(await transport.put(teamPath(teamId, "/routes"), input)) };
          } catch (error: unknown) {
            // R-X2: another admin wrote first; hand back their version for keep-mine / use-theirs.
            if (error instanceof MessagingRequestError && error.status === 409) return { status: "conflict", current: await routesGet(teamId) };
            throw error;
          }
        },
      },
    },
  };
}

/** A fetch transport for the Web surfaces (the platform is same-origin through the front door). */
export function createFetchMessagingTransport(getToken: () => Promise<string | null>, fetchImpl: typeof fetch = fetch): MessagingTransport {
  async function send(method: "GET" | "PUT" | "POST" | "DELETE", path: string, body?: unknown): Promise<unknown> {
    const token = await getToken();
    if (!token) throw new MessagingRequestError(401);
    const response = await fetchImpl(path, {
      method, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new MessagingRequestError(response.status);
    return response.status === 204 ? undefined : response.json();
  }
  return { get: (path) => send("GET", path), put: (path, body) => send("PUT", path, body), post: (path, body) => send("POST", path, body),
    delete: async (path) => { await send("DELETE", path); } };
}
