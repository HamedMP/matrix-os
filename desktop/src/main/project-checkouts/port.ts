import {
  STUDIO_MAX_COMPUTERS,
  StudioCheckoutRefSchema,
  StudioCloneAttemptSchema,
  StudioCloneHereInputSchema,
  StudioProjectCheckoutError,
  StudioProjectIdSchema,
  StudioProjectSchema,
  StudioResolveProjectCheckoutInputSchema,
  type StudioCheckoutGit,
  type StudioCheckoutRef,
  type StudioCloneAttempt,
  type StudioCloneDestination,
  type StudioCloneFailureCode,
  type StudioCloneHereInput,
  type StudioProject,
  type StudioProjectCatalog,
  type StudioProjectCheckoutPort,
  type StudioProjectHome,
  type StudioProjectId,
  type StudioProjectTargetState,
  type StudioResolveProjectCheckoutInput,
  type StudioResolvedProjectCheckout,
} from "@matrix-os/contracts/studio";
import type { StudioSavedSshProjectBinding } from "../../shared/project-checkout-ipc";
import type { createNativeProjectCheckoutStore } from "./store";

type Store = ReturnType<typeof createNativeProjectCheckoutStore>;
type StoredProject = NonNullable<Awaited<ReturnType<Store["readProject"]>>>;
type CloneAck = StudioCloneAttempt & {
  authorityId: string; bindingId: string; path: string; directoryIdentity?: string; gitDirectoryIdentity?: string;
};
const CLONE_TIMEOUT_MS = 5 * 60_000;
const READ_TIMEOUT_MS = 10_000;
const unavailable: StudioCheckoutGit = { branch: null, ahead: null, behind: null, status: "unavailable" };

export class NativeProjectCloneError extends Error {
  constructor(readonly code: StudioCloneFailureCode) {
    super(code);
    this.name = "NativeProjectCloneError";
  }
}

/** Main-process capability for one current local or saved SSH computer. Absent when it cannot be verified. */
export interface NativeCheckoutBinding {
  computerId: string;
  authorityId: string;
  bindingId: string;
  inspect(path: string, signal?: AbortSignal): Promise<{
    path: string;
    name: string;
    git: StudioCheckoutGit;
    worktreeFamily?: string;
    recipeKey?: string;
    directoryIdentity?: string;
    gitDirectoryIdentity?: string;
    checkoutIdentity?: string;
    assertCurrent?(): Promise<void>;
  }>;
  clone?: {
    executorId?: string;
    defaults(recipeKey: string, signal?: AbortSignal): Promise<StudioCloneDestination | undefined>;
    destination(input: StudioCloneHereInput, signal?: AbortSignal): Promise<string>;
    run(input: { attempt: StudioCloneAttempt; path: string; recipeKey: string }, signal: AbortSignal): Promise<CloneAck>;
    recover?(input: {
      attempt: StudioCloneAttempt; path: string; recipeKey: string; executorId?: string;
    }, signal: AbortSignal): Promise<CloneAck | { code: "clone_failed" | "folder_conflict" } | null>;
  };
}

type InventoryState = Exclude<StudioProjectTargetState, { status: "ready" }> | { status: "ready" };
export type NativeCheckoutInventoryRow = InventoryState & { computerId: string };
export interface NativeProjectCheckoutPort extends StudioProjectCheckoutPort {
  listProjects(): Promise<StudioProjectCatalog>;
  readProject(projectId: StudioProjectId, signal?: AbortSignal, expected?: StudioSavedSshProjectBinding): Promise<StudioProject>;
  resolveProjectCheckout(input: StudioResolveProjectCheckoutInput, signal?: AbortSignal, expected?: StudioSavedSshProjectBinding): Promise<StudioResolvedProjectCheckout>;
  recordCheckoutOpened(ref: StudioCheckoutRef, signal?: AbortSignal, expected?: StudioSavedSshProjectBinding): Promise<StudioProjectHome>;
}

