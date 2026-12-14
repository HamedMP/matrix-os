import { hostFiles, type FilesPort } from "@mos/client";
import type { FileResult } from "@mos/contracts";
import { useEffect, useEffectEvent, useState } from "react";

export const useFiles = (): FilesPort => hostFiles();

type Loaded<T> = { readonly key: string; readonly result: FileResult<T> };

export type FileQuery<T> = {
  readonly result: FileResult<T> | undefined;
  readonly reload: () => void;
};

export const useFileQuery = <T>(key: string | null, load: () => Promise<FileResult<T>>): FileQuery<T> => {
  const [loaded, setLoaded] = useState<Loaded<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const token = key === null ? null : `${attempt}:${key}`;
  const run = useEffectEvent(load);

  useEffect(() => {
    if (token === null) return;
    let live = true;
    run()
      .then((result) => {
        if (live) setLoaded({ key: token, result });
      })
      .catch((error: unknown) => {
        if (!(error instanceof Error)) throw error;
        console.error("files: request failed", error.message);
        if (live) setLoaded({ key: token, result: { ok: false, error: "failed" } });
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
