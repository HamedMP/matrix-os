import type { BrainAnalytics } from "../analytics.js";
import { sql, type Kysely } from "kysely";
import {
  BRAIN_ASK_MAX_SNIPPETS, BRAIN_ASK_RATE_PER_MINUTE, BRAIN_ASK_SNIPPET_MAX_CHARS, BRAIN_ASK_TIMEOUT_MS,
  BrainAskRequestSchema, type BrainAskRequest, type BrainAskResult, type BrainAskSource,
} from "@matrix-os/contracts/brain";
import type { BrainDatabase } from "../database.js";
import { BrainError } from "../errors.js";
import { noteNameFromPath } from "../indexer/markdown.js";
import type { VaultIndex } from "../indexer/vault-index.js";
import type { VaultService } from "../vault-service.js";
import { BrainRateLimiter } from "../rate-limit.js";
import { resolveCitations } from "./citations.js";
import { buildAskPrompt } from "./prompt.js";
import type { BrainAppSources } from "../search/app-sources.js";

const MAX_APP_SOURCES = 3;

/** One resolved destination for an ask: what the owner is shown, and what completion is bound to. */
export interface BrainAnswerRoute {
  available: boolean;
  label: string;
  allowsGoogleData: boolean;
  /** Set by the dedicated free Her fallback. Selected app-AI routes use their own billing. */
  freeOnboarding?: boolean;
  /** Stable identity of the destination (access source and model); completion refuses another one. */
  routeId?: string;
}

/** The model behind Ask: the owner's chosen route. Tool-free text in, text out. */
export interface BrainAnswerPort {
  /** Resolves the route once per ask. */
  describe(signal: AbortSignal): Promise<BrainAnswerRoute>;
  /**
   * Completes on `route`, the object `describe` returned for this ask. An adapter must fail rather
   * than send the prompt anywhere else when that route no longer resolves to the same destination.
   * When supplied, revalidateSources must pass at dispatch, after provider admission.
   */
  complete(prompt: string, signal: AbortSignal, route?: BrainAnswerRoute, revalidateSources?: () => Promise<boolean>): Promise<string>;
}

export interface BrainAskOptions {
  analytics?: BrainAnalytics;
  db: Kysely<BrainDatabase>;
  index: VaultIndex;
  vault: VaultService;
  answer: BrainAnswerPort | null;
  /** First-party app rows (Subscriptions, People, Events, …) as extra sources for "all" scope. */
  apps?: BrainAppSources | null;
  now?: () => number;
  timeoutMs?: number;
}

interface Row { id: string; title: string; path: string | null; body: string; occurred_at: Date; google_origin: boolean; content_hash: string }

const NOTE_COLUMNS = ["id", "title", "path", "body", "occurred_at", "google_origin", "content_hash"] as const;

/** A window of the body around the first query word, at most 1,200 characters. */
export function excerptFor(body: string, question: string): string {
  const clean = body.replace(/<!--[\s\S]*?-->/g, "").trim();
  if (clean.length <= BRAIN_ASK_SNIPPET_MAX_CHARS) return clean;
  const words = question.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  const lower = clean.toLowerCase();
  const hit = words.map((word) => lower.indexOf(word)).filter((index) => index >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, Math.min(hit - 300, clean.length - BRAIN_ASK_SNIPPET_MAX_CHARS));
  return clean.slice(start, start + BRAIN_ASK_SNIPPET_MAX_CHARS);
}

export class BrainAskService {
  private readonly limiter: BrainRateLimiter;
  private readonly now: () => number;

  constructor(private readonly options: BrainAskOptions) {
    this.now = options.now ?? (() => performance.now());
    this.limiter = new BrainRateLimiter(BRAIN_ASK_RATE_PER_MINUTE);
  }

