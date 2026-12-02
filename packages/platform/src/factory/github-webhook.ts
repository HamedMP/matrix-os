/**
 * `POST /webhooks/factory/github` (spec 2730 "Platform pieces" 3). Verifies
 * the Matrix Factory app's HMAC signature, keeps the listed events for linked
 * repos (`issue_comment` only on pull requests), projects each payload to the
 * small set of fields the coordinator uses, and relays it to the owner's main
 * computer (waking it). GitHub gets a 2xx only after that computer accepted.
 * 1 MiB body limit; payload text is never logged.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  FACTORY_LIMITS, FactoryRelayMessageSchema, GITHUB_FACTORY_EVENTS, PLATFORM_FACTORY_PATHS, factoryErrorBody,
  type FactoryRelayMessage,
} from "@matrix-os/contracts/factory";
import type { PlatformDB } from "../db.js";
import type { FactoryGithubRepoLinkStore } from "./github-repo-links.js";
import { getFactoryCoordinatorMachine } from "./database.js";
import type { FactoryMachineDelivery } from "./delivery.js";
import { isRepoWriter, type GithubPermissionResolver } from "./github-permissions.js";

/** Envelope origin for provider events; computers never relay these types. */
export const FACTORY_PLATFORM_ORIGIN_SLOT = "platform";
const TITLE_MAX = 256;
const NAME_MAX = 200;
const URL_MAX = 512;

type Json = Record<string, unknown>;
const asObject = (value: unknown): Json | undefined => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : undefined);
const asString = (value: unknown, max: number): string | undefined => (typeof value === "string" ? value.slice(0, max) : undefined);
const asInt = (value: unknown): number | undefined => (Number.isSafeInteger(value) ? value as number : undefined);
const asBool = (value: unknown): boolean | undefined => (typeof value === "boolean" ? value : undefined);
const login = (value: unknown): string | undefined => asString(asObject(value)?.login, 64);

/** Truncates to at most `maxBytes` of UTF-8 without splitting a character. */
export function truncateUtf8(value: string, maxBytes: number): string {
  const encoded = new TextEncoder().encode(value);
  if (encoded.byteLength <= maxBytes) return value;
  return new TextDecoder().decode(encoded.subarray(0, maxBytes)).replace(/�+$/, "");
}
const text = (value: unknown): string | undefined => (typeof value === "string" ? truncateUtf8(value, FACTORY_LIMITS.messageBytes) : undefined);
const prNumbers = (value: unknown): number[] | undefined => (Array.isArray(value)
  ? value.slice(0, 20).map((entry) => asInt(asObject(entry)?.number)).filter((entry): entry is number => entry !== undefined)
  : undefined);

/** The fields the coordinator's GitHub adapter reads; everything else is dropped. */
export function projectGithubPayload(event: string, payload: Json): Json {
  const pr = asObject(payload.pull_request);
  const review = asObject(payload.review);
  const comment = asObject(payload.comment);
  const issue = asObject(payload.issue);
  const checkRun = asObject(payload.check_run);
  const checkSuite = asObject(payload.check_suite);
  return {
    action: asString(payload.action, 64),
    installationId: asInt(asObject(payload.installation)?.id),
    sender: { login: login(payload.sender), type: asString(asObject(payload.sender)?.type, 32) },
    pullRequest: pr ? {
      number: asInt(pr.number), state: asString(pr.state, 16), draft: asBool(pr.draft), merged: asBool(pr.merged),
      mergedAt: asString(pr.merged_at, 40), mergeCommitSha: asString(pr.merge_commit_sha, 64), title: asString(pr.title, TITLE_MAX),
      htmlUrl: asString(pr.html_url, URL_MAX), author: login(pr.user),
      headRef: asString(asObject(pr.head)?.ref, NAME_MAX), headSha: asString(asObject(pr.head)?.sha, 64),
      baseRef: asString(asObject(pr.base)?.ref, NAME_MAX),
    } : undefined,
    review: review ? {
      id: asInt(review.id), state: asString(review.state, 32), body: text(review.body), author: login(review.user),
      authorType: asString(asObject(review.user)?.type, 32),
      submittedAt: asString(review.submitted_at, 40), commitId: asString(review.commit_id, 64), htmlUrl: asString(review.html_url, URL_MAX),
    } : undefined,
    comment: comment ? {
      id: asInt(comment.id), body: text(comment.body), author: login(comment.user), authorType: asString(asObject(comment.user)?.type, 32),
      htmlUrl: asString(comment.html_url, URL_MAX),
      path: asString(comment.path, NAME_MAX), line: asInt(comment.line), inReplyToId: asInt(comment.in_reply_to_id),
      createdAt: asString(comment.created_at, 40),
    } : undefined,
    issue: issue ? { number: asInt(issue.number), isPullRequest: Boolean(asObject(issue.pull_request)) } : undefined,
    checkRun: event === "check_run" && checkRun ? {
      id: asInt(checkRun.id), name: asString(checkRun.name, NAME_MAX), status: asString(checkRun.status, 32),
      conclusion: asString(checkRun.conclusion, 32), headSha: asString(checkRun.head_sha, 64), htmlUrl: asString(checkRun.html_url, URL_MAX),
      pullRequests: prNumbers(checkRun.pull_requests),
    } : undefined,
    checkSuite: event === "check_suite" && checkSuite ? {
      id: asInt(checkSuite.id), status: asString(checkSuite.status, 32), conclusion: asString(checkSuite.conclusion, 32),
      headSha: asString(checkSuite.head_sha, 64), headBranch: asString(checkSuite.head_branch, NAME_MAX),
      pullRequests: prNumbers(checkSuite.pull_requests),
    } : undefined,
  };
}

