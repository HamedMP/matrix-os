import { APP_FILES_BRIDGE_PATH, AppFileRequestSchema, appFileErrorBody } from "@matrix-os/contracts/app-files";
import {
  APP_GRANTS_PATH, APP_OS_CALL_PATH, APP_OS_DESCRIBE_OPERATION, APP_OS_OPERATIONS, APP_OS_SOCKET_PATH, APP_OS_VERSION,
  AppOsCallRequestSchema, AppOsClientFrameSchema, AppOsDescriptionSchema, AppOsGrantRequestSchema, AppOsInstallationSchema, AppOsServerFrameSchema, MAX_APP_OS_CALL_REQUEST_BYTES, MAX_APP_OS_CLIENT_FRAME_BYTES,
  appOsFailure, appOsScopeSatisfied, appOsUtf8Bytes, isAppOsOperationName, requiredAppOsScope,
  type AppOsCallReply, type AppOsClientFrame, type AppOsOperationName, type AppOsScope, type AppOsServerFrame,
} from "@matrix-os/contracts/app-os";

const RESULTS: Partial<Record<AppOsOperationName, unknown>> = {
  "permissions.request": { granted: true }, "kernel.submit": { accepted: true }, "terminal.tabs.list": { workspaces: [] },
};

/**
 * The gateway side of the App OS contract, in memory. Every request and frame
 * from the host goes through the real schemas, and so does every frame it
 * sends. A violation is kept in `violations`, which tests expect to be empty.
 */
