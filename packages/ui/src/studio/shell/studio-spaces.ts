import { useEffect, useSyncExternalStore } from "react";
import { temporarySpaces } from "./temporary-spaces.js";
import { isMatrixClientError } from "@matrix-os/client";
import type { MatrixClient } from "@matrix-os/client";
import type {
  StudioSpace, StudioSpaceCreateInput, StudioSpaceDeleteInput, StudioSpaceImportLegacyInput, StudioSpaceItem,
  StudioSpaceMapHerdrInput, StudioSpaceSetMembershipInput, StudioSpaceUpdateInput,
} from "@matrix-os/contracts/studio";

export type StudioSpacesSdk = MatrixClient["studio"]["spaces"];
export interface StudioSpacesSnapshot {
  readonly temporary?: boolean;
  readonly canStartTemporary?: boolean;
  readonly spaces: readonly StudioSpace[];
  readonly status: "signed-out" | "loading" | "ready" | "unavailable";
}
const SIGNED_OUT: StudioSpacesSnapshot = { spaces: [], status: "signed-out" };
const LOADING: StudioSpacesSnapshot = { spaces: [], status: "loading" };

/** One controller per host, shared by the shell, sidebar, tab restore and the 97.3 page. */
export function createStudioSpacesController() {
  let binding: { owner: string; client: StudioSpacesSdk; temporary?: StudioSpacesSdk; abort: AbortController; authority: symbol } | null = null;
  let snapshot = SIGNED_OUT;
  let epoch = 0;
  let refreshId = 0;
  let queue: Promise<unknown> = Promise.resolve();
  const listeners = new Set<() => void>();

  function publish(next: StudioSpacesSnapshot) {
    snapshot = binding?.temporary ? { ...next, temporary: true } : next;
    for (const listener of listeners) listener();
  }

  function current() {
    if (!binding) throw new DOMException("Studio spaces require a signed-in owner", "InvalidStateError");
    return binding;
  }

  function write<R>(send: (client: StudioSpacesSdk, options: { signal: AbortSignal }) => Promise<R>,
    apply: (result: R, spaces: readonly StudioSpace[]) => readonly StudioSpace[], editorSignal?: AbortSignal) {
    const active = current();
    const ownerSignal = active.abort.signal;
    const signal = editorSignal ? AbortSignal.any([ownerSignal, editorSignal]) : ownerSignal;
    const run = queue.then(async () => {
      signal.throwIfAborted();
      const result = await send(active.temporary ?? active.client, { signal });
      ownerSignal.throwIfAborted();
      epoch += 1;
      publish({ status: "ready", spaces: apply(result, snapshot.spaces) });
      ownerSignal.throwIfAborted();
      editorSignal?.throwIfAborted();
      return result;
    });
    // Let subsequent writes proceed after a failed one. The caller observes the result of its own write.
    queue = run.catch((error: unknown) => error);
    return run;
  }

  function upsert(space: StudioSpace, spaces: readonly StudioSpace[]) {
    const index = spaces.findIndex(({ id }) => id === space.id);
    if (index < 0) return [...spaces, space];
    if (spaces[index]!.revision > space.revision) return spaces;
    return spaces.map((entry) => entry.id === space.id ? space : entry);
  }

  return {
    getSnapshot: () => snapshot,
    captureAuthority: () => binding?.authority ?? null,
    isBound: (owner: string, client: StudioSpacesSdk) => binding?.owner === owner && binding.client === client,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    bind(owner: string | null, client: StudioSpacesSdk | null) {
      if (binding?.owner === owner && binding?.client === client) return;
      binding?.abort.abort();
      binding = owner && client ? { owner, client, abort: new AbortController(), authority: Symbol("Studio spaces owner binding") } : null;
      queue = Promise.resolve();
      epoch += 1;
      publish(binding ? LOADING : SIGNED_OUT);
    },
    startTemporary() {
      if (!binding || !snapshot.canStartTemporary || snapshot.spaces.length || binding.temporary) return false;
      binding.abort.abort();
      binding = { ...binding, temporary: temporarySpaces(), authority: Symbol("Window Spaces"), abort: new AbortController() };
      epoch += 1;
      queue = Promise.resolve();
      publish({status: "ready", spaces: []});
      return true;
    },
    async refresh() {
      const active = binding;
      if (!active) return;
      const revision = epoch;
      const id = ++refreshId;
      const applies = () => binding === active && id === refreshId && revision === epoch;
      try {
        const { spaces } = await (active.temporary ?? active.client).list({}, { signal: active.abort.signal });
        if (applies()) publish({ status: "ready", spaces });
      } catch (error: unknown) {
        if (applies()) {
          const missing = isMatrixClientError(error) && error.code === "not_found" && !snapshot.spaces.length;
          publish({ spaces: snapshot.spaces, status: "unavailable", ...(missing ? {canStartTemporary: true} : {}) });
        }
        if (!active.abort.signal.aborted) throw error;
      }
    },
    async members(items: StudioSpaceItem[]) {
      const active = current();
      const result = await (active.temporary ?? active.client).members({ items }, { signal: active.abort.signal });
      active.abort.signal.throwIfAborted();
      return result.memberships;
    },
    async create(input: StudioSpaceCreateInput, options: { signal?: AbortSignal; canDispatch?: () => boolean } = {}) {
      return write((client, callOptions) => {
        if (options.canDispatch && !options.canDispatch()) throw new DOMException("Studio Space changed", "AbortError");
        return client.create(input, callOptions);
      }, upsert, options.signal);
    },
    async update(input: StudioSpaceUpdateInput, options: { signal?: AbortSignal; canDispatch?: () => boolean } = {}) {
      return write((client, callOptions) => {
        if (options.canDispatch && !options.canDispatch()) throw new DOMException("Studio Space changed", "AbortError");
        return client.update(input, callOptions);
      }, upsert, options.signal);
    },
    async delete(input: StudioSpaceDeleteInput) {
      return write((client, options) => client.delete(input, options), ({ id }, spaces) => spaces.filter((space) => space.id !== id));
    },
    async setMembership(input: StudioSpaceSetMembershipInput, options: { canDispatch?: () => boolean } = {}) {
      return write((client, callOptions) => {
        if (options.canDispatch && !options.canDispatch()) throw new DOMException("Studio Space changed", "AbortError");
        return client.setMembership(input, callOptions);
      }, upsert);
    },
    async mapHerdr(input: StudioSpaceMapHerdrInput, options: { canDispatch?: () => boolean } = {}) {
      return write((client, callOptions) => {
        if (options.canDispatch && !options.canDispatch()) throw new DOMException("Studio Space changed", "AbortError");
        return client.mapHerdr(input, callOptions);
      }, upsert);
    },
    async importLegacy(input: StudioSpaceImportLegacyInput) { return write((client, options) => client.importLegacy(input, options), upsert); },
  };
}

export type StudioSpacesController = ReturnType<typeof createStudioSpacesController>;

const noAuthority = () => null;
export function useStudioSpaceAuthority(controller: StudioSpacesController) {
  return useSyncExternalStore(controller.subscribe, controller.captureAuthority, noAuthority);
}

export function useStudioSpaces(controller: StudioSpacesController, owner: string | null, client: StudioSpacesSdk | null) {
  useEffect(() => {
    controller.bind(owner, client);
    if (!owner || !client) return;
    const refresh = () => {
      void controller.refresh().catch((error: unknown) => {
        console.warn("[studio-spaces] refresh failed", error instanceof Error ? error.name : "UnknownError");
      });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      controller.bind(null, null);
    };
  }, [controller, owner, client]);
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, () => SIGNED_OUT);
  if (!owner || !client) return SIGNED_OUT;
  return controller.isBound(owner, client) ? snapshot : LOADING;
}
