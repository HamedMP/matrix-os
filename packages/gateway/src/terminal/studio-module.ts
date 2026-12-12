// ws1-terminals Studio v2 module (spec 2772, program decision D25). The
// terminal routes mount from shell-terminal-routes.ts; this module only hands
// the composer's port registry to the flag check, so the check can read WS-2's
// `public-api.featureGate` port at request time.
import type { StudioV2ModuleContext, StudioV2ModuleHandle } from "../server/studio-v2-startup.js";
import { clearStudioV2TerminalsPorts, setStudioV2TerminalsPorts } from "./studio-v2-flag.js";

export async function startTerminalsStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  const ports = ctx.ports;
  setStudioV2TerminalsPorts(ports);
  return {
    close() {
      clearStudioV2TerminalsPorts(ports);
    },
  };
}
