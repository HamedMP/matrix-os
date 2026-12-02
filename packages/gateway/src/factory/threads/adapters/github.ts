/**
 * GitHub channel (spec 2730 "Channel details"). PR review and conversation
 * comments on a factory PR arrive through the factory app's webhook (relayed
 * by the platform as `github.event`) and become thread messages; at the ship
 * gate a member's review comment that is not only a question becomes rework.
 * Agent replies to GitHub messages are posted back as PR comments by the app.
 * PR state and check changes are handed to the coordinator.
 */
import { sql } from "kysely";
import { z } from "zod/v4";
import {
  FACTORY_LIMITS, GithubRepoSchema, utf8Bytes, type FactoryRelayMessageOf, type FactoryGithubTokenPurpose,
} from "@matrix-os/contracts/factory";
import type { FactoryPrEvent, FactoryReworkInput } from "../../coordinator/types.js";
import type { FactoryRegistry } from "../../files/registry.js";
import type { FactoryRelayResult } from "../../relay/types.js";
import type { FactoryDb } from "../../store/schema.js";
import type { FactoryRepository, RunRow } from "../../store/repository.js";
import type { FactoryMembership } from "../membership.js";
import { truncateBytes } from "../respond-context.js";
import type { FactoryThreads } from "../thread-service.js";
import type { DeliveryOutcome, ThreadChannelAdapter } from "../types.js";

type GithubEventMessage = FactoryRelayMessageOf<"github.event">;

const UserSchema = z.object({ login: z.string().min(1).max(100), type: z.string().max(40).optional() });
const PrRefSchema = z.object({ number: z.number().int().positive() });
const CommentSchema = z.object({ id: z.number().int().positive(), body: z.string().max(65_536).nullable(), user: UserSchema });
const IssueCommentPayload = z.object({
  action: z.string().max(40),
  issue: z.object({ number: z.number().int().positive(), pull_request: z.object({}).passthrough().optional() }),
  comment: CommentSchema,
});
const ReviewPayload = z.object({
  action: z.string().max(40),
  pull_request: PrRefSchema,
  review: z.object({ id: z.number().int().positive(), body: z.string().max(65_536).nullable(), state: z.string().max(40), user: UserSchema }),
});
const ReviewCommentPayload = z.object({ action: z.string().max(40), pull_request: PrRefSchema, comment: CommentSchema });
const PullRequestPayload = z.object({
  action: z.string().max(40),
  pull_request: z.object({ number: z.number().int().positive(), merged: z.boolean().nullable().optional() }),
});
const ChecksPayload = z.object({
  action: z.string().max(40),
  check_suite: z.object({ pull_requests: z.array(PrRefSchema).max(20) }).optional(),
  check_run: z.object({ pull_requests: z.array(PrRefSchema).max(20) }).optional(),
});

type Json = Record<string, unknown>;
const obj = (value: unknown): Json | undefined => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : undefined);
const user = (login: unknown, type: unknown) => (typeof login === "string" ? { login, ...(typeof type === "string" ? { type } : {}) } : undefined);

/**
 * The platform webhook relays its projection of GitHub's payload
 * (`projectGithubPayload`: camelCase, authors as logins), not the raw payload.
 * Read it back into the raw field names the parsers below use; a raw payload
 * passes through unchanged.
 */
export function fromRelayedPayload(payload: unknown): unknown {
  const p = obj(payload);
  if (!p || !("pullRequest" in p || "checkSuite" in p || "checkRun" in p || obj(p.issue)?.isPullRequest !== undefined
    || typeof obj(p.comment)?.author === "string" || typeof obj(p.review)?.author === "string")) return payload;
  const pr = obj(p.pullRequest);
  const comment = obj(p.comment);
  const review = obj(p.review);
  const issue = obj(p.issue);
  const prs = (value: unknown) => (Array.isArray(value) ? value.filter((entry) => typeof entry === "number").map((number) => ({ number })) : undefined);
  return {
    action: p.action,
    ...(pr ? { pull_request: { number: pr.number, merged: pr.merged ?? null } } : {}),
    ...(issue ? { issue: { number: issue.number, ...(issue.isPullRequest === true ? { pull_request: {} } : {}) } } : {}),
    ...(comment ? { comment: { id: comment.id, body: comment.body ?? null, user: user(comment.author, comment.authorType) } } : {}),
    ...(review ? { review: { id: review.id, body: review.body ?? null, state: review.state, user: user(review.author, review.authorType) } } : {}),
    ...(obj(p.checkSuite) ? { check_suite: { pull_requests: prs(obj(p.checkSuite)!.pullRequests) } } : {}),
    ...(obj(p.checkRun) ? { check_run: { pull_requests: prs(obj(p.checkRun)!.pullRequests) } } : {}),
  };
}

