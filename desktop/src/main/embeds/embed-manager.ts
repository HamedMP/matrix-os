// Embedded surface lifecycle (FR-064, lesson L14: suspend — don't overlay).
// At most `maxLive` embeds keep a live WebContentsView; the rest are detached
// but restorable. Total records are capped so a runaway open loop can't grow
// unbounded.
import { randomUUID } from "node:crypto";
import type { CollaborativeAppDirectoryItem } from "@matrix-os/contracts";
import { isNavigationAllowed } from "./origin-policy";
import type { RuntimeBrowserNavigationDecision } from "../../shared/runtime-browser-url";

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
  cornerRadius?: number;
}

export interface EmbedViewLike {
  setBounds(bounds: Bounds): void;
  setScale(factor: number): void;
  loadUrl(url: string): Promise<void>;
  /** The URL the page is showing now (after links and redirects); null when it has none. */
  currentUrl?(): string | null;
  captureSnapshot?(): Promise<string | null>;
  attach(): void;
  detach(): void;
  destroy(): void;
}

export type EmbedKind = "hosted-shell" | "code-editor" | "app" | "shared-app" | "browser";

type EmbedOriginOptions =
  | { allowedOrigins: string[]; getAllowedOrigins?: never }
  | { allowedOrigins?: never; getAllowedOrigins: () => string[] };

export type EmbedManagerOptions = {
  createView: (opts: {
    partition: string;
    kind: EmbedKind;
    slug: string | null;
    routeSlug: string | null;
    allowedOrigins: string[];
    resolveNavigation?: (url: string) => RuntimeBrowserNavigationDecision;
    allowPublicNavigation?: boolean;
    routedNavigation?: boolean;
    sharedAppTarget?: CollaborativeAppDirectoryItem;
    ownerAppParticipant?: import("@matrix-os/contracts").CollaborativeAppParticipant | null;
    onState: (state: "loading" | "ready" | "failed") => void;
  }) => EmbedViewLike;
  maxLive?: number;
} & EmbedOriginOptions;

export const MAX_TOTAL_EMBEDS = 12;
const DEFAULT_MAX_LIVE = 3;
const EMBED_SNAPSHOT_TIMEOUT_MS = 400;
const SAFE_SLUG = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

/** Persistent per-app session partition for embedded app views (installed apps use installed-app partitions). */
export function appEmbedPartition(slug: string | null): string {
  if (!slug || !SAFE_SLUG.test(slug)) {
    throw new Error("invalid app slug for embed partition");
  }
  return `persist:app-${slug}`;
}
const ERR_ABORTED = -3;

interface EmbedRecord {
  id: string;
  url: string;
  view: EmbedViewLike;
  live: boolean;
  loadFailed: boolean;
  loadGeneration: number;
  activationGeneration: number;
  retainedSnapshotDataUrl: string | null;
  lastUsed: number;
  onState: (state: "loading" | "ready" | "failed") => void;
  onDispose?: () => void;
  retainOnFailure: boolean;
  /**
   * Browser tabs: Reload and Retry load the page being shown, not the URL the tab
   * was opened with. Every other embed reloads its launch URL, which carries its session.
   */
  reloadsCurrentPage: boolean;
}

function isAbortedLoadError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const maybe = err as { code?: unknown; errno?: unknown; message?: unknown };
  return (
    maybe.errno === ERR_ABORTED ||
    maybe.code === "ERR_ABORTED" ||
    (typeof maybe.message === "string" && maybe.message.includes("ERR_ABORTED"))
  );
}

export class EmbedManager {
  private readonly records = new Map<string, EmbedRecord>();
  private readonly createView: EmbedManagerOptions["createView"];
  private readonly getAllowedOrigins: () => string[];
  private readonly maxLive: number;
  private tick = 0;

  constructor(options: EmbedManagerOptions) {
    this.createView = options.createView;
    const dynamicOrigins = options.getAllowedOrigins;
    const staticOrigins = options.allowedOrigins;
    if ((dynamicOrigins === undefined) === (staticOrigins === undefined)) {
      throw new Error("EmbedManager requires exactly one allowed origin source");
    }
    this.getAllowedOrigins = dynamicOrigins ?? (() => staticOrigins!);
    this.maxLive = options.maxLive ?? DEFAULT_MAX_LIVE;
    if (this.maxLive > MAX_TOTAL_EMBEDS) {
      throw new Error(
        `maxLive (${this.maxLive}) must not exceed MAX_TOTAL_EMBEDS (${MAX_TOTAL_EMBEDS})`,
      );
    }
  }

