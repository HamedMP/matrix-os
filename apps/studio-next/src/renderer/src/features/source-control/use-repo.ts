import { useEffect } from "react";
import { useClient } from "@/platform/client";
import { loadRepo, repoKey, useSourceControl, type RepoEntry } from "./store";
import type { RepoRef } from "./types";

const POLL_MS = 10_000;

/**
 * The repo's live entry: loads now, then every 10 s while mounted and on window focus, so edits an agent
 * makes show up without a click. Polling pauses while the window is hidden.
 */
export function useRepoEntry(repo: RepoRef | null): RepoEntry | null {
  const client = useClient();
  const key = repo ? repoKey(repo) : null;
  const entry = useSourceControl((state) => (key ? state.repos[key] ?? null : null));

  useEffect(() => {
    if (!repo) return;
    const refresh = () => { if (document.visibilityState !== "hidden") void loadRepo(client, repo, false); };
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    window.addEventListener("focus", refresh);
    return () => { clearInterval(timer); window.removeEventListener("focus", refresh); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for the repo.
  }, [client, key]);

  return entry;
}

/** Changed-file count for the right panel's Changes badge (null while unknown). */
export function useChangesCount(repo: RepoRef | null): number | null {
  const key = repo ? repoKey(repo) : null;
  return useSourceControl((state) => {
    const entry = key ? state.repos[key] : undefined;
    return entry?.phase === "ready" && entry.status ? entry.status.files.length : null;
  });
}
