import { notificationPreferencesRequest } from "@/lib/notification-preferences-client";
import { formatAuthorizationHeader } from "@/lib/authorization";
import type { NotificationPreferences } from "@matrix-os/contracts/notifications";
import { MatrixComputerHandleSchema, MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import { HOSTED_GATEWAY_URL, isMatrixHostedHostname } from "@/lib/hosted-origin";
import {
  isSafeSessionId,
  parseTerminalSessions,
  type MobileTerminalSession,
} from "@/lib/terminal-state";
import {
  githubDeveloperSetup,
  getGithubDeveloperStatus as getGithubDeveloperStatusRequest,
  type GithubDeveloperStatusResult,
} from "@/lib/github-developer-access";
import { logMobileCodingAgentWarning } from "@/lib/coding-agent-diagnostics";
import { twoWordShellSessionName } from "@/lib/shell-session-names";
import { combineAbortSignals, fetchWithRuntimeWake, RUNTIME_WAKE_ATTEMPT_TIMEOUT_MS, RUNTIME_WAKE_ERROR_CODES } from "@matrix-os/contracts/runtime-lifecycle";
import { createRequestTimeout, runtimeWakeTracker, type RuntimeWakeHandler, type RuntimeWakeTracker } from "@/lib/requests/http";

export type { RuntimeWakeEvent } from "@/lib/requests/http";

export type ConnectionState = "disconnected" | "connecting" | "connected" | "error";

/** Canonical hosted platform origin; `/vm/<handle>` computer routes share it. */
const HOSTED_PLATFORM_ORIGIN = HOSTED_GATEWAY_URL;

export type ServerMessage =
  | { type: "kernel:init"; sessionId: string }
  | { type: "kernel:text"; text: string }
  | { type: "kernel:tool_start"; tool: string }
  | { type: "kernel:tool_end" }
  | { type: "kernel:result"; data: unknown }
  | { type: "kernel:error"; message: string }
  | { type: "file:change"; path: string; event: string }
  | { type: "task:created"; task: { id: string; type: string; status: string; input: string } }
  | { type: "task:updated"; taskId: string; status: string }
  | { type: "session:switched"; sessionId: string }
  | { type: "approval:request"; id: string; toolName: string; args: unknown; timeout: number };

export interface MatrixAppEntry {
  name: string;
  description?: string;
  icon?: string;
  category?: string;
  author?: string;
  version?: string;
  slug?: string;
  runtime?: "static" | "vite" | "node";
  runtimeState?: {
    status?: string;
    [key: string]: unknown;
  };
  launchUrl?: string;
  file: string;
  path: string;
}

export interface MatrixAppManifestResponse {
  manifest?: {
    name?: string;
    description?: string;
    icon?: string;
    category?: string;
    version?: string;
    runtime?: string;
    runtimeVersion?: string;
    [key: string]: unknown;
  };
  runtimeState?: {
    status?: string;
    [key: string]: unknown;
  };
  distributionStatus?: {
    status?: string;
    [key: string]: unknown;
  };
}

type ClientMessage =
  | { type: "message"; text: string; sessionId?: string }
  | { type: "switch_session"; sessionId: string }
  | { type: "approval_response"; id: string; approved: boolean };

type MessageHandler = (msg: ServerMessage) => void;
type StateHandler = (state: ConnectionState) => void;
type TokenProvider = () => Promise<string | null>;
type TokenSource = string | TokenProvider;
type ReactNativeWebSocketConstructor = new (
  url: string,
  protocols?: string | string[],
  options?: { headers?: Record<string, string> },
) => WebSocket;

const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 30000;
export const DEFAULT_GATEWAY_FETCH_TIMEOUT_MS = RUNTIME_WAKE_ATTEMPT_TIMEOUT_MS;
const SECURE_TOKEN_TRANSPORT_ERROR =
  "Matrix OS Cloud requires HTTPS/WSS.";
const CLEARTEXT_HOST_ERROR =
  "Self-hosted gateways with saved credentials require HTTPS/WSS unless they are local.";

function logGatewayStatusWarning(scope: string, status: number): void {
  logMobileCodingAgentWarning(scope, `status ${status}`);
}

function logGatewayCatchWarning(scope: string, err: unknown): void {
  const reason = err instanceof Error && err.name === "AbortError" ? "aborted" : err;
  logMobileCodingAgentWarning(scope, reason);
}

function logGatewayWarning(scope: string, detail: unknown): void {
  logMobileCodingAgentWarning(scope, detail);
}

async function readGatewayErrorCode(res: Response): Promise<string | null> {
  try {
    const data = await res.clone().json() as { error?: { code?: unknown } };
    return typeof data.error?.code === "string" ? data.error.code : null;
  } catch (err: unknown) {
    logGatewayCatchWarning("failed to read gateway error code", err);
    return null;
  }
}

async function isSessionExistsResponse(res: Response): Promise<boolean> {
  return res.status === 409 && await readGatewayErrorCode(res) === "session_exists";
}

export class GatewayClient {
  private ws: WebSocket | null = null;
  private baseUrl: string;
  /** Routing query (without `?`) carried by the base URL, e.g. `runtime=<slot>`. */
  private baseQuery: string;
  private token: string | undefined;
  private tokenProvider: TokenProvider | undefined;
  private wsToken: string | undefined;
  private wsTokenExpiresAt = 0;
  private state: ConnectionState = "disconnected";
  private messageHandlers = new Set<MessageHandler>();
  private stateHandlers = new Set<StateHandler>();
  private runtimeWake: RuntimeWakeTracker = runtimeWakeTracker;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private shouldReconnect = false;

  constructor(baseUrl: string, token?: TokenSource, wsToken?: string) {
    // A routed computer URL may carry a routing query (e.g. `/vm/<handle>?runtime=<slot>`).
    // Split it off so path joins stay valid, and re-apply it to every request URL.
    const trimmed = baseUrl.replace(/\/+$/, "");
    const queryIndex = trimmed.indexOf("?");
    this.baseUrl = queryIndex === -1 ? trimmed : trimmed.slice(0, queryIndex).replace(/\/+$/, "");
    this.baseQuery = queryIndex === -1 ? "" : trimmed.slice(queryIndex + 1);
    if (token || wsToken) {
      assertSecureTokenTransport(this.baseUrl);
    }
    if (typeof token === "function") {
      this.tokenProvider = token;
    } else {
      this.token = token;
    }
    this.wsToken = wsToken;
  }

  get connectionState(): ConnectionState {
    return this.state;
  }

  get httpUrl(): string {
    return this.baseUrl.replace(/^ws/, "http");
  }

  /**
   * Current auth credential for asset GETs the fetch wrapper can't reach,
   * e.g. <Image> loads of authenticated `/icons/*` URLs. Refreshes via the
   * token provider so callers get a non-expired token.
   */
  async getAuthToken(): Promise<string | undefined> {
    return this.refreshAuthToken();
  }

  async getAuthorizationHeader(): Promise<string | undefined> {
    const token = await this.refreshAuthToken();
    return formatAuthorizationHeader(token);
  }

  /** Re-applies the base routing query (e.g. `runtime=<slot>`) to a joined URL. */
  private withBaseQuery(url: string): string {
    if (!this.baseQuery) return url;
    return `${url}${url.includes("?") ? "&" : "?"}${this.baseQuery}`;
  }

  /**
   * Hosted computers route HTTP through `/vm/<handle>` path prefixes, but the
   * platform terminates WebSocket upgrades (and issues ws tokens) on the
   * canonical origin, resolving the machine from identity + `runtime` query.
   * Returns the platform origin for hosted routed bases, null otherwise.
   */
  private get hostedPlatformOrigin(): string | null {
    return this.baseUrl.startsWith(`${HOSTED_PLATFORM_ORIGIN}/vm/`) ? HOSTED_PLATFORM_ORIGIN : null;
  }

  private get wsBaseUrl(): string {
    return (this.hostedPlatformOrigin ?? this.baseUrl).replace(/^http/, "ws");
  }

  get wsUrl(): string {
    return this.withBaseQuery(`${this.wsBaseUrl}/ws`);
  }

  get terminalWsUrl(): string {
    return this.withBaseQuery(`${this.wsBaseUrl}/ws/terminal/tab`);
  }

  /** Presence pins both requests to the inventory slot, even when the primary has no routing query. */
  async getTerminalEventsUrl(target: { handle: string; slot: string }, signal?: AbortSignal): Promise<string | null> {
    const origin = this.hostedPlatformOrigin;
    if (!origin) {
      await this.refreshAuthToken();
      return this.withBaseQuery(`${this.wsBaseUrl}/ws/terminal/events`);
    }
    const { handle, slot } = target;
    if (!MatrixComputerHandleSchema.safeParse(handle).success || !MatrixComputerRuntimeSlotSchema.safeParse(slot).success) return null;
    const authorization = await this.getAuthorizationHeader();
    if (!authorization?.startsWith("Bearer ") || signal?.aborted) return null;

    const path = `/vm/${handle}/~runtime/${slot}`;
    const timeout = createRequestTimeout(10_000);
    const combined = signal ? combineAbortSignals(signal, timeout.signal) : null;
    try {
      const response = await fetch(`${origin}${path}/api/auth/ws-token`, {
        headers: { Authorization: authorization, Accept: "application/json" },
        credentials: "omit",
        redirect: "error",
        signal: combined?.signal ?? timeout.signal,
      });
      if (!response.ok) return null;
      const payload = (await response.json()) as { token?: unknown } | null;
      if (typeof payload?.token !== "string" || payload.token.length === 0 || payload.token.length > 8_192) return null;
      const url = new URL(`${this.wsBaseUrl}${path}/ws/terminal/events`);
      url.searchParams.set("token", payload.token);
      return url.toString();
    } finally {
      timeout.cancel();
      combined?.dispose();
    }
  }

  openTerminalEventsWebSocket(url: string): WebSocket {
    const WebSocketWithOptions = WebSocket as unknown as ReactNativeWebSocketConstructor;
    const authorization = this.hostedPlatformOrigin ? undefined : formatAuthorizationHeader(this.token);
    return new WebSocketWithOptions(url, [], authorization ? { headers: { Authorization: authorization } } : undefined);
  }

  setWebSocketToken(token: string | null, expiresAt?: number): void {
    const previous = this.wsToken;
    if (token) {
      assertSecureTokenTransport(this.baseUrl);
    }
    this.wsToken = token ?? undefined;
    if (!token) {
      this.wsTokenExpiresAt = 0;
      return;
    }
    if (typeof expiresAt === "number" && Number.isFinite(expiresAt)) {
      this.wsTokenExpiresAt = expiresAt;
      return;
    }
    if (previous !== token && !this.wsTokenExpiresAt) {
      this.wsTokenExpiresAt = Date.now() + 240_000;
    }
  }

  private setState(state: ConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    for (const handler of this.stateHandlers) {
      handler(state);
    }
  }

  onMessage(handler: MessageHandler): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  onStateChange(handler: StateHandler): () => void {
    this.stateHandlers.add(handler);
    return () => this.stateHandlers.delete(handler);
  }

  /** True once a request has waited at least 3 s for the computer to wake. */
  get isWakeNoticeVisible(): boolean {
    return this.runtimeWake.isNoticeVisible;
  }

  onRuntimeWake(handler: RuntimeWakeHandler): () => void {
    return this.runtimeWake.subscribe(handler);
  }

  connect(): void {
    if (this.state === "connected" || this.state === "connecting") return;

    this.shouldReconnect = true;
    this.setState("connecting");

    const upgradeToken = this.wsToken;
    const authorization = formatAuthorizationHeader(this.token);
    const wsUrl = upgradeToken
      ? appendQuery(this.wsUrl, `token=${encodeURIComponent(upgradeToken)}`)
      : this.wsUrl;

    const WebSocketWithOptions = WebSocket as unknown as ReactNativeWebSocketConstructor;
    this.ws = new WebSocketWithOptions(
      wsUrl,
      [],
      authorization
        ? { headers: { Authorization: authorization } }
        : undefined,
    );

    this.ws.onopen = () => {
      this.reconnectAttempts = 0;
      this.setState("connected");
    };

    this.ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data) as ServerMessage;
        for (const handler of this.messageHandlers) {
          handler(msg);
        }
      } catch {
        // ignore malformed messages
      }
    };

    this.ws.onclose = (evt) => {
      const closeEvent = evt as CloseEvent;
      logGatewayWarning("websocket closed", `code ${closeEvent.code}${closeEvent.reason ? ` ${closeEvent.reason}` : ""}`);
      this.ws = null;
      this.setState("disconnected");
      this.scheduleReconnect();
    };

    this.ws.onerror = () => {
      this.setState("error");
      this.ws?.close();
    };
  }

  disconnect(): void {
    this.shouldReconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
    this.setState("disconnected");
  }

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  send(msg: ClientMessage): boolean {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }

  sendMessage(text: string, sessionId?: string): boolean {
    return this.send({ type: "message", text, sessionId });
  }

  switchSession(sessionId: string): void {
    this.send({ type: "switch_session", sessionId });
  }

  respondToApproval(id: string, approved: boolean): void {
    this.send({ type: "approval_response", id, approved });
  }

  private scheduleReconnect(): void {
    if (!this.shouldReconnect) return;

    const delay = Math.min(
      RECONNECT_BASE_MS * Math.pow(2, this.reconnectAttempts),
      RECONNECT_MAX_MS,
    );
    this.reconnectAttempts++;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.refreshWebSocketTokenForReconnect()
        .catch((err: unknown) => {
          logGatewayCatchWarning("websocket token refresh before reconnect failed", err);
        })
        .finally(() => this.connect());
    }, delay);
  }

  private async refreshAuthToken(): Promise<string | undefined> {
    if (!this.tokenProvider) return this.token;
    try {
      const nextToken = await this.tokenProvider();
      this.token = nextToken ?? undefined;
    } catch (err: unknown) {
      logGatewayCatchWarning("Clerk session token refresh failed", err);
      this.token = undefined;
    }
    return this.token;
  }

  private async authHeaders(): Promise<Record<string, string>> {
    const token = await this.refreshAuthToken();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    const authorization = formatAuthorizationHeader(token);
    if (authorization) {
      headers["Authorization"] = authorization;
    }
    return headers;
  }

  private async fetchGateway(path: string, init: RequestInit = {}): Promise<Response> {
    return this.fetchAbsolute(this.withBaseQuery(`${this.httpUrl}${path}`), init);
  }

  /** Platform-owned routes (e.g. ws-token) live on the canonical origin, not the `/vm/` prefix. */
  private async fetchPlatform(path: string, init: RequestInit = {}): Promise<Response> {
    const base = this.hostedPlatformOrigin ?? this.httpUrl;
    return this.fetchAbsolute(this.withBaseQuery(`${base}${path}`), init);
  }

  /**
   * Waits for a sleeping computer: a 503 wake response is retried per the
   * shared policy (`@matrix-os/contracts/runtime-lifecycle`), each attempt with
   * fresh auth headers and its own timeout. Mutating requests are retried
   * only when the platform answered with `runtimeState`, which it sends
   * before proxying. When retrying stops, the last response is returned
   * unchanged (callers already treat a 503 as failure) and a `failed`
   * event carries the typed reason to the UI.
   */
  private async fetchAbsolute(url: string, init: RequestInit = {}, waitSignal?: AbortSignal): Promise<Response> {
    let waiting = false;
    // `waitSignal` cancels the whole wait (attempts and the pauses between them) while each attempt keeps its own timeout.
    const disposers: Array<() => void> = [];
    const attemptSignal = (): AbortSignal | undefined => {
      if (init.signal) return init.signal;
      const timeout = createTimeoutSignal(DEFAULT_GATEWAY_FETCH_TIMEOUT_MS);
      if (!waitSignal) return timeout;
      const combined = combineAbortSignals(waitSignal, timeout);
      disposers.push(combined.dispose);
      return combined.signal;
    };
    try {
      const { response, exhausted } = await fetchWithRuntimeWake(
        async () => fetch(url, {
          ...init,
          headers: {
            ...(await this.authHeaders()),
            ...(init.headers as Record<string, string> | undefined),
          },
          signal: attemptSignal(),
        }),
        {
          method: init.method,
          signal: init.signal ?? waitSignal,
          onWaiting: () => {
            if (waiting) return;
            waiting = true;
            this.runtimeWake.begin();
          },
        },
      );
      if (waiting) {
        waiting = false;
        this.runtimeWake.end();
      }
      if (exhausted) this.runtimeWake.fail(RUNTIME_WAKE_ERROR_CODES[exhausted.kind]);
      return response;
    } finally {
      if (waiting) this.runtimeWake.end();
      for (const dispose of disposers) dispose();
    }
  }

  /**
   * Resolves once the computer answers (or the wake budget runs out). A
   * React Native WebSocket cannot read the status of a refused upgrade, so
   * reconnects wait on this wake-aware HTTP probe first.
   */
  async waitForRuntimeAwake(signal?: AbortSignal): Promise<boolean> {
    try {
      const res = await this.fetchAbsolute(this.withBaseQuery(`${this.httpUrl}/health`), {}, signal);
      return res.ok;
    } catch (err: unknown) {
      logGatewayCatchWarning("runtime wake probe unavailable", err);
      return false;
    }
  }

  openTerminalWebSocket(
    token?: string | null,
    terminalRefKey?: string,
    fromSeq?: number,
    ownership: "exclusive" | "observe" = "exclusive",
  ): WebSocket {
    if (token || this.token) {
      assertSecureTokenTransport(this.baseUrl);
    }
    const params = new URLSearchParams();
    const [workspaceId, tabId] = terminalRefKey?.split(":") ?? [];
    if (workspaceId) params.set("workspaceId", workspaceId);
    if (tabId) params.set("tabId", tabId);
    params.set("client", "mobile");
    params.set("inputCapability", "binary-input-v1");
    params.set("lease", ownership);
    if (typeof fromSeq === "number" && Number.isFinite(fromSeq)) params.set("fromSeq", String(fromSeq));
    if (token) params.set("token", token);
    const query = params.toString();
    const wsUrl = query ? appendQuery(this.terminalWsUrl, query) : this.terminalWsUrl;
    const WebSocketWithOptions = WebSocket as unknown as ReactNativeWebSocketConstructor;
    const authorization = formatAuthorizationHeader(this.token);
    return new WebSocketWithOptions(
      wsUrl,
      [],
      authorization
        ? { headers: { Authorization: authorization } }
        : undefined,
    );
  }

  async getWsToken(): Promise<string | null> {
    try {
      const res = await this.fetchPlatform("/api/auth/ws-token");
      if (!res.ok) {
        logGatewayStatusWarning("/api/auth/ws-token unavailable", res.status);
        return null;
      }
      const data = (await res.json()) as { token?: unknown; expiresAt?: unknown };
      if (data.token == null) return null;
      if (typeof data.token !== "string") {
        logGatewayWarning("/api/auth/ws-token returned invalid token", "invalid payload");
        return null;
      }
      this.setWebSocketToken(data.token, typeof data.expiresAt === "number" ? data.expiresAt : undefined);
      return data.token;
    } catch {
      logGatewayWarning("/api/auth/ws-token network error", "unavailable");
      return null;
    }
  }

  private async refreshWebSocketTokenForReconnect(): Promise<void> {
    if (!this.token && !this.tokenProvider) return;
    if (!this.wsToken || !this.wsTokenExpiresAt || Date.now() + 30_000 >= this.wsTokenExpiresAt) {
      if (this.wsTokenExpiresAt && Date.now() + 30_000 >= this.wsTokenExpiresAt) {
        this.setWebSocketToken(null);
      }
      await this.getWsToken();
    }
  }

  async getTasks(status?: string): Promise<unknown[]> {
    const url = status
      ? `/api/tasks?status=${encodeURIComponent(status)}`
      : "/api/tasks";
    const res = await this.fetchGateway(url);
    return res.json();
  }

  async createTask(input: string, type = "todo"): Promise<unknown> {
    const res = await this.fetchGateway("/api/tasks", {
      method: "POST",
      body: JSON.stringify({ input, type }),
    });
    return res.json();
  }

  async getMessages(sessionId?: string, before?: number, limit = 20): Promise<unknown[]> {
    const params = new URLSearchParams();
    if (sessionId) params.set("sessionId", sessionId);
    if (before) params.set("before", String(before));
    params.set("limit", String(limit));
    const res = await this.fetchGateway(`/api/messages?${params}`);
    if (!res.ok) return [];
    // `/api/messages` is owned by the messaging bridge on newer gateways and
    // no longer returns a chat-history array; treat any non-array body as
    // "no older history" instead of crashing history pagination.
    const body: unknown = await res.json();
    return Array.isArray(body) ? body : [];
  }

  async getTerminalSessions(): Promise<MobileTerminalSession[]> {
    try {
      const res = await this.fetchGateway("/api/terminal/workspaces");
      if (!res.ok) {
        await res.text().catch((err: unknown) => {
          logGatewayCatchWarning("failed to read terminal workspace error body", err);
          return "";
        });
        logGatewayStatusWarning("terminal workspaces unavailable", res.status);
        return [];
      }
      const body = (await res.json()) as { workspaces?: unknown };
      return parseTerminalSessions(body?.workspaces ?? body);
    } catch (err: unknown) {
      logGatewayCatchWarning("terminal workspaces unavailable", err);
      return [];
    }
  }

  getNotificationPreferences() {
    return notificationPreferencesRequest((path, init) => this.fetchGateway(path, init));
  }

  updateNotificationPreferences(preferences: NotificationPreferences) {
    return notificationPreferencesRequest((path, init) => this.fetchGateway(path, init), preferences);
  }

  /** Create a main-workspace terminal tab and return its serialized TerminalRef. */
  async createTerminalSession(): Promise<string | null> {
    const name = twoWordShellSessionName();
    try {
      const ensured = await this.fetchGateway("/api/terminal/workspaces/ensure", {
        method: "POST",
        body: "{}",
        headers: { "Content-Type": "application/json" },
      });
      if (!ensured.ok) return null;
      const ensuredBody = (await ensured.json().catch((err: unknown) => {
        logGatewayCatchWarning("terminal workspace ensure returned invalid JSON", err);
        return null;
      })) as { workspace?: { id?: unknown } } | null;
      const workspaceId = typeof ensuredBody?.workspace?.id === "string" ? ensuredBody.workspace.id : "";
      if (!/^tws_[0-9a-f]{32}$/.test(workspaceId)) return null;
      const res = await this.fetchGateway(`/api/terminal/workspaces/${workspaceId}/tabs`, {
        method: "POST",
        body: JSON.stringify({ name, cwd: "projects" }),
        headers: { "Content-Type": "application/json" },
      });
      if (!res.ok) {
        await res.text().catch((err: unknown) => {
          logGatewayCatchWarning("failed to read terminal tab create error body", err);
          return "";
        });
        logGatewayStatusWarning("terminal tab create failed", res.status);
        return null;
      }
      const body = (await res.json().catch((err: unknown) => {
        logGatewayCatchWarning("terminal tab create returned invalid JSON", err);
        return null;
      })) as { tab?: { id?: unknown } } | null;
      const tabId = typeof body?.tab?.id === "string" ? body.tab.id : "";
      const created = `${workspaceId}:${tabId}`;
      return isSafeSessionId(created) ? created : null;
    } catch (err: unknown) {
      logGatewayCatchWarning("terminal tab create unavailable", err);
      return null;
    }
  }

  async getGithubDeveloperStatus(): Promise<GithubDeveloperStatusResult> {
    return getGithubDeveloperStatusRequest((path, init) => this.fetchGateway(path, init));
  }

  async startGithubDeveloperSetup() {
    return githubDeveloperSetup((path, init) => this.fetchGateway(path, init), "start");
  }

  async getGithubDeveloperSetup(id: string, signal?: AbortSignal) {
    return githubDeveloperSetup((path, init) => this.fetchGateway(path, init), "get", id, signal);
  }

  async cancelGithubDeveloperSetup(id: string) {
    return githubDeveloperSetup((path, init) => this.fetchGateway(path, init), "cancel", id);
  }

  async deleteTerminalSession(refKey: string): Promise<boolean> {
    if (!isSafeSessionId(refKey)) return false;
    const [workspaceId, tabId] = refKey.split(":");
    try {
      const res = await this.fetchGateway(
        `/api/terminal/workspaces/${workspaceId}/tabs/${tabId}`,
        { method: "DELETE" },
      );
      if (res.ok || res.status === 404) return true;
      logGatewayStatusWarning("terminal tab delete unavailable", res.status);
      return false;
    } catch (err: unknown) {
      logGatewayCatchWarning("terminal tab delete unavailable", err);
      return false;
    }
  }

  /**
   * Authenticated GET against an owner file-browser API path (`/api/files/*`,
   * `/api/projects`). The caller builds the full path + query; auth headers, the
   * base routing query, and the default timeout are applied here. Parsing lives
   * in `lib/matrix-files.ts` so this only exposes a bounded read surface.
   */
  async fetchOwnerFilesApi(path: string): Promise<Response> {
    return this.fetchGateway(path);
  }

  /**
   * Authenticated GET of a raw owner home file (`/files/<rel-path>`). Path
   * segments are URL-encoded while directory separators are preserved.
   */
  async fetchOwnerHomeFile(relPath: string, init: RequestInit = {}): Promise<Response> {
    return this.fetchGateway(`/files/${encodeHomeFilePath(relPath)}`, init);
  }

  /**
   * Absolute, base-query-aware URL for a raw owner home file. Used for
   * authenticated `<Image>` loads that carry the Authorization header via
   * `getAuthorizationHeader()` and cannot go through the fetch wrapper.
   */
  homeFileUrl(relPath: string): string {
    return this.withBaseQuery(`${this.httpUrl}/files/${encodeHomeFilePath(relPath)}`);
  }
}

