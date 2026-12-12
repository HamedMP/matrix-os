// Gateway wiring for Herdr sessions (spec 2701). Off unless the installer set
// `MATRIX_HERDR=on`, which it does only when Matrix runs as the account that
// owns the herdr-core (self-host decision 3).
import type { Context, Hono } from "hono";
import type { TerminalRef } from "@matrix-os/contracts";
import type { UpgradeWebSocket } from "hono/ws";
import type { RequestPrincipal } from "../request-principal.js";
import { readPreviewTerminalOwner } from "../auth.js";
import { terminalRuntimeOwnerAccess } from "../shell/workspace-routes.js";
import type { HostedHerdrImportSession } from "@matrix-os/contracts/herdr-terminals";
import type { TerminalInputActivity } from "../terminal-agent/input-activity.js";
import type { TerminalLiveOwnership } from "../terminal-live-ownership.js";
import { createHerdrAdapter, type HerdrAdapter } from "./adapter.js";
import { createHerdrRoutes } from "./routes.js";
import { createHerdrCoreTransport } from "./transport.js";
import { registerHerdrTerminalWebSocket } from "./ws.js";

export function herdrSessionsEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.MATRIX_HERDR?.trim().toLowerCase() === "on";
}

/** The adapter over `herdr-core connect`, or null when Herdr sessions are off. Not started. */
export function createHerdrSessionsFromEnv(env: NodeJS.ProcessEnv = process.env): HerdrAdapter | null {
  if (!herdrSessionsEnabled(env)) return null;
  const transport = createHerdrCoreTransport({ env });
  // A gateway that exits without shutting down still ends its `herdr-core connect` child.
  const onExit = () => transport.close();
  process.once("exit", onExit);
  return createHerdrAdapter({
    open: () => transport.open(),
    closeTransport: () => {
      process.off("exit", onExit);
      transport.close();
    },
  });
}

/** Whether a Matrix terminal ref names a Herdr terminal the owner's core lists now. */
export function herdrTerminalLookup(adapter: HerdrAdapter): { listed(ref: TerminalRef): Promise<boolean> } {
  return {
    async listed(ref) {
      const id = adapter.resolve(ref);
      if (id === undefined) return false;
      return (await adapter.list()).sessions.some((session) => session.id === id);
    },
  };
}

/** `/api/terminal/herdr` and `/ws/terminal/herdr`. Registered even when off, so clients see `available: false`. */
export function registerHerdrSessionRoutes(options: {
  app: Hono;
  upgradeWebSocket: UpgradeWebSocket;
  adapter: HerdrAdapter | null;
  getPrincipal(context: Context): RequestPrincipal;
  terminalOwnerIds: readonly string[];
  terminalLiveOwnership: TerminalLiveOwnership;
  terminalInputActivity?: TerminalInputActivity;
  hostedImport?: () => Promise<HostedHerdrImportSession[]>;
}) {
  options.app.route("/api/terminal/herdr", createHerdrRoutes(options));
  const read = options.hostedImport;
  if (read) options.app.get("/api/terminal/herdr-import", async (c: Context) => {
    const access = terminalRuntimeOwnerAccess(options.getPrincipal(c), options.terminalOwnerIds);
    if (access === "unavailable") return c.json({ error: "Terminal operation unavailable" }, 503);
    if (access !== "allowed" || readPreviewTerminalOwner(c)) return c.json({ error: "Not found" }, 404);
    c.header("Cache-Control", "no-store");
    try { return c.json({ sessions: await read() }); }
    catch (error: unknown) {
      console.warn("[herdr] import inventory unavailable", error instanceof Error ? error.name : "unknown_error");
      return c.json({ error: "Terminal operation unavailable" }, 503);
    }
  });
  return registerHerdrTerminalWebSocket(options);
}
