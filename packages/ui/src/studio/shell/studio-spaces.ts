import { useEffect, useSyncExternalStore } from "react";

import type { StudioSpaceRecord, StudioSpaceMember } from "../model/sidebar-v1.js";

type RequestOptions = { signal: AbortSignal };

/** Each host validates the Platform envelope before passing its result to the controller. */
export interface StudioSpacesPort<Space extends StudioSpaceRecord, Item, Membership extends StudioSpaceMember<Item>> {
  list(input: Record<string, never>, options: RequestOptions): Promise<{ spaces: readonly Space[] }>;
  members(input: { items: Item[] }, options: RequestOptions): Promise<{ memberships: readonly Membership[] }>;
  update(input: { id: string; baseRevision: number; pinned: boolean }, options: RequestOptions): Promise<Space>;
}

export interface StudioSpacesSnapshot<Space extends StudioSpaceRecord> {
  readonly spaces: readonly Space[];
  readonly status: "signed-out" | "loading" | "ready" | "unavailable";
}

const SIGNED_OUT = { spaces: [], status: "signed-out" } as const;
const LOADING = { spaces: [], status: "loading" } as const;
const MAX_MEMBERS_PER_REQUEST = 30;

/** One owner-session controller for the sidebar, pin writes and the registered Space page. */
export function createStudioSpacesController<Space extends StudioSpaceRecord, Item, Membership extends StudioSpaceMember<Item>>() {
  type Port = StudioSpacesPort<Space, Item, Membership>;
  let binding: { key: string; port: Port; lifetime: AbortController; authority: symbol } | null = null;
  let snapshot: StudioSpacesSnapshot<Space> = SIGNED_OUT;
  let refreshId = 0;
  let queue: Promise<unknown> = Promise.resolve();
  const listeners = new Set<() => void>();

  function publish(next: StudioSpacesSnapshot<Space>) {
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function current() {
    if (!binding) throw new DOMException("Space owner session unavailable", "InvalidStateError");
    return binding;
  }

  return {
    getSnapshot: () => snapshot,
    captureAuthority: () => binding?.authority ?? null,
    isBound: (key: string, port: Port) => binding?.key === key && binding.port === port,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    bind(key: string | null, port: Port | null) {
      if (binding?.key === key && binding.port === port) return;
      if (!binding && (!key || !port)) return;
      binding?.lifetime.abort();
      binding = key && port ? { key, port, lifetime: new AbortController(), authority: Symbol("Studio Space session") } : null;
      queue = Promise.resolve();
      publish(binding ? LOADING : SIGNED_OUT);
    },
    async refresh() {
      const active = binding;
      if (!active) return;
      const signal = active.lifetime.signal;
      const id = ++refreshId;
      const applies = () => !signal.aborted && id === refreshId;
      try {
        const { spaces } = await active.port.list({}, { signal });
        if (!applies()) return;
        // An overlapping pin may have acknowledged a newer revision of a listed Space.
        const currentById = new Map(snapshot.spaces.map((space) => [space.id, space]));
        publish({ status: "ready", spaces: spaces.map((space) => {
          const known = currentById.get(space.id);
          return known && known.revision > space.revision ? known : space;
        }) });
      } catch (error: unknown) {
        if (applies()) publish({ ...snapshot, status: "unavailable" });
        if (!signal.aborted) throw error;
      }
    },
    async members(items: readonly Item[], requestSignal?: AbortSignal): Promise<readonly Membership[]> {
      const active = current();
      const signal = requestSignal ? AbortSignal.any([active.lifetime.signal, requestSignal]) : active.lifetime.signal;
      signal.throwIfAborted();
      const memberships: Membership[] = [];
      for (let start = 0; start < items.length; start += MAX_MEMBERS_PER_REQUEST) {
        signal.throwIfAborted();
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- Keep one bounded request in flight so a retired owner or inventory skips subsequent batches.
        const result = await active.port.members({ items: items.slice(start, start + MAX_MEMBERS_PER_REQUEST) }, { signal });
        signal.throwIfAborted();
        memberships.push(...result.memberships);
      }
      return memberships;
    },
    async setPinned(scopeId: string, pinned: boolean): Promise<Space> {
      const active = current();
      const signal = active.lifetime.signal;
      const loaded = snapshot.status === "ready" ? snapshot.spaces.find(({ id }) => `user:${id}` === scopeId) : undefined;
      if (!loaded) throw new DOMException("Space is unavailable", "InvalidStateError");
      const input = { id: loaded.id, baseRevision: loaded.revision, pinned };
      const run = queue.then(async () => {
        signal.throwIfAborted();
        const saved = await active.port.update(input, { signal });
        signal.throwIfAborted();
        if (saved.id !== loaded.id || saved.revision <= loaded.revision || saved.pinned !== pinned) throw new Error("Invalid Space update receipt");
        publish({ status: "ready", spaces: snapshot.spaces.map((space) => space.id === saved.id && space.revision <= saved.revision ? saved : space) });
        return saved;
      });
      // A refused revision must not prevent subsequent writes on this binding.
      queue = run.catch((error: unknown) => error);
      return run;
    },
  };
}

export type StudioSpacesController<Space extends StudioSpaceRecord, Item, Membership extends StudioSpaceMember<Item>> =
  ReturnType<typeof createStudioSpacesController<Space, Item, Membership>>;

const noAuthority = () => null;
const signedOut = () => SIGNED_OUT;

export function useStudioSpaceAuthority(controller: { subscribe(listener: () => void): () => void; captureAuthority(): symbol | null }) {
  return useSyncExternalStore(controller.subscribe, controller.captureAuthority, noAuthority);
}

export function useStudioSpaces<Space extends StudioSpaceRecord, Item, Membership extends StudioSpaceMember<Item>>(
  controller: StudioSpacesController<Space, Item, Membership>, key: string | null, port: StudioSpacesPort<Space, Item, Membership> | null,
): StudioSpacesSnapshot<Space> {
  useEffect(() => {
    controller.bind(key, port);
    if (!key || !port) return;
    const refresh = () => {
      void controller.refresh().catch((error: unknown) => {
        console.warn("[studio-spaces] Owner Space list unavailable", error instanceof Error ? error.name : "UnknownError");
      });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      controller.bind(null, null);
    };
  }, [controller, key, port]);
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, signedOut);
  if (!key || !port) return SIGNED_OUT;
  return controller.isBound(key, port) ? snapshot : LOADING;
}