  /** Retrieval only: the sources Ask would use, so the UI can show them before the answer. */
  async retrieve(raw: BrainAskRequest): Promise<{ sources: BrainAskSource[]; searched: number; googleOrigin: boolean[]; notes: Row[] }> {
    const request = BrainAskRequestSchema.parse(raw);
    const sourceId = await this.options.index.sourceId();
    let query = this.options.db.selectFrom("brain_items")
      .select(NOTE_COLUMNS)
      .where("source_id", "=", sourceId).where("deleted_at", "is", null);
    let paths: string[] | null = null;
    if (request.scope.kind === "note") paths = await this.neighbourhood(sourceId, request.scope.path);
    if (paths) query = query.where("path", "in", paths);
    const words = orQuery(request.question);
    const tsquery = words === null
      ? sql`websearch_to_tsquery('english', ${request.question})`
      : sql`(websearch_to_tsquery('english', ${request.question}) || to_tsquery('english', ${words}))`;
    const ranked = await query
      .where(sql<boolean>`search @@ ${tsquery}`)
      .orderBy(sql`ts_rank(search, ${tsquery})`, "desc")
      .limit(BRAIN_ASK_MAX_SNIPPETS).execute();
    let rows = ranked as Row[];
    if (rows.length === 0 && request.scope.kind === "note") {
      // Asking about a note always includes the note itself.
      rows = (await this.options.db.selectFrom("brain_items").select(NOTE_COLUMNS)
        .where("source_id", "=", sourceId).where("deleted_at", "is", null).where("path", "=", request.scope.path).execute()) as Row[];
    }
    const live = await Promise.all(rows.map((row) => this.matchesVault(row)));
    rows = rows.filter((_, i) => live[i]);
    const searched = paths ? paths.length : await this.options.index.liveCount();
    const apps = request.scope.kind === "all" && this.options.apps ? await this.options.apps.retrieve(request.question, MAX_APP_SOURCES) : [];
    rows = rows.slice(0, BRAIN_ASK_MAX_SNIPPETS - apps.length);
    const sources: BrainAskSource[] = [
      ...rows.map((row) => ({
        type: "note" as const, itemId: row.id, title: row.title, path: row.path,
        excerpt: excerptFor(row.body, request.question), occurredAt: new Date(row.occurred_at).toISOString(),
      })),
      ...apps.map((row) => ({
        type: "app" as const, itemId: `${row.slug}:${row.id}`, title: row.title, path: null, appSlug: row.slug, appLabel: row.label,
        excerpt: row.text, occurredAt: row.updatedAt,
      })),
    ].map((source, i) => ({ n: i + 1, ...source }));
    // Aligned with `sources` for the S-6 check; app rows are owner-entered, never Google-origin.
    const googleOrigin = [...rows.map((row) => row.google_origin), ...apps.map(() => false)];
    return { sources, searched, googleOrigin, notes: rows };
  }

  private async matchesVault(row: Row): Promise<boolean> {
    if (!row.path) return false;
    try {
      return (await this.options.vault.read(row.path)).etag === row.content_hash;
    } catch (error: unknown) {
      if (error instanceof BrainError && ["not_found", "invalid", "too_large"].includes(error.code)) return false;
      throw error;
    }
  }

  private async neighbourhood(sourceId: string, path: string): Promise<string[]> {
    const note = await this.options.db.selectFrom("brain_items").select(["id", "title"])
      .where("source_id", "=", sourceId).where("deleted_at", "is", null).where("path", "=", path).executeTakeFirst();
    if (!note) throw new BrainError("not_found");
    const targets = [...new Set([noteNameFromPath(path).toLowerCase(), note.title.toLowerCase()])];
    const outgoing = await this.options.db.selectFrom("brain_links").select("to_target").where("from_item_id", "=", note.id).limit(200).execute();
    const names = outgoing.map((row) => row.to_target);
    const neighbours = await this.options.db.selectFrom("brain_items as i").select("i.path")
      .where("i.source_id", "=", sourceId).where("i.deleted_at", "is", null)
      .where((eb) => eb.or([
        ...(names.length ? [eb(sql`lower(i.title)`, "in", names), eb(sql`lower(regexp_replace(i.external_id, '^.*/|\\.md$', '', 'g'))`, "in", names)] : []),
        eb.exists(eb.selectFrom("brain_links as l").select("l.from_item_id").whereRef("l.from_item_id", "=", "i.id").where("l.to_target", "in", targets)),
      ]))
      .limit(200).execute();
    return [...new Set([path, ...neighbours.map((row) => row.path).filter((value): value is string => Boolean(value))])];
  }

