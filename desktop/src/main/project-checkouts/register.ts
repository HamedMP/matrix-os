import type { z } from "zod/v4";
import { StudioProjectCheckoutError } from "@matrix-os/contracts/studio";
import { STUDIO_PROJECT_CHECKOUT_INVOKE as contract } from "../../shared/project-checkout-ipc";
import { NATIVE_FOLDER_LISTING_CHANNEL } from "../../shared/local-folder-listing-ipc";
import type { SenderAuthorizer } from "../ipc/sender-policy";
import { registerLocalFolderListingIpc } from "../local-folder-listing";
import { createLocalProjectCheckoutPort, type CheckoutWriteFence } from "./port";
import { createNativeProjectCheckoutStore } from "./store";

type ProjectPort = ReturnType<typeof createLocalProjectCheckoutPort>;
const MAX_ACTIVE_CHECKOUTS = 8;

export function registerLocalStudioProjectIpc(
  ipc: { handle(channel: string, handler: (event: unknown, payload: unknown) => Promise<unknown>): void },
  { directory, home, authorize, profileId, protectedPaths = [directory] }: {
    directory: string; home: string; authorize: SenderAuthorizer; profileId(): Promise<string>; protectedPaths?: readonly string[];
  },
) {
  let authority: { profile: string; port: ProjectPort } | null = null;
  let active = 0;
  const capture = async () => {
    const profile = await profileId();
    if (authority?.profile !== profile) authority = {
      profile, port: createLocalProjectCheckoutPort({ home, profileId: profile, protectedPaths,
        store: createNativeProjectCheckoutStore({ directory, profileId: profile }) }),
    };
    return authority;
  };

  function register<Request>(
    channel: keyof typeof contract,
    schema: { request: z.ZodType<Request>; response: z.ZodType },
    run: (port: ProjectPort, request: Request, signal: AbortSignal, writeFence: CheckoutWriteFence) => Promise<unknown>,
  ) {
    ipc.handle(channel, async (event, payload) => {
      if (!authorize(event, channel, payload)) return { status: "error", code: "forbidden" };
      const request = schema.request.safeParse(payload);
      if (!request.success) return { status: "error", code: "invalid_destination" };
      if (active >= MAX_ACTIVE_CHECKOUTS) return { status: "error", code: "capacity" };
      const signal = AbortSignal.timeout(10_000);
      active++;
      try {
        const { profile, port } = await capture();
        const assertSender = () => {
          signal.throwIfAborted();
          if (!authorize(event, channel, payload)) throw new StudioProjectCheckoutError("forbidden");
        };
        const authorizeCurrent = async () => {
          signal.throwIfAborted();
          if (await profileId() !== profile) throw new StudioProjectCheckoutError("forbidden");
          assertSender();
        };
        const writeFence: CheckoutWriteFence = async (verifyCheckout) => {
          await authorizeCurrent();
          await verifyCheckout();
          assertSender();
        };
        await authorizeCurrent();
        const result = await run(port, request.data, signal, writeFence);
        await authorizeCurrent();
        return schema.response.parse({ status: "ok", result });
      } catch (error: unknown) {
        if (error instanceof StudioProjectCheckoutError) return { status: "error", code: error.code };
        if (!signal.aborted) console.warn("[studio-projects] Native request unavailable", error instanceof Error ? error.name : "UnknownError");
        return { status: "error", code: "unavailable" };
      } finally { active--; }
    });
  }
  register("studio:project-checkout-list", contract["studio:project-checkout-list"], (port) => port.listProjects());
  register("studio:project-checkout-read", contract["studio:project-checkout-read"], (port, { projectId }, signal) => port.readProject(projectId, signal));
  register("studio:project-checkout-resolve", contract["studio:project-checkout-resolve"], (port, request, signal, writeFence) =>
    port.resolveProjectCheckout(request, signal, writeFence));
  register("studio:project-checkout-opened", contract["studio:project-checkout-opened"], (port, request, signal, writeFence) =>
    port.recordCheckoutOpened(request, signal, writeFence));
  registerLocalFolderListingIpc(ipc, { home, profileId, protectedPaths,
    isMainWindowSender: (event) => authorize(event, NATIVE_FOLDER_LISTING_CHANNEL) });
}
