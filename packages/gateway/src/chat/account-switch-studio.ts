import { ACCOUNT_SWITCH_PORT } from "../lifecycle/register.js";
import type { StudioV2ModuleContext, StudioV2ModuleHandle } from "../server/studio-v2-startup.js";

/**
 * WS-5's Studio v2 module (5.5 mid-task switch): binds the Chat run path's limit delivery
 * to WS-15's `lifecycle.accountSwitch` port. Listed after ws15-lifecycle; the port is read
 * lazily at each delivery, so a missing or later provider simply means no report. No routes.
 */
export async function startChatAccountSwitchStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  const unbind = ctx.chatAccountSwitch?.bind(() => ctx.ports.get(ACCOUNT_SWITCH_PORT));
  return { close() { unbind?.(); } };
}