  async ask(ownerId: string, raw: BrainAskRequest): Promise<BrainAskResult> {
    const started = this.now();
    if (!this.limiter.take(ownerId)) throw new BrainError("capacity");
    const request = BrainAskRequestSchema.parse(raw);
    const retrieved = await this.retrieve(request);
    const finish = (result: Omit<BrainAskResult, "durationMs">): BrainAskResult => {
      this.options.analytics?.("brain_ask_answered", { status: result.status, grounded: result.status === "answered", citations: result.cited.length });
      return { ...result, durationMs: Math.max(0, Math.round(this.now() - started)) };
    };
    const base = { answer: null, cited: [], scope: { searched: { note: retrieved.searched }, droppedGoogle: 0 } };
    if (retrieved.sources.length === 0) return finish({ ...base, status: "no_sources", sources: [], route: null });
    const signal = AbortSignal.timeout(this.options.timeoutMs ?? BRAIN_ASK_TIMEOUT_MS);
    const route = this.options.answer ? await this.options.answer.describe(signal) : null;
    if (!route?.available || !this.options.answer) return finish({ ...base, status: "no_route", sources: retrieved.sources, route: null });
    // Route admission may wait. Refresh the vault comparison before assembling the prompt.
    const live = await Promise.all(retrieved.notes.map((row) => this.matchesVault(row)));
    const current = retrieved.sources.filter((_, i) => i >= live.length || live[i]);
    // S-6: Google-origin snippets reach a model only when the route is authorized for them.
    const allowed = retrieved.sources.filter((_, i) =>
      (i >= live.length || live[i]) && (route.allowsGoogleData || !retrieved.googleOrigin[i]));
    const sources = allowed.map((source, i) => ({ ...source, n: i + 1 }));
    const droppedGoogle = current.length - sources.length;
    const scope = { searched: { note: retrieved.searched }, droppedGoogle };
    if (sources.length === 0) return finish({ ...base, scope, status: "no_sources", sources: [], route: null });
    const notes = retrieved.notes.filter((row) => sources.some((source) => source.type === "note" && source.itemId === row.id));
    let sourcesCurrent = true;
    const revalidate = async () => {
      sourcesCurrent = (await Promise.all(notes.map((row) => this.matchesVault(row)))).every(Boolean);
      return sourcesCurrent;
    };
    let text: string;
    try {
      text = await this.options.answer.complete(buildAskPrompt(request.question, sources), signal, route, revalidate);
    } catch (error: unknown) {
      const timedOut = signal.aborted;
      console.warn("[brain] ask completion failed:", timedOut ? "timeout" : error instanceof Error ? error.name : typeof error);
      return finish({ ...base, scope, status: timedOut ? "timed_out" : "failed", sources: sourcesCurrent ? sources : [], route: { label: route.label } });
    }
    const resolved = resolveCitations(text, sources.length);
    if (resolved.removed > 0) console.info(`[brain] removed ${resolved.removed} unresolvable citation markers`);
    if (resolved.cited.length === 0) return finish({ ...base, scope, status: "ungrounded", sources, route: { label: route.label } });
    return finish({ answer: resolved.text.slice(0, 8_000), cited: resolved.cited, scope, status: "answered", sources, route: { label: route.label } });
  }
}

/** `a | b | c` over the question's words, for recall when not every word appears. Words only, never syntax. */
function orQuery(question: string): string | null {
  const words = [...new Set((question.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).slice(0, 16))];
  return words.length > 0 ? words.join(" | ") : null;
}
