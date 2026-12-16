/**
 * Live sources (spec 2797 → Data layer → Source rules; Resource limits).
 * While a shell follows a view over `/ws/blackboard`, each `live: true` source
 * of that view sends `source.changed` frames: a subscribe operation forwards
 * its events as they arrive, a call is polled every 15 s and sent only when
 * its result (and the derived sources built on it) changed. A view holds at
 * most 12 live sources and an owner 60; the rest answer `busy`. Everything is
 * released when the last subscriber of the view leaves, and on shutdown.
 */
import { APP_OS_OPERATIONS, appOsFailure, type AppOsFailure } from "@matrix-os/contracts/app-os";
import type { BlackboardView } from "@matrix-os/contracts/blackboard";
import type { RequestPrincipal } from "../request-principal.js";
import type { BlackboardOps } from "./ops/index.js";
import { errorName, type OpLog } from "./ops/types.js";
import { fillTemplates, type SourceResolver, type SourceResult } from "./sources.js";

export interface LiveSourcesOptions {
  ops: Pick<BlackboardOps, "open">;
  views: { getView(ownerId: string, viewId: string): Promise<{ view: BlackboardView }> };
  resolver: SourceResolver;
  broadcast(ownerId: string, viewId: string, frame: { type: "source.changed"; viewId: string; source: string; result: SourceResult }): void;
  pollMs?: number;
  maxPerView?: number;
  maxPerOwner?: number;
  log?: OpLog;
}

interface Entry {
  ownerId: string;
  viewId: string;
  principal: RequestPrincipal;
  /** The sources and state the running sources were started from. */
  signature: string;
  refs: number;
  stopped: boolean;
  streams: Array<() => void>;
  polled: string[];
  hashes: Map<string, string>;
  timer?: ReturnType<typeof setInterval>;
}

const consoleLog: OpLog = { warn: (message, detail) => console.warn(message, detail ?? "") };

/** Derived sources whose chain of `from` and `join` reaches one of `bases`. */
function dependents(view: BlackboardView, bases: readonly string[]): string[] {
  const reached = new Set(bases);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [name, source] of Object.entries(view.sources ?? {})) {
      if (reached.has(name) || !("from" in source)) continue;
      const inputs = [source.from, ...source.transform.flatMap((step) => ("join" in step ? [step.join.source] : []))];
      if (inputs.some((input) => reached.has(input))) {
        reached.add(name);
        grew = true;
      }
    }
  }
  return [...reached];
}

function signature(view: BlackboardView): string {
  return JSON.stringify([view.sources ?? {}, view.state ?? {}]);
}

export class LiveSources {
  private readonly entries = new Map<string, Entry>();
  private readonly pollMs: number;
  private readonly maxPerView: number;
  private readonly maxPerOwner: number;
  private readonly log: OpLog;

  constructor(private readonly options: LiveSourcesOptions) {
    this.pollMs = options.pollMs ?? 15_000;
    this.maxPerView = options.maxPerView ?? 12;
    this.maxPerOwner = options.maxPerOwner ?? 60;
    this.log = options.log ?? consoleLog;
  }

  /** Live sources currently held for a view. */
  count(ownerId: string, viewId: string): number {
    const entry = this.entries.get(`${ownerId}\0${viewId}`);
    return entry ? entry.streams.length + entry.polled.length : 0;
  }

  /** A subscriber started following the view; the first one starts its live sources. */
  async attach(ownerId: string, viewId: string, principal: RequestPrincipal): Promise<void> {
    const key = `${ownerId}\0${viewId}`;
    const existing = this.entries.get(key);
    if (existing) {
      existing.refs += 1;
      return;
    }
    await this.begin(key, { ownerId, viewId, principal, signature: "", refs: 1, stopped: false, streams: [], polled: [], hashes: new Map() });
  }

  /**
   * The view was saved. When its sources or state changed, its live sources
   * start again from the saved view, for the same subscribers.
   */
  async restart(ownerId: string, viewId: string): Promise<void> {
    const key = `${ownerId}\0${viewId}`;
    const entry = this.entries.get(key);
    if (!entry) return;
    const { view } = await this.options.views.getView(ownerId, viewId);
    if (this.entries.get(key) !== entry || signature(view) === entry.signature) return;
    const { refs, principal } = entry;
    this.stop(key, entry);
    await this.begin(key, { ownerId, viewId, principal, signature: "", refs, stopped: false, streams: [], polled: [], hashes: new Map() });
  }