export function createFakeAppOsGateway(initial: AppOsScope[] = []) {
  const held = new Set<AppOsScope>(initial);
  const violations: string[] = [];
  const requests: { method: string; path: string; prefix: string; body: unknown; init: RequestInit }[] = [];
  const sockets: FakeSocket[] = [];
  const state = {
    held, violations, requests, sockets,
    /** Calls, streams, grants and writes under `apps/` must name this one. Null: an app that cannot use the API. */
    installation: "a".repeat(64) as string | null,
    /** Described together with the installation. */
    name: "My Terminal" as string | undefined,
    /** Replaces the reply of `os.describe`. */
    onDescribe: null as null | (() => Response | Promise<Response>),
    describe(): Response {
      const operations = Object.keys(APP_OS_OPERATIONS).map((name) => ({ name, state: state.installation === null ? "denied" : "available" }));
      const result = { version: APP_OS_VERSION, operations, ...(state.installation ? { installation: state.installation, name: state.name } : {}) };
      return Response.json({ ok: true, result: AppOsDescriptionSchema.parse(result) });
    },
    /** Another app takes the place of this one. Its approvals are gone, and streams of the old one end. */
    replace(installation = "b".repeat(64)): void {
      state.installation = installation;
      held.clear();
      for (const socket of sockets) for (const id of socket.open) socket.push({ type: "closed", id, reason: "conflict" });
    },
    /** Replaces the reply of one call. */
    onCall: null as null | ((operation: string, input: unknown) => Response | AppOsCallReply | Promise<Response | AppOsCallReply> | undefined),
    /** Runs before a grant is saved. */
    onGrant: null as null | (() => Promise<void>),
    /** False: a grant is accepted, then revoked at once. */
    keepGrants: true,
    /** Streams of a newer gateway. They take any input and need no scope. */
    unknownStreams: new Set<string>(),
    answerReady: true,
    answerOpen: true,
    paths: (path: string) => requests.filter((request) => request.path.startsWith(path)),
    /** Calls of an app, without the host's own `os.describe`. */
    calls: () => requests.filter((request) => request.path === APP_OS_CALL_PATH)
      .map((request) => request.body as { app: string; operation: string; input: { context?: string }; installation?: string })
      .filter(({ operation }) => operation !== APP_OS_DESCRIBE_OPERATION),
    operations: (): string[] => state.calls().map(({ operation }) => operation),
    fetch: async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
      // The explicit-computer prefix of `/vm/<handle>` pages.
      const prefix = /^\/vm\/[^/]+/.exec(new URL(String(input)).pathname)?.[0] ?? "";
      const path = new URL(String(input)).pathname.slice(prefix.length);
      const method = init.method ?? "GET";
      const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      requests.push({ method, path, prefix, body, init });
      if (path === "/api/apps") return Response.json([{ name: "Stale catalog name", slug: "term", path: "/files/apps/term/index.html" }]);
      if (path.startsWith("/apps/")) return new Response("<html><head></head><body></body></html>");
      if (path === "/api/auth/ws-token") return Response.json({ token: "short-lived", expiresAt: Date.now() + 600_000 });
      if (path === APP_FILES_BRIDGE_PATH) {
        const file = AppFileRequestSchema.safeParse(body);
        if (!file.success) { violations.push("invalid file request"); return new Response(null, { status: 400 }); }
        const { input: wanted, installation } = file.data;
        if (wanted.kind !== "files.mkdir") return Response.json({ entries: [], truncated: false });
        const allowed = !wanted.path.startsWith("apps/") || (held.has("apps.write") && installation === state.installation);
        return allowed ? Response.json({ path: wanted.path }) : Response.json(appFileErrorBody("forbidden"), { status: 403 });
      }
      if (path !== APP_OS_CALL_PATH && !path.startsWith(APP_GRANTS_PATH)) return new Response(null, { status: 404 });
      if (!init.signal) violations.push(`${path} has no signal`);
      if (init.redirect !== "error") violations.push(`${path} follows redirects`);
      if (path === APP_GRANTS_PATH && method === "POST") {
        const grant = AppOsGrantRequestSchema.safeParse(body);
        if (!grant.success) { violations.push("invalid grant"); return new Response(null, { status: 400 }); }
        await state.onGrant?.();
        if (grant.data.installation !== state.installation) return Response.json(appOsFailure("conflict"));
        if (state.keepGrants) held.add(grant.data.scope);
        return Response.json({ ok: true, result: null });
      }
      if (path === APP_GRANTS_PATH && method === "GET") {
        return Response.json({ ok: true, result: { apps: held.size > 0 ? [{ app: "term", name: "My Terminal", scopes: [...held] }] : [] } });
      }
      if (path !== APP_OS_CALL_PATH || method !== "POST") return new Response(null, { status: 404 });
      const call = AppOsCallRequestSchema.safeParse(body);
      if (!call.success || appOsUtf8Bytes(String(init.body)) > MAX_APP_OS_CALL_REQUEST_BYTES) {
        violations.push("invalid call");
        return new Response(null, { status: 400 });
      }
      const { operation, input: value, installation } = call.data;
      if (operation === APP_OS_DESCRIBE_OPERATION) {
        const custom = await state.onDescribe?.();
        if (custom) return custom;
        if (installation !== undefined && state.installation !== null && installation !== state.installation) return Response.json(appOsFailure("conflict"));
        return state.describe();
      }
      const custom = await state.onCall?.(operation, value);
      if (custom) return custom instanceof Response ? custom : Response.json(custom);
      if (!isAppOsOperationName(operation)) return Response.json(appOsFailure("not_found"));
      if (!APP_OS_OPERATIONS[operation].input.safeParse(value).success) return Response.json(appOsFailure("invalid_request"));
      if (state.installation === null) return Response.json(appOsFailure("denied"));
      if (installation !== state.installation) return Response.json(appOsFailure("conflict"));
      const scope = requiredAppOsScope(operation, value);
      if (operation !== "terminal.tabs.list" && !appOsScopeSatisfied([...held], scope)) {
        return Response.json(appOsFailure("approval_required", scope, state.installation));
      }
      return Response.json({ ok: true, result: RESULTS[operation] });
    },
  };

  class FakeSocket {
    static readonly OPEN = 1;
    readyState = 0;
    bufferedAmount = 0;
    /** True: the connection takes nothing, so what the host sends stays in its buffer. */
    stalled = false;
    drain(): void { this.bufferedAmount = 0; }
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readonly url: URL;
    readonly frames: AppOsClientFrame[] = [];
    private readonly refused = new Set<string>();
    constructor(url: string | URL, readonly options?: { headers?: Record<string, string> } | string[]) {
      this.url = new URL(url);
      if (!this.url.pathname.endsWith(APP_OS_SOCKET_PATH) || !this.url.searchParams.get("app")
        || !AppOsInstallationSchema.safeParse(this.url.searchParams.get("installation")).success) violations.push("invalid socket url");
      sockets.push(this);
      queueMicrotask(() => {
        this.readyState = 1;
        if (state.answerReady) this.push({ type: "ready" });
      });
    }
    /** Streams the host still has open here. */
    get open(): string[] {
      const ids = new Set<string>();
      for (const frame of this.frames) {
        if (frame.type === "open" && !this.refused.has(frame.id)) ids.add(frame.id);
        if (frame.type === "close") ids.delete(frame.id);
      }
      return [...ids];
    }
    send(text: string): void {
      if (this.stalled) this.bufferedAmount += appOsUtf8Bytes(text);
      const frame = AppOsClientFrameSchema.safeParse(JSON.parse(text));
      if (!frame.success || appOsUtf8Bytes(text) > MAX_APP_OS_CLIENT_FRAME_BYTES || this.readyState !== 1) {
        violations.push(`invalid client frame ${text.slice(0, 80)}`);
        return;
      }
      this.frames.push(frame.data);
      if (frame.data.type === "ping") this.push({ type: "pong" });
      if (frame.data.type !== "open" || !state.answerOpen) return;
      const { id, operation, input } = frame.data;
      if (state.unknownStreams.has(operation)) { this.push({ type: "opened", id }); return; }
      if (!isAppOsOperationName(operation) || !APP_OS_OPERATIONS[operation].input.safeParse(input).success) violations.push("invalid open");
      if (this.url.searchParams.get("installation") !== state.installation) {
        this.refused.add(id);
        this.push({ type: "error", id, error: appOsFailure("conflict").error });
        return;
      }
      const scope = isAppOsOperationName(operation) ? requiredAppOsScope(operation, input) : "terminal.control";
      const allowed = scope === "terminal.list" || appOsScopeSatisfied([...held], scope);
      if (!allowed) this.refused.add(id);
      this.push(allowed ? { type: "opened", id } : { type: "error", id, error: appOsFailure("approval_required", scope, state.installation!).error });
    }
    /** Sends a frame the real contract allows. */
    push(frame: AppOsServerFrame): void {
      const parsed = AppOsServerFrameSchema.safeParse(frame);
      if (!parsed.success) violations.push(`invalid server frame ${frame.type}`);
      this.raw(JSON.stringify(frame));
    }
    raw(data: unknown): void { queueMicrotask(() => { if (this.readyState === 1) this.onmessage?.({ data }); }); }
    close(): void {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.onclose?.();
    }
  }
  return Object.assign(state, { WebSocket: FakeSocket });
}
