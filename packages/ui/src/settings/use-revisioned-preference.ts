"use client";
import { useCallback, useEffect, useState } from "react";

/** WS-15 owner preferences (/api/studio/*): a revisioned value and a partial-change write. */
export interface RevisionedPreference<T> {
  load(signal?: AbortSignal): Promise<T & { revision: number }>;
  save(body: { baseRevision: number; changes: Partial<T> }): Promise<T & { revision: number }>;
}

function statusOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const { status, httpStatus } = error as { status?: unknown; httpStatus?: unknown };
  return typeof status === "number" ? status : typeof httpStatus === "number" ? httpStatus : undefined;
}

export const PREFERENCE_CONFLICT_NOTICE = "Changed on another device. Showing the latest.";
export const PREFERENCE_SAVE_FAILED_NOTICE = "Couldn't save. Try again.";

/**
 * Loads one owner preference and writes only the changed fields with the base revision (disjoint stale edits merge on
 * the gateway). A 409 re-reads and says so; a 401/403 is "refused" (this session can't use it, retrying won't help).
 */
export function useRevisionedPreference<T>({ load, save }: RevisionedPreference<T>, label: string) {
  const [value, setValue] = useState<(T & { revision: number }) | null>(null);
  const [failed, setFailed] = useState<false | "failed" | "refused">(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const read = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await load(signal);
      if (signal?.aborted) return;
      setValue(next);
      setFailed(false);
    } catch (error: unknown) {
      if (signal?.aborted) return;
      console.warn(`[${label}] load failed`, error instanceof Error ? error.name : typeof error);
      const status = statusOf(error);
      setFailed(status === 401 || status === 403 ? "refused" : "failed");
    }
  }, [load, label]);

  useEffect(() => {
    const controller = new AbortController();
    void read(controller.signal);
    return () => controller.abort();
  }, [read]);

  const write = async (changes: Partial<T>) => {
    if (!value) return;
    setSaving(true);
    setNotice(null);
    try {
      setValue(await save({ baseRevision: value.revision, changes }));
    } catch (error: unknown) {
      if (statusOf(error) === 409) {
        setNotice(PREFERENCE_CONFLICT_NOTICE);
        await read();
      } else {
        console.warn(`[${label}] save failed`, error instanceof Error ? error.name : typeof error);
        setNotice(PREFERENCE_SAVE_FAILED_NOTICE);
      }
    } finally {
      setSaving(false);
    }
  };

  return { value, failed, saving, notice, write, retry: () => void read() };
}
