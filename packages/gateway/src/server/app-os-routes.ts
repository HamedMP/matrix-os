/** Composes the App OS API: calls, owner approvals and the checks the stream socket shares. */
import { join } from "node:path";
import type { Hono } from "hono";
import { APP_GRANTS_PATH, APP_OS_CALL_PATH, APP_OS_OPERATIONS, appOsFailure, type AppOsFailure, type AppOsOperation } from "@matrix-os/contracts/app-os";
import type { AppFileApprovals } from "../app-files/apps-write.js";
import { appsWriteAllowed, authorizeAppOs, isAppInstallation, type AppOsAuthorization } from "../app-os/authorize.js";
import { createAppOsDispatch, type AppOsDispatchDeps } from "../app-os/dispatch.js";
import { createAppOsGrantRoutes } from "../app-os/grant-routes.js";
import { createAppOsGrantStore, type AppOsGrantStore } from "../app-os/grant-store.js";
import { isInstalled } from "../app-os/installations.js";
import { createAppOsOwnerResolver, type AppOsOwnerResolver } from "../app-os/owner.js";
import { registerAppOsSocket, type AppOsSocketOptions } from "../app-os/socket.js";
import { createAppOsAdmission, createAppOsCallRoutes } from "../app-os/routes.js";
import { createTerminalReadiness } from "../app-os/terminal-ready.js";
import { describeInstalledApp, resolveEligibleApp } from "../app-os/trust.js";

export interface AppOsDeps extends AppOsDispatchDeps {
  homePath: string;
  /** Shared with whatever removes apps. Created here when absent; closed here either way. */
  grants?: AppOsGrantStore;
  publicTerminal?: AppOsSocketOptions["publicTerminal"];
  /** Defaults to `process.env`; read once at registration. */
  env?: NodeJS.ProcessEnv;
  /** Defaults to `APP_OS_GATEWAY_TIMEOUT_MS`. */
  callTimeoutMs?: number;
}

/** The terminal services of the native sockets, which exist only later in startup. */
export type AppOsStreamDeps = Pick<AppOsSocketOptions, "upgradeWebSocket" | "terminal" | "terminalEvents">;

export interface AppOsHandle {
  /**
   * Fresh trust, installation, declaration and approval check, for opening a
   * stream and while it stays open. See `authorizeAppOs`.
   */
  authorize(app: string, operation: string, input: unknown, installation: string): Promise<AppOsAuthorization | AppOsFailure>;
  grants: AppOsGrantStore;
  resolveOwner: AppOsOwnerResolver;
  /** For the app file route. */
  fileApprovals: AppFileApprovals;
  /**
   * Adds the stream socket. Until then, and without a terminal runtime,
   * `os.describe` reports streams as `unavailable`.
   */
  registerStreams(deps: AppOsStreamDeps): void;
  /**
   * Refuses new calls and streams, closes the sockets, then settles pending
   * approval writes. Call it before the terminal event hub and runtime close.
   */
  close(): Promise<void>;
}

export function registerAppOs(app: Hono, deps: AppOsDeps): AppOsHandle {
  if (!deps.homePath) throw new Error("The App OS API needs the owner's home path");
  const { homePath } = deps;
  const grants = deps.grants ?? createAppOsGrantStore({ homePath });
  const checks = { homePath, grants };
  const resolveOwner = createAppOsOwnerResolver(deps.env);
  const admission = createAppOsAdmission();
  const terminalReady = createTerminalReadiness(deps.terminal);
  let closed = false;
  // For apps removed while the gateway was not running.
  void grants.recheck();
  let socket: ReturnType<typeof registerAppOsSocket> | null = null;
  const authorize: AppOsHandle["authorize"] = async (appName, operation, input, installation) =>
    closed ? appOsFailure("unavailable") : authorizeAppOs(checks, appName, operation, input, installation);

  app.route(APP_OS_CALL_PATH, createAppOsCallRoutes({
    identify: async name => (await describeInstalledApp(homePath, name))?.app.identity ?? null,
    isInstalled: name => isInstalled(join(homePath, "apps", name)),
    deps: checks, authorize, resolveOwner, admission,
    dispatch: createAppOsDispatch(deps),
    served: async operation => (APP_OS_OPERATIONS[operation] as AppOsOperation).target !== "platform"
      && (APP_OS_OPERATIONS[operation].kind === "call" || socket !== null)
      && (!operation.startsWith("terminal.") || await terminalReady()),
    isClosed: () => closed,
    ...(deps.callTimeoutMs === undefined ? {} : { timeoutMs: deps.callTimeoutMs }),
  }));
  app.route(APP_GRANTS_PATH, createAppOsGrantRoutes({ homePath, grants, resolveOwner, admission }));

  return {
    authorize, grants, resolveOwner,
    fileApprovals: {
      appsWrite: (appName, installation) => appsWriteAllowed(checks, appName, installation),
      current: async (appName, installation) => {
        const resolved = await resolveEligibleApp(homePath, appName);
        return resolved !== null && isAppInstallation(grants, resolved, installation);
      },
    },
    registerStreams({ upgradeWebSocket, terminal, terminalEvents }) {
      if (socket) throw new Error("App OS streams are already registered");
      if (!deps.terminal) return;
      if (!terminalEvents) throw new Error("App OS streams need the terminal event hub");
      const required = ["terminalWorkspaceRuntime", "terminalLiveOwnership", "workspaceSessionRuntimeBridge", "terminalWorkspaceProjectAdmission"] as const;
      for (const name of required) if (!terminal[name]) throw new Error(`App OS streams need ${name}`);
      socket = registerAppOsSocket({
        app, upgradeWebSocket, terminal, terminalEvents, authorize, resolveOwner, publicTerminal: deps.publicTerminal,
        onGrantsChanged: listener => grants.onChanged(listener),
        resolveIdentity: async name => (await describeInstalledApp(homePath, name))?.app.identity ?? name,
      });
    },
    async close() {
      closed = true;
      await socket?.close();
      await grants.close();
    },
  };
}
