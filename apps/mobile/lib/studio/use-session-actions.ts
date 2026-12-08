import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";

import { useMobileClient } from "@/lib/client";
import type { StudioSession } from "@/lib/studio/model";
import { sessionKey } from "@/lib/studio/sessions";
import { toggled, useSessionPrefs } from "@/lib/studio/session-prefs";
import { UNDO_WINDOW_MS, createUndoQueue, type UndoQueue } from "@/lib/studio/undo-queue";
import { studioQueryKeys } from "@/lib/studio/cache-keys";

export interface StudioToast {
  id: string;
  message: string;
  tone: "neutral" | "success" | "error";
  undo?: () => void;
}

/**
 * Pin, archive and rename for Studio rows (MB-S3). All three apply at once;
 * archive sends only when its 5 s Undo closes (or when the app backgrounds),
 * and a failure brings the row back with a short error, never silently.
 */
export function useSessionActions(ownerId: string | null | undefined) {
  const client = useMobileClient();
  const queryClient = useQueryClient();
  const { prefs, update } = useSessionPrefs(ownerId);
  const [toast, setToast] = useState<StudioToast | null>(null);
  const [renames, setRenames] = useState<Record<string, string>>({});

  const [queue] = useState<UndoQueue<StudioSession>>(() => createUndoQueue<StudioSession>({
    // swarm-stub: agents.sessions.archive from WS-4. Archive is device-local until WS-4 lands, so
    // closing the Undo window has nothing to send yet.
    commit: async () => undefined,
    onFailure: (session) => {
      update((current) => ({ ...current, archived: toggled(current.archived, sessionKey(session), false) }));
      setToast({ id: `fail-${sessionKey(session)}`, message: `Couldn't archive ${session.name}.`, tone: "error" });
    },
  }));

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") void queue.flush();
    });
    return () => {
      subscription.remove();
      void queue.flush();
    };
  }, [queue]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast((current) => (current?.id === toast.id ? null : current)), UNDO_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  const archive = useCallback((session: StudioSession) => {
    const key = sessionKey(session);
    update((current) => ({ ...current, archived: toggled(current.archived, key, true) }));
    queue.schedule(key, session);
    setToast({
      id: `archive-${key}`,
      message: `Archived ${session.name}`,
      tone: "neutral",
      undo: () => {
        if (queue.undo(key)) update((current) => ({ ...current, archived: toggled(current.archived, key, false) }));
        setToast(null);
      },
    });
  }, [queue, update]);

  const togglePin = useCallback((session: StudioSession) => {
    // swarm-stub: agents.sessions.pin from WS-4 (device-local until then).
    const key = sessionKey(session);
    update((current) => ({ ...current, pinned: toggled(current.pinned, key, !current.pinned.includes(key)) }));
  }, [update]);

  const rename = useCallback(async (session: StudioSession, name: string) => {
    const key = sessionKey(session);
    const trimmed = name.trim();
    if (!trimmed || trimmed === session.name) return;
    setRenames((current) => ({ ...current, [key]: trimmed }));
    try {
      await client.computer(session.computerId).sessions.rename(session, trimmed);
      await queryClient.invalidateQueries({ queryKey: studioQueryKeys.summary(ownerId ?? "self-hosted", session.computerId) });
    } catch (error: unknown) {
      console.warn("[studio] rename failed", error instanceof Error ? error.name : typeof error);
      setToast({ id: `rename-${key}`, message: `Couldn't rename ${session.name}. Pull to refresh and try again.`, tone: "error" });
    } finally {
      setRenames((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
  }, [client, ownerId, queryClient]);

  return { prefs, toast, dismissToast: () => setToast(null), archive, togglePin, rename, renames };
}
