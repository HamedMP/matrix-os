import type { z } from "zod/v4";
import { StudioProjectCheckoutError } from "@matrix-os/contracts/studio";
import { STUDIO_PROJECT_CHECKOUT_INVOKE as contract } from "../../shared/project-checkout-ipc";
import type { SenderAuthorizer } from "../ipc/sender-policy";
import type { NativeProjectCheckoutPort } from "./port";

export function registerNativeProjectCheckoutIpc(
  ipc: { handle(channel: string, handler: (event: unknown, payload: unknown) => Promise<unknown>): void },
  options: { authorize: SenderAuthorizer; getPort: () => Promise<NativeProjectCheckoutPort> },
) {
  function register<Request>(
    channel: keyof typeof contract,
    schema: { request: z.ZodType<Request>; response: z.ZodType },
    run: (port: NativeProjectCheckoutPort, request: Request) => Promise<unknown>,
  ) {
    ipc.handle(channel, async (event, payload) => {
      if (!options.authorize(event, channel, payload)) return { status: "error", code: "forbidden" };
      const request = schema.request.safeParse(payload);
      if (!request.success) return { status: "error", code: "invalid_destination" };
      try {
        const port = await options.getPort();
        return schema.response.parse({ status: "ok", result: await run(port, request.data) });
      } catch (error: unknown) {
        if (error instanceof StudioProjectCheckoutError) return { status: "error", code: error.code };
        console.warn("[studio-projects] Native request unavailable", error instanceof Error ? error.name : "UnknownError");
        return { status: "error", code: "unavailable" };
      }
    });
  }
  register("studio:project-checkout-list", contract["studio:project-checkout-list"], (port) => port.listProjects());
  register("studio:project-checkout-read", contract["studio:project-checkout-read"], (port, { projectId, expectedBinding }) =>
    port.readProject(projectId, undefined, expectedBinding));
  register("studio:project-checkout-resolve", contract["studio:project-checkout-resolve"], (port, { expectedBinding, ...request }) =>
    port.resolveProjectCheckout(request, undefined, expectedBinding));
  register("studio:project-checkout-opened", contract["studio:project-checkout-opened"], (port, { expectedBinding, ...request }) =>
    port.recordCheckoutOpened(request, undefined, expectedBinding));
  register("studio:project-checkout-clone", contract["studio:project-checkout-clone"], (port, request) => port.cloneHere(request));
  register("studio:project-checkout-clone-read", contract["studio:project-checkout-clone-read"], (port, request) => port.getCloneHere(request));
}
