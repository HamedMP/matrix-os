"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FileEntry } from "@matrix-os/contracts";
import type { FilesComputer } from "./files-provider";
import { relayTransfer, type ConflictAction, type ConflictAnswer, type ConflictQuestion, type TransferProgress, type TransferResult } from "./transfer-relay";

interface TransferState {
  from: FilesComputer;
  to: FilesComputer;
  move: boolean;
  progress: TransferProgress | null;
  result: TransferResult | null;
  question: ConflictQuestion | null;
  /** "Put originals back" after a move: its trashed source files restored (the copies stay). */
  putBack?: "running" | "done" | "failed";
  /** Trash paths already put back, so a retry continues with the rest instead of reusing a spent receipt. */
  putBackDone?: string[];
}

/** One running copy/move between computers at a time, with its conflict prompts. */
export function useTransfer(onFinished: (result: TransferResult) => void) {
  const [state, setState] = useState<TransferState | null>(null);
  const controller = useRef<AbortController | null>(null);
  const pendingAnswer = useRef<((answer: ConflictAnswer) => void) | null>(null);

  const start = useCallback((source: FilesComputer, dest: FilesComputer, entries: Array<{ path: string; entry: FileEntry }>, destFolder: string, move: boolean) => {
    if (controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setState({ from: source, to: dest, move, progress: null, result: null, question: null });
    void relayTransfer({
      source, dest, entries, destFolder, move, signal: abort.signal,
      onProgress: (progress) => setState((current) => current ? { ...current, progress } : current),
      onConflict: (question) => new Promise<ConflictAnswer>((resolve) => {
        pendingAnswer.current = resolve;
        setState((current) => current ? { ...current, question } : current);
      }),
    }).then((result) => {
      controller.current = null;
      setState((current) => current ? { ...current, result, question: null } : current);
      onFinished(result);
    });
  }, [onFinished]);

  const answer = useCallback((action: ConflictAction, applyToAll: boolean) => {
    const resolve = pendingAnswer.current;
    pendingAnswer.current = null;
    setState((current) => current ? { ...current, question: null } : current);
    resolve?.({ action, applyToAll });
  }, []);

  const cancel = useCallback(() => {
    controller.current?.abort();
    // A pending conflict must not keep the cancelled transfer waiting.
    const resolve = pendingAnswer.current;
    pendingAnswer.current = null;
    resolve?.({ action: "skip", applyToAll: true });
  }, []);

  /** Restores each source file a finished move trashed, in order; a failure stops and says so. */
  const putOriginalsBack = useCallback(() => {
    const current = state;
    const receipts = current?.result?.sourceTrashReceipts ?? [];
    const restore = current?.from.provider?.mutate?.restore;
    if (!current || !restore || receipts.length === 0 || current.putBack === "running" || current.putBack === "done") return;
    setState((latest) => latest === current ? { ...latest, putBack: "running" } : latest);
    const done = new Set(current.putBackDone ?? []);
    const record = (putBack: "done" | "failed") => setState((latest) => latest && latest.result === current.result
      ? { ...latest, putBack, putBackDone: [...done] }
      : latest);
    void (async () => {
      try {
        for (const item of receipts) {
          if (done.has(item.receipt.trashPath)) continue;
          await restore(item.receipt);
          done.add(item.receipt.trashPath);
        }
        record("done");
      } catch (error: unknown) {
        console.warn("[files] Originals not put back:", error instanceof Error ? error.name : "UnknownError");
        record("failed");
      }
    })();
  }, [state]);

  // Closing Files cancels its transfer and settles a pending conflict, so nothing keeps writing unseen.
  useEffect(() => () => cancel(), [cancel]);

  return { state, start, answer, cancel, putOriginalsBack, dismiss: () => setState(null), running: state !== null && state.result === null };
}
