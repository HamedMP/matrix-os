/**
 * Publishing views, owner-made blocks and spaces (spec 2797 → Sharing and
 * publishing; Security → Auth matrix; Resource limits). Builds on the gallery
 * idea of `app-gallery/` (bounded packages others install into their own
 * home), with blackboard packages instead of app templates.
 *
 * Every publish is two requests. The first prepares it and opens the host
 * publish prompt, which lists what will be public; nothing leaves. The
 * owner's press in that prompt mints a one-time token bound to the owner,
 * the target, the destination and the revision shown (5 minutes, at most 256
 * open). The second request carries the token and publishes.
 *
 * - matrix.page: views only. Only `public: true` sources are ever resolved;
 *   the page is static HTML (`render.ts`) kept in the page store and mirrored
 *   to the `PageHost`. A theme that fails contrast is refused. Refresh runs
 *   at most hourly; three failures in a row pause it and tell the owner.
 * - Gallery: views, spaces and owner-made blocks as packages, no data.
 * - Import: re-validated, overrides stripped, risky scopes, apps and block
 *   powers shown in the host import prompt; approve installs in the
 *   importer's own space with their own scopes and data.
 */
import { randomBytes } from "node:crypto";
import { resolveBlackboardTheme } from "@matrix-os/blocks/theme-check";
import { isAppOsRiskyScope, type AppOsRiskyScope } from "@matrix-os/contracts/app-os";
import { PUBLISH_LIMITS, type BlackboardView, type GalleryPackage, type OwnerBlockInfo, type PublishVisibility, type Space, type Theme } from "@matrix-os/contracts/blackboard";
import type { BlackboardBlockInput, BlackboardToolResult } from "@matrix-os/kernel";
import type { RequestPrincipal } from "../request-principal.js";
import { newViewId } from "./ids.js";
import { requiredViewScopes } from "./ops/scopes.js";
import { openPackage, ownerTypes, packBlocks, packView, readBlockSource, type PackageIssue } from "./publish-package.js";
import type { GalleryListing, GalleryStore, PageHost, PublicationStore } from "./publish-store.js";
import { renderViewHtml } from "./render.js";
import type { BlackboardRepository } from "./repository.js";
import type { BlackboardService } from "./service.js";
import type { SourceResolver } from "./sources.js";
import type { TrustBroker } from "./trust.js";
import type { BlockCatalog } from "./validate.js";

const HOST_TIMEOUT_MS = 10_000;
const MAX_TOKENS = 256;

export type PublishErrorCode = "confirm_required" | "contrast" | "limit" | "invalid" | "unavailable" | "not_found";

export class PublishError extends Error {
  constructor(readonly code: PublishErrorCode, readonly issues: PackageIssue[] = []) {
    super(code);
    this.name = "PublishError";
  }
}

export type PublishTarget = { kind: "view"; viewId: string } | { kind: "space" } | { kind: "block"; type: string };
export type PublishResult = { ok: false; trustId: string } | { ok: true; id: string; url: string };

/** One-time publish tokens, minted only by the host publish prompt. */
export class PublishTokens {
  private readonly tokens = new Map<string, { ownerId: string; key: string; expiresAt: number }>();

  constructor(private readonly now: () => number = Date.now, private readonly ttlMs: number = PUBLISH_LIMITS.tokenTtlMs) {}

  get size(): number {
    return this.tokens.size;
  }

  mint(ownerId: string, key: string): string {
    this.sweep();
    if (this.tokens.size >= MAX_TOKENS) this.tokens.delete(this.tokens.keys().next().value!);
    const token = `pt_${randomBytes(16).toString("hex")}`;
    this.tokens.set(token, { ownerId, key, expiresAt: this.now() + this.ttlMs });
    return token;
  }

  /** True once: the token is spent whether or not it matches. */
  consume(ownerId: string, key: string, token: string): boolean {
    const entry = this.tokens.get(token);
    this.tokens.delete(token);
    return Boolean(entry && entry.ownerId === ownerId && entry.key === key && entry.expiresAt > this.now());
  }

  sweep(): void {
    const now = this.now();
    for (const [token, entry] of this.tokens) if (entry.expiresAt <= now) this.tokens.delete(token);
  }

  clear(): void {
    this.tokens.clear();
  }
}

export interface OwnerBlockAccess {
  list(ownerId: string): Promise<OwnerBlockInfo[]>;
  create(ownerId: string, input: BlackboardBlockInput, origin: "owner" | "gallery"): Promise<BlackboardToolResult>;
}

