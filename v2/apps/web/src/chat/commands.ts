import { ChatError, hostChats } from "@mos/client/chat";
import type { ComputerId, FolderPath, HarnessCommands, HarnessKind, SearchFilesResult } from "@mos/contracts";
import { useEffect, useState, useSyncExternalStore } from "react";

export type Loaded<T> =
  | { readonly state: "idle" }
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly value: T }
  | { readonly state: "failed" };

const idle: Loaded<never> = { state: "idle" };
const cache = new Map<string, Loaded<HarnessCommands>>();
const fetchedAt = new Map<string, number>();
const listeners = new Set<() => void>();
const maxEntries = 16;
const freshMs = 60_000;

const keyOf = (id: ComputerId, harness: HarnessKind, cwd: FolderPath | null) => `${id}:${harness}\u0000${cwd ?? "~"}`;

const publish = (key: string, entry: Loaded<HarnessCommands>) => {
  cache.delete(key);
  cache.set(key, entry);
  for (const old of cache.keys()) {
    if (cache.size <= maxEntries) break;
    cache.delete(old);
    fetchedAt.delete(old);
  }
  for (const listener of listeners) listener();
};

const load = (id: ComputerId, harness: HarnessKind, cwd: FolderPath | null) => {
  const key = keyOf(id, harness, cwd);
  const current = cache.get(key);
  if (current?.state === "loading") return;
  if (current?.state === "ready" && Date.now() - (fetchedAt.get(key) ?? 0) < freshMs) return;
  if (current?.state !== "ready") publish(key, { state: "loading" });
  hostChats(id)
    .commands({ harness, cwd })
    .then(
      (value) => {
        fetchedAt.set(key, Date.now());
        publish(key, { state: "ready", value });
      },
      (error: unknown) => {
        if (!(error instanceof ChatError)) throw error;
        publish(key, { state: "failed" });
      },
    );
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useHarnessCommands = (
  id: ComputerId,
  harness: HarnessKind | null,
  cwd: FolderPath | null,
  wanted: boolean,
) => {
  const key = harness ? keyOf(id, harness, cwd) : null;
  useEffect(() => {
    if (wanted && harness && hostChats(id).availability === "available") load(id, harness, cwd);
  }, [id, wanted, harness, cwd]);
  return useSyncExternalStore(subscribe, () => (key ? (cache.get(key) ?? idle) : idle));
};

type Found = { readonly key: string; readonly result: Loaded<SearchFilesResult> };

export const useFileSearch = (id: ComputerId, cwd: FolderPath | null, query: string | null) => {
  const key = query === null ? null : `${id}:${cwd ?? "~"}\u0000${query}`;
  const [found, setFound] = useState<Found | null>(null);
  useEffect(() => {
    if (query === null || key === null || hostChats(id).availability !== "available") return;
    let live = true;
    const timer = window.setTimeout(() => {
      hostChats(id)
        .searchFiles(cwd ?? "~", query)
        .then(
          (value) => {
            if (live) setFound({ key, result: { state: "ready", value } });
          },
          (error: unknown) => {
            if (!(error instanceof ChatError)) throw error;
            if (live) setFound({ key, result: { state: "failed" } });
          },
        );
    }, 90);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [id, cwd, query, key]);
  if (key === null) return { current: idle, stale: null };
  return found?.key === key
    ? { current: found.result, stale: null }
    : {
        current: { state: "loading" } as const,
        stale:
          found?.key.startsWith(`${id}:${cwd ?? "~"}\u0000`) && found.result.state === "ready"
            ? found.result.value
            : null,
      };
};
