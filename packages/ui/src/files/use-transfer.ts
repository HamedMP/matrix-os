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

  // Closing Files cancels its transfer and settles a pending conflict, so nothing keeps writing unseen.
  useEffect(() => () => cancel(), [cancel]);

  return { state, start, answer, cancel, dismiss: () => setState(null), running: state !== null && state.result === null };
}
