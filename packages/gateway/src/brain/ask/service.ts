import type { BrainAnalytics } from "../analytics.js";
import { sql, type Kysely } from "kysely";
import {
  BRAIN_ASK_ITEM_ID_MAX_CHARS, BRAIN_ASK_MAX_SNIPPETS, BRAIN_ASK_RATE_PER_MINUTE, BRAIN_ASK_SNIPPET_MAX_CHARS,
  BRAIN_ASK_TIMEOUT_MS, BRAIN_ASK_TITLE_MAX_CHARS,
  BrainAskRequestSchema, type BrainAskRequest, type BrainAskResult, type BrainAskSource,
} from "@matrix-os/contracts/brain";
import type { BrainDatabase } from "../database.js";
import { BrainError } from "../errors.js";
import { linkTargetsFor } from "../indexer/markdown.js";
import { authorizeBrainGoogleSnippets, type BrainGoogleAskPolicy } from "./google-policy.js";
import type { VaultIndex } from "../indexer/vault-index.js";
import type { VaultService } from "../vault-service.js";
import { BrainRateLimiter } from "../rate-limit.js";
import { resolveReturnedAnswer } from "./citations.js";
import { bestMatchingPassage, noteTextMatches } from "../search/passages.js";
import { HL_END, HL_START } from "../search/snippet.js";
import { brainCopyHash } from "../sources/provenance.js";
import { serializeAskPrompt } from "./prompt.js";
import type { AppAskRow, BrainAppSources } from "../search/app-sources.js";

const MAX_APP_SOURCES = 3;

function appCitationId(row: AppAskRow): string {
  const key = `${row.slug}:${row.id}`;
  // Legacy app tables can have long text keys. The slash keeps this namespace distinct from slug:id.
  return key.length <= BRAIN_ASK_ITEM_ID_MAX_CHARS ? key : `app/${brainCopyHash(key)}`;
}

/** The longest answer the Ask result carries (`BrainAskResultSchema.answer`). */
const ANSWER_MAX_CHARS = 8_000;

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
  personalSourcesEnabled?: () => Promise<boolean>;
  googlePolicy?: BrainGoogleAskPolicy;
}

/** For indexed passages, the headline locates a match within the winning passage text. */
interface Row {
  id: string;
  kind: string;
  title: string;
  path: string | null;
  text: string;
  occurred_at: Date;
  google_origin: boolean;
  content_hash: string;
  headline?: string | null;
}

const ROW_COLUMNS = ["id", "kind", "title", "path", "occurred_at", "google_origin", "content_hash"] as const;
const ASKABLE_SOURCE_STATES = ["queued", "running", "slow", "partial", "complete", "failed"];

const isConnectedSource = (row: Row) => row.kind === "email" || row.kind === "calendar";

function googleVersions(rows: readonly Row[]) {
  return rows.filter((row) => row.google_origin).map((row) => ({
    id: row.id,
    contentHash: isConnectedSource(row) ? row.content_hash : brainCopyHash(row.content_hash),
  }));
}

/** Characters of context kept before the first matched word of an excerpt. */
const EXCERPT_LEAD_CHARS = 300;
const ASK_HEADLINE = `StartSel=${HL_START},StopSel=${HL_END},MaxWords=56,MinWords=18,MaxFragments=1,HighlightAll=false`;

/**
 * The passage of `text` that best answers the question, at most 1,200 characters: the window
 * holding the most of the question's words by length, so a rare term deep in a long note wins over
 * a common word near the top. A word that only matched in another form (runs → running) is found by its stem-like prefix.
 */
