/**
 * The Linear API calls the factory agent makes: OAuth code exchange and
 * refresh, the app identity, agent sessions and activities. Every call has a
 * 10 s timeout, refuses redirects and bounds the response size. Errors carry
 * a coarse code only; Linear's messages are logged as names, never returned.
 */
import { z } from "zod/v4";

const LINEAR_GRAPHQL = "https://api.linear.app/graphql";
const LINEAR_TOKEN = "https://api.linear.app/oauth/token";
export const LINEAR_API_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 64 * 1024;

/** `actor=app` scopes for an assignable, mentionable agent. */
export const LINEAR_AGENT_SCOPES = ["read", "write", "comments:create", "app:assignable", "app:mentionable"] as const;

export type LinearActivityKind = "thought" | "action" | "elicitation" | "response" | "error";

export class LinearApiError extends Error {
  constructor(readonly code: "unauthorized" | "unavailable" | "invalid") {
    super(`linear_${code}`);
    this.name = "LinearApiError";
  }
}

export interface LinearTokenSet {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
}

export interface LinearAgentApi {
  exchangeCode(input: { code: string; redirectUri: string }): Promise<LinearTokenSet>;
  refresh(input: { refreshToken: string }): Promise<LinearTokenSet>;
  identity(input: { accessToken: string }): Promise<{ appUserId: string; organizationId: string; organizationName: string }>;
  createSessionOnIssue(input: { accessToken: string; issueId: string }): Promise<{ sessionId: string }>;
  createActivity(input: { accessToken: string; sessionId: string; activityId: string; kind: LinearActivityKind; body: string }): Promise<{ activityId: string }>;
  /** A workspace user's email (lower-cased), or null when Linear does not show one. */
  userEmail(input: { accessToken: string; userId: string }): Promise<string | null>;
  /** The workspace user with exactly this email, or null when there is none (or more than one). */
  userIdForEmail(input: { accessToken: string; email: string }): Promise<string | null>;
  /** The workspace user (id and display name) with exactly this email, or null when there is none (or more than one). */
  userForEmail?(input: { accessToken: string; email: string }): Promise<{ id: string; name: string } | null>;
  /** Point the agent session at the run in Control Tower (`externalUrls`). */
  setSessionExternalUrl?(input: { accessToken: string; sessionId: string; url: string; label: string }): Promise<void>;
}

const TokenSchema = z.object({
  access_token: z.string().min(1).max(4096),
  refresh_token: z.string().min(1).max(4096).optional(),
  expires_in: z.number().int().positive().max(10 * 365 * 24 * 3600).optional(),
}).passthrough();
const Envelope = z.object({ data: z.unknown().optional(), errors: z.array(z.unknown()).max(50).optional() }).passthrough();
const IdentitySchema = z.object({
  viewer: z.object({ id: z.string().min(1).max(128) }),
  organization: z.object({ id: z.string().min(1).max(128), name: z.string().max(200) }),
});
const SessionSchema = z.object({ agentSessionCreateOnIssue: z.object({ success: z.literal(true), agentSession: z.object({ id: z.string().min(1).max(128) }) }) });
const UserEmailSchema = z.object({ user: z.object({ email: z.string().max(320).nullish() }).nullable() });
const UsersByEmailSchema = z.object({ users: z.object({ nodes: z.array(z.object({ id: z.string().min(1).max(128) })).max(2) }) });
const NamedUsersSchema = z.object({ users: z.object({ nodes: z.array(z.object({
  id: z.string().min(1).max(128), name: z.string().max(200).nullish(), displayName: z.string().max(200).nullish(),
})).max(2) }) });
const SessionUpdateSchema = z.object({ agentSessionUpdate: z.object({ success: z.literal(true) }) });
const ActivitySchema = z.object({ agentActivityCreate: z.object({ success: z.literal(true), agentActivity: z.object({ id: z.string().min(1).max(128) }) }) });