export interface GithubComment {
  kind: "conversation" | "review" | "review_comment";
  prNumber: number;
  sourceId: string;
  login: string;
  isBot: boolean;
  /** The platform found write, maintain or admin permission on the repo for this author. */
  repoWriter: boolean;
  body: string;
}

/** A PR comment from a webhook payload, or null for anything else (edits, deletions, empty reviews). */
export function parseGithubComment(event: GithubEventMessage["event"], relayed: unknown): GithubComment | null {
  const comment = parseComment(event, fromRelayedPayload(relayed));
  if (!comment) return null;
  // Bots never count as members, whatever permission was forwarded.
  const repoWriter = !comment.isBot && obj(relayed)?.authorMember === true;
  return { ...comment, repoWriter };
}

function parseComment(event: GithubEventMessage["event"], payload: unknown): Omit<GithubComment, "repoWriter"> | null {
  if (event === "issue_comment") {
    const parsed = IssueCommentPayload.safeParse(payload);
    if (!parsed.success || parsed.data.action !== "created" || !parsed.data.issue.pull_request) return null;
    const { comment } = parsed.data;
    return { kind: "conversation", prNumber: parsed.data.issue.number, sourceId: `issue_comment:${comment.id}`, login: comment.user.login, isBot: comment.user.type === "Bot", body: comment.body ?? "" };
  }
  if (event === "pull_request_review") {
    const parsed = ReviewPayload.safeParse(payload);
    if (!parsed.success || parsed.data.action !== "submitted") return null;
    const { review } = parsed.data;
    return { kind: "review", prNumber: parsed.data.pull_request.number, sourceId: `review:${review.id}`, login: review.user.login, isBot: review.user.type === "Bot", body: review.body ?? "" };
  }
  if (event === "pull_request_review_comment") {
    const parsed = ReviewCommentPayload.safeParse(payload);
    if (!parsed.success || parsed.data.action !== "created") return null;
    const { comment } = parsed.data;
    return { kind: "review_comment", prNumber: parsed.data.pull_request.number, sourceId: `review_comment:${comment.id}`, login: comment.user.login, isBot: comment.user.type === "Bot", body: comment.body ?? "" };
  }
  return null;
}

/** A PR or checks change for the coordinator, or null. */
export function parseGithubPrEvent(message: GithubEventMessage): FactoryPrEvent | null {
  const payload = fromRelayedPayload(message.payload);
  if (message.event === "pull_request") {
    const parsed = PullRequestPayload.safeParse(payload);
    if (!parsed.success) return null;
    const { action, pull_request: pr } = parsed.data;
    const kind: FactoryPrEvent["action"] = action === "closed" ? (pr.merged ? "merged" : "closed")
      : action === "reopened" ? "reopened" : action === "synchronize" ? "synchronize" : "other";
    return { repo: message.repo, prNumber: pr.number, action: kind };
  }
  if (message.event === "check_suite" || message.event === "check_run") {
    const parsed = ChecksPayload.safeParse(payload);
    if (!parsed.success || parsed.data.action !== "completed") return null;
    const prs = (parsed.data.check_suite ?? parsed.data.check_run)?.pull_requests ?? [];
    return prs[0] ? { repo: message.repo, prNumber: prs[0].number, action: "checks_completed" } : null;
  }
  return null;
}

/** "Only a question": short, ends with a question mark, no request words. Those do not force rework at the ship gate. */
export function isOnlyQuestion(body: string): boolean {
  const text = body.trim();
  if (!text.endsWith("?") || text.length > 400) return false;
  return !/\b(please|rename|change|fix|add|remove|update|use|should|must|instead)\b/i.test(text);
}

export interface GithubIntakeOptions {
  store: FactoryRepository;
  db: FactoryDb;
  threads: FactoryThreads;
  registry: Pick<FactoryRegistry, "getFactory">;
  membership: FactoryMembership;
  /** The factory app's logins (`matrix-factory[bot]`); their comments are dropped. */
  appLogins: readonly string[];
  coordinator: () => { requestRework(runId: string, input: FactoryReworkInput): Promise<unknown>; onPrEvent?(event: FactoryPrEvent): Promise<unknown> } | null;
  log?: (message: string, error?: unknown) => void;
}

