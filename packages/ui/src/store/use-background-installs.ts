import { useCallback, useEffect, useState } from "react";
import type { StoreInstallJob, StoreInstalledApp } from "@matrix-os/contracts/store";
import { JOB_POLL_MAX_FAILURES, isPermanentJobError, isTerminal, jobPollDelay, settleLostJob } from "./install-model.js";
import { StoreRequestError, type StoreClient } from "./store-port.js";

const POLL_MS = 1000;
/** Installs hidden mid-way are few; the oldest is dropped past this (its app still installs). */
const MAX_TRACKED = 4;

/**
 * `last` is the newest status read (the dialog hands over its own), kept to tell which listing a
 * job that later expires was installing. `unread` counts installed lists in a row that could not
 * be read while the job was lost: past JOB_POLL_MAX_FAILURES its outcome stays unknown and it is no
 * longer followed.
 */
interface Tracked { id: string; failures: number; last: StoreInstallJob | null; unread: number }
type Checked = { entry: Tracked; job: StoreInstallJob } | { entry: Tracked; job: null; lost: boolean };

/**
 * Keeps following installs whose dialog was hidden, so Get turns into Open when they finish
 * (onInstalled) even though the dialog that polled them is gone. A job is followed until it ends,
 * the gateway no longer has it, or its status stayed unreadable for a bounded number of tries;
 * a job that was lost is settled from what is installed on the computer. While the computer says
 * that app is not settled yet (`pendingPublication`), the lost job stays followed: it is reported
 * when the app is settled as installed, and dropped when it is taken back.
 */
export function useBackgroundInstalls(client: StoreClient, onInstalled: (job: StoreInstallJob) => void): (jobId: string, last?: StoreInstallJob | null) => void {
  const [tracked, setTracked] = useState<Tracked[]>([]);
  const track = useCallback((jobId: string, last: StoreInstallJob | null = null) => setTracked(list => (list.some(entry => entry.id === jobId) ? list : [...list, { id: jobId, failures: 0, last, unread: 0 }].slice(-MAX_TRACKED))), []);
  useEffect(() => {
    if (tracked.length === 0) return;
    const controller = new AbortController();
    const check = (entry: Tracked): Promise<Checked> => client.installJob(entry.id, controller.signal).then(
      job => ({ entry, job }),
      (error: unknown) => {
        const code = error instanceof StoreRequestError ? error.code : "unknown";
        if (!controller.signal.aborted) console.warn("[store] background install status unavailable", code);
        // Gone for good, or unreadable too many times in a row: stop following it.
        return { entry, job: null, lost: isPermanentJobError(code) || entry.failures + 1 >= JOB_POLL_MAX_FAILURES };
      },
    );
    const installedApps = (): Promise<StoreInstalledApp[] | null> => client.installed(controller.signal).then(
      page => page.items,
      (error: unknown) => {
        if (!controller.signal.aborted) console.warn("[store] installed apps unavailable", error instanceof StoreRequestError ? error.code : "unknown");
        return null;
      },
    );
    // While every followed job is failing the wait doubles; one healthy job keeps the normal pace.
    const timer = setTimeout(() => {
      void (async () => {
        const checked = await Promise.all(tracked.map(check));
        if (controller.signal.aborted) return;
        const lost = checked.flatMap(result => (result.job === null && result.lost && result.entry.last ? [result.entry.last] : []));
        const installed = lost.length > 0 ? await installedApps() : null;
        if (controller.signal.aborted) return;
        for (const result of checked) if (result.job?.state === "installed") onInstalled(result.job);
        // Lost jobs whose app is on the computer and not settled yet: the answer is still open.
        const undecided = new Set<string>();
        const unreadable = installed === null && lost.length > 0;
        for (const job of lost) {
          // The list could not be read: how the install ended is unknown, so keep following it.
          if (!installed) { undecided.add(job.id); continue; }
          const settled = settleLostJob(job, installed);
          if (settled?.state === "installed") onInstalled(settled);
          else if (settled && !isTerminal(settled)) undecided.add(job.id);
        }
        const byId = new Map(checked.map(result => [result.entry.id, result]));
        // A new list every time, so the effect arms the next check.
        setTracked(list => list.flatMap(entry => {
          const result = byId.get(entry.id);
          if (!result) return [entry];
          if (result.job) return isTerminal(result.job) ? [] : [{ id: entry.id, failures: 0, last: result.job, unread: 0 }];
          if (!result.lost) return [{ ...entry, failures: entry.failures + 1 }];
          if (!undecided.has(entry.id)) return [];
          // Still followed (at the backed-off pace) until the computer says how the install ended,
          // but not through an outage that never ends.
          const unread = unreadable ? entry.unread + 1 : 0;
          return unread >= JOB_POLL_MAX_FAILURES ? [] : [{ ...entry, failures: entry.failures + 1, unread }];
        }));
      })();
    }, jobPollDelay(POLL_MS, Math.min(...tracked.map(entry => entry.failures))));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, tracked, onInstalled]);
  return track;
}