export function verifyGithubSignature(secret: string, body: string, header: string | undefined): boolean {
  const match = /^sha256=([a-f0-9]{64})$/.exec(header ?? "");
  if (!match) return false;
  const expected = createHmac("sha256", secret).update(body, "utf8").digest();
  const given = Buffer.from(match[1], "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const FORWARDED_EVENTS: readonly string[] = GITHUB_FACTORY_EVENTS;
const COMMENT_EVENTS: readonly string[] = ["issue_comment", "pull_request_review", "pull_request_review_comment"];

/** Who wrote a PR comment or review, from the raw payload. */
function commentAuthor(event: string, payload: Json): { login: string; type: string | null } | null {
  if (!COMMENT_EVENTS.includes(event)) return null;
  const user = asObject(asObject(event === "pull_request_review" ? payload.review : payload.comment)?.user);
  const name = asString(user?.login, 64);
  return name ? { login: name, type: asString(user?.type, 32) ?? null } : null;
}

export function createFactoryGithubWebhookRoutes(deps: {
  db: PlatformDB;
  webhookSecret: string;
  sources: Pick<FactoryGithubRepoLinkStore, "findByRepo">;
  delivery: FactoryMachineDelivery;
  /** Comment authors' repo permission; omitted, every comment author is forwarded as a non-member. */
  permissions?: GithubPermissionResolver;
  now?: () => Date;
  log?: (message: string) => void;
}): Hono {
  const app = new Hono();
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((message: string) => console.warn(`[platform-factory-github] ${message}`));
  const ignored = (c: { json: (body: unknown, status: 202) => Response }) => c.json({ ok: true, ignored: true }, 202);

  app.post(
    PLATFORM_FACTORY_PATHS.githubWebhook,
    bodyLimit({ maxSize: FACTORY_LIMITS.webhookBodyLimitBytes, onError: (c) => c.json(factoryErrorBody("payload_too_large"), 413) }),
    async (c) => {
      const body = await c.req.text();
      if (!verifyGithubSignature(deps.webhookSecret, body, c.req.header("x-hub-signature-256"))) {
        return c.json(factoryErrorBody("forbidden"), 401);
      }
      const event = c.req.header("x-github-event") ?? "";
      const deliveryId = c.req.header("x-github-delivery") ?? "";
      if (event === "ping") return c.json({ ok: true }, 200);
      if (!/^[A-Za-z0-9-]{1,128}$/.test(deliveryId)) return c.json(factoryErrorBody("invalid_request"), 400);
      if (!FORWARDED_EVENTS.includes(event)) return ignored(c);
      let payload: Json | undefined;
      try {
        payload = asObject(JSON.parse(body));
      } catch (error: unknown) {
        if (!(error instanceof SyntaxError)) throw error;
      }
      if (!payload) return c.json(factoryErrorBody("invalid_request"), 400);
      const repo = asString(asObject(payload.repository)?.full_name, 140);
      const source = repo ? await deps.sources.findByRepo(repo) : undefined;
      if (!source) return ignored(c);
      if (event === "issue_comment" && !asObject(asObject(payload.issue)?.pull_request)) return ignored(c);
      const coordinator = await getFactoryCoordinatorMachine(deps.db, source.ownerClerkUserId);
      if (!coordinator) {
        log(`no main computer for a mapped repo (delivery ${deliveryId})`);
        return c.json(factoryErrorBody("dispatch_unreachable"), 503);
      }
      const projected = projectGithubPayload(event, payload);
      const author = commentAuthor(event, payload);
      if (author) {
        // Write, maintain or admin on the repo makes a comment author a member of the factory's project.
        const permission = deps.permissions ? await deps.permissions.permission(source, author) : null;
        projected.authorPermission = permission;
        projected.authorMember = isRepoWriter(permission);
      }
      const message = FactoryRelayMessageSchema.safeParse({
        type: "github.event", deliveryId, event, repo: source.repo, receivedAt: now().toISOString(), payload: projected,
      });
      if (!message.success) {
        log(`projected ${event} delivery ${deliveryId} did not fit the relay schema`);
        return c.json(factoryErrorBody("invalid_request"), 400);
      }
      const result = await deps.delivery.deliver(coordinator, message.data as FactoryRelayMessage, {
        originSlot: FACTORY_PLATFORM_ORIGIN_SLOT, wake: true,
      });
      if (result.status < 200 || result.status >= 300) {
        log(`${event} delivery ${deliveryId} not accepted by the main computer (${result.status})`);
        return c.json(factoryErrorBody("dispatch_unreachable"), 502);
      }
      return c.json({ ok: true }, 202);
    },
  );
  return app;
}
