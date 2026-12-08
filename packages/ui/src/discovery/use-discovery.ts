import { useCallback, useEffect, useRef, useState } from "react";
import type { CreateProgrammeRequest, DiscoveryStatus, Programme, ProgrammeOverview, ProgrammeRabbitRole } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "./client/discovery-client.js";

export const DISCOVERY_EVENT_POLL_MS = 5_000;
export const SKELETON_DELAY_MS = 150;

export type DiscoveryLoad =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "error"; message: string }
  | { kind: "ready" };

function errorClass(error: unknown): string {
  return error instanceof DiscoveryClientError ? error.code : error instanceof Error ? error.name : "UnknownError";
}

function messageOf(error: unknown): string {
  return error instanceof DiscoveryClientError ? error.message : "Something went wrong. Try again.";
}

/** Every programme (an owner has at most 1,000): follows the list's pages. */
async function allProgrammes(client: DiscoveryClient, signal?: AbortSignal): Promise<Programme[]> {
  const items: Programme[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- pages depend on the previous cursor
    const result = await client.programmes.list({ limit: 100, ...(cursor ? { cursor } : {}) }, signal);
    items.push(...result.items);
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
  }
  return items;
}

/** The programme list also refreshes on its own clock: another window's new programme has no event in the selected one. */
export const PROGRAMME_LIST_REFRESH_MS = 30_000;

/**
 * Discover state for one window. Reads status and programmes, then the
 * selected programme's overview, and follows the programme's event cursor
 * (swarm-stub: polls until WS-2's `discovery.events` subscription lands).
 */
export function useDiscovery(client: DiscoveryClient, options: { pollMs?: number } = {}) {
  const [load, setLoad] = useState<DiscoveryLoad>({ kind: "loading" });
  const [status, setStatus] = useState<DiscoveryStatus | null>(null);
  const [programmes, setProgrammes] = useState<Programme[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [overview, setOverview] = useState<ProgrammeOverview | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  /** Bumps when the event stream reports changes; views with their own lists reload on it. */
  const [changeSeq, setChangeSeq] = useState(0);
  const ready = useRef(false);
  const markOffline = useCallback((error: unknown) => {
    console.warn("[discover] event stream unavailable", errorClass(error));
    setStale(true);
  }, []);

  const refreshRoot = useCallback(async (signal?: AbortSignal) => {
    try {
      const nextStatus = await client.status(signal);
      if (signal?.aborted) return false;
      const items = nextStatus.role === "admin" ? await allProgrammes(client, signal) : [];
      if (signal?.aborted) return false;
      setStatus(nextStatus);
      setProgrammes(items);
      setSelectedId((current) => (current && items.some((p) => p.id === current) ? current : items.find((p) => p.status === "active")?.id ?? items[0]?.id ?? null));
      setLoad({ kind: "ready" });
      ready.current = true;
      return true;
    } catch (error: unknown) {
      if (signal?.aborted) return false;
      // Once the workspace is up, a background failure keeps it mounted (drafts survive) and marks it stale.
      if (ready.current) markOffline(error);
      else if (error instanceof DiscoveryClientError && error.code === "unavailable" && error.status === 503) setLoad({ kind: "unavailable" });
      else setLoad({ kind: "error", message: messageOf(error) });
      return false;
    }
  }, [client, markOffline]);

  const refreshOverview = useCallback(async (programmeId: string, signal?: AbortSignal) => {
    try {
      const next = await client.programmes.overview(programmeId, signal);
      if (signal?.aborted) return false;
      setOverview(next);
      setOverviewError(null);
      setStale(false);
      return true;
    } catch (error: unknown) {
      if (signal?.aborted) return false;
      // An offline host keeps the last overview visible, marked stale.
      setStale(true);
      setOverviewError(messageOf(error));
      return false;
    }
  }, [client]);

  useEffect(() => {
    const controller = new AbortController();
    void refreshRoot(controller.signal);
    return () => controller.abort();
  }, [refreshRoot]);

  // Keep refreshing the programme list so a programme created in another window shows up:
  // at the poll rate on first run, and every 30 s once a programme is selected.
  useEffect(() => {
    if (load.kind !== "ready") return;
    const every = selectedId ? (options.pollMs ? options.pollMs * 6 : PROGRAMME_LIST_REFRESH_MS) : options.pollMs ?? DISCOVERY_EVENT_POLL_MS;
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void refreshRoot();
    }, every);
    return () => clearInterval(timer);
  }, [selectedId, load.kind, refreshRoot, options.pollMs]);

  useEffect(() => {
    if (!selectedId) {
      setOverview(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const interval = options.pollMs ?? DISCOVERY_EVENT_POLL_MS;
    let timer: ReturnType<typeof setTimeout>;
    let cursor: number | null = null;
    let opened = false;
    // A failed refresh stays pending and is retried on the next poll, even without new events.
    let pending = false;
    setOverview((current) => (current?.programme.id === selectedId ? current : null));
    const poll = async () => {
      try {
        if (opened && typeof document !== "undefined" && document.visibilityState === "hidden") return;
        if (cursor === null) {
          // Start from the head before reading the overview. Changes between the two
          // reads still arrive in the first poll, without replaying retained history.
          const head = await client.programmes.events(selectedId, "latest", signal);
          if (signal.aborted) return;
          cursor = head.cursor;
          pending = !(await refreshOverview(selectedId, signal));
          if (opened && !signal.aborted) setChangeSeq((n) => n + 1);
          opened = true;
          return;
        }

        const page = await client.programmes.events(selectedId, cursor, signal);
        if (signal.aborted) return;
        cursor = page.cursor;
        const changed = page.items.length > 0 || page.gap;
        if (changed) setChangeSeq((n) => n + 1);
        if (changed || pending) {
          const [overviewOk, rootOk] = await Promise.all([refreshOverview(selectedId, signal), refreshRoot(signal)]);
          pending = !(overviewOk && rootOk);
        } else {
          setStale(false);
        }
      } catch (error: unknown) {
        if (!signal.aborted && !opened) {
          // The overview can still open if the event stream is temporarily unavailable.
          opened = true;
          await refreshOverview(selectedId, signal);
        }
        if (!signal.aborted) markOffline(error);
      } finally {
        if (!signal.aborted) timer = setTimeout(() => void poll(), interval);
      }
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [client, selectedId, refreshOverview, refreshRoot, markOffline, options.pollMs]);

  const createProgramme = useCallback(async (body: CreateProgrammeRequest) => {
    const detail = await client.programmes.create(body);
    setProgrammes((current) => [detail.programme, ...current.filter((p) => p.id !== detail.programme.id)]);
    setSelectedId(detail.programme.id);
    void refreshRoot();
    return detail;
  }, [client, refreshRoot]);

  const retryHatch = useCallback(async (role: ProgrammeRabbitRole) => {
    if (!selectedId) return;
    try {
      await client.programmes.retryHatch(selectedId, role);
    } finally {
      await refreshOverview(selectedId);
    }
  }, [client, selectedId, refreshOverview]);

  return { load, status, programmes, selectedId, setSelectedId, overview, overviewError, stale, changeSeq, createProgramme, retryHatch, reload: refreshRoot };
}

/** True once a wait has lasted long enough to justify a skeleton (never flash one). */
export function useDelayedFlag(active: boolean, delayMs = SKELETON_DELAY_MS): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => clearTimeout(timer);
  }, [active, delayMs]);
  return shown;
}