  private async begin(key: string, entry: Entry): Promise<void> {
    this.entries.set(key, entry);
    try {
      const { view } = await this.options.views.getView(entry.ownerId, entry.viewId);
      entry.signature = signature(view);
      if (!entry.stopped) await this.start(entry, view, entry.principal);
    } catch (error) {
      this.log.warn("[blackboard/live] live sources failed to start", { error: errorName(error) });
      this.stop(key, entry);
    }
  }

  /** A subscriber stopped following the view; the last one releases its live sources. */
  release(ownerId: string, viewId: string): void {
    const key = `${ownerId}\0${viewId}`;
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.refs -= 1;
    if (entry.refs <= 0) this.stop(key, entry);
  }

  close(): void {
    for (const [key, entry] of [...this.entries]) this.stop(key, entry);
  }

  private ownerTotal(ownerId: string): number {
    let total = 0;
    for (const entry of this.entries.values()) if (entry.ownerId === ownerId) total += entry.streams.length + entry.polled.length;
    return total;
  }

  private send(entry: Entry, source: string, result: SourceResult): void {
    if (entry.stopped) return;
    try {
      this.options.broadcast(entry.ownerId, entry.viewId, { type: "source.changed", viewId: entry.viewId, source, result });
    } catch (error) {
      this.log.warn("[blackboard/live] broadcast failed", { error: errorName(error) });
    }
  }

  private async start(entry: Entry, view: BlackboardView, principal: RequestPrincipal): Promise<void> {
    const ctx = { principal, viewId: entry.viewId };
    let held = 0;
    for (const [name, source] of Object.entries(view.sources ?? {})) {
      if (!("op" in source) || !source.live) continue;
      if (held >= this.maxPerView || this.ownerTotal(entry.ownerId) >= this.maxPerOwner) {
        this.send(entry, name, appOsFailure("busy"));
        continue;
      }
      held += 1;
      const operation = APP_OS_OPERATIONS[source.op as keyof typeof APP_OS_OPERATIONS];
      if (operation?.kind !== "subscribe") {
        entry.polled.push(name);
        continue;
      }
      const input = fillTemplates(source.input ?? {}, { state: view.state ?? {}, params: {} });
      const opened = await this.options.ops.open(source.op, input, ctx, {
        event: (event) => this.send(entry, name, { ok: true, data: event }),
        close: () => this.send(entry, name, appOsFailure("unavailable")),
      });
      if (!opened.ok) {
        held -= 1;
        this.send(entry, name, opened as AppOsFailure);
      } else if (entry.stopped) opened.close();
      else entry.streams.push(opened.close);
    }
    if (entry.polled.length === 0 || entry.stopped) return;
    const names = dependents(view, entry.polled);
    await this.poll(entry, view, principal, names, false);
    let polling = false;
    entry.timer = setInterval(() => {
      if (polling || entry.stopped) return;
      polling = true;
      this.poll(entry, view, principal, names, true)
        .catch((error: unknown) => this.log.warn("[blackboard/live] poll failed", { error: errorName(error) }))
        .finally(() => { polling = false; });
    }, this.pollMs);
    entry.timer.unref?.();
  }

  /** Re-reads the polled sources and their dependents; sends those that changed. The first run only records them. */
  private async poll(entry: Entry, view: BlackboardView, principal: RequestPrincipal, names: string[], announce: boolean): Promise<void> {
    const results = await this.options.resolver.resolve({ principal, viewId: entry.viewId, view, names, fresh: announce });
    for (const [name, result] of Object.entries(results)) {
      const hash = JSON.stringify(result);
      if (entry.hashes.get(name) === hash) continue;
      entry.hashes.set(name, hash);
      if (announce) this.send(entry, name, result);
    }
  }

  private stop(key: string, entry: Entry): void {
    entry.stopped = true;
    if (entry.timer) clearInterval(entry.timer);
    for (const close of entry.streams) {
      try {
        close();
      } catch (error) {
        this.log.warn("[blackboard/live] stream close failed", { error: errorName(error) });
      }
    }
    entry.streams = [];
    entry.polled = [];
    entry.hashes.clear();
    if (this.entries.get(key) === entry) this.entries.delete(key);
  }
}
