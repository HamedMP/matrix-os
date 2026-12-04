import { Hono, type Context } from "hono";
import { vi } from "vitest";
import type { TerminalWorkspace } from "@matrix-os/contracts";
import { authMiddleware } from "../../../packages/gateway/src/auth";
import { buildPlatformVerificationToken } from "../../../packages/platform/src/platform-token";
import { buildPlatformUserProof } from "../../../packages/platform/src/session-routing-websocket";
import { issueSyncJwt } from "../../../packages/platform/src/sync-jwt";
import { installationOf } from "./helpers";
import { registerAppOs, type AppOsDeps, type AppOsStreamDeps } from "../../../packages/gateway/src/server/app-os-routes";

const HANDLE = "owner";
const PLATFORM_SECRET = "app-os-platform-secret";
export const TOKEN = buildPlatformVerificationToken(HANDLE, PLATFORM_SECRET);
export const OWNER = "user_owner";
const JWT_SECRET = "app-os-jwt-secret-0123456789abcdef0123456789abcdef";

/** The environment of a Matrix-managed computer. Callers override one fact at a time. */
export function stubManagedEnv(overrides: Record<string, string | undefined> = {}): void {
  const env: Record<string, string | undefined> = {
    NODE_ENV: "production", MATRIX_USER_ID: OWNER, MATRIX_CLERK_USER_ID: OWNER, MATRIX_AUTH_TOKEN: TOKEN,
    MATRIX_HANDLE: HANDLE, MATRIX_RUNTIME_SLOT: undefined, MATRIX_SELF_HOSTED: undefined, MATRIX_PREVIEW_RUNTIME: undefined,
    MATRIX_AUTH_ALLOW_INSECURE_DEV: undefined, PLATFORM_JWT_SECRET: JWT_SECRET, PLATFORM_JWT_PUBLIC_KEY: undefined,
    ...overrides,
  };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
}

/** What the platform adds for Web, Electron Desktop and Native Mobile sessions. */
export function platformHeaders(userId = OWNER): Record<string, string> {
  return {
    authorization: `Bearer ${TOKEN}`,
    "x-platform-user-id": userId,
    "x-platform-verified": buildPlatformUserProof(HANDLE, userId, PLATFORM_SECRET),
  };
}

export async function jwtHeaders(userId = OWNER): Promise<Record<string, string>> {
  const { token } = await issueSyncJwt({ secret: JWT_SECRET, clerkUserId: userId, handle: HANDLE, gatewayUrl: "https://app.matrix-os.com" });
  return { authorization: `Bearer ${token}` };
}

export function createGateway(home: string, { streams = false, ...deps }: Partial<AppOsDeps> & { streams?: boolean } = {}, auth: {
  token?: string | undefined; options?: Parameters<typeof authMiddleware>[1];
} = { token: TOKEN }) {
  const app = new Hono();
  app.use("*", authMiddleware(auth.token, auth.options));
  const handle = registerAppOs(app, {
    homePath: home, terminalOwnerIds: [OWNER], terminal: { listWorkspaces: async () => [] }, ...deps,
  });
  if (streams) handle.registerStreams(streamDeps(home));
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = platformHeaders(), env?: object) =>
    app.request(path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    }, env);
  return {
    app, handle, send,
    /** Approves as a host does. `identity` differs from `app` when that is an alias. */
    grant: async (appName: string, scope: string, identity = appName) =>
      send("POST", "/api/app-grants", { app: appName, scope, installation: await installationOf(home, identity) }),
    /** Calls as the window of the app that is installed now. `identity` differs from `app` when that is an alias. */
    call: async (operation: string, input: unknown = {}, appName = "term", headers?: Record<string, string>, identity = appName) =>
      send("POST", "/api/app-os/call", {
        app: appName, operation, input,
        ...(operation === "os.describe" ? {} : { installation: await installationOf(home, identity) }),
      }, headers),
  };
}

/** Terminal services of the right shape, for tests that open no stream. */
export function streamDeps(home: string, overrides: Partial<AppOsStreamDeps> = {}): AppOsStreamDeps {
  return {
    upgradeWebSocket: (() => async (context: Context) => context.text("upgraded")) as never,
    terminalEvents: { subscribe: () => { throw new Error("not used"); } },
    terminal: { homePath: home, terminalWorkspaceRuntime: {}, terminalLiveOwnership: {}, workspaceSessionRuntimeBridge: {},
      terminalWorkspaceProjectAdmission: {}, terminalRuntimeOwnerIds: [OWNER], chatRepository: null, telemetry: {} } as never,
    ...overrides,
  };
}

const NOW = "2026-12-02T10:00:00.000Z";
export const WORKSPACE_ID = `tws_${"a".repeat(32)}`;
export const HERDR_WORKSPACE_ID = "tws_00000000000000000000006865726472";
export function workspace(id: string, tabs: Array<{ id: string; name: string; accessScope?: "owner" | "chat" }>): TerminalWorkspace {
  return {
    id, scope: "main", canonicalSize: { cols: 80, rows: 24 }, status: "running", revision: 1, createdAt: NOW, updatedAt: NOW,
    tabs: tabs.map((tab, order) => ({
      ...tab, workspaceId: id, cwd: "projects/secret-client", status: "running", revision: 1, order, createdAt: NOW, updatedAt: NOW,
    })),
  } as TerminalWorkspace;
}
