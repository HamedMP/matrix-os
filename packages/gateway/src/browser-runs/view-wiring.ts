import type { Context, Hono } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import { createBrowserViewRelay, type ScreencastFrame } from "./view-relay.js";
import { registerBrowserViewWebSocket } from "./view-route.js";
import { isInteractiveOwnerPrincipal, type RequestPrincipal } from "../request-principal.js";

const TICKET_TTL_MS = 60_000;
/** Run records kept for viewers; the relay itself watches at most 32 runs. */
const MAX_RUN_RECORDS = 64;

interface RunRecord { windowId: string | null; state: string; phase: string }

/**
 * The gateway's live-view composition (spec 2787 browser-use, V1b): the relay, the `browser.stream.open`
 * ticket issuer, the socket route and shutdown, kept out of server.ts. A ticket records the run's window and
 * state from the owner ledger; the frames come from the shared Chrome broker's screencast for that run.
 */
export function createBrowserViewWiring(options: {
  ownerId: string;
  screencastFor?: (ledgerRunId: string) => { start(onFrame: (frame: ScreencastFrame) => void): () => void } | null;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const records = new Map<string, RunRecord>();
  const relay = createBrowserViewRelay({
    sourceFor(runId) {
      const record = records.get(runId);
      const cast = options.screencastFor?.(runId) ?? null;
      if (!record?.windowId || !cast) return null;
      return { windowId: record.windowId, start: (onFrame) => cast.start(onFrame) };
    },
    stateFor: (runId) => {
      const record = records.get(runId);
      return record ? { state: record.state, phase: record.phase } : null;
    },
    now,
  });

  return {
    relay,
    /** `browser.stream.open`'s issuer: the run is the owner ledger's record, already checked to exist. */
    viewTicket(run: { runId: string; windowId: string | null; state: string; phase: string }): { ticket: string; expiresAt: string } {
      records.delete(run.runId);
      while (records.size >= MAX_RUN_RECORDS) records.delete(records.keys().next().value!);
      records.set(run.runId, { windowId: run.windowId, state: run.state, phase: run.phase });
      const ticket = relay.issueTicket(options.ownerId, run.runId);
      return { ticket, expiresAt: new Date(now() + TICKET_TTL_MS).toISOString() };
    },
    /** Mounts the socket for the interactive owner session only; `ownerUserId` pins it to this runtime's owner. */
    register(route: { app: Hono; upgradeWebSocket: UpgradeWebSocket; getPrincipal(context: Context): RequestPrincipal | null; ownerUserId?: string }): void {
      registerBrowserViewWebSocket({ app: route.app, upgradeWebSocket: route.upgradeWebSocket, relay, ownerId: options.ownerId,
        isOwner: (c) => {
          const principal = route.getPrincipal(c);
          return isInteractiveOwnerPrincipal(c, principal) && (!route.ownerUserId || principal?.userId === route.ownerUserId);
        } });
    },
    close(): void {
      relay.close();
      records.clear();
    },
  };
}
