import { z } from "zod/v4";
import {
  CollaborationIdSchema, CollaborationOrganizationIdSchema, OrganizationManagementListSchema,
  RabbitConnectionStatusSchema, RabbitLinkStartSchema, RabbitPreferencesSchema, RabbitUnlinkQuerySchema, SlackChannelPageSchema, SlackSpendPageSchema, type RabbitChannel, type RabbitPreferences, type SlackSpendPage, SlackRouteSettingsSchema, SlackWorkspaceListSchema,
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
    adminOrganizations(): Promise<Array<{ organizationId: string; name: string }>>;
    startInstallation(organizationId: string): Promise<string>;
    routes: {
      get(teamId: string): Promise<SlackRouteSettings>;
      update(teamId: string, input: SlackRouteSettingsUpdate): Promise<SlackRoutesUpdateResult>;
    };
    channels: {
      list(teamId: string, cursor?: string | null): Promise<z.infer<typeof SlackChannelPageSchema>>;
      bindProject(teamId: string, channelId: string, input: { scopeId: string; generation: number; baseRevision: number }): Promise<number>;
      /** 409 → "conflict": another admin changed this channel first (R-X2). */
      setRoute(teamId: string, channelId: string, input: { route: "org_agent" | "disabled" | "unbound"; baseRevision: number; generation: number }): Promise<"ok" | "conflict">;
    };
    grants: {
      /** `baseRevision` is the channel row's revision; 409 → "conflict": the channel changed first (R-X2). */
      set(teamId: string, channelId: string, grantId: string, access: "read" | "write", baseRevision: number, generation: number): Promise<"ok" | "conflict">;
      remove(teamId: string, channelId: string, grantId: string, baseRevision: number, generation: number): Promise<"ok" | "conflict">;
    };
    spend: {
      list(teamId: string, month?: string, cursor?: string | null): Promise<SlackSpendPage>;
      /** `null` returns the person to the org default. */
      setCap(teamId: string, actorId: string, capMicrousd: number | null, baseRevision: number): Promise<"ok" | "conflict">;
      setDefaultCap(teamId: string, defaultCapMicrousd: number, baseRevision: number): Promise<"ok" | "conflict">;
    };
  };
  rabbit: {
    status(channel: RabbitChannel, include?: "approval-delivery"): Promise<RabbitConnectionStatus>;
    /** WhatsApp needs the declared phone number; Telegram links through a deep link. */
    link(channel: RabbitChannel, input?: { phone: string }): Promise<RabbitLinkStart>;
    /** Telegram (R-T2): the owner confirms the account that pressed Start. */
    confirm(channel: "telegram", linkId: string): Promise<void>;
    unlink(channel: RabbitChannel, connectionId: string): Promise<void>;
    preferences: {
      get(): Promise<RabbitPreferences>;
      update(input: Omit<RabbitPreferences, "revision"> & { baseRevision: number }): Promise<{ status: "ok"; preferences: RabbitPreferences } | { status: "conflict" }>;
    };
  };
}

const TEAM = /^T[A-Z0-9]{2,63}$/;
const SlackInstallResponseSchema = z.strictObject({ url: z.url().max(2048) });
const SlackBindResponseSchema = z.strictObject({ connected: z.literal(true), revision: z.number().int().positive() });
function teamPath(teamId: string, suffix: string): string {
  if (!TEAM.test(teamId)) throw new MessagingRequestError(422);
  return `/api/slack/workspaces/${teamId}${suffix}`;
}

