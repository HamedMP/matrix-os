import type { StudioV2ModuleHandle, StudioV2StartupContext } from "../server/studio-v2-startup.js";
import { createMobileServices } from "./services.js";

/**
 * WS-17 gateway module (spec 2794 §7): mobile device capabilities, push action
 * tokens and the push decorator. Routes answer 503 while their flags are off.
 */
export async function startMobileStudio(ctx: StudioV2StartupContext): Promise<StudioV2ModuleHandle> {
  const services = createMobileServices({
    ownerDb: ctx.ownerKysely ?? ctx.kysely,
    handle: ctx.handle ?? ctx.env.MATRIX_HANDLE,
    runtimeSlot: ctx.env.MATRIX_RUNTIME_SLOT,
    ownerIds: ctx.ownerIds,
  });
  ctx.pushAdapter.setDecorator(services.decorateAttention);
  services.register(ctx.app);
  await services.ready;
  return {
    close: async () => {
      ctx.pushAdapter.setDecorator(null);
      await services.close();
    },
  };
}
