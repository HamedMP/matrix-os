import type { Context, Hono } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import { createBrowserViewRelay, type ScreencastFrame } from "./view-relay.js";
import { registerBrowserViewWebSocket } from "./view-route.js";
import { isInteractiveOwnerPrincipal, type RequestPrincipal } from "../request-principal.js";
import { createInputLimiter, toCdpInput, type CdpInputCall } from "../shared-browser/cdp-input.js";
import type { BrowserViewClientFrame } from "@matrix-os/contracts/browser-runs";

const TICKET_TTL_MS = 60_000;
/** Run records kept for viewers; the relay itself watches at most 32 runs. */
const MAX_RUN_RECORDS = 64;
/** Owner input frames per run per second. */
const INPUT_PER_SECOND = 30;

interface RunRecord {
  windowId: string | null;
  state: string;
  phase: string;
  /** The last frame's page size, for mapping owner taps and scrolls. */
  metrics?: { cssWidth: number; cssHeight: number };
  limiter: ReturnType<typeof createInputLimiter>;
}

/**
 * The gateway's live-view composition (spec 2787 browser-use, V1b): the relay, the `browser.stream.open`
 * ticket issuer, the socket route and shutdown, kept out of server.ts. A ticket records the run's window and
 * state from the owner ledger; the frames come from the shared Chrome broker's screencast for that run.
 */
export function createBrowserViewWiring(options: {
  ownerId: string;
  screencastFor?: (ledgerRunId: string) => { start(onFrame: (frame: ScreencastFrame) => void): () => void } | null;
  /** The broker's owner input; it refuses unless the owner has control of that run. */
  ownerInput?: (ledgerRunId: string, calls: readonly CdpInputCall[]) => Promise<boolean>;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const records = new Map<string, RunRecord>();
  const relay = createBrowserViewRelay({
    sourceFor(runId) {
      const record = records.get(runId);
      const cast = options.screencastFor?.(runId) ?? null;
      if (!record?.windowId || !cast) return null;
      return { windowId: record.windowId, start: (onFrame) => cast.start((frame) => {
        record.metrics = { cssWidth: frame.cssWidth, cssHeight: frame.cssHeight };
        onFrame(frame);
      }) };
    },
    stateFor: (runId) => {
      const record = records.get(runId);
      return record ? { state: record.state, phase: record.phase } : null;
    },
    now,
  });

  const wiring = {
    relay,
    /** `browser.stream.open`'s issuer: the run is the owner ledger's record, already checked to exist. */
    viewTicket(run: { runId: string; windowId: string | null; state: string; phase: string }): { ticket: string; expiresAt: string } {
      // A new ticket refreshes the run's window and state but keeps its input budget and last page size.
      const previous = records.get(run.runId);
      records.delete(run.runId);
      while (records.size >= MAX_RUN_RECORDS) records.delete(records.keys().next().value!);
      records.set(run.runId, { windowId: run.windowId, state: run.state, phase: run.phase,
        limiter: previous?.limiter ?? createInputLimiter({ perSecond: INPUT_PER_SECOND, now }),
        ...(previous?.metrics ? { metrics: previous.metrics } : {}) });
      const ticket = relay.issueTicket(options.ownerId, run.runId);
      return { ticket, expiresAt: new Date(now() + TICKET_TTL_MS).toISOString() };
    },
    /**
     * V2: one schema-valid client frame from an owner viewer. True only when the broker sent it to the page
     * (the owner has control of this run); a frame with nothing to map onto or over the rate cap is dropped.
     */
    async input(runId: string, frame: BrowserViewClientFrame): Promise<boolean> {
      const record = records.get(runId);
      const calls = record ? toCdpInput(frame, record.metrics ?? null) : null;
      if (!record || !calls || !options.ownerInput || !record.limiter.take()) return false;
      try {
        return await options.ownerInput(runId, calls);
      } catch (error: unknown) {
        console.warn("[browser-view] owner input failed", error instanceof Error ? error.name : "UnknownError");
        return false;
      }
    },
    /** Mounts the socket for the interactive owner session only; `ownerUserId` pins it to this runtime's owner. */
    register(route: { app: Hono; upgradeWebSocket: UpgradeWebSocket; getPrincipal(context: Context): RequestPrincipal | null; ownerUserId?: string }): void {
      registerBrowserViewWebSocket({ app: route.app, upgradeWebSocket: route.upgradeWebSocket, relay, ownerId: options.ownerId,
        onInput: (runId, frame) => { void wiring.input(runId, frame); },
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
  return wiring;
}