export function createMessagingClient(transport: MessagingTransport): MessagingClient {
  const routesGet = async (teamId: string) => SlackRouteSettingsSchema.parse(await transport.get(teamPath(teamId, "/routes")));
  return {
    rabbit: {
      async status(channel, include) { return RabbitConnectionStatusSchema.parse(await transport.get(`/api/messaging/rabbit/${channel}${include ? "?include=approval-delivery" : ""}`)); },
      async link(channel, input) { return RabbitLinkStartSchema.parse(await transport.post(`/api/messaging/rabbit/${channel}/link`, input ?? {})); },
      async confirm(channel, linkId) {
        if (!/^[0-9a-f-]{36}$/i.test(linkId)) throw new MessagingRequestError(422);
        await transport.post(`/api/messaging/rabbit/${channel}/link/${linkId}/confirm`, {});
      },
      async unlink(channel, connectionId) {
        if (!RabbitUnlinkQuerySchema.safeParse({ connectionId }).success) throw new MessagingRequestError(422);
        await transport.delete(`/api/messaging/rabbit/${channel}/connection?connectionId=${encodeURIComponent(connectionId)}`);
      },
      preferences: {
        async get() { return RabbitPreferencesSchema.parse(await transport.get("/api/messaging/rabbit/preferences")); },
        async update(input) {
          try { return { status: "ok", preferences: RabbitPreferencesSchema.parse(await transport.put("/api/messaging/rabbit/preferences", input)) }; }
          catch (error: unknown) {
            if (error instanceof MessagingRequestError && error.status === 409) return { status: "conflict" };
            throw error;
          }
        },
      },
    },
    slack: {
      async workspaces() { return SlackWorkspaceListSchema.parse(await transport.get("/api/slack/workspaces")).workspaces; },
      async adminOrganizations() {
        const directory = OrganizationManagementListSchema.parse(await transport.get("/api/organizations"));
        return directory.organizations.filter(({ role }) => role === "org:admin").map(({ organizationId, name }) => ({ organizationId, name }));
      },
      async startInstallation(organizationId) {
        if (!CollaborationOrganizationIdSchema.safeParse(organizationId).success) throw new MessagingRequestError(422);
        const response = SlackInstallResponseSchema.parse(await transport.post("/api/slack/install", { organizationId }));
        const url = new URL(response.url);
        if (url.origin !== "https://slack.com" || url.pathname !== "/oauth/v2/authorize" || url.username || url.password) throw new MessagingRequestError(503);
        return url.href;
      },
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
      channels: {
        async list(teamId, cursor) {
          const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
          return SlackChannelPageSchema.parse(await transport.get(teamPath(teamId, `/channels${query}`)));
        },
        async bindProject(teamId, channelId, input) {
          if (!CollaborationIdSchema.safeParse(input.scopeId).success) throw new MessagingRequestError(422);
          const response = await transport.put(teamPath(teamId, `/channels/${channelPath(channelId)}`), { ...input, approvedOutput: true });
          return SlackBindResponseSchema.parse(response).revision;
        },
        async setRoute(teamId, channelId, input) {
          try { await transport.put(teamPath(teamId, `/channels/${channelPath(channelId)}/route`), { ...input, whoCanAsk: "members" }); return "ok"; }
          catch (error: unknown) {
            if (error instanceof MessagingRequestError && error.status === 409) return "conflict";
            throw error;
          }
        },
      },
      spend: {
        async list(teamId, month, cursor) {
          if (month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new MessagingRequestError(422);
          if (cursor && !/^[A-Za-z0-9_-]{1,160}$/.test(cursor)) throw new MessagingRequestError(422);
          const query = new URLSearchParams({ ...(month ? { month } : {}), ...(cursor ? { cursor } : {}) }).toString();
          return SlackSpendPageSchema.parse(await transport.get(teamPath(teamId, `/spend${query ? `?${query}` : ""}`)));
        },
        async setCap(teamId, actorId, capMicrousd, baseRevision) {
          if (!/^user_[A-Za-z0-9_-]{1,120}$/.test(actorId)) throw new MessagingRequestError(422);
          return conflictAware(() => transport.put(teamPath(teamId, `/spend/caps/${actorId}`), { capMicrousd, baseRevision }));
        },
        async setDefaultCap(teamId, defaultCapMicrousd, baseRevision) {
          return conflictAware(() => transport.put(teamPath(teamId, "/spend/policy"), { defaultCapMicrousd, baseRevision }));
        },
      },
      grants: {
        async set(teamId, channelId, grantId, access, baseRevision, generation) {
          return conflictAware(() => transport.put(teamPath(teamId, `/channels/${channelPath(channelId)}/grants/${grantPath(grantId)}`), { access, baseRevision, generation }));
        },
        async remove(teamId, channelId, grantId, baseRevision, generation) {
          if (!Number.isSafeInteger(baseRevision) || baseRevision < 0) throw new MessagingRequestError(422);
          return conflictAware(() => transport.delete(teamPath(teamId, `/channels/${channelPath(channelId)}/grants/${grantPath(grantId)}?baseRevision=${baseRevision}&generation=${generation}`)));
        },
      },
    },
  };
}
function channelPath(channelId: string): string {
  if (!/^[CG][A-Z0-9]{2,63}$/.test(channelId)) throw new MessagingRequestError(422);
  return channelId;
}
function grantPath(grantId: string): string {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(grantId)) throw new MessagingRequestError(422);
  return grantId;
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

async function conflictAware(run: () => Promise<unknown>): Promise<"ok" | "conflict"> {
  try { await run(); return "ok"; }
  catch (error: unknown) {
    if (error instanceof MessagingRequestError && error.status === 409) return "conflict";
    throw error;
  }
}
