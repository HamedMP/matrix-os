import { useCallback, useEffect, useState } from "react";
import type { StoreInstallJob } from "@matrix-os/contracts/store";
import type { StoreClient } from "./store-port.js";

const POLL_MS = 1000;
/** Installs hidden mid-way are few; the oldest is dropped past this (its app still installs). */
const MAX_TRACKED = 4;

/**
 * Keeps following installs whose dialog was hidden, so Get turns into Open when they finish
 * (onInstalled) even though the dialog that polled them is gone.
 */
export function useBackgroundInstalls(client: StoreClient, onInstalled: (job: StoreInstallJob) => void): (jobId: string) => void {
  const [jobIds, setJobIds] = useState<string[]>([]);
  const track = useCallback((jobId: string) => setJobIds(ids => (ids.includes(jobId) ? ids : [...ids, jobId].slice(-MAX_TRACKED))), []);
  useEffect(() => {
    if (jobIds.length === 0) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void Promise.all(jobIds.map(id => client.installJob(id, controller.signal).then(
        job => job,
        (error: unknown) => { if (!controller.signal.aborted) console.warn("[store] background install status unavailable", error instanceof Error ? error.name : "UnknownError"); return null; },
      ))).then(jobs => {
        if (controller.signal.aborted) return;
        const settled = jobs.filter((job): job is StoreInstallJob => job !== null && (job.state === "installed" || job.state === "failed"));
        for (const job of settled) if (job.state === "installed") onInstalled(job);
        const done = new Set(settled.map(job => job.id));
        // A changed list re-arms the poll; an unchanged one is copied so the effect runs again.
        setJobIds(ids => ids.filter(id => !done.has(id)));
      });
    }, POLL_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, jobIds, onInstalled]);
  return track;
}
