import { hostFiles, type FilesPort } from "@mos/client";
import type { FileResult } from "@mos/contracts";
import { use, useMemo, useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";

import { FilesScope, filesOn } from "./computer";
import { cachedResult, generationOf, rememberEntries, storeResult, subscribeCache } from "./query-cache";

export const useFiles = (): FilesPort => {
  const id = use(FilesScope);
  return useMemo(() => (id ? filesOn(hostFiles(), id) : hostFiles()), [id]);
};

type Loaded<T> = { readonly key: string; readonly result: FileResult<T> };

export type FileQuery<T> = {
  readonly result: FileResult<T> | undefined;
  readonly reload: () => void;
};

const failed = (error: unknown) => {
  if (!(error instanceof Error)) throw error;
  console.error("files: request failed", error.message);
  return { ok: false, error: "failed" } as const;
};

export const useFileQuery = <T>(key: string | null, load: () => Promise<FileResult<T>>): FileQuery<T> => {
  const [loaded, setLoaded] = useState<Loaded<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const token = key === null ? null : `${attempt}:${key}`;
  const run = useEffectEvent(load);

  useEffect(() => {
    if (token === null) return;
    let live = true;
    void run()
      .catch(failed)
      .then((result) => {
        if (live) setLoaded({ key: token, result });
      });
    return () => {
      live = false;
    };
  }, [token]);

  return {
    result: loaded !== null && loaded.key === token ? loaded.result : undefined,
    reload: () => setAttempt((value) => value + 1),
  };
};

const isResult = <T>(value: FileResult<unknown> | undefined): value is FileResult<T> => value !== undefined;

export const useCachedQuery = <T>(key: string, load: () => Promise<FileResult<T>>): FileQuery<T> => {
  const cached = useSyncExternalStore(subscribeCache, () => cachedResult(key));
  const generation = useSyncExternalStore(subscribeCache, () => generationOf(key));
  const [attempt, setAttempt] = useState(0);
  const run = useEffectEvent(load);
  const token = `${attempt}.${generation}|${key}`;

  useEffect(() => {
    let live = true;
    const requested = token.slice(token.indexOf("|") + 1);
    void run()
      .catch(failed)
      .then((result) => {
        if (live) storeResult(requested, result);
      });
    return () => {
      live = false;
    };
  }, [token]);

  return { result: isResult<T>(cached) ? cached : undefined, reload: () => setAttempt((value) => value + 1) };
};

export const listKey = (path: string, hidden: boolean) => `${hidden ? "listh" : "list"}:${path}`;
export const statKey = (path: string) => `stat:${path}`;

export const useListing = (path: string, hidden: boolean) => {
  const files = useFiles();
  return useCachedQuery(listKey(path, hidden), async () => {
    const result = await files.list({ path, hidden });
    if (result.ok) rememberEntries(result.value.entries);
    return result;
  });
};

export const usePeek = <T>(key: string): FileResult<T> | undefined => {
  const cached = useSyncExternalStore(subscribeCache, () => cachedResult(key));
  return isResult<T>(cached) ? cached : undefined;
};

export const useEntry = (path: string) => {
  const files = useFiles();
  return useCachedQuery(statKey(path), () => files.stat({ path }));
};

export const useDelayed = (active: boolean, delayMs: number) => {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => setShown(true), delayMs);
    return () => {
      window.clearTimeout(timer);
      setShown(false);
    };
  }, [active, delayMs]);
  return active && shown;
};