  open(
    kind: EmbedKind,
    slug: string | null,
    bounds: Bounds,
    url: string,
    options?: {
      id?: string;
      active?: boolean;
      routeSlug?: string;
      allowedOrigins?: string[];
      resolveNavigation?: (url: string) => RuntimeBrowserNavigationDecision;
      allowPublicNavigation?: boolean;
      routedNavigation?: boolean;
      sharedAppTarget?: CollaborativeAppDirectoryItem;
      ownerAppParticipant?: import("@matrix-os/contracts").CollaborativeAppParticipant | null;
      retainOnFailure?: boolean;
      /** Browser only: a routed computer partition (WS-9); otherwise `persist:browser`. */
      partition?: string;
      onState?: (state: "loading" | "ready" | "failed") => void;
      onDispose?: () => void;
    },
  ): string {
    const allowedOrigins = options?.allowedOrigins ?? this.getAllowedOrigins();
    if (!isNavigationAllowed(url, allowedOrigins)) {
      throw new Error("embed URL is not allowed");
    }

    const id = options?.id ?? randomUUID();
    const partition =
      kind === "hosted-shell"
        ? "persist:hosted-shell"
        : kind === "code-editor"
          ? "persist:code-editor"
        : kind === "browser"
          ? options?.partition ?? "persist:browser"
          : kind === "shared-app"
            ? this.sharedAppPartition(slug, id)
          : this.appPartition(options?.routeSlug ?? slug);

    const active = options?.active ?? true;
    if (this.records.has(id)) throw new Error("embed id already exists");
    const onState = options?.onState ?? (() => undefined);
    let record: EmbedRecord | null = null;
    const emitState = (state: "loading" | "ready" | "failed") => {
      if (state === "loading" && record) record.loadFailed = false;
      if (state === "failed" && record) {
        if (record.loadFailed) return;
        record.loadFailed = true;
        if (record.live && !record.retainOnFailure) {
          record.view.detach();
          record.live = false;
        }
      }
      onState(state);
    };
    const view = this.createView({
      partition,
      kind,
      slug,
      routeSlug: kind === "app" ? options?.routeSlug ?? slug : null,
      allowedOrigins,
      resolveNavigation: options?.resolveNavigation,
      allowPublicNavigation: options?.allowPublicNavigation,
      routedNavigation: options?.routedNavigation,
      sharedAppTarget: options?.sharedAppTarget,
      ownerAppParticipant: options?.ownerAppParticipant,
      onState: emitState,
    });
    record = {
      id,
      url,
      view,
      live: active,
      loadFailed: false,
      loadGeneration: 0,
      activationGeneration: 0,
      retainedSnapshotDataUrl: null,
      lastUsed: ++this.tick,
      onState: emitState,
      onDispose: options?.onDispose,
      retainOnFailure: options?.retainOnFailure ?? false,
      reloadsCurrentPage: kind === "browser",
    };
    if (active) view.attach();
    view.setBounds(bounds);
    this.records.set(id, record);
    this.loadInto(record);

    this.enforceMaxLive();
    this.enforceTotalCap();
    return id;
  }

  setBounds(embedId: string, bounds: Bounds): boolean {
    const record = this.records.get(embedId);
    if (!record) return false;
    record.view.setBounds(bounds);
    return true;
  }

  setScale(embedId: string, factor: number): boolean {
    const record = this.records.get(embedId);
    if (!record || !Number.isFinite(factor) || factor < 0.5 || factor > 2) return false;
    record.view.setScale(factor);
    return true;
  }

  // Show or hide an embed by attaching/detaching its native view from the
  // window. Detaching is what actually removes the overlay — a WebContentsView
  // always paints above the renderer, so bounds tricks can't hide it.
  setActive(embedId: string, active: boolean): boolean {
    const record = this.records.get(embedId);
    if (!record) return false;
    record.activationGeneration += 1;
    if (active) {
      if (!record.live) {
        record.view.attach();
        record.live = true;
      }
      record.lastUsed = ++this.tick;
      if (record.loadFailed) {
        record.loadFailed = false;
        this.loadInto(record);
      }
      this.enforceMaxLive();
    } else if (record.live) {
      record.view.detach();
      record.live = false;
    }
    return true;
  }

