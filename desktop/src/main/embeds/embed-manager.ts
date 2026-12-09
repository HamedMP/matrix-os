// Embedded surface lifecycle (FR-064, lesson L14: suspend — don't overlay).
// At most `maxLive` embeds keep a live WebContentsView; the rest are detached
// but restorable. Total records are capped so a runaway open loop can't grow
// unbounded.
import { randomUUID } from "node:crypto";
import type { CollaborativeAppDirectoryItem } from "@matrix-os/contracts";
import type { AppOsBinding } from "@matrix-os/ui/app-os-host";
import type { NativeAppOsLoad } from "./native-app-os";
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
    sharedAppTarget?: CollaborativeAppDirectoryItem;
    ownerAppParticipant?: import("@matrix-os/contracts").CollaborativeAppParticipant | null;
    /** Only for an app. */
    appOs?: NativeAppOsLoad;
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
/** How long an app's old view stays while its replacement neither finishes loading nor fails. */
const REPLACEMENT_TIMEOUT_MS = 30_000;

interface EmbedApp { identity: string; routeSlug: string; binding: AppOsBinding; createView(binding: AppOsBinding): EmbedViewLike }
/** A view that loads an app again, behind the one it will replace. */
interface Replacement { view: EmbedViewLike; url: string; binding: AppOsBinding; timer: ReturnType<typeof setTimeout> | undefined }

interface EmbedRecord {
  id: string;
  url: string;
  view: EmbedViewLike;
  /** Only for an app: its identity, what was read before its view was made, and how to make another one. */
  app: EmbedApp | null;
  replacement: Replacement | null;
  bounds: Bounds;
  scale: number | null;
  live: boolean;
  loadFailed: boolean;
  loadGeneration: number;
  activationGeneration: number;
  /** Reads of the app's installation: how many began, and the latest of them that answered. */
  readsBegun: number;
  lastRead: { order: number; installation: string | null };
  retainedSnapshotDataUrl: string | null;
  lastUsed: number;
  onState: (state: "loading" | "ready" | "failed") => void;
  onDispose?: () => void;
  retainOnFailure: boolean;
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
      sharedAppTarget?: CollaborativeAppDirectoryItem;
      ownerAppParticipant?: import("@matrix-os/contracts").CollaborativeAppParticipant | null;
      appOsBinding?: AppOsBinding;
      /** The app was replaced by the installation in `next`, so its view has to be. */
      onAppReplaced?: (next: AppOsBinding) => void;
      retainOnFailure?: boolean;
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
          ? "persist:browser"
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
    const createView = (binding: AppOsBinding): EmbedViewLike => {
      let created: EmbedViewLike | null = null;
      created = this.createView({
        partition,
        kind,
        slug,
        routeSlug: kind === "app" ? options?.routeSlug ?? slug : null,
        allowedOrigins,
        resolveNavigation: options?.resolveNavigation,
        allowPublicNavigation: options?.allowPublicNavigation,
        sharedAppTarget: options?.sharedAppTarget,
        ownerAppParticipant: options?.ownerAppParticipant,
        ...(kind === "app" ? { appOs: { binding, beginRead: () => this.beginRead(id), onReplaced: (next: AppOsBinding) => { options?.onAppReplaced?.(next); } } } : {}),
        // A replaced view may still report its end.
        onState: (state) => {
          if (!record || record.view === created) emitState(state);
          else if (created && record.replacement?.view === created && state !== "loading") this.finishReplacement(record, state);
        },
      });
      return created;
    };
    const binding = options?.appOsBinding ?? null;
    const view = createView(binding);
    record = {
      id,
      url,
      view,
      app: kind === "app" && slug ? { identity: slug, routeSlug: options?.routeSlug ?? slug, binding, createView } : null,
      replacement: null,
      bounds,
      scale: null,
      live: active,
      loadFailed: false,
      loadGeneration: 0,
      activationGeneration: 0,
      readsBegun: 0,
      lastRead: { order: 0, installation: null },
      retainedSnapshotDataUrl: null,
      lastUsed: ++this.tick,
      onState: emitState,
      onDispose: options?.onDispose,
      retainOnFailure: options?.retainOnFailure ?? false,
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
    record.bounds = bounds;
    record.view.setBounds(bounds);
    return true;
  }

