import { useEffect, useState, useSyncExternalStore } from "react";
import type { BrainClient } from "./brain-client.js";
import { BrainCaptureController } from "./capture-controller.js";
import { BrainCaptureQueue, indexedDbCaptureStorage, memoryCaptureStorage, type CaptureQueueStorage } from "./capture-queue.js";
import type { BrainConnection } from "./brain-stream.js";

/** ⌘⇧C (Ctrl+Shift+C off macOS): Brain quick capture inside the app (program D9). */
export function isCaptureShortcut(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">): boolean {
  return (event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === "c";
}

/**
 * Quick capture for one Brain surface: the offline queue, the controller, the overlay's open
 * state and the in-app ⌘⇧C shortcut. Queued captures replay once whenever the stream goes live.
 */
export function useBrainCapture(client: BrainClient, connection: BrainConnection, onSaved: () => void, storage?: CaptureQueueStorage) {
  const onSavedRef = useOnSavedRef(onSaved);
  const [controller] = useState(() => new BrainCaptureController({
    client,
    queue: new BrainCaptureQueue(storage ?? indexedDbCaptureStorage("default") ?? memoryCaptureStorage()),
    onSaved: () => onSavedRef.current(),
  }));
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const [open, setOpen] = useState(false);

  useEffect(() => () => controller.dispose(), [controller]);
  useEffect(() => {
    if (connection !== "live") return;
    controller.replay().catch((error: unknown) => {
      console.warn("[brain] capture replay failed:", error instanceof Error ? error.name : typeof error);
    });
  }, [controller, connection]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isCaptureShortcut(event)) return;
      event.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return { controller, state, open, setOpen };
}

function useOnSavedRef(onSaved: () => void): { current: () => void } {
  const [ref] = useState(() => ({ current: onSaved }));
  useEffect(() => { ref.current = onSaved; });
  return ref;
}