export function excerptFor(text: string, question: string): string {
  const clean = text.replace(/<!--[\s\S]*?-->/g, "").trim();
  if (clean.length <= BRAIN_ASK_SNIPPET_MAX_CHARS) return clean;
  const words = [...new Set((question.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).slice(0, 16))];
  const lower = clean.toLowerCase();
  const needles = words.map((word) => (lower.includes(word) || word.length <= 4 ? word : word.slice(0, Math.max(4, word.length - 3))));
  const lastStart = clean.length - BRAIN_ASK_SNIPPET_MAX_CHARS;
  let best = { start: 0, score: 0 };
  for (const needle of needles) {
    const hit = lower.indexOf(needle);
    if (hit < 0) continue;
    const start = Math.max(0, Math.min(hit - EXCERPT_LEAD_CHARS, lastStart));
    const window = lower.slice(start, start + BRAIN_ASK_SNIPPET_MAX_CHARS);
    // Longer words weigh more: they carry the question, short ones ("what", "the") are everywhere.
    const score = needles.reduce((sum, other) => sum + (window.includes(other) ? other.length : 0), 0);
    if (score > best.score || (score === best.score && start < best.start)) best = { start, score };
  }
  return clean.slice(best.start, best.start + BRAIN_ASK_SNIPPET_MAX_CHARS);
}

/** Extend the highlighted fragment into its passage to include the words just after the match. */
function sourceExcerpt(row: Row, question: string): string {
  const clean = row.text.replace(/<!--[\s\S]*?-->/g, "").trim();
  if (clean.length <= BRAIN_ASK_SNIPPET_MAX_CHARS) return clean;
  if (row.headline) {
    const fragment = row.headline.replaceAll(HL_START, "").replaceAll(HL_END, "");
    const offset = clean.indexOf(fragment);
    const match = row.headline.indexOf(HL_START);
    if (offset >= 0 && match >= 0) {
      const start = Math.max(0, Math.min(offset + match - EXCERPT_LEAD_CHARS, clean.length - BRAIN_ASK_SNIPPET_MAX_CHARS));
      return clean.slice(start, start + BRAIN_ASK_SNIPPET_MAX_CHARS);
    }
  }
  return excerptFor(clean, question);
}

export class BrainAskService {
  private readonly limiter: BrainRateLimiter;
  private readonly now: () => number;

  constructor(private readonly options: BrainAskOptions) {
    this.now = options.now ?? (() => performance.now());
    this.limiter = new BrainRateLimiter(BRAIN_ASK_RATE_PER_MINUTE);
  }

  /** Retrieval only: the sources Ask would use, so the UI can show them before the answer. */
  async retrieve(raw: BrainAskRequest): Promise<{ sources: BrainAskSource[]; searched: number; googleOrigin: boolean[]; rows: Row[]; apps: AppAskRow[] }> {
    const request = BrainAskRequestSchema.parse(raw);
    const sourceId = await this.options.index.sourceId();
    const sourcesEnabled = request.scope.kind === "all" && await this.options.personalSourcesEnabled?.();
    let query = this.options.db.selectFrom("brain_items")
      .where("scope_id", "=", this.options.index.ownerId).where("deleted_at", "is", null)
      .where((eb) => sourcesEnabled ? eb.or([
        eb("source_id", "=", sourceId),
        eb("source_id", "in", eb.selectFrom("brain_sources").select("id").where("scope_kind", "=", "personal")
          .where("scope_id", "=", this.options.index.ownerId).where("kind", "in", ["gmail", "calendar"])
          .where("status", "in", ASKABLE_SOURCE_STATES)),
      ]) : eb("source_id", "=", sourceId));
    const selectedPath = request.scope.kind === "note" ? request.scope.path : null;
    const paths = selectedPath ? await this.neighbourhood(sourceId, selectedPath) : null;
    if (paths) query = query.where("path", "in", paths).orderBy(sql`path = ${selectedPath}`, "desc");
    const words = orQuery(request.question);
    const exact = sql`websearch_to_tsquery('english', ${request.question})`;
    const recall = words === null ? exact : sql`(${exact} || to_tsquery('english', ${words}))`;
    const ranked = await query
      .leftJoinLateral(bestMatchingPassage(sql`brain_items.id`, exact, recall).as("passage"), (join) => join.onTrue())
      .select(ROW_COLUMNS)
      .select(sql<string>`coalesce(passage.content, search_text, body)`.as("text"))
      .select(sql<string | null>`ts_headline('english', passage.content,
        CASE WHEN passage.exact THEN ${exact} ELSE ${recall} END, ${ASK_HEADLINE})`.as("headline"))
      .where(eb => selectedPath ? eb.or([eb("path", "=", selectedPath), noteTextMatches(recall)]) : noteTextMatches(recall))
      .orderBy(sql`(search @@ ${exact} OR coalesce(passage.exact, false))`, "desc")
      .orderBy(sql`coalesce(passage.rank, ts_rank(search, ${recall}))`, "desc")
      .orderBy("occurred_at", "desc").orderBy("id")
      .limit(BRAIN_ASK_MAX_SNIPPETS).execute();
    const live = await Promise.all(ranked.map((row) => this.matchesVault(row)));
    const searched = paths ? paths.length : await this.options.index.liveCount();
    const apps = request.scope.kind === "all" && this.options.apps ? await this.options.apps.retrieve(request.question, MAX_APP_SOURCES) : [];
    const rows = ranked.filter((_, i) => live[i]).slice(0, BRAIN_ASK_MAX_SNIPPETS - apps.length);
    const sources: BrainAskSource[] = [
      ...rows.map((row) => ({
        type: (row.kind === "email" || row.kind === "calendar" ? row.kind : "note") as "note" | "email" | "calendar",
        itemId: row.id, title: row.title, path: row.path,
        // Excerpted from the text the note was ranked on, so the passage that matched is the one sent.
        excerpt: sourceExcerpt(row, request.question), occurredAt: new Date(row.occurred_at).toISOString(),
      })),
      ...apps.map((row) => ({
        type: "app" as const, itemId: appCitationId(row), title: row.title, path: null, appSlug: row.slug, appLabel: row.label,
        excerpt: row.text, occurredAt: row.updatedAt,
      })),
    ].map((source, i) => ({
      n: i + 1, ...source,
      title: source.title.slice(0, BRAIN_ASK_TITLE_MAX_CHARS).replace(/[\uD800-\uDBFF]$/u, "") || "Untitled",
    }));
    // App retrieval excludes source-derived rows because the app snippets have no Ask binding.
    const googleOrigin = [...rows.map((row) => row.google_origin), ...apps.map(() => false)];
    return { sources, searched, googleOrigin, rows, apps };
  }