export interface PublishServiceDeps {
  repository: BlackboardRepository;
  service: Pick<BlackboardService, "committed">;
  catalog: BlockCatalog;
  store: PublicationStore;
  gallery: GalleryStore;
  /** matrix.page. Without it, publishing to a page answers `unavailable`. */
  pages: (PageHost & { url(id: string): string }) | null;
  resolver: SourceResolver | null;
  blocks: OwnerBlockAccess | null;
  trust: Pick<TrustBroker, "askPublish" | "askImport">;
  homePath: string;
  notify(ownerId: string, frame: unknown): void;
  log: { warn(message: string, detail?: Record<string, string>): void };
  now?: () => number;
}

interface Prepared {
  key: string;
  title: string;
  sources: string[];
  sample: string[];
  risky: AppOsRiskyScope[];
  run(): Promise<{ id: string; url: string }>;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

function readable(theme: Theme): boolean {
  return resolveBlackboardTheme(theme).issues.length === 0;
}

function sampleLine(name: string, value: unknown): string {
  const first = Array.isArray(value) ? value[0] : value;
  return `${name}: ${JSON.stringify(first ?? null) ?? ""}`.slice(0, 120);
}

export class PublishService {
  readonly tokens: PublishTokens;

  constructor(private readonly deps: PublishServiceDeps) {
    this.tokens = new PublishTokens(deps.now);
  }

  /** Without a token: opens the publish prompt. With the prompt's token: publishes. */
  async publish(ownerId: string, principal: RequestPrincipal | null, target: PublishTarget, input: { visibility: PublishVisibility; refreshMinutes?: number; confirmToken?: string }): Promise<PublishResult> {
    const prepared = input.visibility === "link"
      ? await this.preparePage(ownerId, principal, target, input.refreshMinutes ?? PUBLISH_LIMITS.minRefreshMinutes)
      : await this.prepareListing(ownerId, target);
    if (!input.confirmToken) {
      const trustId = this.deps.trust.askPublish({
        ownerId, key: prepared.key, title: prepared.title, destination: input.visibility === "link" ? "page" : "gallery",
        sources: prepared.sources, sample: prepared.sample, risky: prepared.risky, mint: () => this.tokens.mint(ownerId, prepared.key),
      });
      return { ok: false, trustId };
    }
    if (!this.tokens.consume(ownerId, prepared.key, input.confirmToken)) throw new PublishError("confirm_required");
    return { ok: true, ...(await prepared.run()) };
  }

  list(ownerId: string) {
    return this.deps.store.list(ownerId);
  }

  /** Stops a page or listing at once. Copies others imported stay theirs. */
  async takeDown(ownerId: string, publicationId: string): Promise<void> {
    const taken = await this.deps.store.takeDown(ownerId, publicationId);
    if (!taken) throw new PublishError("not_found");
    if (taken.visibility === "gallery" && taken.listingId) {
      await this.deps.gallery.withdraw(ownerId, taken.listingId);
      return;
    }
    try {
      await this.deps.pages?.remove(publicationId, { signal: AbortSignal.timeout(HOST_TIMEOUT_MS) });
    } catch (error) {
      // The page store already stopped serving it; the host copy is removed on its next sync.
      this.deps.log.warn("[blackboard/publish] page host removal failed", { error: errorName(error) });
    }
  }

  /** The refresh timer: pages whose time has come, at most ten a run. */
  async refreshDue(): Promise<number> {
    let refreshed = 0;
    for (const page of await this.deps.store.due()) {
      try {
        const principal: RequestPrincipal = { userId: page.ownerId, source: "configured-container" };
        const { view } = await this.deps.repository.getView(page.ownerId, page.target);
        const html = await this.pageHtml(page.ownerId, principal, view);
        // The host takes the new page first: a failure keeps the last good page and counts toward the pause.
        await this.deps.pages?.publish({ id: page.id, html }, { signal: AbortSignal.timeout(HOST_TIMEOUT_MS) });
        await this.deps.store.refreshed(page.id, html);
        refreshed += 1;
      } catch (error) {
        this.deps.log.warn("[blackboard/publish] page refresh failed", { error: errorName(error) });
        const status = await this.deps.store.refreshFailed(page.id);
        if (status === "paused") this.deps.notify(page.ownerId, { type: "publication.paused", id: page.id });
      }
    }
    return refreshed;
  }

