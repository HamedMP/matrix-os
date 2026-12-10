import { TerminalRuntimeSocketClient } from "@matrix-os/terminal-runtime";
import { createHerdrImportAdapters } from "../herdr/import-adapters.js";
import { registerHerdrTerminalWebSocket } from "../herdr/ws.js";
import type { StudioV2ModuleContext, StudioV2ModuleHandle } from "../server/studio-v2-startup.js";
import { createTerminalLiveOwnership } from "../terminal-live-ownership.js";
import { createHerdrImportRoutes } from "../terminal/herdr-import-routes.js";
import { startTerminalLimitsStudio } from "./limit-studio.js";
import { writeMatrixAgentGuide } from "../agent-guide/matrix-md.js";

export const HERDR_IMPORT_WS_PATH = "/ws/terminal/herdr-import";
const ADAPTER_SWEEP_MS = 60_000;

/** `MATRIX_HERDR_IMPORT_SESSIONS` (comma list): only these owner sessions are offered. Unset: all. */
function importAllowList(raw: string | undefined): ReadonlySet<string> | null {
  const value = raw?.trim();
  if (!value) return null;
  return new Set(value.split(",").map((name) => name.trim()).filter((name) => /^[a-z0-9][a-z0-9_-]{0,31}$/.test(name)));
}

/**
 * herdr-parity's Studio v2 module (spec 2772): the terminal limit producer
 * (MATRIX_TERMINAL_SCREEN_DETECTION=1) and Herdr import (MATRIX_HERDR_IMPORT=1): the
 * read-only list (phase 1) and observe-only attach per owner session (phase 2). Routes
 * mount last; the list answers 404 and the socket is absent while the switch is off.
 */
export async function startHerdrParityStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  // ~/matrix.md for agents (composable UI): rewritten on every start; never fatal.
  await writeMatrixAgentGuide(ctx.homePath).catch((error: unknown) => {
    console.warn("[agent-guide] matrix.md not written", error instanceof Error ? error.name : "unknown_error");
  });
  const limits = await startTerminalLimitsStudio(ctx);
  const importEnabled = ctx.env.MATRIX_HERDR_IMPORT === "1";
  const runtime = new TerminalRuntimeSocketClient({
    socketPath: ctx.env.MATRIX_TERMINAL_RUNTIME_SOCKET ?? "/run/matrix/terminal-runtime.sock",
  });
  const adapters = importEnabled
    ? createHerdrImportAdapters({
      runtimeDir: ctx.env.XDG_RUNTIME_DIR?.trim() || `/run/user/${process.getuid?.() ?? 0}`, env: ctx.env,
      allow: importAllowList(ctx.env.MATRIX_HERDR_IMPORT_SESSIONS),
    })
    : null;
  const sweep = adapters ? setInterval(() => adapters.sweep(), ADAPTER_SWEEP_MS) : null;
  sweep?.unref?.();
  ctx.app.route("/api/terminal/herdr-import", createHerdrImportRoutes({
    enabled: importEnabled,
    list: () => runtime.listHerdrImport(),
    adopt: (input) => runtime.adoptHerdrTerminals(input),
    unadopt: (input) => runtime.unadoptHerdrTerminals(input),
    getPrincipal: (c) => ctx.requirePrincipal(c),
    terminalOwnerIds: ctx.ownerIds,
  }));
  const watch = adapters
    ? registerHerdrTerminalWebSocket({
      app: ctx.app,
      upgradeWebSocket: ctx.upgradeWebSocket,
      adapter: null,
      path: HERDR_IMPORT_WS_PATH,
      observeOnly: true,
      resolveAdapter: async (c) => {
        const session = c.req.query("session") ?? "";
        const adapter = await adapters.get(session);
        return adapter ? { adapter, scope: `import:${session}` } : null;
      },
      getPrincipal: (c) => ctx.requirePrincipal(c),
      terminalOwnerIds: ctx.ownerIds,
      // Watchers never take a lease, so this registry only names who is watching.
      terminalLiveOwnership: createTerminalLiveOwnership(),
    })
    : null;
  return {
    close: () => {
      watch?.drain();
      if (sweep) clearInterval(sweep);
      adapters?.close();
      return limits.close?.();
    },
  };
}