  setScale(embedId: string, factor: number): boolean {
    const record = this.records.get(embedId);
    if (!record || !Number.isFinite(factor) || factor < 0.5 || factor > 2) return false;
    record.scale = factor;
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
      record.activationGeneration += 1;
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
      this.loadInto(record);
    }
    this.enforceMaxLive();
    return true;
  }

  /** Tells later whether the view was hidden, shown or pushed out since. Work that began before must not show it. */
  watchActivation(embedId: string): () => boolean {
    const record = this.records.get(embedId);
    const generation = record?.activationGeneration;
    return () => record !== undefined && record.activationGeneration !== generation;
  }

  /** A read of the app's installation starts. The result takes its answer, and is false when a later read answered first. */
  beginRead(embedId: string): (next: AppOsBinding) => boolean {
    const record = this.records.get(embedId);
    const order = record ? ++record.readsBegun : 0;
    return (next) => {
      if (!record || order < record.lastRead.order) return false;
      if (next?.installation) record.lastRead = { order, installation: next.installation };
      return true;
    };
  }

  /** False once a read named another installation. */
  isInstalled(embedId: string, installation: string | undefined): boolean {
    const last = this.records.get(embedId)?.lastRead.installation;
    return !last || !installation || last === installation;
  }

  /** `url` takes the place of the one it was opened with, which may have worked only once. A hidden view stays hidden without `show`. */
  reload(embedId: string, url?: string, show = true): boolean {
    const record = this.records.get(embedId);
    if (!record) return false;
    record.url = url ?? record.url;
    if (show) record.lastUsed = ++this.tick;
    if (!record.live && show) {
      record.view.attach();
      record.live = true;
    }
    record.loadFailed = false;
    record.onState("loading");
    this.loadInto(record);
    this.enforceMaxLive();
    return true;
  }

  /** The same object for as long as the app keeps its view. */
  appOf(embedId: string): Pick<EmbedApp, "identity" | "routeSlug" | "binding"> | null {
    return this.records.get(embedId)?.app ?? null;
  }

  isReplacing(embedId: string, installation: string): boolean {
    return this.records.get(embedId)?.replacement?.binding?.installation === installation;
  }

  /**
   * Loads an app again from `url` in a new view, because `binding` names another
   * installation than the old one's. The old view stays until the new one is
   * ready or failed, unless it failed itself.
   */
  replaceView(embedId: string, binding: AppOsBinding, url: string): boolean {
    const record = this.records.get(embedId);
    if (!record?.app) return false;
    this.dropReplacement(record);
    const view = record.app.createView(binding);
    const replacement: Replacement = { view, url, binding, timer: undefined };
    record.replacement = replacement;
    if (record.loadFailed) {
      this.finishReplacement(record, "loading");
      this.loadInto(record);
      return true;
    }
    replacement.timer = setTimeout(() => this.finishReplacement(record, "loading"), REPLACEMENT_TIMEOUT_MS);
    view.setBounds(record.bounds);
    void view.loadUrl(url).catch((err: unknown) => {
      if (isAbortedLoadError(err)) return;
      console.warn("[embed-manager] app view replacement failed:", err instanceof Error ? err.name : "UnknownError");
      if (record.replacement === replacement) this.finishReplacement(record, "failed");
      else if (record.view === view) record.onState("failed");
    });
    return true;
  }

  private finishReplacement(record: EmbedRecord, state: "loading" | "ready" | "failed"): void {
    const { replacement, app, view: previous } = record;
    if (!replacement || !app) return;
    // The app was replaced once more meanwhile. The old view waits for the one of that installation.
    if (!this.isInstalled(record.id, replacement.binding?.installation)) { this.dropReplacement(record); return; }
    clearTimeout(replacement.timer);
    const { view, url, binding } = replacement;
    Object.assign(record, { replacement: null, view, url, app: { ...app, binding }, loadFailed: false, retainedSnapshotDataUrl: null });
    // A late answer about the previous view's own load no longer counts.
    record.loadGeneration += 1;
    view.setBounds(record.bounds);
    if (record.scale !== null) view.setScale(record.scale);
    if (record.live) {
      view.attach();
      previous.detach();
    }
    previous.destroy();
    record.onState(state);
  }

  private dropReplacement(record: EmbedRecord): void {
    const { replacement } = record;
    if (!replacement) return;
    record.replacement = null;
    clearTimeout(replacement.timer);
    replacement.view.destroy();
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

  private loadInto(record: EmbedRecord): void {
    const generation = ++record.loadGeneration;
    void record.view.loadUrl(record.url).catch((err: unknown) => {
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
      victim.activationGeneration += 1;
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
    this.dropReplacement(record);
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