  /** What an import would install, re-validated as the importer's validator sees it. */
  async preview(listingId: string) {
    const listing = await this.listing(listingId);
    const opened = this.open(listing);
    return { id: listing.id, name: listing.name, kind: listing.kind, views: opened.views.length, blocks: opened.blocks.length, review: opened.review };
  }

  /** Opens the host import prompt; approve installs. */
  async requestImport(ownerId: string, listingId: string): Promise<{ trustId: string }> {
    const listing = await this.listing(listingId);
    const { review } = this.open(listing);
    const trustId = this.deps.trust.askImport({
      ownerId, listingId, name: listing.name, what: listing.kind, ...review,
      apply: () => this.install(ownerId, listing),
    });
    return { trustId };
  }

  /** Installs a listing into the importer's space. Blocks build first; views and space change in one transaction. */
  async install(ownerId: string, listing: GalleryListing): Promise<boolean> {
    const opened = this.open(listing);
    if (opened.blocks.length > 0) {
      if (!this.deps.blocks) return false;
      const owned = new Set((await this.deps.blocks.list(ownerId)).map((block) => block.type));
      // Never rebuild the importer's own block of the same name as a gallery copy.
      if (opened.blocks.some((block) => owned.has(block.manifest.type))) {
        this.deps.log.warn("[blackboard/publish] import names a block the owner already has");
        return false;
      }
      for (const block of opened.blocks) {
        const built = await this.deps.blocks.create(ownerId, { manifest: block.manifest, source: block.source } as BlackboardBlockInput, "gallery");
        if (built.ok !== true) return false;
      }
    }
    if (opened.views.length === 0) return true;
    const spaceRevision = await this.deps.repository.kysely.transaction().execute(async (tx) => {
      for (const view of opened.views) {
        const { id, ...spec } = view;
        await this.deps.repository.createView(ownerId, { kind: view.kind, name: view.name, spec, createdBy: "owner", id }, tx);
      }
      if (opened.kind !== "space") return null;
      const current = await this.deps.repository.getOrCreateSpace(ownerId, tx);
      const patched = await this.deps.repository.patchSpace(ownerId, {
        baseRevision: current.revision, mutationId: `import_${randomBytes(8).toString("hex")}`,
        patch: { ...(opened.theme ? { theme: opened.theme } : {}), ...(opened.composer ? { composer: opened.composer } : {}), ...(opened.home ? { home: opened.home } : {}) },
      }, tx);
      return patched.revision;
    });
    opened.views.forEach((view, index) => this.deps.service.committed(ownerId, {
      viewId: view.id, revision: 1, created: true, ops: [], spaceRevision: index === opened.views.length - 1 ? spaceRevision : null,
    }));
    return true;
  }

  // ── Preparing ──────────────────────────────────────────────────────────

  private async preparePage(ownerId: string, principal: RequestPrincipal | null, target: PublishTarget, refreshMinutes: number): Promise<Prepared> {
    if (target.kind !== "view") throw new PublishError("invalid");
    const { pages } = this.deps;
    if (!pages || !this.deps.resolver || !principal) throw new PublishError("unavailable");
    const { view, revision } = await this.deps.repository.getView(ownerId, target.viewId);
    const { data, sample } = await this.publicData(principal, view);
    const html = await this.pageHtml(ownerId, principal, view, data);
    return {
      key: `view:${view.id}:link:${revision}`, title: view.name, sources: Object.keys(data), sample, risky: [],
      run: async () => {
        const saved = await this.deps.store.savePage(ownerId, { kind: "view", target: view.id, html, refreshMinutes, url: (id) => pages.url(id) });
        try {
          await pages.publish({ id: saved.id, html }, { signal: AbortSignal.timeout(HOST_TIMEOUT_MS) });
        } catch (error) {
          // The page store holds it; the next refresh pushes it to the host again.
          this.deps.log.warn("[blackboard/publish] page host publish failed", { error: errorName(error) });
        }
        return { id: saved.id, url: saved.url };
      },
    };
  }

  /** Only `public: true` sources are ever resolved for a page. */
  private async publicData(principal: RequestPrincipal, view: BlackboardView): Promise<{ data: Record<string, unknown>; sample: string[] }> {
    const names = Object.entries(view.sources ?? {}).filter(([, source]) => source.public === true).map(([name]) => name);
    if (names.length === 0 || !this.deps.resolver) return { data: {}, sample: [] };
    const results = await this.deps.resolver.resolve({ principal, viewId: view.id, view, names });
    const data: Record<string, unknown> = {};
    for (const name of names) {
      const result = results[name];
      if (result?.ok) data[name] = result.data;
    }
    return { data, sample: Object.entries(data).slice(0, 5).map(([name, value]) => sampleLine(name, value)) };
  }

