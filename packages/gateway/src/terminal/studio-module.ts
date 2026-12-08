// ws1-terminals Studio v2 module (spec 2772, program decision D25).
// Existing terminal routes mount from shell-terminal-routes.ts. The composer
// owns the direct route and its shutdown, and shares the WS-2 flag port.
import { createConnection } from "node:net";
import { loadHerdrTicketKey, loadPreviousHerdrTicketKey } from "@matrix-os/contracts/herdr-direct";
import { mountHerdrDirectRoute } from "../herdr/direct-route.js";
import type { StudioV2ModuleContext, StudioV2ModuleHandle } from "../server/studio-v2-startup.js";
import { clearStudioV2TerminalsPorts, setStudioV2TerminalsPorts, studioV2TerminalsEnabled } from "./studio-v2-flag.js";

export async function startTerminalsStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  const { ports, env = {} } = ctx;
  const key = loadHerdrTicketKey(env);
  const ownerId = env.MATRIX_CLERK_USER_ID;
  const computerId = env.MATRIX_MACHINE_ID;
  const uid = process.getuid?.();
  let drainDirect: (() => void) | undefined;
  if (key && ownerId && computerId && uid !== undefined && uid !== 0) {
    const { herdrCoreSocketPath } = await import("@matrix-os/terminal-runtime");
    const path = herdrCoreSocketPath({
      XDG_RUNTIME_DIR: `/run/user/${uid}`,
      HC_SESSION: env.MATRIX_SELF_HOSTED === "1" ? env.HC_SESSION : undefined,
    });
    drainDirect = mountHerdrDirectRoute({
      app: ctx.app, upgradeWebSocket: ctx.upgradeWebSocket, ownerId, computerId, key,
      previous: loadPreviousHerdrTicketKey(env), bootAt: Math.ceil(performance.timeOrigin),
      enabled: () => studioV2TerminalsEnabled({ env, ports }),
      openCore: () => createConnection(path).setNoDelay(true),
    });
  }
  setStudioV2TerminalsPorts(ports);
  return {
    close() {
      drainDirect?.();
      clearStudioV2TerminalsPorts(ports);
    },
  };
}
