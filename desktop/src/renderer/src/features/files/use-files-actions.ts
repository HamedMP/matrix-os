import { useLayoutEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { toast } from "sonner";
import { AppError, diagnosticErrorKind } from "../../lib/errors";
import { useConnection } from "../../stores/connection";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../../stores/runtime-generation";
import { canMutateBrowserEntry } from "./browser-entries";

type ClipboardEntry = { path: string; operation: "copy" | "cut" };

type FileChange =
  | { kind: "duplicate"; path: string }
  | { kind: "paste"; entry: ClipboardEntry; destination: string };

export function useFilesActions(
  enabled: boolean,
  onSettled: (source: string, destination: string | null, moved: boolean) => void,
) {
  const [runtimeSlot, authGeneration, platformHost, userId, status] = useConnection(useShallow(
    (state) => [state.runtimeSlot, state.authGeneration, state.platformHost, state.userId, state.status] as const,
  ));
  const [clipboard, setClipboard] = useState<ClipboardEntry | null>(null);
  const [pending, setPending] = useState(false);
  const scope = useRef<AbortController | null>(null);
  const request = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    setClipboard(null);
    setPending(false);
    if (status !== "signed-in") return;
    const controller = new AbortController();
    scope.current = controller;
    return () => {
      controller.abort();
      scope.current = null;
      request.current = null;
    };
  }, [runtimeSlot, authGeneration, platformHost, userId, status]);

  // The tabs keep their listings while another Files scope is active.
  // Let an admitted transfer finish and reconcile those listings, but require
  // a fresh clipboard entry before starting any transfer on returning.
  useLayoutEffect(() => {
    // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change -- Leaving personal Files revokes the clipboard before a retained tab can use it again.
    if (!enabled) setClipboard(null);
  }, [enabled]);

  function captureAuthority() {
    const signal = scope.current?.signal;
    const generation = captureRuntimeGeneration();
    const isCurrent = () => {
      const current = useConnection.getState();
      return !!signal && !signal.aborted && isCurrentRuntimeGeneration(generation)
        && current.status === "signed-in" && current.runtimeSlot === runtimeSlot
        && current.authGeneration === authGeneration && current.platformHost === platformHost
        && current.userId === userId;
    };
    return isCurrent;
  }

  function putOnClipboard(path: string, operation: ClipboardEntry["operation"]) {
    const isCurrent = captureAuthority();
    if (enabled && !request.current && canMutateBrowserEntry(path) && isCurrent()) {
      setClipboard({ path, operation });
    }
  }

  function pasteTarget(directory: string): string | null {
    if (!clipboard) return null;
    const name = clipboard.path.slice(clipboard.path.lastIndexOf("/") + 1);
    const target = directory ? directory + "/" + name : name;
    if (target.startsWith(clipboard.path + "/") || !canMutateBrowserEntry(target)) return null;
    return target;
  }

  async function mutate(change: FileChange) {
    const { api } = useConnection.getState();
    const isCurrent = captureAuthority();
    const controller = scope.current;
    if (!enabled || !api || !controller || request.current || !isCurrent()) return;

    const duplicate = change.kind === "duplicate";
    const source = duplicate ? change.path : change.entry.path;
    const destination = duplicate ? null : change.destination;
    const move = !duplicate && change.entry.operation === "cut";
    if (destination === source) {
      toast.error("An item with that name already exists in this folder.");
      return;
    }

    request.current = controller;
    setPending(true);
    let ok = false;
    try {
      const client = api.forSession({ runtimeSlot, authGeneration });
      const endpoint = duplicate ? "duplicate" : move ? "rename" : "copy";
      const body = duplicate ? { path: source } : { from: source, to: destination };
      const result = await client.post<{ ok?: unknown }>("/api/files/" + endpoint, body, {
        signal: controller.signal, maxBytes: 4096, omitErrorBody: true,
      });
      if (result?.ok !== true) throw new Error("Unconfirmed Files operation");
      ok = true;
      if (move && isCurrent()) setClipboard(null);
    } catch (error: unknown) {
      if (!isCurrent()) return;
      console.warn("[files] File action failed:", diagnosticErrorKind(error));
      toast.error(error instanceof AppError && error.httpStatus === 409
        ? "An item with that name already exists in this folder."
        : duplicate ? "Could not confirm the duplicate. Check this folder before trying again."
          : "Could not confirm the transfer. Check both folders before trying again.");
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (isCurrent()) {
          // react-doctor-disable-next-line react-doctor/no-loading-flag-reset-outside-finally -- The finally block only settles state for its live authority.
          setPending(false);
          onSettled(source, destination, move && ok);
        }
      }
    }
  }

  async function copyPath(path: string) {
    const isCurrent = captureAuthority();
    if (!enabled || !isCurrent()) return;
    try {
      await navigator.clipboard.writeText(path);
    } catch (error: unknown) {
      if (!isCurrent()) return;
      console.warn("[files] Clipboard write failed:", diagnosticErrorKind(error));
      toast.error("Could not copy the path. Check clipboard access and try again.");
    }
  }

  return {
    pending,
    canPaste: (directory: string) => pasteTarget(directory) !== null,
    putOnClipboard,
    paste(directory: string) {
      const destination = pasteTarget(directory);
      if (clipboard && destination !== null) void mutate({ kind: "paste", entry: clipboard, destination });
    },
    duplicate(path: string) {
      if (canMutateBrowserEntry(path)) void mutate({ kind: "duplicate", path });
    },
    copyPath(path: string) { void copyPath(path); },
  };
}

export type FilesActions = ReturnType<typeof useFilesActions>;