export function createNativeProjectCheckoutPort(options: {
  store: Store;
  bind(computerId: string, signal?: AbortSignal): Promise<NativeCheckoutBinding | null>;
  inventory(signal?: AbortSignal): Promise<readonly NativeCheckoutInventoryRow[]>;
}): NativeProjectCheckoutPort {
  const { store } = options;

  async function project(projectId: string) {
    const stored = await store.readProject(StudioProjectIdSchema.parse(projectId));
    if (!stored) throw new StudioProjectCheckoutError("not_found");
    return stored;
  }

  async function bind(computerId: string, signal?: AbortSignal, expected?: StudioSavedSshProjectBinding): Promise<NativeCheckoutBinding> {
    signal?.throwIfAborted();
    if (expected && expected.computerId !== computerId) throw new StudioProjectCheckoutError("wrong_target");
    const target = await options.bind(computerId, signal);
    signal?.throwIfAborted();
    if (!target) throw new StudioProjectCheckoutError("unavailable");
    if (target.computerId !== computerId || (expected && target.bindingId !== expected.bindingId)) {
      throw new StudioProjectCheckoutError("wrong_target");
    }
    return target;
  }

  async function revalidate(target: NativeCheckoutBinding, signal?: AbortSignal) {
    const current = await bind(target.computerId, signal);
    if (current.authorityId !== target.authorityId || current.bindingId !== target.bindingId) {
      throw new StudioProjectCheckoutError("wrong_target");
    }
  }

  async function inspect(target: NativeCheckoutBinding, path: string, signal?: AbortSignal) {
    const result = await target.inspect(path, signal);
    if (result.path !== path) throw new StudioProjectCheckoutError("wrong_target");
    return result;
  }

  async function readTarget(
    row: NativeCheckoutInventoryRow,
    stored: StoredProject,
    output: StudioProject["checkouts"],
    signal: AbortSignal,
    pinnedTarget?: NativeCheckoutBinding,
  ) {
    const { computerId, ...fact } = row;
    if (fact.status !== "ready") return { computerId, state: fact, isHome: false };
    try {
      const target = pinnedTarget ?? await bind(computerId, signal);
      const checkouts = output.filter((checkout) => checkout.computerId === computerId
        && stored.checkouts.some((entry) => entry.checkoutId === checkout.checkoutId && entry.authorityId === target.authorityId));
      const observed = [];
      for (const checkout of checkouts) {
        signal.throwIfAborted();
        const fact = await inspect(target, checkout.path, signal);
        const registered = stored.checkouts.find(({ checkoutId }) => checkoutId === checkout.checkoutId);
        if (registered?.checkoutIdentity && registered.checkoutIdentity !== fact.checkoutIdentity) continue;
        observed.push({ checkout, git: fact.git, assertCurrent: fact.assertCurrent });
      }
      const cloneDestination = stored.recipeKey && target.clone ? await target.clone.defaults(stored.recipeKey, signal) : undefined;
      await revalidate(target, signal);
      for (const { assertCurrent } of observed) await assertCurrent?.();
      await revalidate(target, signal);
      for (const { checkout, git } of observed) checkout.git = git;
      const state: StudioProjectTargetState = observed.length === checkouts.length ? {
        status: "ready",
        checkouts: observed.map(({ checkout: { projectId, checkoutId } }) => ({ projectId, checkoutId, computerId })),
        ...(cloneDestination ? { cloneDestination } : {}),
      } : { status: "unavailable" };
      const isHome = observed.length > 0 && stored.home?.computerId === computerId && stored.home.authorityId === target.authorityId;
      return { computerId, state, isHome };
    } catch (error: unknown) {
      const status = error instanceof StudioProjectCheckoutError && error.code === "forbidden" ? "forbidden" : "unavailable";
      if (!signal.aborted && !(error instanceof StudioProjectCheckoutError)) {
        console.warn("[studio-projects] Checkout read failed", error instanceof Error ? error.name : "UnknownError");
      }
      return { computerId, state: { status } as const, isHome: false };
    }
  }

  async function commitClone(
    target: NativeCheckoutBinding,
    attempt: StudioCloneAttempt,
    verified: { authorityId: string; bindingId: string; path: string; recipeKey: string },
    ack: CloneAck,
    signal: AbortSignal,
  ) {
    if (ack.projectId !== attempt.projectId || ack.computerId !== attempt.computerId || ack.clientRequestId !== attempt.clientRequestId
      || ack.authorityId !== verified.authorityId || ack.bindingId !== verified.bindingId || ack.path !== verified.path) {
      throw new StudioProjectCheckoutError("wrong_target");
    }
    await revalidate(target, signal);
    const observation = await inspect(target, ack.path, signal);
    if (observation.recipeKey !== verified.recipeKey || observation.git.status === "not_git"
      || (ack.directoryIdentity && observation.directoryIdentity !== ack.directoryIdentity)
      || (ack.gitDirectoryIdentity && observation.gitDirectoryIdentity !== ack.gitDirectoryIdentity)) {
      throw new StudioProjectCheckoutError("wrong_target");
    }
    return store.confirmClone(attempt, verified, observation.git, observation.checkoutIdentity, async () => {
      await revalidate(target, signal);
      await observation.assertCurrent?.();
    });
  }

  async function finishClone(
    target: NativeCheckoutBinding,
    runner: NonNullable<NativeCheckoutBinding["clone"]>,
    attempt: StudioCloneAttempt,
    verified: { authorityId: string; bindingId: string; path: string; recipeKey: string },
  ) {
    const signal = AbortSignal.timeout(CLONE_TIMEOUT_MS);
    try {
      await revalidate(target, signal);
      const ack = await runner.run({ attempt, path: verified.path, recipeKey: verified.recipeKey }, signal);
      await commitClone(target, attempt, verified, ack, signal);
    } catch (error: unknown) {
      // The timeout can follow a remote filesystem commit. Leave that receipt pending for exact recovery.
      if (signal.aborted && !(error instanceof NativeProjectCloneError)) return;
      const code = error instanceof NativeProjectCloneError ? error.code
        : error instanceof StudioProjectCheckoutError && error.code === "wrong_target" ? "wrong_target"
        : error instanceof StudioProjectCheckoutError && error.code === "forbidden" ? "forbidden"
        : null;
      if (code) await store.failClone(attempt, verified, code);
      else console.warn("[studio-projects] Clone needs readback", error instanceof Error ? error.name : "UnknownError");
    }
  }

  return {
    listProjects: store.listOpenedProjects,

    async readProject(projectId, signal, expected) {
      const deadline = AbortSignal.timeout(READ_TIMEOUT_MS);
      const scope = signal ? AbortSignal.any([deadline, signal]) : deadline;
      const observed = expected ? await bind(expected.computerId, scope, expected) : undefined;
      const stored = await project(projectId);
      const checkouts = stored.checkouts.map(({ projectId, checkoutId, computerId, path }) => ({ projectId, checkoutId, computerId, path, git: unavailable }));
      const inventory = await options.inventory(scope);
      const targets: StudioProject["targets"] = [];
      let homeReady = false;
      for (const row of inventory.slice(0, STUDIO_MAX_COMPUTERS)) {
        signal?.throwIfAborted();
        const result = await readTarget(row, stored, checkouts, scope, observed?.computerId === row.computerId ? observed : undefined);
        targets.push({ computerId: result.computerId, state: result.state });
        homeReady ||= result.isHome;
      }
      if (observed) await revalidate(observed, scope);
      signal?.throwIfAborted();
      return StudioProjectSchema.parse({
        projectId, name: stored.name, homeComputerId: stored.home?.computerId ?? null,
        homeState: !stored.home ? "unset" : homeReady ? "ready" : "unavailable",
        checkouts, targets,
      });
    },

    async resolveProjectCheckout(input, signal, expected) {
      const { computerId, path } = StudioResolveProjectCheckoutInputSchema.parse(input);
      const target = await bind(computerId, signal, expected);
      // The selected target alone canonicalizes a newly opened folder. Existing checkout and clone actions require an exact path.
      const { path: canonicalPath, name, worktreeFamily, recipeKey, checkoutIdentity, assertCurrent } = await target.inspect(path, signal);
      return store.register({ computerId, authorityId: target.authorityId, path: canonicalPath, name, worktreeFamily, recipeKey, checkoutIdentity }, async () => {
        await revalidate(target, signal);
        await assertCurrent?.();
      });
    },

    async recordCheckoutOpened(raw, signal, expected) {
      const ref = StudioCheckoutRefSchema.parse(raw);
      const stored = await project(ref.projectId);
      const checkout = stored.checkouts.find(({ checkoutId }) => checkoutId === ref.checkoutId);
      if (!checkout || checkout.computerId !== ref.computerId) throw new StudioProjectCheckoutError("wrong_target");
      const target = await bind(ref.computerId, signal, expected);
      if (target.authorityId !== checkout.authorityId) throw new StudioProjectCheckoutError("wrong_target");
      const observation = await inspect(target, checkout.path, signal);
      return store.recordOpened(ref, target.authorityId, observation.checkoutIdentity, async () => {
        await revalidate(target, signal);
        await observation.assertCurrent?.();
      });
    },

    async cloneHere(raw, signal) {
      const input = StudioCloneHereInputSchema.parse(raw);
      const { projectId, computerId, clientRequestId } = input;
      const attempt = { projectId, computerId, clientRequestId };
      const stored = await project(projectId);
      const target = await bind(computerId, signal);
      if (!stored.recipeKey || !target.clone) return { ...attempt, status: "failed", code: "unsupported_recipe" };
      let path: string;
      try {
        path = await target.clone.destination(input, signal);
      } catch (error: unknown) {
        if (error instanceof NativeProjectCloneError) return { ...attempt, status: "failed", code: error.code };
        throw error;
      }
      await revalidate(target, signal);
      const verified = { authorityId: target.authorityId, bindingId: target.bindingId, path, recipeKey: stored.recipeKey };
      const { dispatch, result } = await store.reserveClone(input, verified, target.clone.executorId);
      if (dispatch) void finishClone(target, target.clone, attempt, verified).catch((error: unknown) => {
        console.warn("[studio-projects] Clone receipt unavailable", error instanceof Error ? error.name : "UnknownError");
      });
      return result;
    },

    async getCloneHere(raw, signal) {
      const attempt = StudioCloneAttemptSchema.parse(raw);
      const target = await bind(attempt.computerId, signal);
      const result = await store.readClone(attempt, target);
      if (result.status === "pending" && target.clone?.recover) {
        const verified = await store.pendingCloneDestination(attempt, target);
        if (verified) {
          const deadline = AbortSignal.timeout(READ_TIMEOUT_MS);
          const scope = signal ? AbortSignal.any([deadline, signal]) : deadline;
          await revalidate(target, scope);
          const { executorId, ...destination } = verified;
          const recovered = await target.clone.recover({ attempt, path: destination.path, recipeKey: destination.recipeKey, executorId }, scope);
          if (recovered && "code" in recovered) {
            await revalidate(target, scope);
            return store.failClone(attempt, destination, recovered.code);
          }
          if (recovered) return commitClone(target, attempt, destination, recovered, scope);
        }
      }
      await revalidate(target, signal);
      return result;
    },
  };
}