export function createGithubThreadIntake(options: GithubIntakeOptions) {
  const { store, db, threads, registry } = options;
  const log = options.log ?? ((message: string, error?: unknown) => console.warn(`[factory-github] ${message}`, error instanceof Error ? error.name : ""));
  // Configuration, not request data: a handful of app logins, capped.
  const appLogins = new Set(options.appLogins.slice(0, 16).map((login) => login.toLowerCase()));

  /**
   * The newest run on this repo's PR. PR numbers repeat across repositories, so
   * runs are narrowed to this repo's PR URL before the limit; the factory's repo decides.
   */
  async function runForPr(repo: string, prNumber: number): Promise<RunRow | null> {
    const prPath = `%/${repo.toLowerCase().replace(/[\\%_]/g, (char) => `\\${char}`)}/pull/${prNumber}`;
    const rows = await db.selectFrom("factory_runs").selectAll().where("pr_number", "=", prNumber)
      .where((eb) => eb.or([eb(sql<string>`lower(pr_url)`, "like", prPath), eb("pr_url", "is", null)]))
      .orderBy("created_at", "desc").limit(10).execute();
    for (const row of rows) {
      const factory = await registry.getFactory(row.factory_id, row.factory_version);
      if (factory && factory.definition.repo.toLowerCase() === repo.toLowerCase()) return row;
    }
    return null;
  }

  async function atShipGate(run: RunRow): Promise<boolean> {
    if (!run.current_stage) return false;
    const factory = await registry.getFactory(run.factory_id, run.factory_version);
    const stage = factory?.definition.stages.find((candidate) => candidate.id === run.current_stage);
    return Boolean(stage && (stage.kind ?? stage.id) === "ship");
  }

  /** Let a redelivery of a PR event that did not finish run again. */
  async function forgetDelivery(deliveryId: string): Promise<void> {
    try {
      await db.deleteFrom("factory_triggers_seen").where("source", "=", "github").where("event_id", "=", deliveryId).execute();
    } catch (error) {
      log("could not release a failed GitHub delivery", error);
    }
  }

  /** PR changes dedupe on the delivery id, which is released again when handling fails. */
  async function handlePrEvent(message: GithubEventMessage, prEvent: FactoryPrEvent): Promise<FactoryRelayResult> {
    if (!(await store.markTriggerSeen("github", message.deliveryId))) return { status: 200, body: { ok: true } };
    try {
      await options.coordinator()?.onPrEvent?.(prEvent);
    } catch (error) {
      await forgetDelivery(message.deliveryId);
      throw error;
    }
    return { status: 200, body: { ok: true } };
  }

  /**
   * Comments dedupe on their GitHub comment id (the thread's source id), not on
   * the delivery id, so a redelivery after a refused or failed attempt stores
   * the comment instead of being skipped.
   */
  async function handleComment(message: GithubEventMessage): Promise<FactoryRelayResult> {
    const comment = parseGithubComment(message.event, message.payload);
    if (!comment || comment.isBot || appLogins.has(comment.login.toLowerCase()) || !comment.body.trim()) return { status: 200, body: { ok: true } };
    const run = await runForPr(message.repo, comment.prNumber);
    if (!run) return { status: 200, body: { ok: true } };
    const author = await options.membership.resolve(run.project_id, { kind: "github", login: comment.login, repoWriter: comment.repoWriter });
    const rework = author.member && comment.kind !== "conversation" && await atShipGate(run) && !isOnlyQuestion(comment.body);
    const body = utf8Bytes(comment.body) > FACTORY_LIMITS.messageBytes
      ? `${truncateBytes(comment.body, FACTORY_LIMITS.messageBytes - 64)}\n\n[Shortened; read the rest on the PR.]` : comment.body;
    const result = await threads.receiveMessage({
      runId: run.id, channel: "github", sourceId: comment.sourceId, author: author.author, authorName: author.authorName,
      member: author.member, body, skipAgentDelivery: rework,
    });
    if (!result.ok) {
      log(`PR comment not stored: ${result.code}`);
      return { status: result.code === "rate_limited" ? 429 : 200, body: { ok: result.code !== "rate_limited" } };
    }
    if (rework && !result.duplicate && result.handling !== "command") {
      try {
        await options.coordinator()?.requestRework(run.id, {
          reason: "pr_comment", messages: [{ authorName: author.authorName, body, channel: "github" }],
        });
      } catch (error) {
        // The comment is stored; hand it to the employee instead, who can still choose rework.
        log("PR comment rework failed; delivering the comment to the employee", error);
        await store.setAgentDelivery([result.message.id], ["handled"], "pending");
        threads.internals.kickDelivery(result.message.thread_id);
      }
    }
    return { status: 200, body: { ok: true } };
  }

  return {
    async handle(message: GithubEventMessage): Promise<FactoryRelayResult> {
      const prEvent = parseGithubPrEvent(message);
      return prEvent ? handlePrEvent(message, prEvent) : handleComment(message);
    },
  };
}

