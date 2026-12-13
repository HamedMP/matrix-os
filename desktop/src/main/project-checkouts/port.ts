import {
  StudioProjectCheckoutError, StudioProjectSchema,
  type StudioCheckoutGit, type StudioCheckoutRef, type StudioResolveProjectCheckoutInput,
} from "@matrix-os/contracts/studio";
import { inspectLocalProjectCheckout } from "./local-binding";
import type { createNativeProjectCheckoutStore } from "./store";

export type CheckoutWriteFence = (verifyCheckout: () => Promise<void>) => Promise<void>;

const unavailable: StudioCheckoutGit = { branch: null, ahead: null, behind: null, status: "unavailable" };

export function createLocalProjectCheckoutPort({ store, home, profileId, protectedPaths }: {
  store: ReturnType<typeof createNativeProjectCheckoutStore>; home: string; profileId: string; protectedPaths: readonly string[];
}) {
  async function project(id: string) {
    const stored = await store.readProject(id);
    if (!stored) throw new StudioProjectCheckoutError("not_found");
    return stored;
  }

  const inspect = (path: string, signal: AbortSignal) => inspectLocalProjectCheckout(home, protectedPaths, path, signal);

  return {
    listProjects: store.listOpenedProjects,
    async readProject(projectId: string, signal: AbortSignal) {
      const stored = await project(projectId);
      const checkouts = [];
      const ready = [];
      const proofs: Array<() => Promise<void>> = [];
      let failed = false;
      for (const checkout of stored.checkouts) {
        if (checkout.computerId !== "local" || checkout.authorityId !== profileId) continue;
        signal.throwIfAborted();
        const { computerId, checkoutId, path } = checkout;
        const ref = { projectId, computerId, checkoutId };
        try {
          const observed = await inspect(path, signal);
          if (observed.path !== path || observed.checkoutIdentity !== checkout.checkoutIdentity) {
            throw new StudioProjectCheckoutError("wrong_target");
          }
          checkouts.push({ ...ref, path, git: observed.git });
          proofs.push(observed.assertCurrent);
          ready.push(ref);
        } catch (error: unknown) {
          signal.throwIfAborted();
          if (!(error instanceof StudioProjectCheckoutError)) {
            console.warn("[studio-projects] Checkout read failed", error instanceof Error ? error.name : "UnknownError");
          }
          checkouts.push({ ...ref, path, git: unavailable });
          failed = true;
        }
      }
      for (const verify of proofs) await verify();
      signal.throwIfAborted();
      const ownsHome = stored.home?.computerId === "local" && stored.home.authorityId === profileId;
      return StudioProjectSchema.parse({ projectId, name: stored.name, homeComputerId: ownsHome ? "local" : null,
        homeState: !ownsHome ? "unset" : failed || ready.length === 0 ? "unavailable" : "ready", checkouts,
        targets: [{ computerId: "local", state: failed ? { status: "unavailable" } : { status: "ready", checkouts: ready } }],
      });
    },
    async resolveProjectCheckout({ computerId, path }: StudioResolveProjectCheckoutInput, signal: AbortSignal, writeFence: CheckoutWriteFence) {
      if (computerId !== "local") throw new StudioProjectCheckoutError("wrong_target");
      const { path: verifiedPath, name, checkoutIdentity, worktreeFamily, assertCurrent } = await inspect(path, signal);
      return store.register({ computerId, authorityId: profileId, path: verifiedPath, name, checkoutIdentity, worktreeFamily },
        () => writeFence(assertCurrent));
    },
    async recordCheckoutOpened(ref: StudioCheckoutRef, signal: AbortSignal, writeFence: CheckoutWriteFence) {
      const stored = await project(ref.projectId);
      const checkout = stored.checkouts.find(({ checkoutId }) => checkoutId === ref.checkoutId);
      if (ref.computerId !== "local" || checkout?.computerId !== "local" || checkout.authorityId !== profileId || !checkout.checkoutIdentity) {
        throw new StudioProjectCheckoutError("wrong_target");
      }
      const observed = await inspect(checkout.path, signal);
      if (observed.path !== checkout.path) throw new StudioProjectCheckoutError("wrong_target");
      return store.recordOpened(ref, profileId, observed.checkoutIdentity, () => writeFence(observed.assertCurrent));
    },
  };
}
