import { StudioProjectCheckoutError, StudioProjectSchema, type StudioCheckout, type StudioComputerId } from "@matrix-os/contracts/studio";
import {
  type StudioProjectCloneBinding, type StudioProjectPageCatalog, type StudioProjectPageHost,
} from "@matrix-os/ui/studio";

/** Produced by the signed-in renderer binding or the installation-owner bridge to Electron main. */
export interface DesktopProjectPageTarget {
  computerId: StudioComputerId;
  ownerKey: string;
  key: string;
  signal: AbortSignal;
  clonePort: Pick<StudioProjectCloneBinding, "cloneHere" | "getCloneHere"> | null;
}

interface DesktopProjectPageOptions {
  catalog: StudioProjectPageCatalog;
  computerFor: StudioProjectPageHost["computerFor"];
  targetFor(computerId: StudioComputerId): DesktopProjectPageTarget | null;
  openFolder?(checkout: StudioCheckout, signal: AbortSignal): void;
  onCheckoutConfirmed?: StudioProjectPageHost["onCheckoutConfirmed"];
  fixComputer?: StudioProjectPageHost["fixComputer"];
}

/** Adapt the caller's exact owner and target ports for either existing Desktop Studio mount. */
export function createDesktopProjectPageHost(options: DesktopProjectPageOptions): StudioProjectPageHost {
  const { catalog, targetFor, openFolder } = options;
  const bind = (computerId: StudioComputerId) => {
    const target = targetFor(computerId);
    if (!target || target.computerId !== computerId || target.ownerKey !== catalog.key || target.signal.aborted || catalog.signal.aborted) return null;
    return target;
  };
  const current = (target: DesktopProjectPageTarget) => {
    const latest = bind(target.computerId);
    return latest?.key === target.key && latest.signal === target.signal;
  };
  return {
    catalog,
    computerFor: options.computerFor,
    fixComputer: options.fixComputer,
    onCheckoutConfirmed: options.onCheckoutConfirmed,
    cloneBindingFor(computerId) {
      const target = bind(computerId);
      const port = target?.clonePort;
      if (!target || !port) return null;
      const lifetime = AbortSignal.any([catalog.signal, target.signal]);
      const request = async <T>(requested: StudioComputerId, signal: AbortSignal | undefined, send: (signal: AbortSignal) => Promise<T>) => {
        if (requested !== computerId || !current(target)) throw new StudioProjectCheckoutError("wrong_target");
        const requestSignal = signal ? AbortSignal.any([lifetime, signal]) : lifetime;
        requestSignal.throwIfAborted();
        const reply = await send(requestSignal);
        requestSignal.throwIfAborted();
        if (!current(target)) throw new StudioProjectCheckoutError("wrong_target");
        return reply;
      };
      return {
        key: target.key,
        signal: target.signal,
        cloneHere: (input, signal) => request(input.computerId, signal, (scoped) => port.cloneHere(input, scoped)),
        getCloneHere: (attempt, signal) => request(attempt.computerId, signal, (scoped) => port.getCloneHere(attempt, scoped)),
      };
    },
    openCheckout: openFolder ? async (checkout, observer) => {
      const { projectId, computerId, checkoutId, path } = checkout;
      const target = bind(computerId);
      if (!target || observer?.aborted) return;
      const signal = AbortSignal.any(observer ? [catalog.signal, target.signal, observer] : [catalog.signal, target.signal]);
      const project = StudioProjectSchema.parse(await catalog.readProject(projectId, signal));
      if (signal.aborted || !current(target)) return;
      const row = project.targets.find((entry) => entry.computerId === computerId)?.state;
      const verified = project.checkouts.find((entry) => entry.checkoutId === checkoutId && entry.computerId === computerId && entry.path === path);
      if (project.projectId !== projectId || !verified || row?.status !== "ready"
        || !row.checkouts.some((ref) => ref.checkoutId === checkoutId)) {
        throw new StudioProjectCheckoutError("wrong_target");
      }
      openFolder(verified, signal);
    } : undefined,
  };
}