// ---------------------------------------------------------------------------
// Replies as PR comments.

export interface GithubTokenSource {
  /** A one-repo installation token for `purpose` (minted by the platform, cached in memory). */
  token(repo: string, purpose: FactoryGithubTokenPurpose): Promise<string>;
}

export interface GithubCommentPoster {
  postComment(input: { repo: string; prNumber: number; body: string }): Promise<DeliveryOutcome>;
}

export function createGithubCommentPoster(options: {
  tokens: GithubTokenSource;
  apiBase?: string;
  fetchImpl?: typeof fetch;
  log?: (message: string, error?: unknown) => void;
}): GithubCommentPoster {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiBase = (options.apiBase ?? "https://api.github.com").replace(/\/+$/, "");
  const log = options.log ?? ((message: string, error?: unknown) => console.warn(`[factory-github] ${message}`, error instanceof Error ? error.name : ""));
  return {
    async postComment({ repo, prNumber, body }) {
      const parsedRepo = GithubRepoSchema.safeParse(repo);
      if (!parsedRepo.success || !Number.isInteger(prNumber) || prNumber < 1) return { state: "failed", code: "invalid_request" };
      let response: Response;
      try {
        const token = await options.tokens.token(parsedRepo.data, "comment");
        response = await fetchImpl(`${apiBase}/repos/${parsedRepo.data}/issues/${prNumber}/comments`, {
          method: "POST",
          headers: {
            accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "content-type": "application/json",
            "user-agent": "matrix-factory", "x-github-api-version": "2022-11-28",
          },
          body: JSON.stringify({ body }),
          signal: AbortSignal.timeout(FACTORY_LIMITS.providerApiTimeoutMs),
          redirect: "error",
        });
      } catch (error) {
        log("PR comment request failed", error);
        return { state: "pending", code: "github_unavailable" };
      }
      if (response.status === 201) {
        const json = await response.json().catch((error: unknown) => { log("PR comment response unreadable", error); return null; }) as { id?: unknown } | null;
        return { state: "delivered", externalId: typeof json?.id === "number" ? String(json.id) : null };
      }
      await response.body?.cancel().catch((error: unknown) => log("response cancel failed", error));
      if (response.status === 429 || response.status >= 500) {
        const retryAfter = Number(response.headers.get("retry-after"));
        return { state: "pending", code: "github_unavailable", ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfterMs: Math.min(retryAfter, 600) * 1000 } : {}) };
      }
      log(`PR comment refused with ${response.status}`);
      return { state: "failed", code: "github_unavailable" };
    },
  };
}

/** Posts agent and factory replies to GitHub messages back on the PR. */
export function createGithubThreadAdapter(options: {
  store: FactoryRepository;
  registry: Pick<FactoryRegistry, "getFactory">;
  poster: GithubCommentPoster;
}): ThreadChannelAdapter {
  async function target(runId: string | null): Promise<{ repo: string; prNumber: number } | null> {
    if (!runId) return null;
    const run = await options.store.getRun(runId);
    if (!run?.pr_number) return null;
    const factory = await options.registry.getFactory(run.factory_id, run.factory_version);
    return factory ? { repo: factory.definition.repo, prNumber: run.pr_number } : null;
  }
  return {
    channel: "github",
    appliesTo: (_message, thread, context) => Boolean(thread.run_id && context.replyTo?.channel === "github"),
    async deliver(message, thread) {
      const pr = await target(thread.run_id);
      if (!pr) return { state: "skipped", code: "not_found" };
      const name = message.author_name ? `**${message.author_name}**: ` : "";
      return options.poster.postComment({ ...pr, body: `${name}${message.body}` });
    },
  };
}
