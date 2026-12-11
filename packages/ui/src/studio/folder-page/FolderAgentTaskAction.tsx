import { useLayoutEffect, useRef, useState } from "react";
import { Bot } from "lucide-react";
import { Button } from "../../Button.js";
import type { FolderRegistration } from "./FolderShareButton.js";

export interface FolderAgentTaskActionProps {
  computerId: string;
  path: string;
  active: boolean;
  onRegistered(): void;
}

/** Registers the empty folder on the selected runtime, then opens the existing agent task dialog. */
export function FolderAgentTaskAction({ computerId, path, active, ready, runtimeSlot, register, openTask, onRegistered }: FolderAgentTaskActionProps & {
  ready: boolean;
  runtimeSlot: string | null;
  /** Resolves through the exact current runtime; null means that selection changed. */
  register(computerId: string, runtimeSlot: string, path: string, signal: AbortSignal): Promise<FolderRegistration | null>;
  openTask(target: { runtimeSlot: string; folderPath: string; projectId: string }): boolean;
}) {
  const pending = useRef<AbortController | null>(null);
  const [loadingOperation, setLoadingOperation] = useState<AbortController | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A folder-target reply can settle before passive effects run after the tab loses the foreground.
  useLayoutEffect(() => () => pending.current?.abort(), [active, ready, runtimeSlot, computerId, path]);
  if (!runtimeSlot || !ready || !active || path === "") return null;

  const start = async () => {
    if (pending.current && !pending.current.signal.aborted) return;
    const operation = new AbortController();
    pending.current = operation;
    setLoadingOperation(operation);
    setError(null);
    try {
      const result = await register(computerId, runtimeSlot, path, operation.signal);
      if (operation.signal.aborted || !result) return;
      if (!result.ok) throw new Error("Folder registration failed");
      if (result.path !== path) {
        setError("Reopen the folder before starting an agent.");
        return;
      }
      onRegistered();
      if (!openTask({ runtimeSlot, folderPath: path, projectId: result.projectId })) throw new Error("Agent task dialog unavailable");
    } catch (failure: unknown) {
      if (!operation.signal.aborted) {
        console.warn("[studio] could not open a folder agent task", failure instanceof Error ? failure.name : "UnknownError");
        setError("Couldn’t open an agent task in this folder. Try again.");
      }
    } finally {
      if (pending.current === operation) pending.current = null;
      setLoadingOperation((current) => current === operation ? null : current);
    }
  };
  const busy = loadingOperation !== null;
  return <>
    <Button tone="studio" variant="outline" size="sm" disabled={busy} aria-busy={busy || undefined} onClick={start}><Bot aria-hidden />Start an agent</Button>
    {error ? <p className="st-folder-empty-desc st-folder-start-error" role="alert">{error}</p> : null}
  </>;
}