/** Encodes each path segment while preserving `/` separators. */
export function encodeHomeFilePath(relPath: string): string {
  return relPath
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function appendQuery(url: string, query: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}${query}`;
}

export function createTimeoutSignal(timeoutMs: number): AbortSignal | undefined {
  const timeout = (AbortSignal as { timeout?: (milliseconds: number) => AbortSignal }).timeout;
  if (typeof timeout === "function") {
    return timeout(timeoutMs);
  }

  if (typeof AbortController === "undefined") {
    return undefined;
  }

  const controller = new AbortController();
  setTimeout(() => controller.abort(), timeoutMs);
  return controller.signal;
}

export function assertSecureTokenTransport(baseUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error("Gateway URL is invalid.");
  }

  if (parsed.protocol === "https:" || parsed.protocol === "wss:") {
    return;
  }

  if (
    (parsed.protocol === "http:" || parsed.protocol === "ws:")
    && isCleartextSelfHostedHost(parsed.hostname)
  ) {
    return;
  }

  if (parsed.protocol === "http:" || parsed.protocol === "ws:") {
    throw new Error(isMatrixCloudHost(parsed.hostname) ? SECURE_TOKEN_TRANSPORT_ERROR : CLEARTEXT_HOST_ERROR);
  }

  throw new Error(SECURE_TOKEN_TRANSPORT_ERROR);
}

function isMatrixCloudHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  return isMatrixHostedHostname(host);
}

function isCleartextSelfHostedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  if (host === "localhost" || host === "::1" || host === "0:0:0:0:0:0:0:1") {
    return true;
  }

  const octets = host.split(".").map((part) => Number(part));
  if (octets.length === 4 && octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255)) {
    const [first = -1, second = -1] = octets;
    return first === 10 ||
      first === 127 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 169 && second === 254) ||
      (first === 192 && second === 168);
  }

  return host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:");
}
