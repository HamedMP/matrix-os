"use client";

/**
 * Versions (spec 2797 → Protected core, Recovery): every saved revision of
 * the open view, newest first, with who made it and its one-line summary.
 * Restore writes a new revision equal to the one picked, so history is never
 * rewritten and a restore can itself be undone. Drawn by the host, never by a
 * view. The list and the board stay as they are until the gateway confirms.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { XIcon } from "../../lib/hugeicons";
import { listVersions, restoreRevision } from "./recovery";

const RESTORE_FAILED = "Matrix could not restore that version. Your view is unchanged.";
const LOAD_FAILED = "Matrix could not load the versions of this view.";

export interface VersionsProps {
  gatewayUrl: string;
  viewId: string;
  onClose(): void;
  /** Reloads the board once the gateway has saved the restore. */
  onRestored(): Promise<void>;
}

function when(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function Versions({ gatewayUrl, viewId, onClose, onRestored }: VersionsProps) {
  const queryClient = useQueryClient();
  const key = ["blackboard", "versions", gatewayUrl, viewId] as const;
  const versions = useQuery({ queryKey: key, queryFn: () => listVersions(gatewayUrl, viewId) });
  const [restoring, setRestoring] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const restore = async (revision: number) => {
    setRestoring(revision);
    setError(null);
    const ok = await restoreRevision(gatewayUrl, viewId, revision);
    if (ok) {
      await onRestored();
      await queryClient.invalidateQueries({ queryKey: key });
    } else {
      setError(RESTORE_FAILED);
    }
    setRestoring(null);
  };

  const entries = versions.data ?? [];
  return (
    <dialog open aria-label="Versions" className="bb-versions" data-host-surface="versions" onKeyDown={(event) => event.key === "Escape" && onClose()}>
      <header className="bb-versions-head">
        <h2>Versions</h2>
        <button type="button" className="bb-icon-button" aria-label="Close versions" onClick={onClose}>
          <XIcon size={16} aria-hidden />
        </button>
      </header>
      {error ? <p role="alert" className="bb-versions-note" data-tone="error">{error}</p> : null}
      {versions.isError ? <p role="alert" className="bb-versions-note" data-tone="error">{LOAD_FAILED}</p> : null}
      {versions.isSuccess && entries.length === 0 ? <p className="bb-versions-note">No versions yet.</p> : null}
      <ol className="bb-versions-list" aria-busy={versions.isPending || restoring !== null}>
        {entries.map((entry, index) => (
          <li key={entry.revision} className="bb-version">
            <div className="bb-version-text">
              <span>{entry.summary}</span>
              <span className="bb-version-meta">{`${entry.author === "kernel" ? "Matrix" : "You"} · ${when(entry.at)}`}</span>
            </div>
            {index === 0 ? <span className="bb-version-meta">Current</span> : (
              <button
                type="button"
                className="bb-toast-action"
                disabled={restoring !== null}
                aria-label={`Restore: ${entry.summary}`}
                onClick={() => void restore(entry.revision)}
              >
                {restoring === entry.revision ? "Restoring" : "Restore"}
              </button>
            )}
          </li>
        ))}
      </ol>
    </dialog>
  );
}
