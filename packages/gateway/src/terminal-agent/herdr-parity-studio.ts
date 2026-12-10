import { TerminalRuntimeSocketClient } from "@matrix-os/terminal-runtime";
import type { StudioV2ModuleContext, StudioV2ModuleHandle } from "../server/studio-v2-startup.js";
import { createHerdrImportRoutes } from "../terminal/herdr-import-routes.js";
import { startTerminalLimitsStudio } from "./limit-studio.js";

/**
 * herdr-parity's Studio v2 module (spec 2772): the terminal limit producer
 * (MATRIX_TERMINAL_SCREEN_DETECTION=1) and the Herdr import list (MATRIX_HERDR_IMPORT=1).
 * Routes mount last and answer 404 while their switch is off.
 */
export async function startHerdrParityStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  const limits = await startTerminalLimitsStudio(ctx);
  const runtime = new TerminalRuntimeSocketClient({
    socketPath: ctx.env.MATRIX_TERMINAL_RUNTIME_SOCKET ?? "/run/matrix/terminal-runtime.sock",
  });
  ctx.app.route("/api/terminal/herdr-import", createHerdrImportRoutes({
    enabled: ctx.env.MATRIX_HERDR_IMPORT === "1",
    list: () => runtime.listHerdrImport(),
    getPrincipal: (c) => ctx.requirePrincipal(c),
    terminalOwnerIds: ctx.ownerIds,
  }));
  return { close: () => limits.close?.() };
}
