import { randomBytes } from "node:crypto";
import { createStreamReplayLog, STREAM_REPLAY_MAX_AGE_MS, type PublicSseEvent } from "@matrix-os/contracts/public-api";
import type { ViewId } from "@matrix-os/contracts/view-registry";
import { registerStreamSource } from "../public-api/streams.js";
import type { EventFrame } from "../public-api/stream-subscriber.js";

type ViewEvent = PublicSseEvent<"views.events">;
type Listener = (frame: EventFrame<ViewEvent>) => void;
const MAX_OWNER_LOGS = 64;
const MAX_OWNER_LISTENERS = 10;

export function registerViewListEvents() {
  const owners = new Map<string, {
    log: ReturnType<typeof createStreamReplayLog<ViewEvent>>;
    listeners: Map<Listener, () => void>;
    lastUsed: number;
    revision: number;
  }>();
  let closed = false;

  function forOwner(ownerId: string) {
    if (closed) return null;
    const now = Date.now();
    const entry = owners.get(ownerId);
    if (entry) {
      entry.lastUsed = now;
      return entry;
    }
    for (const [id, owner] of owners) {
      if (!owner.listeners.size && now - owner.lastUsed >= STREAM_REPLAY_MAX_AGE_MS) owners.delete(id);
    }
    if (owners.size >= MAX_OWNER_LOGS) return null;
    const owner = {
      log: createStreamReplayLog<ViewEvent>({ epoch: randomBytes(12).toString("hex"), maxEvents: 1_000 }),
      listeners: new Map<Listener, () => void>(),
      lastUsed: now,
      revision: 0,
    };
    owners.set(ownerId, owner);
    return owner;
  }

  const unregister = registerStreamSource<ViewEvent>("views.events", {
    log: (principal) => forOwner(principal.userId)?.log ?? null,
    subscribe(principal, listener, end) {
      const owner = owners.get(principal.userId);
      if (!owner || owner.listeners.size >= MAX_OWNER_LISTENERS) throw new Error("View stream capacity reached");
      owner.listeners.set(listener, end);
      return () => {
        owner.listeners.delete(listener);
        owner.lastUsed = Date.now();
      };
    },
  });

  function publish(owner: NonNullable<ReturnType<typeof forOwner>>, views: readonly ViewId[]) {
    for (const view of new Set(views)) {
      const frame = owner.log.append({ view, revision: ++owner.revision });
      for (const listener of owner.listeners.keys()) {
        try { listener(frame); }
        catch (error: unknown) {
          owner.listeners.get(listener)?.();
          owner.listeners.delete(listener);
          console.warn("[views] event delivery failed", error instanceof Error ? error.name : "UnknownError");
        }
      }
    }
  }

  return {
    cursor: (ownerId: string) => forOwner(ownerId)?.log.head(),
    changed(ownerId: string, views: readonly ViewId[]) {
      if (!views.length) return;
      const owner = forOwner(ownerId);
      if (owner) publish(owner, views);
    },
    killListChanged(views: readonly ViewId[]) {
      for (const owner of owners.values()) publish(owner, views);
    },
    close() {
      closed = true;
      unregister();
      for (const owner of owners.values()) for (const end of owner.listeners.values()) end();
      owners.clear();
    },
  };
}