export function createLinearAgentApi(options: { clientId: string; clientSecret: string; fetchImpl?: typeof fetch; now?: () => Date }): LinearAgentApi {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => new Date());

  /** Reads at most `MAX_RESPONSE_BYTES`, cancelling the body as soon as it passes the limit. */
  async function readCapped(response: Response): Promise<string> {
    if (!response.body) return "";
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch((error: unknown) => console.warn("[factory-linear] body cancel failed", error instanceof Error ? error.name : "UnknownError"));
        throw new LinearApiError("invalid");
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  async function read(response: Response): Promise<unknown> {
    let text: string;
    try {
      text = await readCapped(response);
    } catch (error) {
      if (error instanceof LinearApiError) throw error;
      console.warn("[factory-linear] body read failed", error instanceof Error ? error.name : "UnknownError");
      throw new LinearApiError("unavailable");
    }
    try {
      return JSON.parse(text);
    } catch (error) {
      if (error instanceof SyntaxError) throw new LinearApiError("invalid");
      throw error;
    }
  }

  async function call(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(LINEAR_API_TIMEOUT_MS) });
    } catch (error) {
      console.warn("[factory-linear] request failed", error instanceof Error ? error.name : "UnknownError");
      throw new LinearApiError("unavailable");
    }
  }

  async function token(form: Record<string, string>): Promise<LinearTokenSet> {
    const response = await call(LINEAR_TOKEN, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: options.clientId, client_secret: options.clientSecret, ...form }).toString(),
    });
    if (response.status === 400 || response.status === 401) throw new LinearApiError("unauthorized");
    if (!response.ok) throw new LinearApiError("unavailable");
    const parsed = TokenSchema.safeParse(await read(response));
    if (!parsed.success) throw new LinearApiError("invalid");
    return {
      accessToken: parsed.data.access_token,
      refreshToken: parsed.data.refresh_token ?? null,
      expiresAt: parsed.data.expires_in ? new Date(now().getTime() + parsed.data.expires_in * 1000) : null,
    };
  }

  async function graphql<T>(accessToken: string, query: string, variables: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
    const response = await call(LINEAR_GRAPHQL, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    if (response.status === 401 || response.status === 403) throw new LinearApiError("unauthorized");
    if (!response.ok) throw new LinearApiError("unavailable");
    const envelope = Envelope.safeParse(await read(response));
    if (!envelope.success) throw new LinearApiError("invalid");
    if (envelope.data.errors?.length) {
      const authError = envelope.data.errors.some((error) => /AUTHENTICATION|FORBIDDEN/i.test(JSON.stringify(error).slice(0, 2000)));
      console.warn("[factory-linear] graphql errors", envelope.data.errors.length);
      throw new LinearApiError(authError ? "unauthorized" : "invalid");
    }
    const data = schema.safeParse(envelope.data.data);
    if (!data.success) throw new LinearApiError("invalid");
    return data.data;
  }

  return {
    exchangeCode: ({ code, redirectUri }) => token({ grant_type: "authorization_code", code, redirect_uri: redirectUri }),
    refresh: ({ refreshToken }) => token({ grant_type: "refresh_token", refresh_token: refreshToken }),
    async identity({ accessToken }) {
      const data = await graphql(accessToken, "query FactoryIdentity { viewer { id } organization { id name } }", {}, IdentitySchema);
      return { appUserId: data.viewer.id, organizationId: data.organization.id, organizationName: data.organization.name };
    },
    async createSessionOnIssue({ accessToken, issueId }) {
      const data = await graphql(accessToken,
        "mutation FactorySession($input: AgentSessionCreateOnIssue!) { agentSessionCreateOnIssue(input: $input) { success agentSession { id } } }",
        { input: { issueId } }, SessionSchema);
      return { sessionId: data.agentSessionCreateOnIssue.agentSession.id };
    },
    async createActivity({ accessToken, sessionId, activityId, kind, body }) {
      const content = kind === "action" ? { type: "action", action: "Working", parameter: body } : { type: kind, body };
      const data = await graphql(accessToken,
        "mutation FactoryActivity($input: AgentActivityCreateInput!) { agentActivityCreate(input: $input) { success agentActivity { id } } }",
        { input: { id: activityId, agentSessionId: sessionId, content } }, ActivitySchema);
      return { activityId: data.agentActivityCreate.agentActivity.id };
    },
    async userEmail({ accessToken, userId }) {
      const data = await graphql(accessToken, "query FactoryUserEmail($id: String!) { user(id: $id) { email } }", { id: userId }, UserEmailSchema);
      const email = data.user?.email?.trim().toLowerCase();
      return email && z.email().safeParse(email).success ? email : null;
    },
    async userIdForEmail({ accessToken, email }) {
      const data = await graphql(accessToken,
        "query FactoryUserByEmail($email: String!) { users(filter: { email: { eqIgnoreCase: $email } }, first: 2) { nodes { id } } }",
        { email }, UsersByEmailSchema);
      return data.users.nodes.length === 1 ? data.users.nodes[0]!.id : null;
    },
    async userForEmail({ accessToken, email }) {
      const data = await graphql(accessToken,
        "query FactoryNamedUserByEmail($email: String!) { users(filter: { email: { eqIgnoreCase: $email } }, first: 2) { nodes { id name displayName } } }",
        { email }, NamedUsersSchema);
      if (data.users.nodes.length !== 1) return null;
      const user = data.users.nodes[0]!;
      const name = (user.name?.trim() || user.displayName?.trim() || "Linear user").slice(0, 120);
      return { id: user.id, name };
    },
    async setSessionExternalUrl({ accessToken, sessionId, url, label }) {
      await graphql(accessToken,
        "mutation FactorySessionUrl($id: String!, $input: AgentSessionUpdateInput!) { agentSessionUpdate(id: $id, input: $input) { success } }",
        { id: sessionId, input: { externalUrls: [{ label, url }] } }, SessionUpdateSchema);
    },
  };
}
