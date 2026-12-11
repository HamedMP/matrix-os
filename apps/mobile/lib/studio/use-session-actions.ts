import { useQueryClient } from "@tanstack/react-query";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AppState } from "react-native";

import { GatewayChangedError, SessionRefusedError, useMobileClient } from "@/lib/client";
import type { StudioSession } from "@/lib/studio/model";
import { sessionKey } from "@/lib/studio/sessions";
import { toggled, useSessionPrefs } from "@/lib/studio/session-prefs";
import { UNDO_WINDOW_MS, createUndoQueue, type UndoQueue } from "@/lib/studio/undo-queue";
import { studioQueryKeys } from "@/lib/studio/cache-keys";
import { DropQueuedEntry, KeepQueuedEntry, createOfflineActionQueue, type QueuedEntry } from "@/lib/studio/offline-action-queue";

function newRequestId(): string {
  const random = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID;
  if (typeof random === "function") return random.call(globalThis.crypto);
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const value = Math.floor(Math.random() * 16);
    return (char === "x" ? value : (value & 0x3) | 0x8).toString(16);
  });
}

export interface SessionActionsContext {
  /** Whether the computer is past its connection grace window (MB-S7: routine edits queue then). */
  isOffline?: (computerId: string) => boolean;
  labelOf?: (computerId: string) => string;
  /** Where queued edits and prefs live (studioStorageScope); defaults to the account. */
  storageScope?: string | null;
}

/**
 * Where this phone keeps queued edits and session prefs: the account, or for a
 * self-hosted gateway (no account, always "self:primary") its address, so one
 * gateway's queued rename never replays against another. Null until known.
 */
const SELF_HOSTED_SCOPE = "self-hosted:";

/** The gateway a self-hosted scope's queued edits belong to; an account's computers have their own ids. */
export function scopeGateway(scope: string | null): string | undefined {
  return scope?.startsWith(SELF_HOSTED_SCOPE) ? scope.slice(SELF_HOSTED_SCOPE.length) : undefined;
}

export function studioStorageScope(userId: string | null | undefined, computers: readonly { kind: string; baseUrl: string }[]): string | null {
  if (userId) return userId;
  const self = computers.find((computer) => computer.kind === "self_hosted");
  return self ? `${SELF_HOSTED_SCOPE}${self.baseUrl}` : null;
}