  private async pageHtml(ownerId: string, principal: RequestPrincipal, view: BlackboardView, data?: Record<string, unknown>): Promise<string> {
    const { space } = await this.deps.repository.getOrCreateSpace(ownerId);
    if (!readable(space.theme)) throw new PublishError("contrast");
    const values = data ?? (await this.publicData(principal, view)).data;
    const owned = this.deps.blocks ? await this.deps.blocks.list(ownerId) : [];
    const ownerHeights = new Map(owned.map((block) => [block.type, block.manifest.size.minHeight]));
    return renderViewHtml({ view, theme: space.theme, catalog: this.deps.catalog, data: values, ownerHeights }).html;
  }

  private async prepareListing(ownerId: string, target: PublishTarget): Promise<Prepared> {
    const owned = this.deps.blocks ? await this.deps.blocks.list(ownerId) : [];
    let pkg: GalleryPackage;
    let key: string;
    let title: string;
    let views: BlackboardView[] = [];
    if (target.kind === "block") {
      const block = owned.find((entry) => entry.type === target.type);
      const source = block ? await readBlockSource(this.deps.homePath, block.type) : null;
      if (!block || !source) throw new PublishError("not_found");
      pkg = { kind: "block", block: { manifest: block.manifest, source } };
      key = `block:${block.type}:gallery:${block.revision}`;
      title = block.manifest.a11y.label;
    } else {
      let space: Space | null = null;
      if (target.kind === "view") {
        const { view, revision } = await this.deps.repository.getView(ownerId, target.viewId);
        views = [view];
        key = `view:${view.id}:gallery:${revision}`;
        title = view.name;
      } else {
        const current = await this.deps.repository.getOrCreateSpace(ownerId);
        space = current.space;
        if (space.views.length === 0) throw new PublishError("invalid");
        if (space.views.length > PUBLISH_LIMITS.spaceViews) throw new PublishError("limit");
        if (!readable(space.theme)) throw new PublishError("contrast");
        views = await Promise.all(space.views.map(async (id) => (await this.deps.repository.getView(ownerId, id)).view));
        const revision = current.revision;
        key = `space:space:gallery:${revision}`;
        title = "Your space";
      }
      const blocks = await packBlocks(this.deps.homePath, owned, ownerTypes(views));
      if (!blocks) throw new PublishError("invalid");
      pkg = space
        ? { kind: "space", theme: space.theme, composer: space.composer, home: space.home, views: views.map(packView), blocks }
        : { kind: "view", view: packView(views[0]!), blocks };
    }
    if (Buffer.byteLength(JSON.stringify(pkg)) > PUBLISH_LIMITS.packageBytes) throw new PublishError("limit");
    const blockScopes = new Map(owned.map((block) => [block.type, block.manifest.scopes]));
    const risky = new Set<AppOsRiskyScope>();
    for (const view of views) for (const scope of requiredViewScopes(view, (type) => blockScopes.get(type))) if (isAppOsRiskyScope(scope)) risky.add(scope);
    const targetId = target.kind === "view" ? target.viewId : target.kind === "block" ? target.type : "space";
    return {
      key, title, sources: [], sample: [], risky: [...risky].sort(),
      run: async () => {
        const listing = await this.deps.gallery.put({ publisherId: ownerId, name: title, package: pkg });
        const url = `/api/blackboard/gallery/${listing.id}`;
        const saved = await this.deps.store.saveListing(ownerId, { kind: target.kind, target: targetId, listingId: listing.id, url });
        if (saved.replaced) await this.deps.gallery.withdraw(ownerId, saved.replaced);
        return { id: saved.id, url };
      },
    };
  }

  private async listing(listingId: string): Promise<GalleryListing> {
    const listing = await this.deps.gallery.get(listingId);
    if (!listing) throw new PublishError("not_found");
    return listing;
  }

  private open(listing: GalleryListing) {
    const opened = openPackage(listing.package, { catalog: this.deps.catalog, newId: () => newViewId(this.deps.now?.() ?? Date.now()) });
    if (!opened.ok) throw new PublishError("invalid", opened.issues);
    return opened.opened;
  }
}