  async deactivate(embedId: string): Promise<{ ok: boolean; snapshotDataUrl: string | null }> {
    const record = this.records.get(embedId);
    if (!record) return { ok: false, snapshotDataUrl: null };
    const generation = ++record.activationGeneration;
    let snapshotDataUrl: string | null = null;
    try {
      if (record.view.captureSnapshot) {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          const capturedSnapshotDataUrl = await Promise.race([
            record.view.captureSnapshot(),
            new Promise<null>((resolve) => {
              timeout = setTimeout(() => resolve(null), EMBED_SNAPSHOT_TIMEOUT_MS);
            }),
          ]);
          if (capturedSnapshotDataUrl) {
            record.retainedSnapshotDataUrl = capturedSnapshotDataUrl;
          }
        } finally {
          if (timeout) clearTimeout(timeout);
        }
      }
    } catch (error: unknown) {
      console.warn(
        "[embeds] retained frame capture failed:",
        error instanceof Error ? error.name : "UnknownError",
      );
    }
    const current = this.records.get(embedId);
    if (current === record && record.activationGeneration === generation && record.live) {
      record.view.detach();
      record.live = false;
    }
    snapshotDataUrl ??= record.retainedSnapshotDataUrl;
    return { ok: true, snapshotDataUrl };
  }

  suspendAll(): boolean {
    for (const record of this.records.values()) {
      if (!record.live) continue;
      record.view.detach();
      record.live = false;
    }
    return true;
  }

  focus(embedId: string): boolean {
    const record = this.records.get(embedId);
    if (!record) return false;
    record.lastUsed = ++this.tick;
    if (!record.live) {
      record.view.attach();
      record.live = true;
    }
    if (record.loadFailed) {
      record.loadFailed = false;
      this.loadInto(record, this.pageUrl(record));
    }
    this.enforceMaxLive();
    return true;
  }

  reload(embedId: string): boolean {
    const record = this.records.get(embedId);
    if (!record) return false;
    record.lastUsed = ++this.tick;
    if (!record.live) {
      record.view.attach();
      record.live = true;
    }
    record.loadFailed = false;
    record.onState("loading");
    this.loadInto(record, this.pageUrl(record));
    this.enforceMaxLive();
    return true;
  }

  /**
   * What a reload loads: for a Browser tab the web page it is showing (it got there
   * through the tab's own navigation rules, in the tab's partition), else the URL
   * the embed was opened with. An error page or a blank one has no page to reload.
   */
  private pageUrl(record: EmbedRecord): string {
    if (!record.reloadsCurrentPage) return record.url;
    const current = record.view.currentUrl?.() ?? null;
    return current && /^https?:\/\//i.test(current) ? current : record.url;
  }

  close(embedId: string): boolean {
    const record = this.records.get(embedId);
    if (!record) return false;
    this.destroyRecord(record);
    this.records.delete(embedId);
    return true;
  }

  closeAll(): void {
    for (const record of this.records.values()) this.destroyRecord(record);
    this.records.clear();
  }

  has(embedId: string): boolean {
    return this.records.has(embedId);
  }

  get liveCount(): number {
    let count = 0;
    for (const record of this.records.values()) if (record.live) count += 1;
    return count;
  }

  private appPartition(slug: string | null): string {
    return appEmbedPartition(slug);
  }

  private sharedAppPartition(scopeId: string | null, embedId: string): string {
    if (!scopeId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(scopeId)) {
      throw new Error("invalid shared app scope for embed partition");
    }
    return `shared-app-${embedId}`;
  }

  private loadInto(record: EmbedRecord, url = record.url): void {
    const generation = ++record.loadGeneration;
    void record.view.loadUrl(url).catch((err: unknown) => {
      if (this.records.get(record.id) !== record || record.loadGeneration !== generation) return;
      if (isAbortedLoadError(err)) return;
      console.warn(
        "[embed-manager] embed load failed:",
        err instanceof Error ? err.message : String(err),
      );
      record.onState("failed");
    });
  }

  private enforceMaxLive(): void {
    while (this.liveCount > this.maxLive) {
      const victim = this.leastRecentlyUsed((r) => r.live);
      if (!victim) break;
      victim.view.detach();
      victim.live = false;
    }
  }

  private enforceTotalCap(): void {
    while (this.records.size > MAX_TOTAL_EMBEDS) {
      const victim =
        this.leastRecentlyUsed((r) => !r.live) ?? this.leastRecentlyUsed(() => true);
      if (!victim) break;
      this.destroyRecord(victim);
      this.records.delete(victim.id);
    }
  }

  private destroyRecord(record: EmbedRecord): void {
    if (record.live) {
      record.view.detach();
      record.live = false;
    }
    record.view.destroy();
    const onDispose = record.onDispose;
    record.onDispose = undefined;
    if (!onDispose) return;
    try {
      onDispose();
    } catch (err: unknown) {
      console.warn(
        "[embed-manager] embed disposal failed:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  private leastRecentlyUsed(predicate: (record: EmbedRecord) => boolean): EmbedRecord | null {
    let chosen: EmbedRecord | null = null;
    for (const record of this.records.values()) {
      if (!predicate(record)) continue;
      if (!chosen || record.lastUsed < chosen.lastUsed) chosen = record;
    }
    return chosen;
  }
}