  private async matchesVault(row: Row): Promise<boolean> {
    // Connected sources have no vault file. Their snippets are subject to the Google policy.
    if (isConnectedSource(row)) return true;
    if (!row.path) return false;
    try {
      return (await this.options.vault.read(row.path)).etag === row.content_hash;
    } catch (error: unknown) {
      if (error instanceof BrainError && ["not_found", "invalid", "too_large"].includes(error.code)) return false;
      throw error;
    }
  }

  private async matchesConnectedSources(ownerId: string, rows: readonly Row[]): Promise<boolean> {
    const connected = rows.filter(isConnectedSource);
    if (connected.length === 0) return true;
    if (!await this.options.personalSourcesEnabled?.()) return false;
    const current = await this.options.db.selectFrom("brain_items as item")
      .innerJoin("brain_sources as source", "source.id", "item.source_id").select(["item.id", "item.content_hash"])
      .where("item.scope_id", "=", ownerId).where("item.deleted_at", "is", null).where("item.google_origin", "=", true)
      .where("item.id", "in", connected.map((row) => row.id))
      .where("source.scope_kind", "=", "personal").where("source.scope_id", "=", ownerId)
      .where("source.status", "in", ASKABLE_SOURCE_STATES).execute();
    return connected.every((row) => current.some((item) => item.id === row.id && item.content_hash === row.content_hash));
  }