const NO_RENAMES: Record<string, string> = {};
const MAX_RENAME_SCOPES = 4;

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
export function useSessionActions(ownerId: string | null | undefined, context: SessionActionsContext = {}) {
  const client = useMobileClient();
  const { isOffline, labelOf } = context;
  const scope = context.storageScope === undefined ? (ownerId ?? null) : context.storageScope;
  // No scope yet (self-hosted gateway not listed): nothing is queued or stored until it is known.
  const offlineQueue = useMemo(() => (scope ? createOfflineActionQueue({ storage: AsyncStorage, ownerId: scope, newId: newRequestId }) : null), [scope]);
  const queryClient = useQueryClient();
  const { prefs, update } = useSessionPrefs(scope);
  const [toast, setToast] = useState<StudioToast | null>(null);
  // Names shown before the computer confirms them, per storage scope: two self-hosted gateways share
  // `self:primary` ids, so one gateway's pending names never show on the other (Greptile #4131).
  const [renamesByScope, setRenamesByScope] = useState<Record<string, Record<string, string>>>({});
  const renames = useMemo(() => (scope ? renamesByScope[scope] ?? NO_RENAMES : NO_RENAMES), [renamesByScope, scope]);
  const setRenames = useCallback((target: string | null, change: (current: Record<string, string>) => Record<string, string>) => {
    if (!target) return;
    setRenamesByScope((all) => {
      const next = { ...all, [target]: change(all[target] ?? NO_RENAMES) };
      const scopes = Object.keys(next);
      // A phone switches between few gateways: keep the newest four scopes.
      for (const old of scopes.slice(0, Math.max(0, scopes.length - MAX_RENAME_SCOPES))) delete next[old];
      return next;
    });
  }, []);

  // Names saved on this phone show again after a restart, until their replay settles (Greptile #4131).
  useEffect(() => {
    if (!offlineQueue) return;
    let active = true;
    void offlineQueue.list().then((entries) => {
      if (!active) return;
      const saved: Record<string, string> = {};
      for (const { action } of entries) {
        if (action.kind === "rename") saved[sessionKey({ computerId: action.computerId, id: action.sessionId })] = action.name;
      }
      // A name typed since launch wins over the saved one.
      if (Object.keys(saved).length > 0) setRenames(scope, (current) => ({ ...saved, ...current }));
    }, (error: unknown) => {
      console.warn("[studio] saved renames unreadable", error instanceof Error ? error.name : typeof error);
    });
    return () => {
      active = false;
    };
  }, [offlineQueue, scope, setRenames]);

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
    setRenames(scope, (current) => ({ ...current, [key]: trimmed }));
    const clear = () => setRenames(scope, (current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    try {
      await client.computer(session.computerId).sessions.rename(session, trimmed);
      await queryClient.invalidateQueries({ queryKey: studioQueryKeys.summary(ownerId ?? "self-hosted", session.computerId) });
      clear();
    } catch (error: unknown) {
      console.warn("[studio] rename failed", error instanceof Error ? error.name : typeof error);
      // A refused name (invalid, stale) is never queued: retrying it later cannot succeed.
      if (offlineQueue && isOffline?.(session.computerId) && !(error instanceof SessionRefusedError)) {
        // The computer is away: keep the new name on screen and send it when it is back.
        const queued = await offlineQueue.enqueue({ kind: "rename", computerId: session.computerId, sessionId: session.id, name: trimmed, baseRevision: session.revision ?? 0 });
        if (queued.ok) {
          setToast({ id: `rename-${key}`, message: `Saved on this phone. It renames when ${labelOf?.(session.computerId) ?? "your computer"} is back.`, tone: "neutral" });
          return;
        }
      }
      clear();
      setToast({ id: `rename-${key}`, message: `Couldn't rename ${session.name}. Pull to refresh and try again.`, tone: "error" });
    }
  }, [client, isOffline, labelOf, offlineQueue, ownerId, queryClient, scope, setRenames]);

  /** Sends queued routine edits in order; stops at the first that still fails (MB-S7). */
  const replayOffline = useCallback(async () => {
    // Bound at the start: if the phone switches gateways mid-replay, the rest wait in this queue for this gateway.
    const gateway = scopeGateway(scope);
    const send = async (entry: QueuedEntry) => {
      const { action } = entry;
      // swarm-stub: pin, archive and move are device-local until WS-4; only renames reach the computer.
      if (action.kind !== "rename") return;
      // A computer that is still away keeps its edits queued without holding up the others.
      if (isOffline?.(action.computerId)) throw new KeepQueuedEntry();
      const key = `${action.computerId}/${action.sessionId}`;
      const clear = () => setRenames(scope, (current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      try {
        const sessions = client.computer(action.computerId).sessions;
        const target = { id: action.sessionId, revision: action.baseRevision };
        await (gateway === undefined ? sessions.rename(target, action.name) : sessions.rename(target, action.name, { gateway }));
      } catch (error: unknown) {
        if (error instanceof GatewayChangedError) throw new KeepQueuedEntry();
        // Still away or a passing failure: keep it for the next reconnect. A definite refusal: drop it and say so.
        if (isOffline?.(action.computerId) || !(error instanceof SessionRefusedError)) throw error;
        clear();
        setToast({ id: `rename-${key}`, message: `Couldn't rename to ${action.name}. It changed on another device.`, tone: "error" });
        throw new DropQueuedEntry();
      }
      clear();
      await queryClient.invalidateQueries({ queryKey: studioQueryKeys.summary(ownerId ?? "self-hosted", action.computerId) });
    };
    if (!offlineQueue) return;
    try {
      await offlineQueue.replay(send);
    } catch (error: unknown) {
      console.warn("[studio] offline replay failed", error instanceof Error ? error.name : typeof error);
    }
  }, [client, isOffline, offlineQueue, ownerId, queryClient, scope, setRenames]);

  return { prefs, toast, dismissToast: () => setToast(null), archive, togglePin, rename, renames, replayOffline };
}