  private async neighbourhood(sourceId: string, path: string): Promise<string[]> {
    const note = await this.options.db.selectFrom("brain_items").select(["id", "title"])
      .where("source_id", "=", sourceId).where("deleted_at", "is", null).where("path", "=", path).executeTakeFirst();
    if (!note) throw new BrainError("not_found");
    // Both directions follow the shared resolver (`linkTargetsFor`): a qualified target names one
    // path, a bare one matches by file name or title.
    const targets = linkTargetsFor(path, note.title);
    const outgoing = await this.options.db.selectFrom("brain_links").select("to_target").where("from_item_id", "=", note.id).limit(200).execute();
    const written = outgoing.map((row) => row.to_target);
    const bare = written.filter((target) => !target.includes("/"));
    const neighbours = await this.options.db.selectFrom("brain_items as i").select("i.path")
      .where("i.source_id", "=", sourceId).where("i.deleted_at", "is", null)
      .where((eb) => eb.or([
        ...(written.length ? [eb(sql`lower(CASE WHEN strpos(i.external_id, '/') = 0 THEN './' ELSE '' END || regexp_replace(i.external_id, '\\.md$', '', 'i'))`, "in", written)] : []),
        ...(bare.length ? [eb(sql`lower(i.title)`, "in", bare), eb(sql`lower(regexp_replace(i.external_id, '^.*/|\\.md$', '', 'gi'))`, "in", bare)] : []),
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
    // S-6: Google-origin snippets reach a model only when the route is authorized for them.
    const googleRows = googleVersions(retrieved.rows);
    const googlePolicy = this.options.googlePolicy;
    const approvedCopies = googleRows.length > 0 && route.allowsGoogleData && googlePolicy
      ? await authorizeBrainGoogleSnippets(this.options.db, googlePolicy, ownerId, route, googleRows, signal)
      : null;
    const live = await Promise.all(retrieved.rows.map((row) => this.matchesVault(row)));
    const verified = retrieved.sources.filter((_, i) => i >= retrieved.rows.length || live[i]);
    const allowed = retrieved.sources.filter((_, i) =>
      (i >= retrieved.rows.length || live[i]) && (approvedCopies || !retrieved.googleOrigin[i]));
    const droppedGoogle = verified.length - allowed.length;
    const scope = { searched: { note: retrieved.searched }, droppedGoogle };
    // Only the sources written into the prompt count: a long question can leave no room for the last ones.
    const { prompt, sources } = serializeAskPrompt(request.question, allowed.map((source, i) => ({ ...source, n: i + 1 })));
    if (sources.length === 0) return finish({ ...base, scope, status: "no_sources", sources: [], route: null });
    let text: string;
    try {
      // Bound to the route described above: the adapter refuses if it is no longer the destination.
      const sentIds = new Set(sources.map((source) => source.itemId));
      const sentRows = retrieved.rows.filter((row) => sentIds.has(row.id));
      const sentApps = retrieved.apps.filter((row) => sentIds.has(appCitationId(row)));
      const sentGoogle = googleVersions(sentRows);
      const revalidateSources = async () => {
        const fresh = await Promise.all([
          ...sentRows.map((row) => this.matchesVault(row)),
          ...sentApps.map((row) => this.options.apps?.matchesAskRow(row)),
          this.matchesConnectedSources(ownerId, sentRows),
        ]);
        if (!fresh.every(Boolean)) return false;
        if (sentGoogle.length === 0) return true;
        return Boolean(googlePolicy && approvedCopies &&
          await authorizeBrainGoogleSnippets(this.options.db, googlePolicy, ownerId, route, sentGoogle, signal, approvedCopies));
      };
      text = await this.options.answer.complete(prompt, signal, route, revalidateSources);
    } catch (error: unknown) {
      const timedOut = signal.aborted;
      console.warn("[brain] ask completion failed:", timedOut ? "timeout" : error instanceof Error ? error.name : typeof error);
      return finish({ ...base, scope, status: timedOut ? "timed_out" : "failed", sources, route: { label: route.label } });
    }
    // Citations are read from the text that is returned, so a cut cannot drop the only one unnoticed.
    const resolved = resolveReturnedAnswer(text, sources.length, ANSWER_MAX_CHARS);
    if (resolved.removed > 0) console.info(`[brain] removed ${resolved.removed} unresolvable citation markers`);
    if (resolved.cited.length === 0) return finish({ ...base, scope, status: "ungrounded", sources, route: { label: route.label } });
    return finish({ answer: resolved.text, cited: resolved.cited, scope, status: "answered", sources, route: { label: route.label } });
  }
}

/** `a | b | c` over the question's words, for recall when not every word appears. Words only, never syntax. */
function orQuery(question: string): string | null {
  const words = [...new Set((question.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).slice(0, 16))];
  return words.length > 0 ? words.join(" | ") : null;
}
